import {
  clearAllProjectIconCaches,
  type EnvironmentConnection,
} from "@ryco/client-runtime/connection";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import {
  recordWsConnectionClosed,
  recordWsConnectionOpened,
  resetEnvironmentServerConfigsForTests,
  resetWsConnectionStateForTests,
  writeEnvironmentServerConfig,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  demoteEnvironmentStateToCachedSnapshot,
  syncServerShellSnapshot,
  useStore,
} from "@ryco/client-runtime/state/threads";
import {
  DEFAULT_SERVER_SETTINGS,
  OrchestrationShellSnapshot,
  type EnvironmentId as EnvironmentIdType,
  type ServerConfig,
} from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import * as Schema from "effect/Schema";
import { expect, vi } from "vite-plus/test";

import type { FeatureContract, TopicDefinition } from "../../src/bridge/define.ts";
import type { Feature } from "../../src/bridge/implement.ts";
import { createBridgeServer } from "../../src/bridge/server.ts";
import { chatsContract } from "../../src/features/chats/contract.ts";
import { chatsFeature } from "../../src/features/chats/feature.ts";
import { resetSavedProjectIconsForTests } from "../../src/persistence/savedProjectIcons.ts";
import { createPhoneCore, type PhoneCore } from "../../src/runtime.ts";
import { createFakeWidgetDevice } from "./fakeWidgetDevice.ts";
import { createTestClientCache } from "./clientCache.ts";
import { eventually } from "./eventually.ts";
import { createBridgeClient } from "./fakeHost.ts";
import { createFakeHubDevice } from "./fakeHubHost.ts";
import { createFakeNotifications } from "./fakeNotifications.ts";

type Fields = Readonly<Record<string, unknown>>;

export const STUDIO = EnvironmentId.make("studio");
export const LAPTOP = EnvironmentId.make("laptop");
/** The tests' clock starts here. */
export const NOW = Date.UTC(2026, 0, 14, 10);
export const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
export const rowId = (threadId: string, environmentId: EnvironmentIdType = STUDIO) =>
  scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(threadId)));

const decodeShell = Schema.decodeUnknownSync(OrchestrationShellSnapshot);
const MODEL = { instanceId: "codex", model: "gpt-5" };

export const project = (id: string, title: string, fields: Fields = {}) => ({
  id,
  title,
  workspaceRoot: `/work/${title}`,
  defaultModelSelection: MODEL,
  scripts: [],
  createdAt: minutesAgo(900),
  updatedAt: minutesAgo(900),
  ...fields,
});

export const running = (threadId: string) => ({
  session: {
    threadId,
    status: "running",
    providerName: "codex",
    providerInstanceId: "codex",
    activeTurnId: "turn-1",
    lastError: null,
    updatedAt: minutesAgo(1),
  },
  latestTurn: {
    turnId: "turn-1",
    state: "running",
    requestedAt: minutesAgo(1),
    startedAt: minutesAgo(1),
    completedAt: null,
    assistantMessageId: null,
  },
});

export const thread = (id: string, fields: Fields = {}) => ({
  id,
  projectId: "ryco",
  title: `Chat ${id}`,
  modelSelection: MODEL,
  runtimeMode: "full-access",
  branch: "main",
  worktreePath: null,
  latestTurn: null,
  createdAt: minutesAgo(60),
  updatedAt: minutesAgo(5),
  latestUserMessageAt: minutesAgo(5),
  session: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  ...fields,
});

function serverConfig(environmentId: EnvironmentIdType, label: string): ServerConfig {
  return {
    environment: {
      environmentId,
      label,
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        projectIcons: true,
        threadTriage: true,
        threadSettlement: true,
        threadSidebarUndo: true,
        threadSnooze: true,
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-session-token"],
      sessionCookieName: "ryco_session",
    },
    cwd: "/work",
    keybindingsConfigPath: "/work/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/work/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
  };
}

/** The chats feature over the real bridge, stores and rules, with machines in memory. */
export const startChatsHost = (
  storage?: Map<string, string>,
  clientCache?: ReturnType<typeof createTestClientCache>,
) => startMachinesHost(chatsContract, chatsFeature, { storage, clientCache });

