import {
  EnvironmentId,
  type OrchestrationShellStreamItem,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@ryco/contracts";
import { UnknownUnionMember } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createHostedEnvironmentSessions,
  hostedEnvironmentResumeReadiness,
  hostedShellLifecycle,
} from "../authorization/hostedEnvironmentSessions.ts";
import type { KnownEnvironment } from "../knownEnvironment.ts";
import { bindHostedGitActionDelivery, getGitActionRecovery } from "../rpc/gitActionRecovery.ts";
import type { ShellSubscriptionOptions, WsRpcClient } from "../rpc/index.ts";
import { isEnvironmentNodeNewer, resetNewerNodeStateForTests } from "../rpc/newerNodeState.ts";
import {
  recordWsConnectionAttempt,
  recordWsConnectionClosed,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../rpc/wsConnectionState.ts";
import {
  createEnvironmentConnection,
  type ConnectionLifecycleGeneration,
  type EnvironmentConfigUpdate,
} from "./connection.ts";

const environmentId = EnvironmentId.make("env-resume");

function shellHarness() {
  let listener: ((item: OrchestrationShellStreamItem) => void) | undefined;
  let options: ShellSubscriptionOptions | undefined;
  const client = {
    orchestration: {
      subscribeShell: (
        next: (item: OrchestrationShellStreamItem) => void,
        nextOptions?: ShellSubscriptionOptions,
      ) => {
        listener = next;
        options = nextOptions;
        return () => undefined;
      },
    },
    terminal: { onEvent: () => () => undefined },
    dispose: async () => undefined,
    reconnect: async () => undefined,
  } as unknown as WsRpcClient;
  return {
    client,
    emit: (item: OrchestrationShellStreamItem) => listener?.(item),
    listener: () => listener,
    options: () => options,
    resubscribe: () => {
      const resumeFrom = options?.resumeFromSequence?.() ?? null;
      options?.onResubscribe?.();
      return resumeFrom;
    },
  };
}

const snapshot = (snapshotSequence: number): OrchestrationShellStreamItem => ({
  kind: "snapshot",
  snapshot: { snapshotSequence, projects: [], threads: [], updatedAt: "2026-09-30T00:00:00.000Z" },
});

function connect(
  harness: ReturnType<typeof shellHarness>,
  resume: { readonly sequence: () => number | null } | null,
) {
  const calls: string[] = [];
  const connection = createEnvironmentConnection({
    kind: "primary",
    knownEnvironment: { environmentId, label: "Remote Mac" } as unknown as KnownEnvironment,
    client: harness.client,
    pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
    resetShellProjection: () => calls.push("reset"),
    applyShellEvent: (event) => calls.push(`event:${event.sequence}`),
    syncShellSnapshot: (next) => calls.push(`snapshot:${next.snapshotSequence}`),
    applyTerminalEvent: () => undefined,
    ...(resume === null
      ? {}
      : {
          readShellResumeSequence: () => resume.sequence(),
          onShellResumed: () => calls.push("resumed"),
        }),
  });
  return { connection, calls };
}

describe("shell resume", () => {
  it("keeps the shell it holds when the server resumes after a reconnect", async () => {
    const harness = shellHarness();
    const { connection, calls } = connect(harness, { sequence: () => 42 });
    harness.emit(snapshot(40));
    await connection.ensureBootstrapped();

    expect(harness.resubscribe()).toBe(42);
    harness.emit({ kind: "resumed", fromSequence: 42 });
    harness.emit({ kind: "thread-removed", sequence: 43, threadId: "thread-1" as never });
    await connection.ensureBootstrapped();

    expect(calls).toEqual(["snapshot:40", "resumed", "event:43"]);
  });

  it("resets before a snapshot the server sent instead of resuming", async () => {
    const harness = shellHarness();
    const { connection, calls } = connect(harness, { sequence: () => 42 });
    harness.emit(snapshot(40));
    await connection.ensureBootstrapped();

    harness.resubscribe();
    harness.emit(snapshot(7));

    expect(calls).toEqual(["snapshot:40", "reset", "snapshot:7"]);
  });

  it("never resumes before this connection has its own baseline", () => {
    const harness = shellHarness();
    connect(harness, { sequence: () => 42 });
    expect(harness.resubscribe()).toBeNull();
  });

  it("asks for archived stubs and hands the store the stubs a snapshot carries", async () => {
    const harness = shellHarness();
    const synced: unknown[] = [];
    const connection = createEnvironmentConnection({
      kind: "primary",
      knownEnvironment: { environmentId, label: "Remote Mac" } as unknown as KnownEnvironment,
      client: harness.client,
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: (next) => synced.push(next),
      applyTerminalEvent: () => undefined,
    });
    expect(harness.options()?.archivedThreads).toBe("stub");
    const stubs = [{ id: "archived-1" }] as never;
    harness.emit({
      kind: "snapshot",
      snapshot: {
        snapshotSequence: 5,
        projects: [],
        threads: [],
        archivedThreadStubs: stubs,
        updatedAt: "2026-09-30T00:00:00.000Z",
      },
    } as unknown as OrchestrationShellStreamItem);
    await connection.ensureBootstrapped();
    expect(synced).toEqual([expect.objectContaining({ archivedThreadStubs: stubs })]);
  });

  it("resets immediately when resume is not offered", async () => {
    const harness = shellHarness();
    const { connection, calls } = connect(harness, null);
    harness.emit(snapshot(40));
    await connection.ensureBootstrapped();

    expect(harness.resubscribe()).toBeNull();
    expect(calls).toEqual(["snapshot:40", "reset"]);
  });
});

describe("shell stream recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps bootstrap waiters through explicit reconnect and repeated socket resubscriptions", async () => {
    const harness = shellHarness();
    const { connection } = connect(harness, { sequence: () => 10 });
    const waiting = connection.ensureBootstrapped();
    const reconnecting = connection.reconnect();
    await Promise.resolve();
    harness.resubscribe();
    harness.resubscribe();
    expect(connection.ensureBootstrapped()).toBe(waiting);
    harness.emit(snapshot(11));
    await Promise.all([waiting, reconnecting]);
    await connection.dispose();
  });

  it("recovers a dead stream on a healthy socket from a fresh snapshot and fences late callbacks", async () => {
    const harness = shellHarness();
    const reconnect = vi.spyOn(harness.client, "reconnect");
    const { connection, calls } = connect(harness, { sequence: () => 42 });
    harness.emit(snapshot(40));
    const failed = harness.options()!;
    const deliverLate = harness.listener()!;
    failed.onError?.();
    await expect(connection.ensureBootstrapped()).rejects.toThrow("synchronization failed");
    deliverLate(snapshot(50));
    expect(calls).toEqual(["snapshot:40"]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(harness.options()).not.toBe(failed);
    expect(harness.options()?.resumeFromSequence?.()).toBeNull();
    const waiting = connection.ensureBootstrapped();
    failed.onError?.();
    deliverLate(snapshot(51));
    harness.emit(snapshot(5));
    await waiting;
    expect(calls).toEqual(["snapshot:40", "reset", "snapshot:5"]);
    expect(reconnect).not.toHaveBeenCalled();
    await connection.dispose();
  });

  it("expedites a failed subscription on reconnect and stops retrying on dispose", async () => {
    const harness = shellHarness();
    const { connection } = connect(harness, null);
    harness.emit(snapshot(1));
    const first = harness.options()!;
    first.onError?.();
    const reconnecting = connection.reconnect();
    await Promise.resolve();
    const second = harness.options()!;
    expect(second).not.toBe(first);
    harness.emit(snapshot(2));
    await reconnecting;
    second.onError?.();
    await connection.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(harness.options()).toBe(second);
  });

  it("releases a pending bootstrap on disposal", async () => {
    const { connection } = connect(shellHarness(), null);
    const waiting = connection.ensureBootstrapped();
    await connection.dispose();
    await expect(waiting).rejects.toThrow("disposed");
  });
});

