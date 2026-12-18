import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type EffectiveProjectPreferences,
  type EnvironmentApi,
  type ServerConfig,
  type ServerProvider,
} from "@ryco/contracts";
import { scopedProjectKey } from "@ryco/client-runtime/scoped";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

const navigate = vi.fn(async () => undefined);
const router = {
  state: { matches: [] as Array<{ params: Record<string, string> }> },
  navigate,
};
vi.mock("../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../env")>()),
  isElectron: true,
}));
vi.mock("../platform/desktopWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/desktopWorkspace")>()),
  readDesktopWorkspaceState: () => ({
    status: "ready",
    localEnvironmentId: localId,
    machines: [
      { environmentId: savedId, label: "Desktop", connectionState: "connecting", online: true },
    ],
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => router,
}));
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useClientSettingsHydrated: () => true,
  useSettings: (selector: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector(DEFAULT_CLIENT_SETTINGS),
  useUpdateSettings: () => vi.fn(),
  updateClientModelFavorites: vi.fn(),
  __resetClientSettingsPersistenceForTests: vi.fn(),
}));

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../environmentApi";
import {
  resetPrimaryEnvironmentDescriptorForTests,
  writePrimaryEnvironmentDescriptor,
} from "../environments/primary/context";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { resetNewDraftDefaultsCacheForTests } from "../hooks/newDraftDefaults";
import { resetServerStateForTests, setServerConfigSnapshot } from "../rpc/serverState";
import { selectEnvironmentState, useStore } from "../store";
import { toastManager } from "../components/ui/toastManager";
import { startNewThreadFromContext } from "../lib/chatThreadActions";

const canonicalId = EnvironmentId.make("environment-canonical");
const localId = EnvironmentId.make("environment-node-local");
const savedId = EnvironmentId.make("environment-saved");
const projectId = ProjectId.make("project-draft-defaults");

function config(environmentId: EnvironmentId): ServerConfig {
  return {
    environment: {
      environmentId,
      label: "Studio Mac",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        threadSettlement: false,
        projectPreferences: true,
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "ryco_session",
    },
    cwd: "/repo/project",
    keybindingsConfigPath: "/repo/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/repo/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, defaultAgentTokenMode: "balanced" },
  };
}

const effective: EffectiveProjectPreferences = {
  initialModelSelection: {
    value: { instanceId: ProviderInstanceId.make("codex"), model: "project-model" },
    source: "project",
  },
  defaultThreadEnvMode: { value: "worktree", source: "project" },
  worktreeBranchPrefix: { value: "tasks", source: "node" },
  runSetupScript: { value: false, source: "project" },
  worktreeRoot: { value: ".worktrees", source: "node" },
  overrides: {},
};

function NewDraft({ environmentId }: { environmentId: EnvironmentId }) {
  const { handleNewThread } = useNewThreadHandler();
  return (
    <button onClick={() => void handleNewThread({ environmentId, projectId })}>New draft</button>
  );
}

function providePrimaryApi(
  getConfig: () => Promise<ServerConfig>,
  getProjectPreferences: () => Promise<EffectiveProjectPreferences>,
) {
  __setEnvironmentApiOverrideForTests(canonicalId, {
    server: { getConfig, getProjectPreferences },
  } as unknown as EnvironmentApi);
}

function NewThreadFromRemote() {
  const { handleNewThread } = useNewThreadHandler();
  return (
    <button
      onClick={() =>
        void startNewThreadFromContext({
          activeThread: {
            environmentId: savedId,
            projectId,
            branch: "remote",
            worktreePath: "/remote/tree",
          },
          activeDraftThread: null,
          defaultProjectRef: null,
          defaultThreadEnvMode: "local",
          handleNewThread,
        })
      }
    >
      New thread
    </button>
  );
}

let mounted: Awaited<ReturnType<typeof render>> | null = null;
beforeEach(() => {
  localStorage.clear();
  navigate.mockClear();
  router.state.matches = [];
  useStore.setState({ activeEnvironmentId: null, environmentStateById: {} });
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    stickyModelSelectionByProvider: {},
    stickyActiveProvider: null,
  });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
  resetPrimaryEnvironmentDescriptorForTests();
  resetServerStateForTests();
  __resetEnvironmentApiOverridesForTests();
  resetNewDraftDefaultsCacheForTests();
});

