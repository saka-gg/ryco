/**
 * One guest's live view of the shared thread: a snapshot, then the thread's
 * events as `guestProjection.ts` projects them, then `ended` when access ends.
 *
 * Access is re-checked whenever the thread's sharing changes (a revocation, a
 * removal), at the link's expiry and on every keepalive tick, so revoking a
 * link closes its open streams at once and so does its expiry.
 *
 * @module guestShare/guestStream
 */
import type { OrchestrationEvent, OrchestrationThread, ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestStreamItem } from "@ryco/contracts/guest-share";
import { Duration, Effect, Option, Stream } from "effect";

import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { GuestShareServiceShape } from "./GuestShareService.ts";
import type { GuestPrincipal } from "./GuestShareStore.ts";
import {
  GUEST_SNAPSHOT_LIMITS,
  type GuestEventProjection,
  projectEventForGuest,
  projectThreadForGuest,
} from "./guestProjection.ts";
import { makeGuestRedactionContext } from "./guestRedaction.ts";

export interface GuestStreamDeps {
  readonly guests: GuestShareServiceShape;
  readonly engine: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  readonly query: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadWindow" | "getThreadDetailById" | "getSnapshotSequence" | "getProjectShellById"
  >;
  /** The node user's home directory, masked in text; null to mask none. */
  readonly homeDir: string | null;
  /** How often an open stream re-checks access and sends a keepalive. */
  readonly recheckInterval?: Duration.Input;
}

const DEFAULT_RECHECK_INTERVAL = Duration.seconds(15);
/** How long after a link's expiry its open streams re-check. */
const EXPIRY_MARGIN_MS = 5;

type LoadedThread = {
  readonly snapshotSequence: number;
  readonly thread: OrchestrationThread;
};

/** The thread's newest history, bounded, at a known sequence. */
const loadThread = (
  query: GuestStreamDeps["query"],
  threadId: ThreadId,
): Effect.Effect<Option.Option<LoadedThread>> => {
  const unreadable = Effect.catchCause((cause: unknown) =>
    Effect.logWarning("guest stream could not read the shared thread", { cause }).pipe(
      Effect.as(Option.none<LoadedThread>()),
    ),
  );
  if (query.getThreadWindow !== undefined) {
    return query
      .getThreadWindow({
        threadId,
        limits: {
          messages: GUEST_SNAPSHOT_LIMITS.messages,
          proposedPlans: 1,
          activities: GUEST_SNAPSHOT_LIMITS.activities,
          checkpoints: 1,
        },
        activityPayloads: "preview",
        messageText: "full",
      })
      .pipe(
        Effect.map((window) =>
          Option.some({ snapshotSequence: window.snapshotSequence, thread: window.thread }),
        ),
        unreadable,
      );
  }
  return Effect.all([query.getSnapshotSequence(), query.getThreadDetailById(threadId)]).pipe(
    Effect.map(([{ snapshotSequence }, thread]) =>
      Option.map(thread, (value) => ({ snapshotSequence, thread: value })),
    ),
    unreadable,
  );
};

const isUnavailable = (thread: OrchestrationThread) =>
  thread.archivedAt !== null || thread.deletedAt !== null || (thread.trashedAt ?? null) !== null;

const ended = (reason: Extract<GuestStreamItem, { kind: "ended" }>["reason"]): GuestStreamItem => ({
  kind: "ended",
  reason,
});

const sameProposals = (
  left: ReadonlyArray<GuestOwnProposal>,
  right: ReadonlyArray<GuestOwnProposal>,
) =>
  left.length === right.length &&
  left.every(
    (proposal, index) =>
      proposal.proposalId === right[index]!.proposalId && proposal.status === right[index]!.status,
  );

export const makeGuestStream = (
  deps: GuestStreamDeps,
  principal: GuestPrincipal,
): Stream.Stream<GuestStreamItem> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const threadId = principal.threadId;
      // Subscribe before reading the snapshot, so no event between the two is lost; events the
      // snapshot already holds are dropped by sequence below.
      const events = yield* deps.engine.subscribeDomainEvents;
      const changes = yield* deps.guests.subscribeChanges;
      const loaded = yield* loadThread(deps.query, threadId);
      if (Option.isNone(loaded) || isUnavailable(loaded.value.thread)) {
        yield* deps.guests.revokeThread(threadId).pipe(Effect.ignore);
        return Stream.make(ended("thread-unavailable"));
      }
      const { snapshotSequence, thread } = loaded.value;
      const project = yield* deps.query.getProjectShellById(thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const redaction = makeGuestRedactionContext({
        workspaceRoot: project?.workspaceRoot ?? null,
        worktreePath: thread.worktreePath,
        homeDir: deps.homeDir,
      });

      yield* deps.guests.holdConnection(principal);
      let proposals = yield* deps.guests.ownProposals(principal);
      const snapshot: GuestStreamItem = {
        kind: "snapshot",
        view: projectThreadForGuest(thread, redaction, {
          name: principal.name,
          expiresAt: new Date(principal.expiresAt).toISOString(),
          proposals,
        }),
      };

      const live: Stream.Stream<GuestEventProjection> = events.pipe(
        Stream.filter(
          (event: OrchestrationEvent) =>
            event.sequence > snapshotSequence &&
            event.aggregateKind === "thread" &&
            event.aggregateId === threadId,
        ),
        Stream.map((event) => projectEventForGuest(event, threadId, redaction)),
      );

      const recheck = (tick: boolean) =>
        Effect.gen(function* () {
          const lost = yield* deps.guests.check(principal);
          if (lost !== null) return { kind: "end", reason: lost } as GuestEventProjection;
          const next = yield* deps.guests.ownProposals(principal);
          const items: Array<GuestStreamItem> = [];
          if (!sameProposals(proposals, next)) {
            proposals = next;
            items.push({ kind: "proposals", proposals: [...next] });
          }
          if (tick) items.push({ kind: "keepalive" });
          return { kind: "items", items } as GuestEventProjection;
        });

      // A re-check just past the link's expiry (the store's default clock is the wall clock, and a
      // timer may fire a millisecond early): the store then answers `expired`.
      const expiry = Stream.fromEffect(
        Effect.suspend(() =>
          Effect.sleep(Math.max(0, principal.expiresAt - Date.now()) + EXPIRY_MARGIN_MS),
        ).pipe(Effect.as(false)),
      );

      const control: Stream.Stream<GuestEventProjection> = Stream.mergeAll(
        [
          changes.pipe(
            Stream.filter((changed) => changed === threadId),
            Stream.map(() => false),
          ),
          expiry,
          Stream.tick(deps.recheckInterval ?? DEFAULT_RECHECK_INTERVAL).pipe(
            Stream.map(() => true),
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(Stream.mapEffect(recheck));

      const body = Stream.merge(live, control).pipe(
        Stream.takeUntil((projection) => projection.kind === "end"),
        Stream.mapEffect((projection) =>
          projection.kind === "items"
            ? Effect.succeed(projection.items)
            : (projection.reason === "thread-unavailable"
                ? deps.guests.revokeThread(threadId).pipe(Effect.ignore)
                : Effect.void
              ).pipe(Effect.as([ended(projection.reason)])),
        ),
        Stream.flatMap((items) => Stream.fromIterable(items)),
      );

      return Stream.concat(Stream.make(snapshot), body);
    }),
  );
