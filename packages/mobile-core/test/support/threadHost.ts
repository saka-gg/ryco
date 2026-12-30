import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import {
  recordWsConnectionClosed,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
  writeEnvironmentServerConfig,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import type { AppLifecycleEvent, AppLifecycleService } from "@ryco/client-runtime/platform";
import { useAgentControlStore } from "@ryco/client-runtime/state/agentControl";
import {
  demoteEnvironmentStateToCachedSnapshot,
  syncServerShellSnapshot,
  syncServerThreadWindow,
  useStore,
} from "@ryco/client-runtime/state/threads";
import {
  DEFAULT_SERVER_SETTINGS,
  OrchestrationShellSnapshot,
  OrchestrationThread,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentControlProposalView,
  type ServerConfig,
} from "@ryco/contracts";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import type { TopicDefinition } from "../../src/bridge/define.ts";
import type { Feature } from "../../src/bridge/implement.ts";
import { createBridgeServer } from "../../src/bridge/server.ts";
import {
  threadComposerSeat,
  type ThreadComposerPort,
} from "../../src/features/thread/composerPort.ts";
import type { threadContract } from "../../src/features/thread/contract.ts";
import { reviewFeature } from "../../src/features/review/feature.ts";
import { sourceControlFeature } from "../../src/features/sourceControl/feature.ts";
import { threadFeature } from "../../src/features/thread/feature.ts";
import type { NotificationDevice } from "../../src/host/notificationDevice.ts";
import { createFakeWidgetDevice } from "./fakeWidgetDevice.ts";
import type { RemoteFrameSink } from "../../src/remoteScreens/remoteFrames.ts";
import { createPhoneCore, type PhoneCore } from "../../src/runtime.ts";
import { createTestClientCache } from "./clientCache.ts";
import { createBridgeClient } from "./fakeHost.ts";
import { createFakeHubDevice } from "./fakeHubHost.ts";
import { createFakeNotifications } from "./fakeNotifications.ts";

export const ENVIRONMENT = EnvironmentId.make("environment-1");
export const THREAD = "thread-1";
export const HERE = { environmentId: ENVIRONMENT, threadId: THREAD };
export const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

type Topics = (typeof threadContract)["topics"];
type Fields = Readonly<Record<string, unknown>>;

const decodeThread = Schema.decodeUnknownSync(OrchestrationThread);
const decodeShell = Schema.decodeUnknownSync(OrchestrationShellSnapshot);
const MODEL = { instanceId: "codex", model: "gpt-5" };

export const message = (id: string, role: string, text: string, fields: Fields = {}) => ({
  id,
  role,
  text,
  turnId: "turn-1",
  streaming: false,
  createdAt: at(1),
  updatedAt: at(1),
  ...fields,
});
export const activity = (id: string, kind: string, payload: unknown, fields: Fields = {}) => ({
  id,
  kind,
  payload,
  tone: "info",
  summary: kind,
  turnId: "turn-1",
  createdAt: at(2),
  ...fields,
});
export const turn = (state: string, fields: Fields = {}) => ({
  turnId: "turn-1",
  state,
  requestedAt: at(1),
  startedAt: at(1),
  completedAt: state === "running" ? null : at(9),
  assistantMessageId: null,
  ...fields,
});
export const session = (status: string, fields: Fields = {}) => ({
  threadId: THREAD,
  status,
  providerName: "codex",
  providerInstanceId: "codex",
  activeTurnId: status === "running" ? "turn-1" : null,
  lastError: null,
  updatedAt: at(1),
  ...fields,
});

const CONFIG: ServerConfig = {
  environment: {
    environmentId: ENVIRONMENT,
    label: "Studio",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.0.0-test",
    capabilities: {
      repositoryIdentity: true,
      threadSettlement: true,
      threadSnooze: true,
      usageLimitRecovery: true,
      secretRequests: true,
      userActionRequests: true,
      conversationRevert: true,
      filesRevert: true,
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
  providers: [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: at(0),
      models: [],
      slashCommands: [],
      skills: [],
    },
  ],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/work/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    agentControl: { ...DEFAULT_SERVER_SETTINGS.agentControl, enabled: true },
  },
};

/** What the machine answers; a test replaces the call it is about. */
function createMachine() {
  return {
    orchestration: {
      dispatchCommand: vi.fn(async (_command: Fields) => ({ sequence: 1 })),
      getMessageText: vi.fn(),
      getThreadWindow: vi.fn(),
      getActivityPayload: vi.fn(),
      searchThreadMessages: vi.fn(async (): Promise<ReadonlyArray<Fields>> => []),
      getThreadHistoryPage: vi.fn(),
      stopBackgroundTask: vi.fn(async () => ({})),
      messageBackgroundTask: vi.fn(async () => ({})),
    },
    textGeneration: { askSideQuestion: vi.fn(), cancelSideQuestion: vi.fn(async () => ({})) },
    chatAttachments: { readChunk: vi.fn() },
    sourceControl: { setPullRequestWatch: vi.fn(async (_input: Fields) => ({})) },
    threads: { answerSecretRequest: vi.fn(), answerUserActionRequest: vi.fn(), fork: vi.fn() },
    vcs: { refreshStatus: vi.fn(), onStatus: vi.fn(() => () => undefined) },
    projects: {
      writeFile: vi.fn(async () => ({})),
      readFileBinary: vi.fn(async () => ({
        relativePath: "a.png",
        dataBase64: "AQID",
        mimeType: "image/png",
        sizeBytes: 3,
      })),
    },
    terminal: {
      open: vi.fn(),
      write: vi.fn(async (_input: Fields) => undefined),
      resize: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
      restart: vi.fn(),
      close: vi.fn(async () => undefined),
      attachOutput: vi.fn(() => () => undefined),
      onEvent: vi.fn(() => () => undefined),
    },
    agentControl: {
      acceptProposal: vi.fn(async () => ({})),
      rejectProposal: vi.fn(async () => ({})),
      subscribeProposals: vi.fn(() => () => undefined),
    },
  };
}

/** The thread feature over the real bridge, stores and rules, with one machine in memory. */
export function startThreadHost(
  notifications: NotificationDevice = createFakeNotifications(),
  options: {
    /** Features beside the chat's. */
    readonly features?: (core: PhoneCore) => ReadonlyArray<Feature>;
    /** Groups of calls the machine answers beside `createMachine`'s. */
    readonly calls?: Fields;
  } = {},
) {
  resetWsConnectionStateForTests();
  useStore.setState(useStore.getInitialState(), true);
  useAgentControlStore.setState({ queueByEnvironmentId: {} });

  const storage = new Map<string, string>();
  const kv = {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key),
  };
  const scheduleFrame = (callback: () => void) => queueMicrotask(callback);
  let inFront = true;
  const lifecycleListeners = new Set<Parameters<AppLifecycleService["subscribe"]>[0]>();
  const showFrame = vi.fn<RemoteFrameSink["show"]>();
  const core = createPhoneCore({
    config: { clientMode: "standard" },
    httpClient: { fetch: () => Promise.reject(new Error("No network.")) },
    socket: { webSocketConstructor: () => ({}) },
    appLifecycle: {
      isForeground: () => inFront,
      isOnline: () => true,
      subscribe: (listener) => {
        lifecycleListeners.add(listener);
        return () => lifecycleListeners.delete(listener);
      },
    },
    kv,
    openClientCache: async () => createTestClientCache(),
    secretKV: { get: async () => null, set: async () => true, remove: async () => undefined },
    frameScheduler: { scheduleFrame },
    now: () => performance.now(),
    hub: createFakeHubDevice(),
    crashLog: { read: async () => null, write: async () => undefined },
    notifications,
    widgets: createFakeWidgetDevice(),
    remoteFrames: { show: showFrame },
    attachmentFiles: {
      readDataUrl: async () => "",
      save: async (name) => name,
      upload: async () => ({ status: 200, body: "{}" }),
      keepOnly: async () => undefined,
    },
    randomUUID: () => crypto.randomUUID(),
  });
  const { catalog, driver } = core.registry;
  const { supervisor } = driver;

  const machine = { ...createMachine(), ...options.calls };
  const client = new Proxy(machine, {
    get: (groups, name) => Reflect.get(groups, name) ?? {},
  }) as unknown as WsRpcClient;
  const generation = {};
  const connection = {
    kind: "saved",
    environmentId: ENVIRONMENT,
    client,
    knownEnvironment: { source: "manual" },
    shellSnapshotReadiness: { read: () => generation, subscribe: () => () => undefined },
  } as unknown as EnvironmentConnection;
  let online = false;
  const supervised = {
    release: vi.fn(),
    blur: vi.fn(),
    retain: vi.spyOn(supervisor, "retainThreadDetailSubscription"),
    focus: vi.spyOn(supervisor, "focusThreadDetailView"),
    loadOlder: vi.spyOn(supervisor, "loadOlderThreadHistory").mockResolvedValue(null),
    loadAround: vi.spyOn(supervisor, "loadThreadHistoryAroundMessage").mockResolvedValue(null),
  };
  supervised.retain.mockReturnValue(supervised.release);
  supervised.focus.mockReturnValue(supervised.blur);
  vi.spyOn(supervisor, "read").mockImplementation(() => (online ? connection : null));
  vi.spyOn(supervisor, "list").mockImplementation(() => (online ? [connection] : []));

  catalog.registryStore.setState({
    byId: {
      [ENVIRONMENT]: {
        environmentId: ENVIRONMENT,
        label: "Studio",
        httpBaseUrl: "http://127.0.0.1:9/",
        wsBaseUrl: "ws://127.0.0.1:9/",
        createdAt: at(0),
        lastConnectedAt: null,
      },
    },
  });
  writeEnvironmentServerConfig(ENVIRONMENT, { ...CONFIG });

  const bridge = createBridgeClient();
  const logged: unknown[] = [];
  const server = createBridgeServer({
    features: [
      threadFeature(core),
      reviewFeature(core),
      sourceControlFeature(core),
      ...(options.features?.(core) ?? []),
    ],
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

  const setConnected = (connected: boolean, role: "owner" | "client" = "owner") => {
    online = connected;
    const metadata = { environmentId: ENVIRONMENT, recordGlobal: false };
    if (connected) recordWsConnectionOpened(metadata);
    else recordWsConnectionClosed({ code: 1006, reason: "" }, metadata);
    catalog.runtimeStore.getState().patch(ENVIRONMENT, {
      connectionState: connected ? "connected" : "disconnected",
      role,
    });
  };

  let thread: Fields = {
    id: THREAD,
    projectId: "project-1",
    title: "Fix the build",
    modelSelection: MODEL,
    runtimeMode: "full-access",
    branch: "fix/build",
    worktreePath: null,
    latestTurn: null,
    createdAt: at(0),
    updatedAt: at(0),
    deletedAt: null,
    messages: [],
    activities: [],
    checkpoints: [],
    session: null,
  };
  let worktrees: ReadonlyArray<Fields> = [];
  /** The machine's thread list, with `others` like this chat, and the chat's window arrive. */
  const sync = (
    fields: Fields = {},
    {
      hasMoreBefore = false,
      others = [],
      ...lists
    }: { hasMoreBefore?: boolean; others?: Fields[]; worktrees?: Fields[] } = {},
  ) => {
    worktrees = lists.worktrees ?? worktrees;
    // An undefined field is one the machine's chat no longer has.
    thread = Object.fromEntries(
      Object.entries({ ...thread, ...fields }).filter(([, value]) => value !== undefined),
    );
    const shell = decodeShell({
      snapshotSequence: 1,
      updatedAt: at(0),
      projects: [
        {
          id: "project-1",
          title: "ryco",
          workspaceRoot: "/work/ryco",
          defaultModelSelection: MODEL,
          scripts: [],
          createdAt: at(0),
          updatedAt: at(0),
        },
      ],
      worktrees,
      threads: [thread, ...others.map((other) => ({ ...thread, ...other }))].map((listed) => ({
        latestUserMessageAt: at(1),
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        ...listed,
      })),
    });
    machine.orchestration.getThreadWindow.mockResolvedValue({ thread: decodeThread(thread) });
    const page = { oldestCursor: null, newestCursor: null, hasMoreBefore: false };
    useStore.setState((state) =>
      syncServerThreadWindow(
        syncServerShellSnapshot(state, { ...shell, archivedThreadStubs: [] }, ENVIRONMENT),
        {
          snapshotSequence: 1,
          thread: decodeThread(thread),
          history: {
            messages: { ...page, hasMoreBefore },
            activities: page,
            checkpoints: page,
            proposedPlans: page,
          },
        },
        ENVIRONMENT,
      ),
    );
  };

  setConnected(true);
  sync();

  const open = <Key extends keyof Topics & string>(topic: Key, params: Fields = {}) => {
    const id = bridge.subscribe(`thread.${topic}`, { ...HERE, ...params });
    return {
      read: () => bridge.value<Topics[Key] & TopicDefinition>(id),
      /** The deltas sent since the snapshot. */
      deltas: () => bridge.received.filter((sent) => sent.kind === "delta" && sent.id === id),
      close: () => bridge.post({ type: "unsubscribe", id }),
    };
  };

  return {
    core,
    bridge,
    /** The pictures handed to the native views. */
    showFrame,
    machine,
    supervised,
    logged,
    received: bridge.received,
    setConnected,
    sync,
    open,
    run: (command: string, payload: Fields = {}) =>
      bridge.run(`thread.${command}`, { ...HERE, ...payload }),
    /** The phone's app goes to the background, comes back, or hears of the network. */
    lifecycle: (event: AppLifecycleEvent) => {
      if (event === "foreground" || event === "background") inFront = event === "foreground";
      for (const listener of [...lifecycleListeners]) listener(event);
    },
    /** The socket closes or opens again under a connection that stays the same one. */
    setSocketOpen: (isOpen: boolean) =>
      catalog.runtimeStore.getState().patch(ENVIRONMENT, {
        connectionState: isOpen ? "connected" : "disconnected",
      }),
    /** The machine went away: its last state stays, as a saved copy. */
    goOffline: () => {
      setConnected(false);
      useStore.setState((state) =>
        demoteEnvironmentStateToCachedSnapshot(state, ENVIRONMENT, Date.now()),
      );
    },
    setConfig: (change: (config: ServerConfig) => ServerConfig) =>
      writeEnvironmentServerConfig(ENVIRONMENT, change(CONFIG)),
    showProposals: (active: ReadonlyArray<AgentControlProposalView>) =>
      useAgentControlStore.getState().applyStreamEvent(ENVIRONMENT, {
        version: 1,
        type: "snapshot",
        queue: { revision: 1, active, recent: [] },
      }),
    connectComposer: (port: Partial<ThreadComposerPort>) =>
      threadComposerSeat(core).connect<unknown>({
        subscribe: () => () => undefined,
        sendBusy: () => false,
        pendingMessages: () => undefined,
        isSending: () => false,
        queueText: () => true,
        stagedModelSelection: () => null,
        returned: {
          heldAttachments: () => [],
          refuse: () => null,
          load: async () => null,
          hold: () => undefined,
        },
        ...port,
      }),
    /** What the machine was asked to do. */
    commands: () => machine.orchestration.dispatchCommand.mock.calls.map(([sent]) => sent),
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    dispose: () => server.dispose(),
  };
}