describe("session readiness", () => {
  const readinessEnvironmentId = EnvironmentId.make("env-session-readiness");

  beforeEach(() => resetWsConnectionStateForTests());
  afterEach(() => resetWsConnectionStateForTests());

  function openSocketAttempt() {
    recordWsConnectionAttempt("ws://node.test/ws", {
      environmentId: readinessEnvironmentId,
      recordGlobal: false,
    });
    recordWsConnectionOpened({ environmentId: readinessEnvironmentId, recordGlobal: false });
  }

  function readinessConnection(
    options: {
      readonly lifecycleGeneration?: ConnectionLifecycleGeneration;
      readonly adoptable?: () => boolean;
    } = {},
  ) {
    const harness = shellHarness();
    const resumed: string[] = [];
    const connection = createEnvironmentConnection({
      kind: "primary",
      knownEnvironment: {
        environmentId: readinessEnvironmentId,
        label: "Hub node",
        source: "hub-hosted",
      } as unknown as KnownEnvironment,
      client: harness.client,
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: () => undefined,
      applyTerminalEvent: () => undefined,
      readShellResumeSequence: () => 40,
      onShellResumed: () => resumed.push("resumed"),
      ...(options.lifecycleGeneration ? { lifecycleGeneration: options.lifecycleGeneration } : {}),
      ...(options.adoptable
        ? { resumeReadiness: { read: options.adoptable, subscribe: () => () => undefined } }
        : {}),
    });
    return { harness, connection, resumed };
  }

  it("is current once this socket attempt accepted a snapshot, and not after a reconnect", () => {
    openSocketAttempt();
    const { harness, connection } = readinessConnection();
    const changes: boolean[] = [];
    connection.sessionReadiness.subscribe(() => changes.push(connection.sessionReadiness.read()));
    expect(connection.sessionReadiness.read()).toBe(false);
    harness.emit(snapshot(40));
    expect(connection.sessionReadiness.read()).toBe(true);

    // The relay drops and a new attempt opens: the old attempt's list no longer counts.
    recordWsConnectionClosed(undefined, {
      environmentId: readinessEnvironmentId,
      recordGlobal: false,
    });
    expect(connection.sessionReadiness.read()).toBe(false);
    openSocketAttempt();
    harness.resubscribe();
    expect(connection.sessionReadiness.read()).toBe(false);
    // A resume the node verified on the new attempt counts as its current list.
    harness.emit({ kind: "resumed", fromSequence: 40 });
    expect(connection.sessionReadiness.read()).toBe(true);
    expect(changes.at(-1)).toBe(true);
  });

  it("does not clear its replacement's status when asynchronous disposal finishes", async () => {
    openSocketAttempt();
    const previous = readinessConnection();
    previous.harness.emit(snapshot(1));
    const stopping = previous.connection.dispose();
    openSocketAttempt();
    const next = readinessConnection();
    next.harness.emit(snapshot(2));
    await stopping;
    expect(next.connection.sessionReadiness.read()).toBe(true);
    await next.connection.dispose();
  });

  function hostedShellFixture() {
    const id = readinessEnvironmentId;
    const sessions = createHostedEnvironmentSessions({
      now: Date.now,
      setTimeout: (callback, delay) => setTimeout(callback, delay),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    const { generation } = sessions.ensureRecord({
      id: "node-fixture",
      environmentId: id,
      label: "Fixture",
      platformOs: "linux",
      platformArch: "x64",
      clientVersion: "0.1.68",
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      revokedAt: null,
      revocationReasonCode: null,
      effectiveRole: "viewer",
      grant: { id: "grant-fixture", role: "viewer" },
      presence: { online: true, lastHeartbeatAt: 1 },
    });
    sessions.markConnectRequested(id, generation);
    sessions.transportStatus(id, generation, "online");
    sessions.sessionStatus(id, generation, "synchronizing");
    const harness = shellHarness();
    const seen: number[] = [];
    const connection = createEnvironmentConnection({
      kind: "primary",
      knownEnvironment: {
        id,
        environmentId: id,
        label: "Fixture",
        source: "hub-hosted",
        target: { httpBaseUrl: "https://fixture.invalid", wsBaseUrl: "wss://fixture.invalid" },
      },
      client: harness.client,
      lifecycleGeneration: hostedShellLifecycle(sessions, id, generation),
      resumeReadiness: hostedEnvironmentResumeReadiness(sessions, id, generation),
      onResubscribe: () => sessions.markSessionReplaying(id, generation),
      onShellError: () => sessions.reportShellSnapshotFailure(id, generation),
      pushSequenceMonitor: { recordEvent: vi.fn(), recordSnapshot: vi.fn() },
      resetShellProjection: vi.fn(),
      readShellResumeSequence: () => 40,
      applyShellEvent: vi.fn(),
      syncShellSnapshot: (snapshot) => {
        seen.push(snapshot.snapshotSequence);
        sessions.markSessionReady(id, generation);
      },
      applyTerminalEvent: vi.fn(),
    });
    openSocketAttempt();
    return { harness, connection, sessions, seen, generation };
  }

  it("reconciles an established hosted session from a fresh read without reconnecting the socket", async () => {
    vi.useFakeTimers();
    const { harness, connection, sessions, seen } = hostedShellFixture();
    try {
      const reconnect = vi.spyOn(harness.client, "reconnect");
      const failed = harness.options()!;
      const stale = harness.listener()!;
      harness.emit(snapshot(40));
      expect(connection.sessionReadiness.read()).toBe(true);
      failed.onError?.();
      expect(connection.sessionReadiness.read()).toBe(false);
      expect(sessions.read(readinessEnvironmentId)?.sessionStatus).toBe("replaying");
      stale(snapshot(41));
      await vi.advanceTimersByTimeAsync(1_500);
      expect(harness.options()).not.toBe(failed);
      expect(harness.options()?.resumeFromSequence?.()).toBeNull();
      harness.emit({ kind: "resumed", fromSequence: 40 });
      expect(connection.sessionReadiness.read()).toBe(false);
      const replacement = harness.options()!;
      replacement.onError?.();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(harness.options()).not.toBe(replacement);
      harness.emit(snapshot(9));
      expect(seen).toEqual([40, 9]);
      expect(connection.sessionReadiness.read()).toBe(true);
      expect(reconnect).not.toHaveBeenCalled();
    } finally {
      await connection.dispose();
      sessions.clear();
      vi.useRealTimers();
    }
  });

  it("accepts only a fresh snapshot after the owner revalidates the replacement channel", async () => {
    vi.useFakeTimers();
    const id = readinessEnvironmentId;
    const { harness, connection, sessions, seen, generation } = hostedShellFixture();
    try {
      harness.emit(snapshot(4));
      harness.options()?.onError?.();
      await vi.advanceTimersByTimeAsync(1_500);
      sessions.connectionClosed(id, generation);
      harness.emit(snapshot(5));
      expect(seen).toEqual([4]);
      sessions.connectionRecovered(id, generation);
      sessions.transportStatus(id, generation, "online");
      harness.resubscribe();
      harness.emit(snapshot(6));
      expect(seen).toEqual([4, 6]);
      expect(connection.sessionReadiness.read()).toBe(true);
    } finally {
      await connection.dispose();
      sessions.clear();
      vi.useRealTimers();
    }
  });

  it.each(["cold", "withdraw", "released", "refused", "disposed"] as const)(
    "leaves hosted shell recovery inactive when %s",
    async (reason) => {
      vi.useFakeTimers();
      const { connection, harness, sessions, seen, generation } = hostedShellFixture();
      try {
        const first = harness.options()!;
        const stale = harness.listener()!;
        if (reason !== "cold") harness.emit(snapshot(2));
        first.onError?.();
        if (reason === "cold") expect(sessions.read(readinessEnvironmentId)?.syncFailed).toBe(true);
        if (reason === "withdraw") sessions.withdrawAll();
        if (reason === "released") sessions.release(readinessEnvironmentId);
        if (reason === "refused")
          sessions.failure(readinessEnvironmentId, generation, {
            kind: "revoked",
            retryable: false,
          });
        if (reason === "disposed") await connection.dispose();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.options()).toBe(first);
        stale(snapshot(3));
        expect(seen).toEqual(reason === "cold" ? [] : [2]);
        expect(connection.sessionReadiness.read()).toBe(false);
      } finally {
        await connection.dispose();
        sessions.clear();
        vi.useRealTimers();
      }
    },
  );

  it("is never current for a replaced generation or a session the owner does not adopt", () => {
    openSocketAttempt();
    let generation = 3;
    let adoptable = false;
    const { harness, connection } = readinessConnection({
      lifecycleGeneration: { generation: 3, readCurrent: () => generation },
      adoptable: () => adoptable,
    });
    harness.emit(snapshot(40));
    expect(connection.sessionReadiness.read()).toBe(false);
    adoptable = true;
    expect(connection.sessionReadiness.read()).toBe(true);
    generation = 4;
    expect(connection.sessionReadiness.read()).toBe(false);
  });
});

describe("reconnect metadata refresh", () => {
  it("hands refreshMetadata the replacement subscription's config snapshot", async () => {
    let configListener:
      | ((event: { readonly type: "snapshot"; readonly config: unknown }) => void)
      | undefined;
    let shellListener: ((item: OrchestrationShellStreamItem) => void) | undefined;
    const config = (label: string) => ({
      environment: { environmentId, label },
      providers: [],
    });
    const client = {
      server: {
        subscribeLifecycle: () => () => undefined,
        subscribeConfig: (next: typeof configListener) => {
          configListener = next;
          return () => undefined;
        },
      },
      orchestration: {
        subscribeShell: (next: (item: OrchestrationShellStreamItem) => void) => {
          shellListener = next;
          return () => undefined;
        },
      },
      terminal: { onEvent: () => () => undefined },
      dispose: async () => undefined,
      reconnect: async () => {
        // The replacement subscriptions answer once the new socket is up.
        queueMicrotask(() => {
          configListener?.({ type: "snapshot", config: config("after reconnect") });
          shellListener?.(snapshot(2));
        });
      },
    } as unknown as WsRpcClient;
    const refreshed: string[] = [];
    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: { environmentId, label: "Remote Mac" } as unknown as KnownEnvironment,
      client,
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: () => undefined,
      applyTerminalEvent: () => undefined,
      refreshMetadata: async ({ configSnapshot }) => {
        const next = (await configSnapshot) as unknown as ReturnType<typeof config>;
        refreshed.push(next.environment.label);
      },
    });
    configListener?.({ type: "snapshot", config: config("initial") });
    shellListener?.(snapshot(1));
    await connection.ensureBootstrapped();

    await connection.reconnect();

    // The snapshot from before the reconnect is not reused.
    expect(refreshed).toEqual(["after reconnect"]);
  });
});

