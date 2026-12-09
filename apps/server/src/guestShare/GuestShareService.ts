/**
 * The node's one guest-sharing authority: every guest capability and every
 * owner decision goes through it (`docs/guest-sharing.md`). It wraps the
 * synchronous `GuestShareStore` and publishes, per thread, that its links,
 * guests or proposals changed, so owner views refresh and live guest streams
 * re-check their access at once (revocation closes them).
 *
 * @module guestShare/GuestShareService
 */
import type { ThreadId } from "@ryco/contracts";
import type { GuestOwnProposal, GuestShareThreadState } from "@ryco/contracts/guest-share";
import { Context, Duration, Effect, Layer, PubSub, Schedule, type Scope, Stream } from "effect";

import {
  type GuestPrincipal,
  type GuestRefusal,
  type GuestShareStoreOptions,
  makeGuestShareStore,
} from "./GuestShareStore.ts";

type Store = ReturnType<typeof makeGuestShareStore>;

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
    const store = makeGuestShareStore(options);
    const changes = yield* PubSub.unbounded<ThreadId>();
    const publish = (threadId: ThreadId | null) =>
      threadId === null ? Effect.void : PubSub.publish(changes, threadId).pipe(Effect.asVoid);

    yield* Effect.sync(() => store.sweep()).pipe(
      Effect.flatMap((threads) => Effect.forEach(threads, publish, { discard: true })),
      Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      Effect.forkScoped,
    );

    return GuestShareService.of({
      create: (threadId, ttlMs) =>
        Effect.sync(() => store.create(threadId, ttlMs)).pipe(
          Effect.tap((result) => (result.ok ? publish(threadId) : Effect.void)),
        ),
      revoke: (shareId) =>
        Effect.sync(() => store.revoke(shareId)).pipe(
          Effect.tap(publish),
          Effect.map((threadId) => threadId !== null),
        ),
      revokeThread: (threadId) =>
        Effect.sync(() => store.revokeThread(threadId)).pipe(
          Effect.tap((count) => (count > 0 ? publish(threadId) : Effect.void)),
        ),
      join: (token, name) =>
        Effect.sync(() => store.join(token, name)).pipe(
          Effect.tap((result) => (result.ok ? publish(result.principal.threadId) : Effect.void)),
        ),
      authenticate: (guestToken) => Effect.sync(() => store.authenticate(guestToken)),
      check: (principal) => Effect.sync(() => store.check(principal)),
      propose: (principal, text) =>
        Effect.sync(() => store.propose(principal, text)).pipe(
          Effect.tap((result) => (result.ok ? publish(principal.threadId) : Effect.void)),
        ),
      decide: (shareId, proposalId, decision) =>
        Effect.sync(() => store.decide(shareId, proposalId, decision)).pipe(
          Effect.tap((result) => (result.ok ? publish(result.threadId) : Effect.void)),
        ),
      undoDecision: (threadId, undo) => Effect.sync(undo).pipe(Effect.andThen(publish(threadId))),
      removeGuest: (shareId, guestId) =>
        Effect.sync(() => store.removeGuest(shareId, guestId)).pipe(
          Effect.tap(publish),
          Effect.map((threadId) => threadId !== null),
        ),
      holdConnection: (principal) =>
        Effect.acquireRelease(
          Effect.sync(() => store.connect(principal)).pipe(
            Effect.andThen(publish(principal.threadId)),
          ),
          () =>
            Effect.sync(() => store.disconnect(principal)).pipe(
              Effect.andThen(publish(principal.threadId)),
            ),
        ),
      ownProposals: (principal) => Effect.sync(() => store.ownProposals(principal)),
      threadState: (threadId) => Effect.sync(() => store.threadState(threadId)),
      threadOfShare: (shareId) => Effect.sync(() => store.threadOfShare(shareId)),
      subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
    });
  });

export const GuestShareServiceLive = Layer.effect(GuestShareService, makeGuestShareService());
