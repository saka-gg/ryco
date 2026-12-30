import {
  createHostedEnvironmentSessions,
  type HostedHubNode,
  type HostedHubState,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("expo-network", () => ({
  addNetworkStateListener: () => ({ remove: () => {} }),
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("expo-linking", () => ({ getInitialURL: async () => null }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@ryco/mobile-device-key", () => ({
  default: {
    ensureKey: async () => ({ publicKey: "", backing: "unavailable" }),
    sign: async () => "",
    deleteKey: async () => {},
  },
}));

import type { CachedHubNodeRecord } from "@ryco/mobile-core/hostedHub/nodeRoster";
import {
  createThreadConnectionRetargetEngine,
  isWarmHostedEnvironmentSession,
  resetMobileThreadConnectionRetargetEngineForTests,
  THREAD_CONNECTION_RETARGET_DEBOUNCE_MS,
  type ThreadConnectionRetargetEngine,
  type ThreadConnectionRetargetEngineDeps,
} from "./threadConnectionRetarget";

const ENV_A = "env-a" as EnvironmentId;
const ENV_B = "env-b" as EnvironmentId;
const DEBOUNCE_MS = 50;

function node(
  nodeId: string,
  environmentId: EnvironmentId,
  overrides: { revokedAt?: number | null; online?: boolean } = {},
): HostedHubNode {
  return {
    id: nodeId,
    environmentId,
    label: nodeId,
    effectiveRole: "operator",
    revokedAt: overrides.revokedAt ?? null,
    lastAuthenticatedAt: null,
    presence: { online: overrides.online ?? true, lastHeartbeatAt: null },
  } as unknown as HostedHubNode;
}

function hubState(overrides: Partial<HostedHubState> = {}): HostedHubState {
  return {
    accountStatus: "authenticated",
    directoryStatus: "ready",
    browserStatus: "current",
    selectedNode: null,
    selectionStatus: "none",
    nodes: [],
    ...overrides,
  } as HostedHubState;
}

function rosterRecord(nodeId: string, environmentId: EnvironmentId): CachedHubNodeRecord {
  return {
    nodeId,
    environmentId,
    label: nodeId,
    effectiveRole: "operator",
    revokedAt: null,
    presenceOnline: true,
    lastHeartbeatAt: null,
    lastAuthenticatedAt: null,
    observedAt: 1,
  };
}

function createFakeStore(initial: HostedHubState) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    patch: (next: Partial<HostedHubState>) => {
      state = { ...state, ...next };
      listeners.forEach((listener) => listener());
    },
  };
}

/**
 * A `selectNode` fake that resolves only when the test says so, and that
 * records how many dispatches were live at once. Every assertion about
 * concurrency in this file reads `maxConcurrent`.
 */
function createDeferredSelectNode() {
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const selectNode = vi.fn(async (nodeId: string) => {
    calls.push(nodeId);
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise<void>((resolve) => pending.push(resolve));
    concurrent -= 1;
  });
  return {
    selectNode,
    calls,
    resolveNext: () => pending.shift()?.(),
    get maxConcurrent() {
      return maxConcurrent;
    },
  };
}

let engines: ThreadConnectionRetargetEngine[] = [];

function createEngine(
  overrides: Partial<ThreadConnectionRetargetEngineDeps> & {
    readonly store: ThreadConnectionRetargetEngineDeps["store"];
  },
): ThreadConnectionRetargetEngine {
  const engine = createThreadConnectionRetargetEngine({
    selectNode: async () => undefined,
    hasDirectEnvironment: () => false,
    hostedAvailable: () => true,
    getRosterEntry: () => null,
    debounceMs: DEBOUNCE_MS,
    ...overrides,
  });
  engines.push(engine);
  return engine;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const engine of engines) engine.dispose();
  engines = [];
  resetMobileThreadConnectionRetargetEngineForTests();
  vi.useRealTimers();
});

