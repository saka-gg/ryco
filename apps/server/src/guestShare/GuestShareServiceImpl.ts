/**
 * The guest-sharing service itself (`GuestShareService.ts` is its tag and the deferred layer that
 * loads this module on first use). It wraps the synchronous `GuestShareStore`, writes what changed
 * to the database, and publishes, per thread, that its links, guests or proposals changed, so
 * owner views refresh and live guest streams re-check their access at once (revocation closes
 * them).
 *
 * The store and its database rows load with the first call that needs them
 * (`guestShareRuntime.ts`); a thread removed before that revokes its links in the database alone.
 *
 * @module guestShare/GuestShareServiceImpl
 */
import type { ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestShareThreadState } from "@ryco/contracts/guest-share";
import { Data, Duration, Effect, PubSub, Schedule, Semaphore, Stream } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { GuestShareService } from "./GuestShareService.ts";
import type { GuestShareStoreOptions, makeGuestShareStore } from "./GuestShareStore.ts";
import {
  GUEST_SHARE_ENDED_RETENTION_MS,
  makeGuestShareRepository,
} from "./GuestShareRepository.ts";
import { type GuestShareRuntime, openGuestShareRuntime } from "./guestShareRuntime.ts";

type Store = ReturnType<typeof makeGuestShareStore>;

/** A change took effect on this node but could not be written: it would not survive a restart. */
export class GuestShareNotSaved extends Data.TaggedError("GuestShareNotSaved")<{
  readonly cause: SqlError;
}> {}

export interface GuestShareServiceOptions extends GuestShareStoreOptions {
  /** The node's database; without one links live in memory only (tests). */
  readonly sql?: SqlClient.SqlClient;
}

/** How often expired links are announced to owners' views and old tombstones dropped. */
const SWEEP_INTERVAL = Duration.minutes(1);

export const makeGuestShareService = (options: GuestShareServiceOptions = {}) =>
  Effect.gen(function* () {
    const { sql } = options;
    const now = options.now ?? Date.now;
    let runtime: GuestShareRuntime | null = null;
    const opening = yield* Semaphore.make(1);
    const open = Effect.gen(function* () {
      if (runtime !== null) return runtime;
      const opened = yield* openGuestShareRuntime(options, sql);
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

    return GuestShareService.of({
      cleanup:
        sql === undefined
          ? Effect.void
          : Effect.suspend(() =>
              makeGuestShareRepository(sql).deleteEndedBefore(
                now() - GUEST_SHARE_ENDED_RETENTION_MS,
              ),
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("guest link cleanup failed", { cause }),
              ),
              Effect.asVoid,
            ),
      create: (threadId, ttlMs, createdBy, relayAccess = false) =>
        Effect.gen(function* () {
          const opened = yield* ready;
          const result = opened.store.create(threadId, ttlMs, { createdBy, relayAccess });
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
              return yield* makeGuestShareRepository(sql)
                .revokeThread(threadId, now())
                .pipe(Effect.mapError((cause) => new GuestShareNotSaved({ cause })));
            }),
          );
          if (inDatabase !== null) return inDatabase;
          const count = yield* withStore((store) => store.revokeThread(threadId));
          if (count > 0) yield* publish(threadId);
          return count;
        }),
      join: (token, name, joinOptions) =>
        withStoreQuietly((store) => store.join(token, name, joinOptions)).pipe(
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
