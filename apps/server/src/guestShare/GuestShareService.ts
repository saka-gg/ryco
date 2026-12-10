/**
 * The node's one guest-sharing authority: every guest capability and every
 * owner decision goes through it (`docs/guest-sharing.md`).
 *
 * This module is what boot holds: the tag, and a layer whose service loads
 * its implementation (`GuestShareServiceImpl.ts`) with the first call. The
 * layer also revokes a thread's links when the thread is archived, trashed or
 * deleted, and deletes ended links on a schedule whose first run is well after
 * boot. A node nobody shares from never evaluates the store
 * (serverBundleBoundaries.test.ts).
 *
 * @module guestShare/GuestShareService
 */
import type { ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestShareThreadState } from "@ryco/contracts/guest-share";
import { Context, Duration, Effect, Layer, Schedule, type Scope, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { onFirstUse } from "../onFirstUse.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import type { GuestShareNotSaved } from "./GuestShareServiceImpl.ts";
import type {
  GuestJoinOptions,
  GuestPrincipal,
  GuestRefusal,
  makeGuestShareStore,
} from "./GuestShareStore.ts";

type Store = ReturnType<typeof makeGuestShareStore>;

export interface GuestShareServiceShape {
  /** `relayAccess`: the link may also be used through a relay (off; no owner control yet). */
  readonly create: (
    threadId: ThreadId,
    ttlMs: number,
    createdBy: string,
    relayAccess?: boolean,
  ) => Effect.Effect<ReturnType<Store["create"]>, GuestShareNotSaved>;
  readonly revoke: (shareId: string) => Effect.Effect<boolean, GuestShareNotSaved>;
  /** Ends every live link of a thread; how many. */
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<number, GuestShareNotSaved>;
  readonly join: (
    token: string,
    name: string,
    options?: GuestJoinOptions,
  ) => Effect.Effect<ReturnType<Store["join"]>>;
  readonly authenticate: (guestToken: string) => Effect.Effect<ReturnType<Store["authenticate"]>>;
  /** Why an authenticated guest has lost access since; null while it holds. */
  readonly check: (principal: GuestPrincipal) => Effect.Effect<ReturnType<Store["check"]>>;
  readonly propose: (
    principal: GuestPrincipal,
    text: string,
  ) => Effect.Effect<{ readonly ok: true; readonly proposal: GuestOwnProposal } | GuestRefusal>;
  readonly decide: (
    shareId: string,
    proposalId: string,
    decision: "approve" | "reject",
  ) => Effect.Effect<ReturnType<Store["decide"]>>;
  /** Puts an approved proposal back to pending (queueing it failed). */
  readonly undoDecision: (threadId: ThreadId, undo: () => void) => Effect.Effect<void>;
  readonly removeGuest: (
    shareId: string,
    guestId: string,
  ) => Effect.Effect<boolean, GuestShareNotSaved>;
  /** Counts one open guest stream for the owner's view while `scope` lasts. */
  readonly holdConnection: (principal: GuestPrincipal) => Effect.Effect<void, never, Scope.Scope>;
  readonly ownProposals: (
    principal: GuestPrincipal,
  ) => Effect.Effect<ReadonlyArray<GuestOwnProposal>>;
  readonly threadState: (threadId: ThreadId) => Effect.Effect<GuestShareThreadState>;
  readonly threadOfShare: (shareId: string) => Effect.Effect<ThreadId | null>;
  /** Threads whose sharing changed, from subscription on, while `scope` lasts. */
  readonly subscribeChanges: Effect.Effect<Stream.Stream<ThreadId>, never, Scope.Scope>;
  /** Deletes links that ended more than a day ago, with their guests. */
  readonly cleanup: Effect.Effect<void>;
}

export class GuestShareService extends Context.Service<GuestShareService, GuestShareServiceShape>()(
  "ryco/guestShare/GuestShareService",
) {}

/** The database cleanup of ended links: first well after boot, then hourly. */
const CLEANUP_FIRST_DELAY = Duration.minutes(10);
const CLEANUP_INTERVAL = Duration.hours(1);

/** The service on the node's database, loaded on first use. */
export const GuestShareServiceLive = Layer.effect(
  GuestShareService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const engine = yield* OrchestrationEngineService;
    const scope = yield* Effect.context<Scope.Scope>();
    const loaded = yield* onFirstUse(
      Effect.promise(() => import("./GuestShareServiceImpl.ts")).pipe(
        Effect.flatMap((module) => module.makeGuestShareService({ sql })),
        Effect.provideContext(scope),
      ),
    );
    const use = <A, E, R>(run: (service: GuestShareServiceShape) => Effect.Effect<A, E, R>) =>
      Effect.flatMap(loaded, run);
    const service = GuestShareService.of({
      create: (threadId, ttlMs, createdBy, relayAccess) =>
        use((s) => s.create(threadId, ttlMs, createdBy, relayAccess)),
      revoke: (shareId) => use((s) => s.revoke(shareId)),
      revokeThread: (threadId) => use((s) => s.revokeThread(threadId)),
      join: (token, name, options) => use((s) => s.join(token, name, options)),
      authenticate: (guestToken) => use((s) => s.authenticate(guestToken)),
      check: (principal) => use((s) => s.check(principal)),
      propose: (principal, text) => use((s) => s.propose(principal, text)),
      decide: (shareId, proposalId, decision) =>
        use((s) => s.decide(shareId, proposalId, decision)),
      undoDecision: (threadId, undo) => use((s) => s.undoDecision(threadId, undo)),
      removeGuest: (shareId, guestId) => use((s) => s.removeGuest(shareId, guestId)),
      holdConnection: (principal) => use((s) => s.holdConnection(principal)),
      ownProposals: (principal) => use((s) => s.ownProposals(principal)),
      threadState: (threadId) => use((s) => s.threadState(threadId)),
      threadOfShare: (shareId) => use((s) => s.threadOfShare(shareId)),
      subscribeChanges: use((s) => s.subscribeChanges),
      cleanup: use((s) => s.cleanup),
    });
    // A removed thread's links end with it (open guest streams close).
    yield* Stream.runForEach(engine.streamDomainEvents, (event) =>
      event.type === "thread.archived" ||
      event.type === "thread.trashed" ||
      event.type === "thread.deleted"
        ? service.revokeThread(event.payload.threadId).pipe(
            Effect.catchTag("GuestShareNotSaved", (error) =>
              Effect.logWarning("revoking a removed thread's guest links failed", {
                cause: error.cause,
              }),
            ),
          )
        : Effect.void,
    ).pipe(Effect.forkScoped);
    yield* service.cleanup.pipe(
      Effect.repeat(Schedule.spaced(CLEANUP_INTERVAL)),
      Effect.delay(CLEANUP_FIRST_DELAY),
      Effect.forkScoped,
    );
    return service;
  }),
);