describe("live config", () => {
  const liveEnvironmentId = EnvironmentId.make("env-live-config");

  function liveConfig(label: string, settings: object = {}): ServerConfig {
    return {
      environment: { environmentId: liveEnvironmentId, label, capabilities: {} },
      providers: [],
      issues: [],
      keybindings: [],
      settings,
    } as unknown as ServerConfig;
  }

  /** A socket attempt for the environment that is now open. */
  function openSocketAttempt() {
    recordWsConnectionAttempt("ws://node.test/ws", {
      environmentId: liveEnvironmentId,
      recordGlobal: false,
    });
    recordWsConnectionOpened({ environmentId: liveEnvironmentId, recordGlobal: false });
  }

  function configHarness() {
    const shell = shellHarness();
    const subscriptions: Array<{
      readonly listener: (event: ServerConfigStreamEvent) => void;
      readonly onResubscribe: (() => void) | undefined;
      closed: boolean;
    }> = [];
    const subscribeConfig = vi.fn(
      (
        listener: (event: ServerConfigStreamEvent) => void,
        options?: { readonly onResubscribe?: () => void },
      ) => {
        const subscription = { listener, onResubscribe: options?.onResubscribe, closed: false };
        subscriptions.push(subscription);
        return () => {
          subscription.closed = true;
        };
      },
    );
    const client = {
      server: { subscribeLifecycle: () => () => undefined, subscribeConfig },
      orchestration: shell.client.orchestration,
      terminal: { onEvent: () => () => undefined },
      dispose: async () => undefined,
      reconnect: async () => undefined,
    } as unknown as WsRpcClient;
    const open = () => subscriptions.filter((subscription) => !subscription.closed);
    return {
      client,
      shell,
      subscribeConfig,
      openStreams: () => open().length,
      emit: (event: ServerConfigStreamEvent) => {
        for (const subscription of open()) subscription.listener(event);
      },
      resubscribe: () => {
        for (const subscription of open()) subscription.onResubscribe?.();
      },
    };
  }

  function liveConnection(
    harness: ReturnType<typeof configHarness>,
    options: {
      readonly kind?: "primary" | "saved";
      readonly lifecycleGeneration?: ConnectionLifecycleGeneration;
      readonly onConfigUpdated?: (config: ServerConfig) => void;
    } = {},
  ) {
    return createEnvironmentConnection({
      kind: options.kind ?? "primary",
      knownEnvironment: {
        environmentId: liveEnvironmentId,
        label: "Hosted node",
      } as unknown as KnownEnvironment,
      client: harness.client,
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: () => undefined,
      applyTerminalEvent: () => undefined,
      ...(options.lifecycleGeneration ? { lifecycleGeneration: options.lifecycleGeneration } : {}),
      ...(options.onConfigUpdated ? { onConfigUpdated: options.onConfigUpdated } : {}),
    });
  }

  const snapshotEvent = (config: ServerConfig): ServerConfigStreamEvent =>
    ({ version: 1, type: "snapshot", config }) as ServerConfigStreamEvent;
  const settingsEvent = (settings: object): ServerConfigStreamEvent =>
    ({ version: 1, type: "settingsUpdated", payload: { settings } }) as ServerConfigStreamEvent;

  beforeEach(() => {
    resetWsConnectionStateForTests();
    openSocketAttempt();
  });

  afterEach(() => {
    resetWsConnectionStateForTests();
  });

  it("reads nothing before the first snapshot, then the snapshot of the current attempt", () => {
    const harness = configHarness();
    const connection = liveConnection(harness, { kind: "saved" });
    expect(connection.config.read()).toBeNull();

    harness.emit(snapshotEvent(liveConfig("first")));
    expect(connection.config.read()?.environment.label).toBe("first");

    harness.emit(settingsEvent({ marker: "updated" }));
    expect(connection.config.read()?.settings).toEqual({ marker: "updated" });
  });

  it("reads nothing after a resubscribe until the replacement snapshot arrives", () => {
    const harness = configHarness();
    const connection = liveConnection(harness, { kind: "saved" });
    harness.emit(snapshotEvent(liveConfig("first")));

    harness.resubscribe();
    expect(connection.config.read()).toBeNull();
    harness.emit(snapshotEvent(liveConfig("second")));
    expect(connection.config.read()?.environment.label).toBe("second");
  });

  it("reads nothing while disconnected or on a later socket attempt", () => {
    const harness = configHarness();
    const connection = liveConnection(harness, { kind: "saved" });
    harness.emit(snapshotEvent(liveConfig("first")));

    recordWsConnectionClosed(
      { code: 1006 },
      { environmentId: liveEnvironmentId, recordGlobal: false },
    );
    expect(connection.config.read()).toBeNull();
    // The replacement socket is open, but its own snapshot has not arrived.
    openSocketAttempt();
    expect(connection.config.read()).toBeNull();
    harness.emit(snapshotEvent(liveConfig("after reconnect")));
    expect(connection.config.read()?.environment.label).toBe("after reconnect");
  });

  it("reads nothing once a reconnect begins, and nothing after dispose", async () => {
    const harness = configHarness();
    const connection = liveConnection(harness, { kind: "saved" });
    harness.emit(snapshotEvent(liveConfig("first")));

    void connection.reconnect().catch(() => undefined);
    expect(connection.config.read()).toBeNull();
    harness.emit(snapshotEvent(liveConfig("replacement")));
    expect(connection.config.read()?.environment.label).toBe("replacement");

    await connection.dispose();
    expect(connection.config.read()).toBeNull();
    expect(harness.openStreams()).toBe(0);
  });

  it("never applies or publishes an increment without a snapshot of the current attempt", () => {
    const harness = configHarness();
    const onConfigUpdated = vi.fn();
    const connection = liveConnection(harness, { kind: "saved", onConfigUpdated });
    const observed = vi.fn();
    connection.config.subscribe(observed);

    harness.emit(settingsEvent({ marker: "orphan" }));
    expect(observed).not.toHaveBeenCalled();
    expect(onConfigUpdated).not.toHaveBeenCalled();

    harness.emit(snapshotEvent(liveConfig("first")));
    expect(observed).toHaveBeenCalledOnce();
    // A later socket attempt without its own snapshot yet: the old snapshot is
    // no base for increments.
    openSocketAttempt();
    harness.emit(settingsEvent({ marker: "stale base" }));
    expect(observed).toHaveBeenCalledOnce();
    expect(onConfigUpdated).toHaveBeenCalledOnce();
  });

  it("publishes and reads nothing for a stale hosted generation", () => {
    const harness = configHarness();
    let generation = 4;
    const onConfigUpdated = vi.fn();
    const connection = liveConnection(harness, {
      onConfigUpdated,
      lifecycleGeneration: { generation: 4, readCurrent: () => generation },
    });
    const observed = vi.fn();
    connection.config.subscribe(observed);
    harness.emit(snapshotEvent(liveConfig("node A")));
    expect(connection.config.read()?.environment.label).toBe("node A");

    // A node switch, sign-out or deactivation advances the owner's generation
    // before this connection is torn down.
    generation = 5;
    expect(connection.config.read()).toBeNull();
    harness.emit(snapshotEvent(liveConfig("late node A snapshot")));
    harness.emit(settingsEvent({ marker: "late" }));
    expect(observed).toHaveBeenCalledOnce();
    expect(onConfigUpdated).toHaveBeenCalledOnce();
    expect(connection.config.read()).toBeNull();
  });

  it("keeps the node's own id available only on the current session, while routing by Hub id", async () => {
    const harness = configHarness();
    let generation = 1;
    let ready = false;
    const connection = createEnvironmentConnection({
      kind: "primary",
      knownEnvironment: {
        environmentId: liveEnvironmentId,
        label: "Hub label",
        source: "hub-hosted",
      } as unknown as KnownEnvironment,
      client: harness.client,
      lifecycleGeneration: { generation, readCurrent: () => generation },
      resumeReadiness: { read: () => ready, subscribe: () => () => undefined },
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: () => undefined,
      applyTerminalEvent: () => undefined,
    });
    const observed = vi.fn();
    connection.config.subscribe(observed);
    const inner = {
      ...liveConfig("Inner label"),
      environment: { environmentId: "node-local-uuid", label: "Inner label", capabilities: {} },
    } as unknown as ServerConfig;
    harness.emit(snapshotEvent(inner));

    const update = observed.mock.calls[0]?.[0] as EnvironmentConfigUpdate;
    expect(update.config.environment).toMatchObject({
      environmentId: liveEnvironmentId,
      label: "Hub label",
    });
    expect(update.event).toEqual(snapshotEvent(inner));
    expect(connection.config.readNodeDescriptor()).toBeNull();
    harness.shell.emit(snapshot(1));
    expect(connection.config.readNodeDescriptor()).toBeNull();
    ready = true;
    expect(connection.config.readNodeDescriptor()).toBe(inner.environment);
    harness.emit(settingsEvent({ marker: "changed" }));
    expect(connection.config.readNodeDescriptor()).toBe(inner.environment);
    expect(connection.config.read()?.environment.environmentId).toBe(liveEnvironmentId);
    harness.resubscribe();
    expect(connection.config.readNodeDescriptor()).toBeNull();
    harness.emit(snapshotEvent(inner));
    expect(connection.config.readNodeDescriptor()).toBe(inner.environment);
    openSocketAttempt();
    expect(connection.config.readNodeDescriptor()).toBeNull();
    harness.shell.emit(snapshot(2));
    expect(connection.config.readNodeDescriptor()).toBeNull();
    const replacement = {
      ...inner,
      environment: { ...inner.environment, environmentId: EnvironmentId.make("replacement") },
    };
    harness.emit(snapshotEvent(replacement));
    expect(connection.config.readNodeDescriptor()).toBe(replacement.environment);
    generation++;
    expect(connection.config.readNodeDescriptor()).toBeNull();
    await connection.dispose();
  });

  it("opens one config stream per connection, shared by every observer", () => {
    // A saved connection holds its stream for life; observers ride on it
    // instead of opening another.
    const saved = configHarness();
    const savedConnection = liveConnection(saved, { kind: "saved" });
    expect(saved.subscribeConfig).toHaveBeenCalledOnce();
    const stopSavedObserver = savedConnection.config.subscribe(() => undefined);
    expect(saved.subscribeConfig).toHaveBeenCalledOnce();
    stopSavedObserver();
    expect(saved.openStreams()).toBe(1);

    // A primary connection without a config handler opens its stream for the
    // first observer and closes it with the last.
    const primary = configHarness();
    const primaryConnection = liveConnection(primary);
    expect(primary.subscribeConfig).not.toHaveBeenCalled();
    const stopFirstObserver = primaryConnection.config.subscribe(() => undefined);
    const stopSecondObserver = primaryConnection.config.subscribe(() => undefined);
    expect(primary.subscribeConfig).toHaveBeenCalledOnce();
    stopFirstObserver();
    expect(primary.openStreams()).toBe(1);
    stopSecondObserver();
    expect(primary.openStreams()).toBe(0);
    expect(primaryConnection.config.read()).toBeNull();
  });
});

