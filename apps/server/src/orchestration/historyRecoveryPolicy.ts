/**
 * historyRecoveryPolicy - When provider history recovery reads a thread.
 *
 * Recovery runs when a client opens a thread, when the watched thread's
 * session settles (a turn ended, the session stopped or failed), and when the
 * liveness sweep finds a running turn silent on its live runtime (a lost
 * completion), never on a timer. Reads are spaced per thread, and a failing
 * thread backs off. A settle that lands inside the spacing is deferred, not
 * dropped: one trailing read runs once the spacing has passed.
 *
 * @module historyRecoveryPolicy
 */
import type { OrchestrationEvent, ThreadId } from "@ryco/contracts";
import { Effect, Scope, Stream } from "effect";

import type { HistoryRecoveryTrigger } from "./Services/ProviderRuntimeIngestion.ts";

/** After an attempt, reopening the thread reads again only after this long. */
export const HISTORY_RECOVERY_SUBSCRIBE_SPACING_MS = 5 * 60_000;
/** After an attempt, a settled session reads again only after this long. */
export const HISTORY_RECOVERY_SETTLED_SPACING_MS = 30_000;
/** The first retry after a failure; each further failure doubles it, up to the max. */
export const HISTORY_RECOVERY_FAILURE_BACKOFF_MS = 30_000;
export const HISTORY_RECOVERY_FAILURE_BACKOFF_MAX_MS = 15 * 60_000;

export interface HistoryRecoveryState {
  readonly attemptedAt: number;
  /** When the attempt began (defaults to `attemptedAt`): what its read can have seen. */
  readonly startedAt?: number;
  /** Consecutive failed attempts; 0 after a success. */
  readonly failures: number;
}

/** The gap a trigger must leave after the thread's last attempt. A liveness check is spaced like a settle. */
export function historyRecoverySpacingMs(
  state: HistoryRecoveryState,
  trigger: HistoryRecoveryTrigger,
): number {
  if (state.failures > 0) {
    return Math.min(
      HISTORY_RECOVERY_FAILURE_BACKOFF_MS * 2 ** (state.failures - 1),
      HISTORY_RECOVERY_FAILURE_BACKOFF_MAX_MS,
    );
  }
  return trigger === "subscribe"
    ? HISTORY_RECOVERY_SUBSCRIBE_SPACING_MS
    : HISTORY_RECOVERY_SETTLED_SPACING_MS;
}

export type HistoryRecoveryDecision =
  | { readonly kind: "read" }
  /** One trailing read after `afterMs`: this trigger's turn end may not be in the last read. */
  | { readonly kind: "trail"; readonly afterMs: number }
  | { readonly kind: "skip" };

const READ: HistoryRecoveryDecision = { kind: "read" };
const SKIP: HistoryRecoveryDecision = { kind: "skip" };

/**
 * Whether a trigger reads now. A settle that a successful recent read (or one
 * in flight, which may have started before the turn ended) spaces out is
 * deferred to one trailing read; everything else that is spaced out, or backed
 * off after a failure, is skipped.
 *
 * The trailing read itself (`trailingSinceMs`: when its settle was deferred)
 * is skipped when a read in flight or a successful read begun since then has
 * covered the settle, and while a failure backs the thread off.
 */
export function decideHistoryRecovery(input: {
  readonly state: HistoryRecoveryState | undefined;
  readonly trigger: HistoryRecoveryTrigger;
  readonly inFlight: boolean;
  readonly nowMs: number;
  readonly trailingSinceMs?: number;
}): HistoryRecoveryDecision {
  const { state, trigger } = input;
  if (input.trailingSinceMs !== undefined) {
    if (input.inFlight) return SKIP;
    if (state === undefined) return READ;
    if (state.failures > 0) {
      return input.nowMs - state.attemptedAt >= historyRecoverySpacingMs(state, trigger)
        ? READ
        : SKIP;
    }
    return (state.startedAt ?? state.attemptedAt) > input.trailingSinceMs ? SKIP : READ;
  }
  const trails = trigger === "session-settled";
  if (input.inFlight) {
    return trails ? { kind: "trail", afterMs: HISTORY_RECOVERY_SETTLED_SPACING_MS } : SKIP;
  }
  if (state === undefined) return READ;
  const remainingMs = historyRecoverySpacingMs(state, trigger) - (input.nowMs - state.attemptedAt);
  if (remainingMs <= 0) return READ;
  return trails && state.failures === 0 ? { kind: "trail", afterMs: remainingMs } : SKIP;
}

/** The part of an event history recovery reads: full and slim events both carry it. */
type ThreadEventBody = OrchestrationEvent extends infer E
  ? E extends OrchestrationEvent
    ? Pick<E, "type" | "payload">
    : never
  : never;

/** A thread event saying its session stopped working: a turn ended, or it stopped or failed. */
export function settlesThreadSession(event: ThreadEventBody | undefined): boolean {
  if (event?.type !== "thread.session-set") return false;
  const session = event.payload.session;
  return (
    session.activeTurnId === null &&
    (session.status === "ready" || session.status === "stopped" || session.status === "error")
  );
}

/** A thread subscription item: a snapshot, a resume marker or one event (full or slim). */
export interface ThreadStreamItemLike {
  readonly kind: string;
  readonly event?: ThreadEventBody;
}

/** Turns one thread subscription's history recovery on (`"active"`) or off (`"passive"`). */
export interface ThreadHistoryRecoveryControl {
  readonly setMode: (mode: "active" | "passive") => Effect.Effect<void>;
}

/** How many threads' latest mode changes a connection remembers for in-flight subscriptions. */
const MAX_REMEMBERED_HISTORY_RECOVERY_MODES = 64;

