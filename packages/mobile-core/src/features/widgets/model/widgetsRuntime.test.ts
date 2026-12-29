import type {
  CliProxyHubSnapshot,
  EnvironmentId,
  ServerConfig,
  ServerProvider,
} from "@ryco/contracts";
import {
  CLI_PROXY_HUB_POLL_INTERVAL_MS,
  CliProxyHubReads,
  type CliProxyHubRead,
} from "@ryco/client-runtime/usage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { SUBSCRIPTION_USAGE_WIDGET_KIND } from "./widgetKinds.ts";
import {
  startWidgetsRuntime,
  type WidgetEnvironment,
  type WidgetsRuntimeDeps,
} from "./widgetsRuntime.ts";

const NOW = Date.parse("2026-10-31T10:00:00Z");
const ENV = "env-1" as EnvironmentId;
const OTHER = "env-2" as EnvironmentId;
const THIRD = "env-3" as EnvironmentId;

function provider(usedPercent: number, overrides: Record<string, unknown> = {}): ServerProvider {
  return {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date(NOW).toISOString(),
    rateLimits: {
      observedAt: new Date(NOW).toISOString(),
      windows: [
        {
          id: "five-hour",
          usedPercent,
          windowDurationMins: 300,
          resetsAt: NOW / 1000 + 7200,
        },
      ],
    },
    ...overrides,
  } as unknown as ServerProvider;
}

function config(providers: readonly ServerProvider[], extra: Record<string, unknown> = {}) {
  return { providers, ...extra } as unknown as ServerConfig;
}

