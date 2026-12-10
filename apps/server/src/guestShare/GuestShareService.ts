/**
 * The node's one guest-sharing authority: every guest capability and every
 * owner decision goes through it (`docs/guest-sharing.md`). It wraps the
 * synchronous `GuestShareStore`, writes what changed to the database, and
 * publishes, per thread, that its links, guests or proposals changed, so owner
 * views refresh and live guest streams re-check their access at once
 * (revocation closes them).
 *
 * Nothing of it loads at boot: the store, its database rows and the
 * repository load through `import()` on the first call
 * (`guestShareRuntime.ts`); the cleanup of ended links first runs well after
 * boot; and a thread archived, trashed or deleted before anyone shared revokes
 * its links in the database alone. A node nobody shares from never evaluates
 * the store (serverBundleBoundaries.test.ts).
 *
 * @module guestShare/GuestShareService
 */
import type { ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestShareThreadState } from "@ryco/contracts/guest-share";
import {
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  PubSub,
  Schedule,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import type {
  GuestPrincipal,
  GuestRefusal,
  GuestShareStoreOptions,
  makeGuestShareStore,
} from "./GuestShareStore.ts";
import type { GuestShareRuntime } from "./guestShareRuntime.ts";

type Store = ReturnType<typeof makeGuestShareStore>;

/** A change took effect on this node but could not be written: it would not survive a restart. */
export class GuestShareNotSaved extends Data.TaggedError("GuestShareNotSaved")<{
  readonly cause: SqlError;
}> {}

export interface GuestShareServiceShape {
  readonly create: (
    threadId: ThreadId,
    ttlMs: number,
    createdBy: string,
  ) => Effect.Effect<ReturnType<Store["create"]>, GuestShareNotSaved>;
  readonly revoke: (shareId: string) => Effect.Effect<boolean, GuestShareNotSaved>;
  /** Ends every live link of a thread; how many. */
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<number, GuestShareNotSaved>;
  readonly join: (token: string, name: string) => Effect.Effect<ReturnType<Store["join"]>>;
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
}

export class GuestShareService extends Context.Service<GuestShareService, GuestShareServiceShape>()(
  "ryco/guestShare/GuestShareService",
) {}

export interface GuestShareServiceOptions extends GuestShareStoreOptions {
  /** The node's database; without one links live in memory only (tests). */
  readonly sql?: SqlClient.SqlClient;
}

/** How often expired links are announced to owners' views and old tombstones dropped. */
const SWEEP_INTERVAL = Duration.minutes(1);
/** The database cleanup of ended links: first well after boot, then hourly. */
const CLEANUP_FIRST_DELAY = Duration.minutes(10);
const CLEANUP_INTERVAL = Duration.hours(1);

const loadRuntime = () => import("./guestShareRuntime.ts");
const loadRepository = () => import("./GuestShareRepository.ts");

export const makeGuestShareService = (options: GuestShareServiceOptions = {}) =>
  Effect.gen(function* () {
    const { sql } = options;
    const now = options.now ?? Date.now;
    let runtime: GuestShareRuntime | null = null;
    const opening = yield* Semaphore.make(1);
    const open = Effect.gen(function* () {
      if (runtime !== null) return runtime;
      const module = yield* Effect.promise(loadRuntime);
      const opened = yield* module.openGuestShareRuntime(options, sql);
      runtime = opened;
      return opened;
    });
    /** The store, opened with the first call; a failed open is retried by the next. */
    const ready: Effect.Effect<GuestShareRuntime> = Effect.suspend(() =>
      runtime !== null ? Effect.succeed(runtime) : opening.withPermits(1)(open),
    ).pipe(Effect.orDie);
    /** Runs `use` against the store once; then its write. */
    const apply = <A>(use: (store: Store) => A) =>
      ready.pipe(Effect.map((opened) => [use(opened.store), opened.flush] as const));
    /** Runs `use` against the store, then writes what it changed. */
    const withStore = <A>(use: (store: Store) => A) =>
      apply(use).pipe(
        Effect.flatMap(([result, flush]) =>
          flush.pipe(
            Effect.mapError((cause) => new GuestShareNotSaved({ cause })),
            Effect.as(result),
          ),
        ),
      );
    /** As `withStore`, where a failed write only leaves the change for the next one. */
    const withStoreQuietly = <A>(use: (store: Store) => A) =>
      apply(use).pipe(
        Effect.flatMap(([result, flush]) =>
          flush.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("guest sharing could not save a change", { cause }),
            ),
            Effect.as(result),
          ),
        ),
      );
    const changes = yield* PubSub.unbounded<ThreadId>();
    const publish = (threadId: ThreadId | null) =>
      threadId === null ? Effect.void : PubSub.publish(changes, threadId).pipe(Effect.asVoid);

    yield* Effect.sync(() => runtime?.store.sweep() ?? []).pipe(
      Effect.flatMap((threads) => Effect.forEach(threads, publish, { discard: true })),
      Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      Effect.forkScoped,
    );

    if (sql !== undefined) {
      yield* Effect.promise(loadRepository).pipe(
        Effect.flatMap((module) =>
          module
            .makeGuestShareRepository(sql)
            .deleteEndedBefore(now() - module.GUEST_SHARE_ENDED_RETENTION_MS),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("guest link cleanup failed", { cause }).pipe(Effect.as(0)),
        ),
        Effect.repeat(Schedule.spaced(CLEANUP_INTERVAL)),
        Effect.delay(CLEANUP_FIRST_DELAY),
        Effect.forkScoped,
      );
    }

    return GuestShareService.of({
      create: (threadId, ttlMs, createdBy) =>
        Effect.gen(function* () {
          const opened = yield* ready;
          const result = opened.store.create(threadId, ttlMs, { createdBy });
          if (!result.ok) return result;
          yield* opened.flush.pipe(
            Effect.tapError(() => Effect.sync(() => opened.store.forget(result.share.shareId))),
            Effect.mapError((cause) => new GuestShareNotSaved({ cause })),
          );
          yield* publish(threadId);
          return result;
        }),
      revoke: (shareId) =>
        withStore((store) => store.revoke(shareId)).pipe(
          Effect.tap(publish),
          Effect.map((threadId) => threadId !== null),
        ),
      revokeThread: (threadId) =>
        Effect.gen(function* () {
          // Under the open lock, so a store opening meanwhile reads the revoked rows.
          const inDatabase = yield* opening.withPermits(1)(
            Effect.gen(function* () {
              if (runtime !== null || sql === undefined) return null;
              const module = yield* Effect.promise(loadRepository);
              return yield* module
                .makeGuestShareRepository(sql)
                .revokeThread(threadId, now())
                .pipe(Effect.mapError((cause) => new GuestShareNotSaved({ cause })));
            }),
          );
          if (inDatabase !== null) return inDatabase;
          const count = yield* withStore((store) => store.revokeThread(threadId));
          if (count > 0) yield* publish(threadId);
          return count;
        }),
      join: (token, name) =>
        withStoreQuietly((store) => store.join(token, name)).pipe(
          Effect.tap((result) => (result.ok ? publish(result.principal.threadId) : Effect.void)),
        ),
      authenticate: (guestToken) => withStoreQuietly((store) => store.authenticate(guestToken)),
      check: (principal) => ready.pipe(Effect.map((opened) => opened.store.check(principal))),
      propose: (principal, text) =>
        ready.pipe(
          Effect.map((opened) => opened.store.propose(principal, text)),
          Effect.tap((result) => (result.ok ? publish(principal.threadId) : Effect.void)),
        ),
      decide: (shareId, proposalId, decision) =>
        ready.pipe(
          Effect.map((opened) => opened.store.decide(shareId, proposalId, decision)),
          Effect.tap((result) => (result.ok ? publish(result.threadId) : Effect.void)),
        ),
      undoDecision: (threadId, undo) => Effect.sync(undo).pipe(Effect.andThen(publish(threadId))),
      removeGuest: (shareId, guestId) =>
        withStore((store) => store.removeGuest(shareId, guestId)).pipe(
          Effect.tap(publish),
          Effect.map((threadId) => threadId !== null),
        ),
      holdConnection: (principal) =>
        Effect.acquireRelease(
          withStoreQuietly((store) => store.connect(principal)).pipe(
            Effect.andThen(publish(principal.threadId)),
          ),
          () =>
            withStoreQuietly((store) => store.disconnect(principal)).pipe(
              Effect.andThen(publish(principal.threadId)),
            ),
        ),
      ownProposals: (principal) =>
        ready.pipe(Effect.map((opened) => opened.store.ownProposals(principal))),
      threadState: (threadId) =>
        ready.pipe(Effect.map((opened) => opened.store.threadState(threadId))),
      threadOfShare: (shareId) =>
        ready.pipe(Effect.map((opened) => opened.store.threadOfShare(shareId))),
      subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
    });
  });

/**
 * The service on the node's database, revoking a thread's links when the thread is archived,
 * trashed or deleted (open guest streams end with it).
 */
export const GuestShareServiceLive = Layer.effect(
  GuestShareService,
  Effect.gen(function* () {
    const service = yield* makeGuestShareService({ sql: yield* SqlClient.SqlClient });
    const engine = yield* OrchestrationEngineService;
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
    return service;
  }),
);