describe("thread connection retarget engine", () => {
  /**
   * The wave 3a acceptance case: tapping thread A and immediately thread B must
   * cost one relay ticket, not two. Every dispatched `selectNode` buys a real
   * teardown and turn-up even though the transition queue serializes them, so a
   * superseded target has to be dropped before dispatch.
   */
  it("dispatches only the newest target when two threads are opened inside the debounce window", async () => {
    const store = createFakeStore(
      hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
    );
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({ store, selectNode });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 20);
    engine.open(ENV_B);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-b");
  });

  /**
   * The post-debounce half of the same race. Once A is dispatched it cannot be
   * recalled, so B must queue behind it — and the two must never be in flight
   * together, because a second dispatch would race the transition queue's
   * teardown ordering for the connection A is still tearing up.
   */
  it("never runs two selectNode dispatches at once and follows a dispatched target with the newer one", async () => {
    const store = createFakeStore(
      hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
    );
    const deferred = createDeferredSelectNode();
    const engine = createEngine({ store, selectNode: deferred.selectNode });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(deferred.calls).toEqual(["node-a"]);

    engine.open(ENV_B);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    // A is still in flight: B waits rather than dispatching alongside it.
    expect(deferred.calls).toEqual(["node-a"]);

    deferred.resolveNext();
    await vi.advanceTimersByTimeAsync(0);

    expect(deferred.calls).toEqual(["node-a", "node-b"]);
    expect(deferred.maxConcurrent).toBe(1);
  });

  /**
   * Prevents a connection being opened for a thread the user has already
   * navigated away from — a back-swipe inside the debounce window must cost
   * nothing at all.
   */
  it("starts a single cross-node open within the default window", async () => {
    // The window is pure latency on every cross-node thread open, so it stays
    // just long enough to collapse a double tap.
    expect(THREAD_CONNECTION_RETARGET_DEBOUNCE_MS).toBeLessThanOrEqual(100);
    const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({ store, selectNode, debounceMs: undefined });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(THREAD_CONNECTION_RETARGET_DEBOUNCE_MS - 1);
    expect(selectNode).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
  });

  it("cancels an intent released before the debounce fires", async () => {
    const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({ store, selectNode });

    const release = engine.open(ENV_A);
    release();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);

    expect(selectNode).not.toHaveBeenCalled();
  });

  /**
   * Prevents the cold-start hole: a thread opened from a notification before
   * the directory has loaded would otherwise be decided against an empty node
   * list and abandoned.
   */
  it("holds a pending intent until the directory becomes authoritative, then dispatches once", async () => {
    const store = createFakeStore(hubState({ directoryStatus: "loading", nodes: [] }));
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({
      store,
      selectNode,
      getRosterEntry: () => rosterRecord("node-a", ENV_A),
    });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(selectNode).not.toHaveBeenCalled();

    store.patch({ directoryStatus: "ready", nodes: [node("node-a", ENV_A)] });
    await vi.advanceTimersByTimeAsync(0);

    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
  });

  /**
   * Prevents the other cold-start hole: the roster hydrates from SQLite
   * *outside* the hosted store, so an intent evaluated before hydration sees
   * neither roster nor directory. The decision waits — and hydration itself
   * must re-evaluate, because no store notification accompanies it.
   */
  it("re-evaluates a pending intent when the roster hydrates, without a store change", async () => {
    const store = createFakeStore(hubState({ directoryStatus: "idle", nodes: [] }));
    const selectNode = vi.fn(async () => undefined);
    let rosterListener: () => void = () => undefined;
    let hydrated = false;
    const engine = createEngine({
      store,
      selectNode,
      getRosterEntry: () => (hydrated ? rosterRecord("node-a", ENV_A) : null),
      subscribeRoster: (listener) => {
        rosterListener = listener;
        return () => {
          rosterListener = () => undefined;
        };
      },
    });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    // Unknown environment + unanswered directory: parked, not abandoned.
    expect(selectNode).not.toHaveBeenCalled();
    expect(engine.readDegradedReason(ENV_A)).toBeNull();

    // Hydration proves hub-ness with no store notification of its own; the
    // roster subscription is what keeps the intent alive through it.
    hydrated = true;
    rosterListener();
    await vi.advanceTimersByTimeAsync(0);
    store.patch({ directoryStatus: "ready", nodes: [node("node-a", ENV_A)] });
    await vi.advanceTimersByTimeAsync(0);

    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
  });

  /**
   * Prevents a terminal-looking screen from being terminal: a revoked node
   * states its reason and never dispatches, while a stale directory states a
   * different one and still recovers into a real connection when the next
   * refresh succeeds.
   */
  it("publishes a degraded reason, notifies subscribers, and recovers when the directory does", async () => {
    const revokedStore = createFakeStore(
      hubState({ nodes: [node("node-a", ENV_A, { revokedAt: 42 })] }),
    );
    const revokedSelect = vi.fn(async () => undefined);
    const revokedEngine = createEngine({ store: revokedStore, selectNode: revokedSelect });
    revokedEngine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(revokedEngine.readDegradedReason(ENV_A)).toBe("revoked");
    expect(revokedSelect).not.toHaveBeenCalled();

    const store = createFakeStore(hubState({ directoryStatus: "stale", nodes: [] }));
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({
      store,
      selectNode,
      getRosterEntry: () => rosterRecord("node-a", ENV_A),
    });
    const notifications = vi.fn();
    engine.subscribe(notifications);

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(engine.readDegradedReason(ENV_A)).toBe("directory-unavailable");
    expect(notifications).toHaveBeenCalledOnce();
    expect(selectNode).not.toHaveBeenCalled();

    store.patch({ directoryStatus: "ready", nodes: [node("node-a", ENV_A)] });
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.readDegradedReason(ENV_A)).toBeNull();
    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
    expect(notifications).toHaveBeenCalledTimes(2);
  });

  /**
   * Keeps the manual selection affordance working, which wave 3a must not
   * break: the intent is one-shot, so once it has landed the engine must not
   * drag the user back when they pick another node from the Hub section.
   */
  it("stops reconciling once the selection lands and never fights a later manual selection", async () => {
    const store = createFakeStore(
      hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
    );
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({ store, selectNode });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");

    store.patch({ selectedNode: node("node-a", ENV_A) });
    await vi.advanceTimersByTimeAsync(0);

    // The user picks a different node by hand.
    store.patch({ selectedNode: node("node-b", ENV_B) });
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);

    expect(selectNode).toHaveBeenCalledOnce();
  });

  /**
   * Prevents the iPad double-mount from cancelling itself: ThreadFilesRoute
   * Screen mounts ThreadDetailScreen alongside its own copy, so one unmount
   * must not retract an intent the other still holds.
   */
  it("keeps the intent while any opener is still holding it and cancels only on the last release", async () => {
    const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
    const survivingSelect = vi.fn(async () => undefined);
    const surviving = createEngine({ store, selectNode: survivingSelect });
    surviving.open(ENV_A);
    const releaseSecond = surviving.open(ENV_A);
    releaseSecond();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(survivingSelect).toHaveBeenCalledExactlyOnceWith("node-a");

    const cancelledSelect = vi.fn(async () => undefined);
    const cancelled = createEngine({ store, selectNode: cancelledSelect });
    const releaseA = cancelled.open(ENV_A);
    const releaseB = cancelled.open(ENV_A);
    releaseA();
    releaseB();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);
    expect(cancelledSelect).not.toHaveBeenCalled();
  });

  /**
   * The dual-plane guard again, at the engine level: a node paired directly and
   * also enrolled in the Hub shares one environment id, and dispatching here
   * would build a hosted connection that `supervisor.register` then rejects,
   * leaving a live socket with no owner.
   */
  it("never dispatches for an environment the direct plane already owns", async () => {
    const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
    const selectNode = vi.fn(async () => undefined);
    const engine = createEngine({
      store,
      selectNode,
      hasDirectEnvironment: () => true,
      getRosterEntry: () => rosterRecord("node-a", ENV_A),
    });

    engine.open(ENV_A);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);

    expect(selectNode).not.toHaveBeenCalled();
    expect(engine.readDegradedReason(ENV_A)).toBeNull();
  });

  describe("with a warm session", () => {
    const warmOnly = (...warm: ReadonlyArray<EnvironmentId>) => ({
      hasWarmSession: (environmentId: EnvironmentId) => warm.includes(environmentId),
    });

    /**
     * Selecting a session that can be adopted or joined buys no relay ticket,
     * so the window that collapses an A→B tap-through only adds latency.
     */
    it("dispatches an open at once instead of waiting out the debounce", async () => {
      const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({ store, selectNode, ...warmOnly(ENV_A) });

      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);

      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);
      expect(selectNode).toHaveBeenCalledOnce();
    });

    it("dispatches at once under the default window too", async () => {
      const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({
        store,
        selectNode,
        debounceMs: undefined,
        ...warmOnly(ENV_A),
      });

      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);

      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
    });

    it("keeps the trailing debounce for a target without a warm session", async () => {
      const store = createFakeStore(
        hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
      );
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({ store, selectNode, ...warmOnly(ENV_A) });

      engine.open(ENV_B);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
      expect(selectNode).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-b");
    });

    it("lets a warm open supersede a pending debounced one without dispatching the older target", async () => {
      const store = createFakeStore(
        hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
      );
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({ store, selectNode, ...warmOnly(ENV_A) });

      engine.open(ENV_B);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 20);
      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);
      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");

      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);
      expect(selectNode).toHaveBeenCalledOnce();
    });

    it("lets a debounced open supersede a warm one that has not dispatched yet", async () => {
      const store = createFakeStore(
        hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
      );
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({ store, selectNode, ...warmOnly(ENV_A) });

      engine.open(ENV_A);
      engine.open(ENV_B);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
      expect(selectNode).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-b");
    });

    it("drops a warm open released before it dispatched", async () => {
      const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({ store, selectNode, ...warmOnly(ENV_A) });

      engine.open(ENV_A)();
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);

      expect(selectNode).not.toHaveBeenCalled();
    });

    it("still waits for an authoritative directory before dispatching a warm open", async () => {
      const store = createFakeStore(hubState({ directoryStatus: "loading", nodes: [] }));
      const selectNode = vi.fn(async () => undefined);
      const engine = createEngine({
        store,
        selectNode,
        getRosterEntry: () => rosterRecord("node-a", ENV_A),
        ...warmOnly(ENV_A),
      });

      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);
      expect(selectNode).not.toHaveBeenCalled();

      store.patch({ directoryStatus: "ready", nodes: [node("node-a", ENV_A)] });
      await vi.advanceTimersByTimeAsync(0);

      expect(selectNode).toHaveBeenCalledExactlyOnceWith("node-a");
    });

    it("never runs two selectNode dispatches at once across warm opens", async () => {
      const store = createFakeStore(
        hubState({ nodes: [node("node-a", ENV_A), node("node-b", ENV_B)] }),
      );
      const deferred = createDeferredSelectNode();
      const engine = createEngine({
        store,
        selectNode: deferred.selectNode,
        ...warmOnly(ENV_A, ENV_B),
      });

      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);
      engine.open(ENV_B);
      await vi.advanceTimersByTimeAsync(0);
      expect(deferred.calls).toEqual(["node-a"]);

      deferred.resolveNext();
      await vi.advanceTimersByTimeAsync(0);

      expect(deferred.calls).toEqual(["node-a", "node-b"]);
      expect(deferred.maxConcurrent).toBe(1);
    });

    it("does not dispatch again for a target that was already dispatched", async () => {
      const store = createFakeStore(hubState({ nodes: [node("node-a", ENV_A)] }));
      const deferred = createDeferredSelectNode();
      const engine = createEngine({
        store,
        selectNode: deferred.selectNode,
        ...warmOnly(ENV_A),
      });

      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);
      // The same environment mounted a second time (a replace, or iPad's
      // second thread surface) re-decides at once but finds it dispatched.
      engine.open(ENV_A);
      await vi.advanceTimersByTimeAsync(0);
      deferred.resolveNext();
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 4);

      expect(deferred.calls).toEqual(["node-a"]);
    });
  });
});

