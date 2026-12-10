/**
 * The node's one guest-sharing authority: every guest capability and every
 * owner decision goes through it (`docs/guest-sharing.md`). It wraps the
 * synchronous `GuestShareStore` and publishes, per thread, that its links,
 * guests or proposals changed, so owner views refresh and live guest streams
 * re-check their access at once (revocation closes them).
 *
 * The store holds links in memory only, so it starts empty: its module loads
 * through `import()` on the first call, and the expiry sweep skips a node that
 * has not shared anything yet. A node nobody shares from never evaluates it
 * (serverBundleBoundaries.test.ts).
 *
 * @module guestShare/GuestShareService
 */
import type { ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestShareThreadState } from "@ryco/contracts/guest-share";
import { Context, Duration, Effect, Layer, PubSub, Schedule, type Scope, Stream } from "effect";

import type {
  GuestPrincipal,
  GuestRefusal,
  GuestShareStoreOptions,
  makeGuestShareStore,
} from "./GuestShareStore.ts";

type Store = ReturnType<typeof makeGuestShareStore>;

const loadGuestShareStore = () => import("./GuestShareStore.ts");

export interface GuestShareServiceShape {
  readonly create: (
    threadId: ThreadId,
    ttlMs: number,
  ) => Effect.Effect<ReturnType<Store["create"]>>;
  readonly revoke: (shareId: string) => Effect.Effect<boolean>;
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<number>;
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
  readonly removeGuest: (shareId: string, guestId: string) => Effect.Effect<boolean>;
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

/** How often expired links are dropped and their threads' views refreshed. */
const SWEEP_INTERVAL = Duration.minutes(1);

export const makeGuestShareService = (options: GuestShareStoreOptions = {}) =>
  Effect.gen(function* () {
    let loaded: Store | null = null;
    let loading: Promise<Store> | null = null;
    /** The store, loading its module on the first call; a failed load is retried by the next. */
    const storeReady = Effect.suspend(() =>
      loaded !== null
        ? Effect.succeed(loaded)
        : Effect.promise(() => {
            loading ??= loadGuestShareStore().then(
              (module) => (loaded ??= module.makeGuestShareStore(options)),
              (error: unknown) => {
                loading = null;
                throw error;
              },
            );
            return loading;
          }),
    );
    /** Runs `use` against the store once it is loaded. */
    const withStore = <A>(use: (store: Store) => A) => storeReady.pipe(Effect.map(use));
    const changes = yield* PubSub.unbounded<ThreadId>();
    const publish = (threadId: ThreadId | null) =>
      threadId === null ? Effect.void : PubSub.publish(changes, threadId).pipe(Effect.asVoid);

    yield* Effect.sync(() => loaded?.sweep() ?? []).pipe(
      Effect.flatMap((threads) => Effect.forEach(threads, publish, { discard: true })),
      Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      Effect.forkScoped,
    );

    return GuestShareService.of({
      create: (threadId, ttlMs) =>
        withStore((store) => store.create(threadId, ttlMs)).pipe(
          Effect.tap((result) => (result.ok ? publish(threadId) : Effect.void)),
        ),
      revoke: (shareId) =>
        withStore((store) => store.revoke(shareId)).pipe(
          Effect.tap(publish),
          Effect.map((threadId) => threadId !== null),
        ),
      revokeThread: (threadId) =>
        withStore((store) => store.revokeThread(threadId)).pipe(
          Effect.tap((count) => (count > 0 ? publish(threadId) : Effect.void)),
        ),
      join: (token, name) =>
        withStore((store) => store.join(token, name)).pipe(
          Effect.tap((result) => (result.ok ? publish(result.principal.threadId) : Effect.void)),
        ),
      authenticate: (guestToken) => withStore((store) => store.authenticate(guestToken)),
      check: (principal) => withStore((store) => store.check(principal)),
      propose: (principal, text) =>
        withStore((store) => store.propose(principal, text)).pipe(
          Effect.tap((result) => (result.ok ? publish(principal.threadId) : Effect.void)),
        ),
      decide: (shareId, proposalId, decision) =>
        withStore((store) => store.decide(shareId, proposalId, decision)).pipe(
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
          withStore((store) => store.connect(principal)).pipe(
            Effect.andThen(publish(principal.threadId)),
          ),
          () =>
            withStore((store) => store.disconnect(principal)).pipe(
              Effect.andThen(publish(principal.threadId)),
            ),
        ),
      ownProposals: (principal) => withStore((store) => store.ownProposals(principal)),
      threadState: (threadId) => withStore((store) => store.threadState(threadId)),
      threadOfShare: (shareId) => withStore((store) => store.threadOfShare(shareId)),
      subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
    });
  });

export const GuestShareServiceLive = Layer.effect(GuestShareService, makeGuestShareService());
