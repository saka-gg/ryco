import {
  recordWsConnectionAttempt,
  recordWsConnectionClosed,
  recordWsConnectionOpened,
  resetEnvironmentServerConfigsForTests,
  resetWsConnectionStateForTests,
  writeEnvironmentServerConfig,
} from "@ryco/client-runtime/rpc";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { ClientOrchestrationCommand, EnvironmentApi, ServerConfig } from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { vi } from "vite-plus/test";

import { overrideEnvironmentForTests } from "../../src/connection/environmentApis.ts";

const NOW = "2026-08-19T10:00:00.000Z";
let count = 0;

type CommandType = ClientOrchestrationCommand["type"];
type CommandOf<Type extends CommandType> = Extract<
  ClientOrchestrationCommand,
  { readonly type: Type }
>;

const select = (id: string, options: ReadonlyArray<string>, isDefault: string) => ({
  id,
  label: id,
  type: "select",
  options: options.map((value) => ({
    id: value,
    label: value.toUpperCase(),
    ...(value === isDefault ? { isDefault: true } : {}),
  })),
});

const provider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<string>,
  more: ReadonlyArray<ReturnType<typeof select>> = [],
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  supportsTurnSteering: true,
  supportsAskMode: true,
  skills: [{ name: "pdf", path: "/skills/pdf/SKILL.md", enabled: true, description: "Read PDFs" }],
  slashCommands: [{ name: "review", description: "Review the diff" }],
  models: models.map((slug) => ({
    slug,
    name: slug.toUpperCase(),
    capabilities: {
      optionDescriptors: [select("reasoningEffort", ["low", "medium", "high"], "medium"), ...more],
    },
  })),
});

/**
 * One chat on one connected machine, put into the shared stores the way a live connection fills
 * them. `node` is the machine's side: it records every command and answers as the test says.
 */
export function createFakeChat() {
  // The stores outlive a core, so every chat gets a machine of its own.
  count += 1;
  const environmentId = EnvironmentId.make(`environment-composer-${count}`);
  const threadId = ThreadId.make("thread-1");
  const label = `node-${count}`;
  let sequence = 1;
  let capabilities: Record<string, boolean> = {};
  let thread: Record<string, unknown> = {
    id: threadId,
    projectId: "project-1",
    title: "Fix the build",
    modelSelection: { instanceId: "codex-1", model: "gpt-a" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    worktreeId: null,
    manualStatusBucket: null,
    manualPosition: 0,
    latestTurn: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    messages: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
  };

  const dispatchCommand = vi.fn(async (_command: ClientOrchestrationCommand) => ({ sequence: 1 }));
  const searchEntries = vi.fn(async (_input: { readonly query: string }) => ({
    entries: [{ path: "src/app.ts", kind: "file", parentPath: "src" }],
    truncated: false,
  }));
  const api = {
    orchestration: { dispatchCommand },
    projects: {
      searchEntries,
      listEntries: async () => ({
        entries: [
          { path: "src", kind: "directory" },
          { path: "README.md", kind: "file" },
          { path: "src/app.ts", kind: "file", parentPath: "src" },
        ],
        truncated: false,
      }),
    },
    server: { prewarmProviderSession: vi.fn(async () => ({ status: "started" })) },
  } as unknown as EnvironmentApi;
  let unplug = overrideEnvironmentForTests(environmentId, api);

  const shell = (threads: ReadonlyArray<object> = []) =>
    useStore.getState().syncServerShellSnapshot(
      {
        snapshotSequence: sequence++,
        projects: [
          {
            id: "project-1",
            title: "App",
            workspaceRoot: "/work/app",
            defaultModelSelection: null,
            scripts: [],
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        worktrees: [],
        threads,
        updatedAt: NOW,
      } as never,
      environmentId,
    );
  let tokenSaving = false;
  const writeConfig = () =>
    writeEnvironmentServerConfig(environmentId, {
      environment: { capabilities },
      settings: { tokenSaving },
      providers: [
        provider("codex-1", "codex", ["gpt-a", "gpt-b"]),
        provider(
          "claude-1",
          "claudeAgent",
          ["opus"],
          [select("contextWindow", ["200k", "1m"], "1m")],
        ),
      ],
    } as unknown as ServerConfig);

  /** The machine's newest state of the chat arrives. */
  const update = (changes: Record<string, unknown>) => {
    thread = { ...thread, ...changes };
    useStore.getState().syncServerThreadDetail(thread as never, environmentId);
  };
  const connect = () => {
    recordWsConnectionAttempt(`wss://${label}.test`, { connectionLabel: label, environmentId });
    recordWsConnectionOpened({ connectionLabel: label, environmentId });
  };
  const session = (status: string, activeTurnId: string | null) => ({
    threadId,
    status,
    providerName: "codex",
    providerInstanceId: "codex-1",
    runtimeMode: "approval-required",
    activeTurnId,
    lastError: null,
    updatedAt: NOW,
  });

  writeConfig();
  connect();
  shell();
  update({});

  return {
    params: { environmentId, threadId },
    key: `${environmentId}:${threadId}`,
    dispatchCommand,
    searchEntries,
    session,
    update,
    /** The commands of one type the machine got. */
    commands: <Type extends CommandType>(type: Type) =>
      dispatchCommand.mock.calls
        .map(([command]) => command)
        .filter((command): command is CommandOf<Type> => command.type === type),
    allow: (names: ReadonlyArray<string>) => {
      capabilities = Object.fromEntries(names.map((name) => [name, true]));
      writeConfig();
    },
    setTokenSaving: (on: boolean) => {
      tokenSaving = on;
      writeConfig();
    },
    /** The machine lists its chats: this one and others like it. */
    listWith: (others: ReadonlyArray<Record<string, unknown>>) =>
      shell(
        [thread, ...others.map((other) => ({ ...thread, ...other }))].map((listed) => ({
          ...listed,
          latestUserMessageAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        })),
      ),
    startTurn: () =>
      update({
        latestTurn: {
          turnId: "turn-1",
          state: "running",
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: null,
          assistantMessageId: null,
        },
        session: session("running", "turn-1"),
      }),
    endTurn: () =>
      update({
        latestTurn: {
          turnId: "turn-1",
          state: "completed",
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: NOW,
          assistantMessageId: null,
        },
        session: session("ready", null),
      }),
    /** The rows on screen turn into saved ones: connected, but no current snapshot yet. */
    demote: () =>
      useStore.getState().demoteEnvironmentStateToCachedSnapshot(environmentId, Date.now()),
    disconnect: () => {
      unplug();
      recordWsConnectionClosed(
        { code: 1006, reason: "" },
        { connectionLabel: label, environmentId },
      );
    },
    reconnect: () => {
      unplug = overrideEnvironmentForTests(environmentId, api);
      connect();
      shell();
      update({});
    },
    dispose: () => {
      unplug();
      useStore.getState().removeEnvironmentState(environmentId);
      resetEnvironmentServerConfigsForTests();
      resetWsConnectionStateForTests();
    },
  };
}