describe("content from a newer node", () => {
  beforeEach(() => resetNewerNodeStateForTests());
  afterEach(() => {
    resetNewerNodeStateForTests();
    vi.restoreAllMocks();
  });

  it("skips what this build cannot read, passes its shell sequence and keeps applying", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let shellListener: ((item: unknown) => void) | undefined;
    let terminalListener: ((event: unknown) => void) | undefined;
    let configListener: ((event: unknown) => void) | undefined;
    const client = {
      server: {
        subscribeLifecycle: () => () => undefined,
        subscribeConfig: (next: (event: unknown) => void) => {
          configListener = next;
          return () => undefined;
        },
      },
      orchestration: {
        subscribeShell: (next: (item: unknown) => void) => {
          shellListener = next;
          return () => undefined;
        },
      },
      terminal: {
        onEvent: (next: (event: unknown) => void) => {
          terminalListener = next;
          return () => undefined;
        },
      },
      dispose: async () => undefined,
      reconnect: async () => undefined,
    } as unknown as WsRpcClient;
    const calls: string[] = [];
    const connection = createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: { environmentId, label: "Remote Mac" } as unknown as KnownEnvironment,
      client,
      pushSequenceMonitor: {
        recordEvent: (_environmentId, sequence) => calls.push(`monitor:${sequence}`),
        recordSnapshot: () => undefined,
      },
      resetShellProjection: () => undefined,
      applyShellEvent: (event) => calls.push(`event:${event.sequence}`),
      syncShellSnapshot: (next) => calls.push(`snapshot:${next.snapshotSequence}`),
      applyTerminalEvent: (event) => calls.push(`terminal:${event.type}`),
      readShellResumeSequence: () => null,
      skipShellEvent: (sequence) => calls.push(`skip:${sequence}`),
      onConfigUpdated: (_config, source) => calls.push(`config:${source}`),
    });

    shellListener?.(snapshot(40));
    shellListener?.(
      Object.assign(new UnknownUnionMember("kind", "thread-teleported"), { sequence: 41 }),
    );
    shellListener?.(new UnknownUnionMember("kind", "shell-hint"));
    shellListener?.({ kind: "thread-removed", sequence: 42, threadId: "thread-1" });
    terminalListener?.(new UnknownUnionMember("type", "bell"));
    terminalListener?.({ threadId: "thread-1", terminalId: "default", type: "cleared" });
    configListener?.(new UnknownUnionMember("type", "pluginsUpdated"));
    configListener?.({
      version: 1,
      type: "snapshot",
      config: { environment: { environmentId, label: "Remote Mac" }, providers: [] },
    });
    await connection.ensureBootstrapped();

    expect(calls).toEqual([
      "snapshot:40",
      "monitor:41",
      "skip:41",
      "monitor:42",
      "event:42",
      "terminal:cleared",
      "config:snapshot",
    ]);
    expect(isEnvironmentNodeNewer(environmentId)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("git action recovery", () => {
  const gitEnvironmentId = EnvironmentId.make("env-git-actions");
  const actionInput = {
    actionId: "6f1c0d3e-8a5b-4c2d-9e7f-1a2b3c4d5e6f",
    cwd: "/repo",
    action: "push" as const,
  };
  const pushed = { action: "push" } as never;
  const dropped = () => Object.assign(new Error("SocketCloseError"), { _tag: "RpcClientError" });

  function openSocketAttempt() {
    recordWsConnectionAttempt("ws://node.test/ws", {
      environmentId: gitEnvironmentId,
      recordGlobal: false,
    });
    recordWsConnectionOpened({ environmentId: gitEnvironmentId, recordGlobal: false });
  }

  async function flush() {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  }

  function gitHarness() {
    let shellListener: ((item: OrchestrationShellStreamItem) => void) | undefined;
    let configListener: ((event: ServerConfigStreamEvent) => void) | undefined;
    type Call = {
      readonly input: unknown;
      readonly emit: (event: unknown) => void;
      readonly resolve: (value: never) => void;
      readonly reject: (error: unknown) => void;
    };
    const starts: Call[] = [];
    const resumes: Call[] = [];
    const record =
      (calls: Call[]) =>
      (input: unknown, options?: { readonly onProgress?: (event: unknown) => void }) =>
        new Promise<never>((resolve, reject) => {
          calls.push({ input, emit: (event) => options?.onProgress?.(event), resolve, reject });
        });
    const git = {
      runStackedAction: vi.fn(record(starts)),
      resumeStackedAction: vi.fn(record(resumes)),
      cancelStackedAction: vi.fn(async () => ({ cancelled: true })),
    };
    const client = {
      server: {
        subscribeLifecycle: () => () => undefined,
        subscribeConfig: (next: (event: ServerConfigStreamEvent) => void) => {
          configListener = next;
          return () => undefined;
        },
      },
      orchestration: {
        subscribeShell: (next: (item: OrchestrationShellStreamItem) => void) => {
          shellListener = next;
          return () => undefined;
        },
      },
      terminal: { onEvent: () => () => undefined },
      git,
      dispose: async () => undefined,
      reconnect: async () => undefined,
    } as unknown as WsRpcClient;
    return {
      client,
      git,
      starts,
      resumes,
      acceptShellSnapshot: () => shellListener?.(snapshot(1)),
      acceptConfig: (capabilities: object) =>
        configListener?.({
          version: 1,
          type: "snapshot",
          config: {
            environment: { environmentId: gitEnvironmentId, label: "Remote Mac", capabilities },
            providers: [],
            issues: [],
            keybindings: [],
            settings: {},
          },
        } as unknown as ServerConfigStreamEvent),
    };
  }

  function gitConnection(
    harness: ReturnType<typeof gitHarness>,
    options: {
      readonly lifecycleGeneration?: ConnectionLifecycleGeneration;
      readonly resumeReadiness?: { read: () => boolean; subscribe: (l: () => void) => () => void };
      readonly gitActionDelivery?: ReturnType<typeof bindHostedGitActionDelivery>;
    } = {},
  ) {
    return createEnvironmentConnection({
      kind: "saved",
      knownEnvironment: {
        environmentId: gitEnvironmentId,
        label: "Remote Mac",
      } as unknown as KnownEnvironment,
      client: harness.client,
      pushSequenceMonitor: { recordEvent: () => undefined, recordSnapshot: () => undefined },
      resetShellProjection: () => undefined,
      applyShellEvent: () => undefined,
      syncShellSnapshot: () => undefined,
      applyTerminalEvent: () => undefined,
      ...(options.lifecycleGeneration ? { lifecycleGeneration: options.lifecycleGeneration } : {}),
      ...(options.resumeReadiness ? { resumeReadiness: options.resumeReadiness } : {}),
      ...(options.gitActionDelivery ? { gitActionDelivery: options.gitActionDelivery } : {}),
    });
  }

  beforeEach(() => {
    resetWsConnectionStateForTests();
    openSocketAttempt();
  });

  afterEach(() => {
    getGitActionRecovery().resetForTests();
    resetWsConnectionStateForTests();
  });

  it("wraps only git.runStackedAction, and keeps a run request-owned unless its caller asks", async () => {
    const harness = gitHarness();
    const connection = gitConnection(harness);
    harness.acceptConfig({ recoverableGitActions: true });

    expect(connection.client.git.runStackedAction).not.toBe(harness.git.runStackedAction);
    expect(connection.client.git.resumeStackedAction).toBe(harness.git.resumeStackedAction);
    expect(connection.client.git.cancelStackedAction).toBe(harness.git.cancelStackedAction);
    expect(connection.client.orchestration).toBe(harness.client.orchestration);

    const run = connection.client.git.runStackedAction(actionInput);
    expect(harness.starts[0]!.input).toEqual(actionInput);
    harness.starts[0]!.resolve(pushed);
    await expect(run).resolves.toBe(pushed);
  });

  it("claims its Git action deliveries once attached, and marks a lost request-owned run", async () => {
    const harness = gitHarness();
    const markUncertain = vi.fn<() => void>();
    const gitActionDelivery = bindHostedGitActionDelivery(markUncertain);
    expect(gitActionDelivery.ownsGitActionStarts()).toBe(false);
    const connection = gitConnection(harness, { gitActionDelivery });
    harness.acceptConfig({ recoverableGitActions: true });
    expect(gitActionDelivery.ownsGitActionStarts()).toBe(true);

    const run = connection.client.git.runStackedAction(actionInput);
    const failure = dropped();
    harness.starts[0]!.reject(failure);
    await expect(run).rejects.toBe(failure);
    expect(markUncertain).toHaveBeenCalledOnce();
  });

  it("asks the node to keep the action only when this connection's node advertised it", async () => {
    const harness = gitHarness();
    const connection = gitConnection(harness);

    // No config yet, then a node without the capability: request-owned.
    void connection.client.git.runStackedAction(actionInput, { recoverable: true });
    harness.acceptConfig({});
    void connection.client.git.runStackedAction(actionInput, { recoverable: true });
    harness.acceptConfig({ recoverableGitActions: true });
    void connection.client.git.runStackedAction(actionInput, { recoverable: true });

    expect(harness.starts.map((call) => call.input)).toEqual([
      actionInput,
      actionInput,
      { ...actionInput, recoverable: true },
    ]);
  });

  it("follows a dropped action again only on a current, synchronized and adoptable connection", async () => {
    const harness = gitHarness();
    let generation = 3;
    let adoptable = false;
    const adoptionListeners = new Set<() => void>();
    const notifyAdoption = () => {
      for (const listener of Array.from(adoptionListeners)) listener();
    };
    const connection = gitConnection(harness, {
      lifecycleGeneration: { generation: 3, readCurrent: () => generation },
      resumeReadiness: {
        read: () => adoptable,
        subscribe: (listener) => {
          adoptionListeners.add(listener);
          return () => adoptionListeners.delete(listener);
        },
      },
    });
    harness.acceptConfig({ recoverableGitActions: true });
    harness.acceptShellSnapshot();
    const progress: unknown[] = [];

    const run = connection.client.git.runStackedAction(actionInput, {
      recoverable: true,
      onProgress: (event) => progress.push(event),
    });
    harness.starts[0]!.emit("phase:commit");
    harness.starts[0]!.reject(dropped());
    await flush();
    // The lifecycle owner has not adopted the session again.
    expect(harness.git.resumeStackedAction).not.toHaveBeenCalled();

    // Adoptable, but the generation was replaced.
    generation = 4;
    harness.starts[0]!.emit("phase:late");
    adoptable = true;
    notifyAdoption();
    await flush();
    expect(harness.git.resumeStackedAction).not.toHaveBeenCalled();

    // The socket dropped: the earlier attempt's snapshot no longer counts.
    generation = 3;
    recordWsConnectionClosed(
      { code: 1006 },
      { environmentId: gitEnvironmentId, recordGlobal: false },
    );
    notifyAdoption();
    openSocketAttempt();
    notifyAdoption();
    await flush();
    expect(harness.git.resumeStackedAction).not.toHaveBeenCalled();

    // The replacement attempt's own snapshot.
    harness.acceptShellSnapshot();
    await flush();
    expect(harness.git.resumeStackedAction).toHaveBeenCalledTimes(1);
    expect(harness.resumes[0]!.input).toEqual(actionInput);
    harness.resumes[0]!.emit("action_finished");
    harness.resumes[0]!.resolve(pushed);
    await expect(run).resolves.toBe(pushed);
    expect(progress).toEqual(["phase:commit", "action_finished"]);
    expect(harness.git.runStackedAction).toHaveBeenCalledTimes(1);
  });

  it("stops forwarding a disposed connection's progress and follows on its replacement", async () => {
    const first = gitHarness();
    const firstConnection = gitConnection(first);
    first.acceptConfig({ recoverableGitActions: true });
    first.acceptShellSnapshot();
    const progress: unknown[] = [];
    const run = firstConnection.client.git.runStackedAction(actionInput, {
      recoverable: true,
      onProgress: (event) => progress.push(event),
    });

    await firstConnection.dispose();
    first.starts[0]!.emit("after dispose");
    first.starts[0]!.reject(new Error("All fibers interrupted without error"));
    await flush();
    expect(first.git.resumeStackedAction).not.toHaveBeenCalled();

    openSocketAttempt();
    const second = gitHarness();
    gitConnection(second);
    second.acceptShellSnapshot();
    await flush();
    expect(second.git.resumeStackedAction).toHaveBeenCalledTimes(1);
    second.resumes[0]!.resolve(pushed);
    await expect(run).resolves.toBe(pushed);
    expect(progress).toEqual([]);
  });
});