describe("Desktop draft fallback", () => {
  it.each([true, false])(
    "warns and uses local defaults with a matching checkout available: %s",
    async (matching) => {
      const primary = config(canonicalId);
      writePrimaryEnvironmentDescriptor(primary.environment);
      setServerConfigSnapshot(primary);
      const preferences = vi.fn(async () => effective);
      providePrimaryApi(async () => primary, preferences);
      const toast = vi.spyOn(toastManager, "add");
      const localProjectId = ProjectId.make("local-checkout");
      const otherId = ProjectId.make("other");
      const shared = {
        name: "Shared",
        repositoryIdentity: {
          canonicalKey: "github.com/example/shared",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "https://github.com/example/shared.git",
          },
        },
        defaultModelSelection: null,
        scripts: [],
      };
      const empty = selectEnvironmentState(useStore.getState(), null);
      useStore.setState({
        environmentStateById: {
          [savedId]: {
            ...empty,
            projectIds: [projectId],
            projectById: {
              [projectId]: { ...shared, environmentId: savedId, id: projectId, cwd: "/remote" },
            },
          },
          [canonicalId]: {
            ...empty,
            projectIds: matching ? [otherId, localProjectId] : [otherId],
            projectById: {
              [otherId]: {
                ...shared,
                environmentId: canonicalId,
                id: otherId,
                name: "Other",
                cwd: "/other",
                repositoryIdentity: null,
              },
              [localProjectId]: {
                ...shared,
                environmentId: canonicalId,
                id: localProjectId,
                cwd: "/local",
              },
            },
          },
        },
      });
      mounted = await render(<NewThreadFromRemote />);
      await page.getByRole("button", { name: "New thread" }).click();
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "Desktop is not connected yet.",
          description: expect.stringContaining(matching ? "Shared" : "Other"),
        }),
      );
      const expectedId = matching ? localProjectId : otherId;
      expect(preferences).toHaveBeenCalledWith({ projectId: expectedId });
      expect(Object.values(useComposerDraftStore.getState().draftThreadsByThreadKey)).toMatchObject(
        [
          {
            environmentId: canonicalId,
            projectId: expectedId,
            branch: null,
            worktreePath: null,
            envMode: "worktree",
          },
        ],
      );
    },
  );

  it("opens a local chat when there are no local projects", async () => {
    const primary = { ...config(canonicalId), chats: { available: true, root: "/chats" } };
    writePrimaryEnvironmentDescriptor(primary.environment);
    setServerConfigSnapshot(primary);
    providePrimaryApi(
      async () => primary,
      async () => effective,
    );
    mounted = await render(<NewThreadFromRemote />);
    await page.getByRole("button", { name: "New thread" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    expect(useComposerDraftStore.getState().getPendingChatDraftSession(canonicalId)).toBeTruthy();
  });

  describe("when the node's relay refuses the draft", () => {
    const relayError = "SocketCloseError: 4401: Relay unavailable";
    const localProjectId = ProjectId.make("local-checkout");
    const refusingRelay = () => {
      // The connection stays registered while the relay keeps closing it.
      const refuse = vi.fn(async () => {
        throw new Error(relayError);
      });
      __setEnvironmentApiOverrideForTests(savedId, {
        server: { getConfig: refuse, getProjectPreferences: refuse },
      } as unknown as EnvironmentApi);
      const shared = {
        name: "Shared",
        repositoryIdentity: {
          canonicalKey: "github.com/example/shared",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "https://github.com/example/shared.git",
          },
        },
        defaultModelSelection: null,
        scripts: [],
      };
      const empty = selectEnvironmentState(useStore.getState(), null);
      useStore.setState({
        environmentStateById: {
          [savedId]: {
            ...empty,
            projectIds: [projectId],
            projectById: {
              [projectId]: { ...shared, environmentId: savedId, id: projectId, cwd: "/remote" },
            },
          },
          [canonicalId]: {
            ...empty,
            projectIds: [localProjectId],
            projectById: {
              [localProjectId]: {
                ...shared,
                environmentId: canonicalId,
                id: localProjectId,
                cwd: "/local",
              },
            },
          },
        },
      });
      return refuse;
    };

    it("opens the same project on this device and shows the relay error", async () => {
      const refuse = refusingRelay();
      const primary = config(canonicalId);
      writePrimaryEnvironmentDescriptor(primary.environment);
      setServerConfigSnapshot(primary);
      const preferences = vi.fn(async () => effective);
      providePrimaryApi(async () => primary, preferences);
      const toast = vi.spyOn(toastManager, "add");
      // No fallback option: a project's own New thread keeps the project, not the node.
      mounted = await render(<NewDraft environmentId={savedId} />);
      await page.getByRole("button", { name: "New draft" }).click();
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
      expect(refuse).toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "Desktop is unavailable.",
          description: `${relayError} Opening a draft in Shared on this device instead.`,
        }),
      );
      expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
      expect(preferences).toHaveBeenCalledWith({ projectId: localProjectId });
      expect(Object.values(useComposerDraftStore.getState().draftThreadsByThreadKey)).toMatchObject(
        [{ environmentId: canonicalId, projectId: localProjectId }],
      );
    });

    it("shows the relay error when no other device can take the draft", async () => {
      refusingRelay();
      const toast = vi.spyOn(toastManager, "add");
      mounted = await render(<NewDraft environmentId={savedId} />);
      await page.getByRole("button", { name: "New draft" }).click();
      await vi.waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "error",
            title: "Could not create a draft",
            description: relayError,
          }),
        ),
      );
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  it("keeps the connection error when there is no usable local target", async () => {
    const toast = vi.spyOn(toastManager, "add");
    mounted = await render(<NewThreadFromRemote />);
    await page.getByRole("button", { name: "New thread" }).click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          description: "Desktop is not connected yet. Try again in a moment.",
        }),
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("draft settings for canonical environment identities", () => {
  it.each([localId, canonicalId])(
    "creates a primary draft with project defaults when the config advertises %s",
    async (advertisedId) => {
      const primaryConfig = config(advertisedId);
      writePrimaryEnvironmentDescriptor({
        ...primaryConfig.environment,
        environmentId: canonicalId,
      });
      setServerConfigSnapshot(primaryConfig);
      const readPreferences = vi.fn(async () => effective);
      const readConfig = vi.fn(async () => primaryConfig);
      providePrimaryApi(readConfig, readPreferences);
      mounted = await render(<NewDraft environmentId={canonicalId} />);

      await page.getByRole("button", { name: "New draft" }).click();
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
      expect(readPreferences).toHaveBeenCalledWith({ projectId });
      // A non-hosted target's live config (kept current by its config stream)
      // stands in for a fresh `getConfig`; only the preferences read remains.
      expect(readConfig).not.toHaveBeenCalled();
      const draft = useComposerDraftStore
        .getState()
        .getDraftSessionByLogicalProjectKey(
          scopedProjectKey({ environmentId: canonicalId, projectId }),
        );
      expect(draft).toMatchObject({
        environmentId: canonicalId,
        envMode: "worktree",
        tokenMode: "balanced",
      });
      expect(
        useComposerDraftStore.getState().getComposerDraft(draft!.draftId)?.modelSelectionByProvider[
          ProviderInstanceId.make("codex")
        ],
      ).toMatchObject({
        model: "project-model",
      });
    },
  );

  it("uses the target connection's settings while another node's configuration is cached", async () => {
    const primaryConfig = config(localId);
    const savedConfig = config(savedId);
    writePrimaryEnvironmentDescriptor({ ...primaryConfig.environment, environmentId: canonicalId });
    setServerConfigSnapshot(primaryConfig);
    const readPrimaryConfig = vi.fn(async () => primaryConfig);
    const readSavedConfig = vi.fn(async () => ({
      ...savedConfig,
      settings: { ...savedConfig.settings, defaultAgentTokenMode: "aggressive" as const },
    }));
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: { getConfig: readPrimaryConfig },
    } as unknown as EnvironmentApi);
    __setEnvironmentApiOverrideForTests(savedId, {
      server: { getConfig: readSavedConfig, getProjectPreferences: async () => effective },
    } as unknown as EnvironmentApi);
    mounted = await render(<NewThreadFromRemote />);

    await page.getByRole("button", { name: "New thread" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    expect(readPrimaryConfig).not.toHaveBeenCalled();
    expect(readSavedConfig).toHaveBeenCalledOnce();
    expect(
      useComposerDraftStore
        .getState()
        .getDraftSessionByLogicalProjectKey(
          scopedProjectKey({ environmentId: savedId, projectId }),
        ),
    ).toMatchObject({ environmentId: savedId, tokenMode: "aggressive" });
  });

  it("waits for target settings before creating a draft", async () => {
    const targetConfig = config(localId);
    writePrimaryEnvironmentDescriptor({ ...targetConfig.environment, environmentId: canonicalId });
    let resolveConfig!: (config: ServerConfig) => void;
    const pendingConfig = new Promise<ServerConfig>((resolve) => {
      resolveConfig = resolve;
    });
    const readConfig = vi.fn(() => pendingConfig);
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: { getConfig: readConfig, getProjectPreferences: async () => effective },
    } as unknown as EnvironmentApi);
    mounted = await render(<NewDraft environmentId={canonicalId} />);
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(readConfig).toHaveBeenCalledOnce());
    expect(navigate).not.toHaveBeenCalled();
    expect(useComposerDraftStore.getState().draftThreadsByThreadKey).toEqual({});
    resolveConfig(targetConfig);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  });

  it("opens a repeat draft at once with the remembered defaults and applies the node's newer answer", async () => {
    const primaryConfig = config(canonicalId);
    writePrimaryEnvironmentDescriptor(primaryConfig.environment);
    setServerConfigSnapshot(primaryConfig);
    let answer: Promise<EffectiveProjectPreferences> = Promise.resolve(effective);
    const readPreferences = vi.fn(() => answer);
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: { getProjectPreferences: readPreferences },
    } as unknown as EnvironmentApi);
    mounted = await render(<NewDraft environmentId={canonicalId} />);
    const readDraft = () =>
      useComposerDraftStore
        .getState()
        .getDraftSessionByLogicalProjectKey(
          scopedProjectKey({ environmentId: canonicalId, projectId }),
        );

    // First draft: the node's answer is read before the draft opens.
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });

    // Second draft: it opens without waiting for the node, with the last answer.
    let resolveAnswer!: (value: EffectiveProjectPreferences) => void;
    answer = new Promise((resolve) => {
      resolveAnswer = resolve;
    });
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
    expect(readPreferences).toHaveBeenCalledTimes(2);
    expect(readDraft()).toMatchObject({ envMode: "worktree" });
    // The draft view mounting (its composer clears staged attachments) and
    // typing are not choices about the defaults.
    const draftId = readDraft()!.draftId;
    useComposerDraftStore.getState().clearPersistedAttachments(draftId);
    useComposerDraftStore.getState().setPrompt(draftId, "typed before the node answered");

    // The node's newer defaults replace the remembered ones on the untouched draft.
    resolveAnswer({
      ...effective,
      defaultThreadEnvMode: { value: "local", source: "project" },
      initialModelSelection: {
        value: { instanceId: ProviderInstanceId.make("codex"), model: "newer-model" },
        source: "project",
      },
    });
    await vi.waitFor(() => expect(readDraft()).toMatchObject({ envMode: "local" }));
    expect(
      useComposerDraftStore.getState().getComposerDraft(readDraft()!.draftId)
        ?.modelSelectionByProvider[ProviderInstanceId.make("codex")],
    ).toMatchObject({ model: "newer-model" });
  });

  it("never overwrites a choice made on the draft before the node answered", async () => {
    const primaryConfig = config(canonicalId);
    writePrimaryEnvironmentDescriptor(primaryConfig.environment);
    setServerConfigSnapshot(primaryConfig);
    let answer: Promise<EffectiveProjectPreferences> = Promise.resolve(effective);
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: { getProjectPreferences: vi.fn(() => answer) },
    } as unknown as EnvironmentApi);
    mounted = await render(<NewDraft environmentId={canonicalId} />);
    const readDraft = () =>
      useComposerDraftStore
        .getState()
        .getDraftSessionByLogicalProjectKey(
          scopedProjectKey({ environmentId: canonicalId, projectId }),
        );
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });

    let resolveAnswer!: (value: EffectiveProjectPreferences) => void;
    answer = new Promise((resolve) => {
      resolveAnswer = resolve;
    });
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
    // The user picks "local" themselves, then the node answers differently.
    useComposerDraftStore.getState().setDraftThreadContext(readDraft()!.draftId, {
      envMode: "local",
    });
    resolveAnswer({ ...effective, defaultThreadEnvMode: { value: "worktree", source: "node" } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readDraft()).toMatchObject({ envMode: "local" });
  });
  it("opens on the last-used provider instead of a signed-out built-in default", async () => {
    const provider = (driver: string, state: Partial<ServerProvider>): ServerProvider => ({
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-28T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      ...state,
    });
    const primaryConfig = {
      ...config(canonicalId),
      providers: [
        provider("codex", { status: "error", auth: { status: "unauthenticated" } }),
        provider("cursor", {}),
      ],
    };
    writePrimaryEnvironmentDescriptor(primaryConfig.environment);
    setServerConfigSnapshot(primaryConfig);
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: {
        getProjectPreferences: async () => ({
          ...effective,
          initialModelSelection: {
            value: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-terra" },
            source: "builtin",
          },
        }),
      },
    } as unknown as EnvironmentApi);
    const cursor = ProviderInstanceId.make("cursor");
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: { [cursor]: { instanceId: cursor, model: "composer-2" } },
      stickyActiveProvider: cursor,
    });
    mounted = await render(<NewDraft environmentId={canonicalId} />);
    await page.getByRole("button", { name: "New draft" }).click();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());

    const draft = useComposerDraftStore
      .getState()
      .getDraftSessionByLogicalProjectKey(
        scopedProjectKey({ environmentId: canonicalId, projectId }),
      );
    expect(useComposerDraftStore.getState().getComposerDraft(draft!.draftId)).toMatchObject({
      activeProvider: cursor,
      modelSelectionByProvider: { [cursor]: { instanceId: cursor, model: "composer-2" } },
    });
  });

  it("leaves a task's draft to its task when a new thread is opened from it", async () => {
    const primaryConfig = config(canonicalId);
    writePrimaryEnvironmentDescriptor(primaryConfig.environment);
    setServerConfigSnapshot(primaryConfig);
    __setEnvironmentApiOverrideForTests(canonicalId, {
      server: { getProjectPreferences: async () => effective },
    } as unknown as EnvironmentApi);
    const taskDraftId = DraftId.make("draft-task");
    const projectRef = { environmentId: canonicalId, projectId };
    useComposerDraftStore
      .getState()
      .createDetachedDraftSession(scopedProjectKey(projectRef), projectRef, taskDraftId, {
        threadId: ThreadId.make("thread-task"),
        envMode: "worktree",
        branch: "feature/parser",
        worktreePath: null,
        localTaskId: "task-1",
      });
    // On the task's draft, New thread for the same project.
    router.state.matches = [{ params: { draftId: taskDraftId } }];
    mounted = await render(<NewDraft environmentId={canonicalId} />);
    await page.getByRole("button", { name: "New draft" }).click();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
    const projectDraft = useComposerDraftStore
      .getState()
      .getDraftSessionByLogicalProjectKey(scopedProjectKey(projectRef));
    expect(projectDraft?.draftId).not.toBe(taskDraftId);
    expect(projectDraft?.localTaskId ?? null).toBeNull();
    expect(navigate).toHaveBeenCalledWith({
      to: "/draft/$draftId",
      params: { draftId: projectDraft!.draftId },
    });
    expect(useComposerDraftStore.getState().getDraftSession(taskDraftId)).toMatchObject({
      localTaskId: "task-1",
      branch: "feature/parser",
    });
  });
});