/** A store with a snapshot and listeners, like the app's config store and hub reads. */
function store<V>(initial: ReadonlyMap<EnvironmentId, V>) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next: ReadonlyMap<EnvironmentId, V>) => {
      value = next;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

function harness(initialConfigs: ReadonlyMap<EnvironmentId, ServerConfig>, active = true) {
  const configs = store(initialConfigs);
  const hubs = store<CliProxyHubRead>(new Map());
  const appListeners = new Set<(active: boolean) => void>();
  let isActive = active;
  const native = {
    writeTimeline: vi.fn(async (_kind: string, _json: string) => undefined),
    clear: vi.fn(async (_kind: string) => undefined),
  };
  const read = vi.fn(async (_environmentId: EnvironmentId) => undefined);
  const deps: WidgetsRuntimeDeps = {
    native,
    configs,
    hubs: { ...hubs, read },
    appState: {
      isActive: () => isActive,
      subscribe: (listener) => {
        appListeners.add(listener);
        return () => appListeners.delete(listener);
      },
    },
    url: "ryco-dev://usage?tab=limits",
    now: () => Date.now(),
    onError: () => undefined,
  };
  const setActive = (next: boolean) => {
    isActive = next;
    for (const listener of appListeners) listener(next);
  };
  return { deps, configs, hubs, native, read, setActive, appListeners };
}

const owner = (environmentId: EnvironmentId): WidgetEnvironment => ({
  environmentId,
  connectionState: "connected",
  role: "owner",
});

/** Starts the runtime and reports the machines, as the app's feed does once it mounts. */
function start(
  deps: WidgetsRuntimeDeps,
  environments: readonly WidgetEnvironment[] = [owner(ENV), owner(OTHER)],
) {
  const runtime = startWidgetsRuntime(deps);
  runtime.setEnvironments(environments);
  return runtime;
}

function writtenTimeline(native: { writeTimeline: { mock: { calls: unknown[][] } } }) {
  const call = native.writeTimeline.mock.calls.at(-1)!;
  return { kind: call[0], timeline: JSON.parse(call[1] as string) };
}

describe("the widgets runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the timeline once, and not again for config events that leave the limits alone", async () => {
    const h = harness(new Map([[ENV, config([provider(40)])]]));
    const runtime = start(h.deps);
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(1);
    const { kind, timeline } = writtenTimeline(h.native);
    expect(kind).toBe(SUBSCRIPTION_USAGE_WIDGET_KIND);
    expect(timeline.v).toBe(1);
    expect(timeline.entries[0].at).toBe(NOW);
    expect(timeline.entries[0].content.providers[0].pooled.rows[0].remaining).toBe(60);

    // A new config object whose settings changed, and a new providers array with the same
    // limits: nothing the widget shows changed.
    vi.setSystemTime(NOW + 1_000);
    h.configs.set(new Map([[ENV, config([provider(40)], { settings: { theme: "dark" } })]]));
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(1);

    h.configs.set(new Map([[ENV, config([provider(55)])]]));
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(2);
    expect(
      writtenTimeline(h.native).timeline.entries[0].content.providers[0].pooled.rows[0],
    ).toMatchObject({
      remaining: 45,
    });
    await runtime.stop();
  });

  it("follows the hubs a node reports", async () => {
    const h = harness(new Map([[ENV, config([])]]));
    const runtime = start(h.deps);
    await runtime.settled();
    expect(h.native.writeTimeline).not.toHaveBeenCalled();

    const hub: CliProxyHubSnapshot = {
      hubId: "home" as CliProxyHubSnapshot["hubId"],
      label: "Home",
      url: "https://hub.example.test",
      checkedAt: new Date(NOW).toISOString(),
      status: "ok",
      accounts: [
        {
          authIndex: "a",
          provider: "claude",
          name: "a.json",
          status: "active",
          disabled: false,
          unavailable: false,
          cooldowns: [],
          requests: { success: 0, failed: 0, recent: [] },
          quota: {
            status: "ok",
            checkedAt: new Date(NOW).toISOString(),
            windows: [{ id: "five-hour", usedPercent: 10, windowDurationMins: 300 }],
          },
        },
      ],
      apiKeys: [],
      routedInstanceIds: [],
    };
    h.hubs.set(new Map([[ENV, { status: "ok", hubs: [hub], receivedAtMs: NOW }]]));
    await runtime.settled();
    const { timeline } = writtenTimeline(h.native);
    expect(timeline.entries[0].content.providers[0]).toMatchObject({ name: "Claude" });
    expect(JSON.stringify(timeline)).not.toContain("hub.example.test");
    await runtime.stop();
  });

  it("clears the widget when nothing is left to show, and on sign-out", async () => {
    const h = harness(new Map([[ENV, config([provider(40)])]]));
    const runtime = start(h.deps);
    await runtime.settled();
    h.configs.set(new Map());
    await runtime.settled();
    expect(h.native.clear).toHaveBeenCalledWith(SUBSCRIPTION_USAGE_WIDGET_KIND);

    h.configs.set(new Map([[ENV, config([provider(40)])]]));
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(2);
    h.native.clear.mockClear();
    await runtime.stop({ clear: true });
    expect(h.native.clear).toHaveBeenCalledTimes(1);
    // Stopped, it follows nothing.
    expect(h.configs.listenerCount()).toBe(0);
    expect(h.appListeners.size).toBe(0);
    h.configs.set(new Map([[ENV, config([provider(90)])]]));
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(2);
  });

  it("tells a machine without limits from none, for an extension that says so", async () => {
    const h = harness(new Map([[ENV, config([])]]));
    const runtime = start({ ...h.deps, writesEmpty: true });
    await runtime.settled();
    expect(writtenTimeline(h.native).timeline.entries[0].content.providers).toEqual([]);
    expect(h.native.clear).not.toHaveBeenCalled();
    // Offline, or somebody else's machine now: nothing can be said.
    runtime.setEnvironments([]);
    await runtime.settled();
    expect(h.native.clear).toHaveBeenCalledWith(SUBSCRIPTION_USAGE_WIDGET_KIND);
  });

  it("keeps the last numbers while its machines are offline, and not those of one that left", async () => {
    const offline = (environmentId: EnvironmentId): WidgetEnvironment => ({
      ...owner(environmentId),
      connectionState: "offline",
    });
    const h = harness(new Map([[ENV, config([provider(40)])]]));
    // As at a launch: listed before it is connected.
    const runtime = start({ ...h.deps, keepsOffline: true }, [offline(ENV), offline(OTHER)]);
    await runtime.settled();
    expect(h.native.clear).not.toHaveBeenCalled();
    runtime.setEnvironments([owner(ENV), offline(OTHER)]);
    // As when the app is left.
    runtime.setEnvironments([offline(ENV), offline(OTHER)]);
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(1);
    expect(h.native.clear).not.toHaveBeenCalled();

    runtime.setEnvironments([offline(OTHER)]);
    await runtime.settled();
    expect(h.native.clear).toHaveBeenCalledTimes(1);
    await runtime.stop();
  });

  it("clears them when owner access goes", async () => {
    const h = harness(new Map([[ENV, config([provider(40)])]]));
    const runtime = start({ ...h.deps, keepsOffline: true }, [owner(ENV)]);
    runtime.setEnvironments([{ ...owner(ENV), role: "viewer" }]);
    await runtime.settled();
    expect(h.native.clear).toHaveBeenCalledTimes(1);
    await runtime.stop();
  });

  it("writes again after a write failed", async () => {
    const h = harness(new Map([[ENV, config([provider(40)])]]));
    h.native.writeTimeline.mockRejectedValueOnce(new Error("disk full"));
    const runtime = start(h.deps);
    await runtime.settled();
    h.configs.set(new Map([[ENV, config([provider(40)])]]));
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(2);
    await runtime.stop();
  });

  it("reads hubs in the foreground, every five minutes there, and for a node that connects", async () => {
    const h = harness(new Map([[ENV, config([])]]));
    const runtime = start(h.deps);
    expect(h.read.mock.calls).toEqual([[ENV]]);

    h.configs.set(
      new Map([
        [ENV, config([])],
        [OTHER, config([])],
      ]),
    );
    expect(h.read.mock.calls).toEqual([[ENV], [OTHER]]);

    vi.advanceTimersByTime(CLI_PROXY_HUB_POLL_INTERVAL_MS);
    expect(h.read).toHaveBeenCalledTimes(4);

    // In the background nothing is read, not even on a timer.
    h.setActive(false);
    vi.advanceTimersByTime(3 * CLI_PROXY_HUB_POLL_INTERVAL_MS);
    h.configs.set(
      new Map([
        [ENV, config([])],
        [OTHER, config([])],
      ]),
    );
    expect(h.read).toHaveBeenCalledTimes(4);

    h.setActive(true);
    expect(h.read).toHaveBeenCalledTimes(6);
    await runtime.stop();
    vi.advanceTimersByTime(CLI_PROXY_HUB_POLL_INTERVAL_MS);
    expect(h.read).toHaveBeenCalledTimes(6);
  });

  it("shows only the machines the Limits tab reads: connected, with owner access", async () => {
    const VIEWER = "env-viewer" as EnvironmentId;
    const OPERATOR = "env-operator" as EnvironmentId;
    const h = harness(
      new Map([
        [ENV, config([provider(40)])],
        [OTHER, config([provider(10, { instanceId: "codex-offline" })])],
        [VIEWER, config([provider(80, { instanceId: "codex-viewer", driver: "claudeAgent" })])],
        [OPERATOR, config([provider(90, { instanceId: "codex-operator", driver: "opencode" })])],
      ]),
    );
    const runtime = startWidgetsRuntime(h.deps);
    await runtime.settled();
    // Nothing before the app reports its machines: an unknown list is not an empty one.
    expect(h.native.writeTimeline).not.toHaveBeenCalled();
    expect(h.native.clear).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();

    runtime.setEnvironments([
      owner(ENV),
      { environmentId: OTHER, connectionState: "reconnecting", role: "owner" },
      { environmentId: VIEWER, connectionState: "read-only", role: "viewer" },
      { environmentId: OPERATOR, connectionState: "connected", role: "operator" },
    ]);
    await runtime.settled();
    const { timeline } = writtenTimeline(h.native);
    expect(timeline.entries[0].content.providers).toEqual([
      expect.objectContaining({
        name: "Codex",
        pooled: expect.objectContaining({ rows: [expect.objectContaining({ remaining: 60 })] }),
      }),
    ]);
    // Their hubs are not read either.
    expect(h.read.mock.calls).toEqual([[ENV]]);

    // The same list again changes nothing; the machine that reconnects is read and shown.
    runtime.setEnvironments([owner(ENV), { ...owner(VIEWER), role: "viewer" }]);
    await runtime.settled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(1);
    runtime.setEnvironments([owner(ENV), owner(OTHER)]);
    await runtime.settled();
    expect(h.read.mock.calls).toEqual([[ENV], [OTHER]]);
    expect(writtenTimeline(h.native).timeline.entries[0].content.providers[0].accounts.detail).toBe(
      "2 accounts",
    );

    // A machine where this phone loses owner access leaves the widget.
    runtime.setEnvironments([{ ...owner(ENV), role: "operator" }, owner(OTHER)]);
    await runtime.settled();
    expect(writtenTimeline(h.native).timeline.entries[0].content.providers[0].pooled.rows).toEqual([
      expect.objectContaining({ remaining: 90 }),
    ]);
    await runtime.stop();
  });

  it("starts in the background without reading hubs", async () => {
    const h = harness(new Map([[ENV, config([provider(40)])]]), false);
    const runtime = start(h.deps);
    await runtime.settled();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.native.writeTimeline).toHaveBeenCalledTimes(1);
    await runtime.stop();
  });

  /**
   * Hub reads (one RPC per machine) for three machines over iOS app states, with the app port
   * following `isAppInFront` (only `background` leaves the app).
   */
  async function hubRpcs(script: ReadonlyArray<[number, string]>) {
    const configs = store(
      new Map([
        [ENV, config([])],
        [OTHER, config([])],
        [THIRD, config([])],
      ]),
    );
    vi.setSystemTime(NOW);
    let rpcs = 0;
    const reads = new CliProxyHubReads(
      {
        readHubs: async () => {
          rpcs += 1;
          return { hubs: [] };
        },
      },
      { now: () => Date.now() },
    );
    const listeners = new Set<(active: boolean) => void>();
    let active = true;
    const runtime = startWidgetsRuntime({
      native: { writeTimeline: async () => undefined, clear: async () => undefined },
      configs,
      hubs: {
        snapshot: () => reads.snapshot(),
        subscribe: (listener) => reads.subscribe(listener),
        read: (environmentId) => reads.read(environmentId),
      },
      appState: {
        isActive: () => active,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      url: "ryco-dev://usage?tab=limits",
      now: () => Date.now(),
      onError: () => undefined,
    });
    runtime.setEnvironments([owner(ENV), owner(OTHER), owner(THIRD)]);
    await vi.advanceTimersByTimeAsync(0);
    const launch = rpcs;
    for (const [atMs, state] of script) {
      await vi.advanceTimersByTimeAsync(atMs - (Date.now() - NOW));
      const next = state !== "background";
      if (next === active) continue;
      active = next;
      for (const listener of listeners) listener(next);
      await vi.advanceTimersByTimeAsync(0);
    }
    await runtime.stop();
    return { launch, afterLaunch: rpcs - launch };
  }

  // Before (raw `AppState === "active"` port, every return read every machine past the 30 s
  // reuse): 9 RPCs for the three pulls and 3 for the app switch.
  it("reads no hubs again for Notification Center pulls or a short app switch", async () => {
    const pulls: Array<[number, string]> = [
      [60_000, "inactive"],
      [63_000, "active"],
      [120_000, "inactive"],
      [123_000, "active"],
      [180_000, "inactive"],
      [183_000, "active"],
    ];
    expect(await hubRpcs(pulls)).toEqual({ launch: 3, afterLaunch: 0 });

    const appSwitch: Array<[number, string]> = [
      [60_000, "inactive"],
      [60_200, "background"],
      [62_000, "inactive"],
      [62_200, "active"],
    ];
    expect(await hubRpcs(appSwitch)).toEqual({ launch: 3, afterLaunch: 0 });
  });

  it("reads the hubs again on a return two minutes after their last answer", async () => {
    expect(
      await hubRpcs([
        [60_000, "background"],
        [120_000, "active"],
      ]),
    ).toEqual({ launch: 3, afterLaunch: 3 });
  });
});