describe("warm hosted environment session", () => {
  const sessionPorts = {
    now: () => Date.now(),
    setTimeout: (callback: () => void, delayMs: number) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (timer: unknown) =>
      globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
  };

  it("has no warm session without a record", () => {
    expect(isWarmHostedEnvironmentSession(undefined)).toBe(false);
  });

  it("is warm while its connection is on its way, adoptable once established, cold otherwise", () => {
    const sessions = createHostedEnvironmentSessions(sessionPorts);
    try {
      const { generation } = sessions.ensureRecord(node("node-a", ENV_A));
      const warm = () => isWarmHostedEnvironmentSession(sessions.read(ENV_A));

      // A record nobody asked to connect is not on its way anywhere.
      expect(warm()).toBe(false);

      sessions.markConnectRequested(ENV_A, generation);
      expect(warm()).toBe(true);

      sessions.transportStatus(ENV_A, generation, "online");
      sessions.sessionStatus(ENV_A, generation, "synchronizing");
      expect(warm()).toBe(true);

      sessions.markSessionReady(ENV_A, generation);
      expect(warm()).toBe(true);

      sessions.suspendAll();
      expect(warm()).toBe(false);
    } finally {
      sessions.clear();
    }
  });

  it("is cold after a terminal failure", () => {
    const sessions = createHostedEnvironmentSessions(sessionPorts);
    try {
      const { generation } = sessions.ensureRecord(node("node-a", ENV_A));
      sessions.markConnectRequested(ENV_A, generation);
      sessions.transportStatus(ENV_A, generation, "terminal-failure");

      expect(isWarmHostedEnvironmentSession(sessions.read(ENV_A))).toBe(false);
    } finally {
      sessions.clear();
    }
  });
});
