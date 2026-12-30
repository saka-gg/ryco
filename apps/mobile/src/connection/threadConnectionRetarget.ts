import type {
  HostedEnvironmentSessionRecord,
  HostedHubState,
} from "@ryco/client-runtime/authorization";
import {
  canAdoptHostedEnvironmentSession,
  getHostedEnvironmentSessions,
  hostedHubStore,
  isJoinableHostedEnvironmentSession,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";
import type { ThreadConnectionDegradedReason } from "@ryco/mobile-core/features/thread/model/threadCachedViewModel";
import { deriveThreadConnectionRetarget } from "@ryco/mobile-core/features/thread/model/threadConnectionReason";

import {
  resolveLaunchAccountStatus,
  subscribeHubLaunchState,
} from "@ryco/mobile-core/hostedHub/retainedSessionAccess";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
  type CachedHubNodeRecord,
} from "@ryco/mobile-core/hostedHub/nodeRoster";
import { isMobileHostedModeAvailable } from "@ryco/mobile-core/hostedHub/runtime";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";
import { acquireMobileHostedNode } from "@ryco/mobile-core/hostedHub/acquireNode";

/**
 * Wave 3a: opening a thread re-targets the hosted connection to the node that
 * thread lives on. The decision ("should this environment become the hosted
 * selection, and if not, why not?") is the core's
 * `deriveThreadConnectionRetarget`; this module owns the debounced,
 * cancel-safe engine that acts on it. Nothing else triggers a retarget — not
 * scroll, not inbox rendering, not prefetch. An environment whose session is
 * already live or on its way skips the debounce.
 *
 * Two things this module deliberately does NOT do:
 *
 * - It adds no second activation or readiness path. The one mobile acquisition
 *   actuator delegates to Wave 3b's coordinator, which drives the existing
 *   fail-closed activation pipeline (ticket → relay channel → state sync →
 *   readiness gates). Readiness is observable only through the hosted store.
 * - It never treats the `selectNode` promise as a success signal.
 *   `selectNode` resolves as soon as `connectPrimaryEnvironment()` is invoked,
 *   long before any socket or handshake exists, and resolves identically on
 *   every one of its silent no-op guard returns. The intent stays pending until
 *   a store evaluation observes the selection actually landed.
 */

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export interface ThreadConnectionRetargetEngine {
  /** Declare intent to be connected to `environmentId`. Returns a release fn. */
  open(environmentId: EnvironmentId): () => void;
  readDegradedReason(environmentId: EnvironmentId): ThreadConnectionDegradedReason | null;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

interface RetargetStoreLike {
  readonly getState: () => HostedHubState;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ThreadConnectionRetargetTimers {
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

export interface ThreadConnectionRetargetEngineDeps {
  readonly store: RetargetStoreLike;
  readonly selectNode: (nodeId: string) => Promise<void>;
  readonly hasDirectEnvironment: (environmentId: EnvironmentId) => boolean;
  readonly hasHostedConnection?: (environmentId: EnvironmentId) => boolean;
  readonly hostedAvailable: () => boolean;
  readonly getRosterEntry: (environmentId: EnvironmentId) => CachedHubNodeRecord | null;
  /**
   * Roster change notifications. The roster hydrates from SQLite outside the
   * hosted store, so a cold-start intent parked on "wait" would otherwise only
   * re-evaluate when the store happens to move; hydration itself must count.
   */
  readonly subscribeRoster?: (listener: () => void) => () => void;
  /**
   * Whether the environment's session is live or on its way, so selecting it
   * adopts or joins that session instead of starting a connection. Such an
   * open skips the debounce; omitted means every open waits.
   */
  readonly hasWarmSession?: (environmentId: EnvironmentId) => boolean;
  /** Trailing debounce window. Long enough to swallow an A→B tap-through. */
  readonly debounceMs?: number;
  readonly timers?: ThreadConnectionRetargetTimers;
}

/**
 * Every cross-node thread open to an environment without a warm session waits
 * this long before `selectNode` starts, so it is kept as short as still
 * coalesces a programmatic or double-tap A→B into one relay ticket (and drops a
 * back-swipe-before-dispatch to none). A leading dispatch for an idle engine
 * was considered and rejected for those opens: it would spend a ticket on A in
 * exactly the A→B case this window exists to collapse. An open to a warm
 * session spends no ticket, so the window would only add latency there.
 */
export const THREAD_CONNECTION_RETARGET_DEBOUNCE_MS = 100;

const defaultTimers: ThreadConnectionRetargetTimers = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * The retarget engine.
 *
 * Exactly one *pending intent* exists at a time: the environment of the most
 * recently opened thread. A newer `open` replaces an older undispatched intent
 * outright, which is what makes "open A then immediately B" cost one relay
 * ticket instead of two — the transition queue in
 * `authorization/environment.ts` would serialize both, but each dispatched
 * `selectNode` still buys a real teardown and turn-up, so superseded targets
 * have to be dropped *before* dispatch.
 *
 * The intent is one-shot. Once the selection lands the engine consumes it and
 * goes idle; it never reconciles afterwards, so a later manual node selection
 * away from this environment is not fought.
 */
export function createThreadConnectionRetargetEngine(
  deps: ThreadConnectionRetargetEngineDeps,
): ThreadConnectionRetargetEngine {
  const timers = deps.timers ?? defaultTimers;
  const debounceMs = deps.debounceMs ?? THREAD_CONNECTION_RETARGET_DEBOUNCE_MS;

  const openCounts = new Map<EnvironmentId, number>();
  const reasons = new Map<EnvironmentId, ThreadConnectionDegradedReason>();
  const listeners = new Set<() => void>();

  /** The single desired environment, or null when the engine is idle. */
  let intent: EnvironmentId | null = null;
  /**
   * The node the current intent has already been dispatched for, or null when
   * it has not been dispatched yet. Also the anti-storm guard: re-evaluating an
   * intent whose dispatch has already gone out must not send it again, because
   * satisfaction is observed through the store and can lag the dispatch.
   */
  let dispatchedNodeId: string | null = null;
  let debounceTimer: unknown = null;
  /** Node id whose `selectNode` dispatch is in flight; enforces single-flight. */
  let inFlightNodeId: string | null = null;
  let storeUnsubscribe: (() => void) | null = null;
  let rosterUnsubscribe: (() => void) | null = null;
  let evaluateScheduled = false;
  let disposed = false;

  function notify(): void {
    // Snapshot so a listener that unsubscribes during dispatch cannot mutate
    // the set being iterated.
    for (const listener of Array.from(listeners)) listener();
  }

  function publishReason(
    environmentId: EnvironmentId,
    reason: ThreadConnectionDegradedReason,
  ): void {
    if (reasons.get(environmentId) === reason) return;
    reasons.set(environmentId, reason);
    notify();
  }

  function clearReason(environmentId: EnvironmentId): void {
    if (!reasons.delete(environmentId)) return;
    notify();
  }

  function cancelDebounce(): void {
    if (debounceTimer === null) return;
    timers.clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  function armDebounce(): void {
    cancelDebounce();
    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null;
      evaluate();
    }, debounceMs);
  }

  function ensureStoreSubscription(): void {
    if (disposed) return;
    storeUnsubscribe ??= deps.store.subscribe(scheduleEvaluate);
    rosterUnsubscribe ??= deps.subscribeRoster?.(scheduleEvaluate) ?? null;
  }

  function clearIntent(): void {
    intent = null;
    dispatchedNodeId = null;
    cancelDebounce();
    // One-shot: with no intent there is nothing to reconcile, and a standing
    // subscription here would be the "fights the manual selection" bug.
    storeUnsubscribe?.();
    storeUnsubscribe = null;
    rosterUnsubscribe?.();
    rosterUnsubscribe = null;
  }

  /**
   * Store notifications arrive in bursts (one `patchState` per lifecycle step)
   * and can be published mid-transition. Coalescing onto a microtask means
   * every evaluation reads settled state, mirroring web's `scheduleReconcile`.
   */
  function scheduleEvaluate(): void {
    if (evaluateScheduled || disposed) return;
    evaluateScheduled = true;
    queueMicrotask(() => {
      evaluateScheduled = false;
      evaluate();
    });
  }

  function evaluate(): void {
    if (disposed) return;
    const environmentId = intent;
    if (environmentId === null) return;
    // A store change during the debounce window must not pre-empt the trailing
    // fire; the window exists precisely to let a newer open supersede this one.
    if (debounceTimer !== null) return;

    const decision = deriveThreadConnectionRetarget({
      environmentId,
      hasDirectEnvironment: deps.hasDirectEnvironment(environmentId),
      ...(deps.hasHostedConnection
        ? { hasHostedConnection: deps.hasHostedConnection(environmentId) }
        : {}),
      hostedAvailable: deps.hostedAvailable(),
      state: deps.store.getState(),
      rosterEntry: deps.getRosterEntry(environmentId),
    });

    switch (decision.kind) {
      case "none":
        // Satisfied, or never ours. Either way the intent is done.
        clearReason(environmentId);
        clearIntent();
        return;
      case "wait":
        // Keep the intent pending; the store subscription re-evaluates.
        return;
      case "degraded":
        // Publish and keep re-evaluating: a recovered directory or a resumed
        // session clears the reason and dispatches. Terminal reasons simply
        // keep re-deriving to the same answer, which costs nothing.
        publishReason(environmentId, decision.reason);
        return;
      case "retarget": {
        clearReason(environmentId);
        // Already sent for this intent. `selectNode` patches the selection
        // synchronously, but the store notification that proves it is a
        // separate turn; without this guard the dispatch's own `finally` would
        // re-derive the same answer and dispatch again, forever.
        if (dispatchedNodeId === decision.nodeId) return;
        // Single-flight. A second concurrent dispatch would race the transition
        // queue's teardown ordering for no benefit; the in-flight `finally`
        // re-evaluates and picks up whatever the intent is by then.
        if (inFlightNodeId !== null) return;
        const nodeId = decision.nodeId;
        inFlightNodeId = nodeId;
        dispatchedNodeId = nodeId;
        void deps
          .selectNode(nodeId)
          .catch(() => undefined)
          .finally(() => {
            if (inFlightNodeId === nodeId) inFlightNodeId = null;
            // Not a success signal — just the moment another dispatch becomes
            // permissible. Satisfaction is observed through the store.
            evaluate();
          });
        return;
      }
    }
  }

  return {
    open(environmentId) {
      if (disposed) return () => undefined;
      openCounts.set(environmentId, (openCounts.get(environmentId) ?? 0) + 1);
      if (intent !== environmentId) {
        // Latest wins, entirely: the older undispatched target is dropped
        // before it can cost a relay ticket.
        intent = environmentId;
        dispatchedNodeId = null;
      }
      ensureStoreSubscription();
      if (deps.hasWarmSession?.(environmentId)) {
        // Selecting a warm session adopts or joins it and buys no ticket, so
        // coalescing a quick A→B saves nothing here: drop the older target's
        // pending wait and decide now. The microtask hop keeps a throwing
        // actuator out of the opener's render effect.
        cancelDebounce();
        scheduleEvaluate();
      } else {
        armDebounce();
      }

      let released = false;
      return () => {
        if (released || disposed) return;
        released = true;
        const remaining = (openCounts.get(environmentId) ?? 1) - 1;
        if (remaining > 0) {
          openCounts.set(environmentId, remaining);
          return;
        }
        // Refcounted because one environment can be mounted twice at once —
        // ThreadFilesRouteScreen mounts ThreadDetailScreen alongside itself on
        // iPad, and a `StackActions.replace` remounts before it unmounts.
        openCounts.delete(environmentId);
        clearReason(environmentId);
        if (intent === environmentId && dispatchedNodeId === null) clearIntent();
        // A dispatched retarget is never undone: automatic selection is as
        // sticky as a manual tap, and unwinding it would tear down a
        // connection the user may have navigated onwards into.
      };
    },

    readDegradedReason(environmentId) {
      return reasons.get(environmentId) ?? null;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      disposed = true;
      cancelDebounce();
      storeUnsubscribe?.();
      storeUnsubscribe = null;
      rosterUnsubscribe?.();
      rosterUnsubscribe = null;
      intent = null;
      dispatchedNodeId = null;
      inFlightNodeId = null;
      openCounts.clear();
      reasons.clear();
      listeners.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// App singleton
// ---------------------------------------------------------------------------

/**
 * Whether the environment's session record can be selected without a new
 * connection: it can be adopted as it is, or a connection requested for it is
 * still on its way and a second request joins it.
 */
export function isWarmHostedEnvironmentSession(
  record: HostedEnvironmentSessionRecord | undefined,
): boolean {
  return (
    record !== undefined &&
    (canAdoptHostedEnvironmentSession(record) || isJoinableHostedEnvironmentSession(record))
  );
}

let mobileEngine: ThreadConnectionRetargetEngine | null = null;

/**
 * The app's engine, built on first use.
 *
 * Every real dependency is resolved *per invocation* inside the closures, never
 * captured at module load: `createMobileConnectionRegistry()` must be called
 * lazily (the same rule hostedHub/nodeLifecycle.ts follows), and hosted
 * availability flips once the device key resolves during bootstrap.
 */
export function ensureMobileThreadConnectionRetargetEngine(): ThreadConnectionRetargetEngine {
  if (mobileEngine) return mobileEngine;
  mobileEngine = createThreadConnectionRetargetEngine({
    // A thread can be opened from the saved workspace before the launch check
    // has answered. Until then the store's starting `signed-out` is no answer
    // and must wait, not degrade (`resolveLaunchAccountStatus`).
    store: {
      getState: () => {
        const state = hostedHubStore.getState();
        const accountStatus = resolveLaunchAccountStatus(state.accountStatus);
        return accountStatus === state.accountStatus ? state : { ...state, accountStatus };
      },
      subscribe: (listener) => {
        const unsubscribeStore = hostedHubStore.subscribe(listener);
        const unsubscribeLaunch = subscribeHubLaunchState(listener);
        return () => {
          unsubscribeStore();
          unsubscribeLaunch();
        };
      },
    },
    // Wave 3b preserves 3a's decision model and replaces only its actuator:
    // the same retarget decision now acquires/touches a bounded connection.
    selectNode: acquireMobileHostedNode,
    hasDirectEnvironment: (environmentId) =>
      createMobileConnectionRegistry().catalog.get(environmentId) !== null,
    hasHostedConnection: (environmentId) =>
      createMobileConnectionRegistry().driver.supervisor.read(environmentId)?.kind === "primary",
    hostedAvailable: () => isMobileHostedModeAvailable(),
    getRosterEntry: (environmentId) =>
      getCachedHubNodeRoster().find((record) => record.environmentId === environmentId) ?? null,
    subscribeRoster: subscribeCachedHubNodeRoster,
    hasWarmSession: (environmentId) =>
      isWarmHostedEnvironmentSession(getHostedEnvironmentSessions().read(environmentId)),
  });
  return mobileEngine;
}

export function resetMobileThreadConnectionRetargetEngineForTests(): void {
  mobileEngine?.dispose();
  mobileEngine = null;
}