/**
 * One connection's thread subscriptions, by thread, so a mode change reaches
 * every subscription of that thread on the connection.
 *
 * A subscription's own request carries the mode the client wanted when it
 * sent it. A change the client sent after that request can still reach the
 * server before the subscription has registered (requests run concurrently),
 * so each thread's latest change is remembered in arrival order: a
 * subscription adopts it only when it arrived after the subscription's own
 * request. A change older than the request (one meant for a subscription that
 * has since ended, say) never overrides the mode the request carries.
 */
export const makeThreadHistoryRecoveryRegistry = () => {
  const controls = new Map<ThreadId, Set<ThreadHistoryRecoveryControl>>();
  const latestChanges = new Map<
    ThreadId,
    { readonly mode: "active" | "passive"; readonly order: number }
  >();
  // Orders subscription requests and mode changes by arrival.
  let arrivals = 0;
  return {
    /**
     * Call when the subscription request arrives (the handler builds its
     * stream then); the returned registration runs once the stream starts.
     */
    register: (threadId: ThreadId) => {
      const requestOrder = ++arrivals;
      return (control: ThreadHistoryRecoveryControl): Effect.Effect<void, never, Scope.Scope> =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const threadControls = controls.get(threadId) ?? new Set();
            threadControls.add(control);
            controls.set(threadId, threadControls);
            const change = latestChanges.get(threadId);
            return change !== undefined && change.order > requestOrder ? change.mode : null;
          }),
          () =>
            Effect.sync(() => {
              const threadControls = controls.get(threadId);
              threadControls?.delete(control);
              if (threadControls?.size === 0) controls.delete(threadId);
            }),
        ).pipe(Effect.flatMap((mode) => (mode === null ? Effect.void : control.setMode(mode))));
    },
    setMode: (threadId: ThreadId, mode: "active" | "passive"): Effect.Effect<void> =>
      Effect.suspend(() => {
        // Bounded: a client cannot grow this by naming threads it never opens.
        latestChanges.delete(threadId);
        latestChanges.set(threadId, { mode, order: ++arrivals });
        if (latestChanges.size > MAX_REMEMBERED_HISTORY_RECOVERY_MODES) {
          const oldest = latestChanges.keys().next();
          if (!oldest.done) latestChanges.delete(oldest.value);
        }
        const threadControls = controls.get(threadId);
        if (threadControls === undefined) return Effect.void;
        return Effect.forEach([...threadControls], (control) => control.setMode(mode), {
          discard: true,
        });
      }),
  };
};

/**
 * Wraps a thread subscription with history recovery: one read when it opens,
 * then one whenever the watched session settles. The reads run in the
 * subscription's scope, so they end with it. The stream's arrays pass through
 * whole: a per-item tap would re-emit them one item at a time, which costs a
 * frame (and a transport ack) per event.
 *
 * A passive subscription (a sidebar prewarm, a retained idle thread) reads
 * nothing until `register`'s control turns it active, which then reads as an
 * opening subscription would; turned passive again, it stops reading.
 *
 * An active subscription has a view attached, so while it is active it also
 * holds a lease from `viewers` (released when it turns passive or ends).
 */
export const withThreadHistoryRecovery = <A extends ThreadStreamItemLike, E, R>(
  threadId: ThreadId,
  stream: Stream.Stream<A, E, R>,
  reconcile: (threadId: ThreadId, trigger: HistoryRecoveryTrigger) => Effect.Effect<void>,
  options: {
    readonly mode?: "active" | "passive";
    /** Receives the subscription's control; runs in its scope, so it can release with it. */
    readonly register?: (
      control: ThreadHistoryRecoveryControl,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Counts this subscription as a viewer of the thread while it is active. */
    readonly viewers?: {
      readonly retain: (threadId: ThreadId) => Effect.Effect<Effect.Effect<void>>;
      /** Called right before the release when the client turned the subscription passive. */
      readonly noteLeft?: (threadId: ThreadId) => Effect.Effect<void>;
    };
  } = {},
): Stream.Stream<A, E, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      let active = options.mode !== "passive";
      let releaseViewer: Effect.Effect<void> | undefined;
      const viewing = (on: boolean): Effect.Effect<void> => {
        if (options.viewers === undefined) return Effect.void;
        if (!on) {
          const release = releaseViewer ?? Effect.void;
          releaseViewer = undefined;
          return release;
        }
        if (releaseViewer !== undefined) return Effect.void;
        return options.viewers.retain(threadId).pipe(
          Effect.map((release) => {
            releaseViewer = release;
          }),
        );
      };
      yield* Scope.addFinalizer(
        scope,
        Effect.suspend(() => viewing(false)),
      );
      const readOnOpen = Effect.forkIn(reconcile(threadId, "subscribe"), scope).pipe(Effect.asVoid);
      if (active) yield* Effect.andThen(viewing(true), readOnOpen);
      if (options.register !== undefined) {
        yield* options.register({
          setMode: (mode) =>
            Effect.suspend(() => {
              const turnedActive = mode === "active" && !active;
              const left = active && mode === "passive" ? options.viewers?.noteLeft : undefined;
              active = mode === "active";
              return Effect.andThen(
                left === undefined
                  ? viewing(active)
                  : Effect.andThen(left(threadId), viewing(active)),
                turnedActive ? readOnOpen : Effect.void,
              );
            }),
        });
      }
      return stream.pipe(
        Stream.mapArrayEffect((items) =>
          active &&
          items.some(
            (item) =>
              (item.kind === "event" || item.kind === "slim-event") &&
              item.event !== undefined &&
              settlesThreadSession(item.event),
          )
            ? Effect.forkIn(reconcile(threadId, "session-settled"), scope).pipe(Effect.as(items))
            : Effect.succeed(items),
        ),
      );
    }),
  );