/** One feature over the real bridge, stores and rules, with machines in memory. */
export async function startMachinesHost<Contract extends FeatureContract>(
  contract: Contract,
  feature: (core: PhoneCore) => Feature,
  options: {
    readonly storage?: Map<string, string> | undefined;
    readonly clientCache?: ReturnType<typeof createTestClientCache> | undefined;
    /** What the machines answer besides commands and icons, by method group. */
    readonly api?: Fields;
    /** In front and online for good, unless a test says otherwise. */
    readonly appLifecycle?: AppLifecycleService;
    /** Runs once the saved machines are read. */
    readonly start?: (core: PhoneCore) => () => void;
    /** Features next to this one, read with `openTopic`. */
    readonly others?: (core: PhoneCore) => ReadonlyArray<Feature>;
  } = {},
) {
  type Topics = Contract["topics"];
  const storage = options.storage ?? new Map<string, string>();
  const clientCache = options.clientCache ?? createTestClientCache();
  const crashLog: { text: string | null } = { text: null };
  resetWsConnectionStateForTests();
  resetEnvironmentServerConfigsForTests();
  clearAllProjectIconCaches();
  resetSavedProjectIconsForTests();
  useStore.setState(useStore.getInitialState(), true);

  const kv = {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key),
  };
  const lifecycleListeners = new Set<Parameters<AppLifecycleService["subscribe"]>[0]>();
  const scheduleFrame = (callback: () => void) => queueMicrotask(callback);
  const core = createPhoneCore({
    config: { clientMode: "standard" },
    httpClient: { fetch: () => Promise.reject(new Error("No network.")) },
    socket: { webSocketConstructor: () => ({}) },
    appLifecycle: options.appLifecycle ?? {
      isForeground: () => true,
      isOnline: () => true,
      subscribe: (listener) => {
        lifecycleListeners.add(listener);
        return () => lifecycleListeners.delete(listener);
      },
    },
    kv,
    openClientCache: async () => clientCache,
    secretKV: { get: async () => null, set: async () => true, remove: async () => undefined },
    frameScheduler: { scheduleFrame },
    now: () => performance.now(),
    hub: createFakeHubDevice(),
    notifications: createFakeNotifications(),
    widgets: createFakeWidgetDevice(),
    randomUUID: () => crypto.randomUUID(),
    crashLog: {
      read: async () => crashLog.text,
      write: async (text) => {
        crashLog.text = text;
      },
    },
    remoteFrames: { show: () => undefined },
    attachmentFiles: {
      readDataUrl: () => Promise.reject(new Error("No files.")),
      save: () => Promise.reject(new Error("No files.")),
      upload: () => Promise.reject(new Error("No files.")),
      keepOnly: async () => undefined,
    },
  });
  const { catalog, driver } = core.registry;
  const { supervisor } = driver;
  await catalog.waitForHydration();
  const stopsSaved = [core.savedContent.start(), core.groupChoices.start()];
  const stop = options.start?.(core);

  const dispatchCommand = vi.fn(async (_command: Fields): Promise<unknown> => ({ sequence: 2 }));
  const readIcon = vi.fn();
  const machine: Fields = {
    orchestration: { dispatchCommand },
    projects: { readIcon },
    ...options.api,
  };
  const client = new Proxy({} as WsRpcClient, {
    get: (_target, name) => Reflect.get(machine, name) ?? {},
  });
  const online = new Map<EnvironmentIdType, EnvironmentConnection>();
  vi.spyOn(supervisor, "read").mockImplementation((id) => online.get(id) ?? null);
  vi.spyOn(supervisor, "list").mockImplementation(() => [...online.values()]);
  const release = vi.fn();
  const retain = vi
    .spyOn(supervisor, "retainThreadDetailSubscription")
    .mockImplementation(() => release);

  const bridge = createBridgeClient();
  const logged: unknown[] = [];
  const server = createBridgeServer({
    features: [feature(core), ...(options.others?.(core) ?? [])],
    send: bridge.send,
    scheduleFrame,
    onSignal: () => undefined,
    onServiceReply: () => undefined,
    epoch: "test",
    contracts: {},
    logError: (text, error) => logged.push(text, error),
    validateOutput: true,
  });
  bridge.connect(server.receive);

  const setConnected = (
    environmentId: EnvironmentIdType,
    connected: boolean,
    role: "owner" | "client" = "owner",
    source: "manual" | "hub-hosted" = "manual",
  ) => {
    const metadata = { environmentId, recordGlobal: false };
    if (connected) {
      const generation = {};
      const target = { httpBaseUrl: "http://127.0.0.1:9/", wsBaseUrl: "ws://127.0.0.1:9/" };
      const connection: Partial<EnvironmentConnection> = {
        kind: "saved",
        environmentId,
        client,
        ensureBootstrapped: async () => undefined,
        knownEnvironment: { id: environmentId, label: environmentId, source, target },
        sessionReadiness: { read: () => true, subscribe: () => () => undefined },
        shellSnapshotReadiness: { read: () => generation, subscribe: () => () => undefined },
      };
      online.set(environmentId, connection as EnvironmentConnection);
      recordWsConnectionOpened(metadata);
    } else {
      online.delete(environmentId);
      recordWsConnectionClosed({ code: 1006, reason: "" }, metadata);
    }
    catalog.runtimeStore.getState().patch(environmentId, {
      connectionState: connected ? "connected" : "disconnected",
      role,
    });
  };
  /** The socket is gone and the paired machine's connection stays, as while it tries again. */
  const setSocketOpen = (environmentId: EnvironmentIdType, isOpen: boolean) => {
    const metadata = { environmentId, recordGlobal: false };
    if (isOpen) recordWsConnectionOpened(metadata);
    else recordWsConnectionClosed({ code: 1006, reason: "" }, metadata);
    catalog.runtimeStore
      .getState()
      .patch(environmentId, { connectionState: isOpen ? "connected" : "disconnected" });
  };
  /** Pairs a machine; its list has not arrived yet. */
  const addMachine = (
    environmentId: EnvironmentIdType,
    label: string,
    role?: "owner" | "client",
    edit: (config: ServerConfig) => ServerConfig = (config) => config,
  ) => {
    catalog.registryStore.setState((state) => ({
      byId: {
        ...state.byId,
        [environmentId]: {
          environmentId,
          label,
          httpBaseUrl: "http://127.0.0.1:9/",
          wsBaseUrl: "ws://127.0.0.1:9/",
          createdAt: minutesAgo(900),
          lastConnectedAt: null,
        },
      },
    }));
    writeEnvironmentServerConfig(environmentId, edit(serverConfig(environmentId, label)));
    setConnected(environmentId, true, role);
  };
  /** Pairs a machine that is still paired after a relaunch. */
  const pairMachine = async (environmentId: EnvironmentIdType, label: string) => {
    addMachine(environmentId, label);
    await catalog.persistRecord(catalog.get(environmentId)!);
  };
  let sequence = 0;
  /** A machine's whole list arrives. */
  const sync = (
    threads: ReadonlyArray<Fields>,
    {
      environmentId = STUDIO,
      projects = [project("ryco", "ryco")],
      worktrees = [],
    }: {
      readonly environmentId?: EnvironmentIdType;
      readonly projects?: ReadonlyArray<Fields>;
      readonly worktrees?: ReadonlyArray<Fields>;
    } = {},
  ) => {
    sequence += 1;
    const shell = decodeShell({
      snapshotSequence: sequence,
      updatedAt: minutesAgo(0),
      projects,
      worktrees,
      threads,
    });
    useStore.setState((state) => syncServerShellSnapshot(state, shell, environmentId));
    core.savedContent.markChanged(environmentId);
  };

  const openTopic = <Topic extends TopicDefinition>(name: string, params: unknown) => {
    const id = bridge.subscribe(name, params);
    return {
      read: () => bridge.value<Topic>(id),
      /** The changes sent since the snapshot. */
      deltas: () => bridge.received.filter((sent) => sent.kind === "delta" && sent.id === id),
      close: () => bridge.post({ type: "unsubscribe", id }),
    };
  };
  const open = <Key extends keyof Topics & string>(
    topic: Key,
    params: Topics[Key]["params"]["Type"],
  ) => openTopic<Topics[Key] & TopicDefinition>(`${contract.name}.${topic}`, params);

  return {
    storage,
    crashLog,
    core,
    until: bridge.until,
    openTopic,
    runCommand: bridge.run,
    clientCache,
    preferences: core.preferences,
    logged,
    dispatchCommand,
    readIcon,
    retain,
    release,
    addMachine,
    pairMachine,
    /** The app leaves the front, which writes down what waits. */
    leaveFront: () => {
      for (const listener of [...lifecycleListeners]) listener("background");
    },
    /** What the last run saved is on screen, or nothing was. */
    launched: () => eventually(() => expect(core.savedContent.launched.read()).toBe(true)),
    sync,
    setConnected,
    setSocketOpen,
    /** The machine went away: its last list stays, as a saved copy. */
    goOffline: (environmentId: EnvironmentIdType) => {
      setConnected(environmentId, false);
      useStore.setState((state) =>
        demoteEnvironmentStateToCachedSnapshot(state, environmentId, Date.now()),
      );
    },
    open,
    run: (command: keyof Contract["commands"] & string, payload: Fields = {}) =>
      bridge.run(`${contract.name}.${command}`, payload),
    /** What the machines were asked to do. */
    commands: () => dispatchCommand.mock.calls.map(([sent]) => sent),
    dispose: () => {
      server.dispose();
      stop?.();
      for (const stopSaved of stopsSaved) stopSaved();
    },
  };
}
