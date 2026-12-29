import "../../index.css";

import {
  type AuthAccessStreamEvent,
  type AuthAccessSnapshot,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  defaultInstanceIdForDriver,
  EnvironmentId,
  type DesktopBridge,
  type DesktopUpdateState,
  type LocalApi,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
  type SourceControlDiscoveryResult,
} from "@ryco/contracts";
import { DateTime, Option } from "effect";
import { page, userEvent } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { __resetLocalApiForTests } from "../../localApi.testSupport";
import { AppAtomRegistryProvider, resetAppAtomRegistryForTests } from "../../rpc/atomRegistry";
import { resetServerStateForTests, setServerConfigSnapshot } from "../../rpc/serverState";
import { useUiStateStore } from "../../uiStateStore";
import { syncDocumentPresentationTier } from "../../lib/presentationTier";
import { useTierOverrideStore } from "../../tierOverrideStore";
import { SettingsEditingScopeProvider, SettingsTargetProvider } from "../../settingsTarget";
import { DEFAULT_CLIENT_SETTINGS } from "@ryco/contracts/settings";
import { AddDeviceSettings } from "./hub/AddDeviceSettings";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { HubSection } from "./HubSection";
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";
import { ProvidersSettingsPanel } from "./ProvidersSettingsPanel";
import { requestProviderEditor, useProviderEditorRequest } from "./providerEditorRequest";
import { SourceControlPreferences } from "./SourceControlPreferences";
import { ComposerSettings } from "./ComposerSettings";
import { ChatWidthSetting } from "./ChatWidthSetting";
import { isMacPlatform } from "../../lib/utils";
import { useState } from "react";
import { applyServerSettingsPatch } from "@ryco/shared/serverSettings";
import { WorktreeSubmoduleEditor } from "./WorktreeSubmoduleSettings";
import { WorktreeRootEditor } from "./WorktreeRootSettings";
import { ProjectScopeSelect } from "./ProjectDefaultsSection";
import { GeneralSettingsPanel } from "./SettingsPanels";
import { PAIRING_LINK_TARGET_ID, type SettingsSearchTarget } from "./settingsSearchReveal";
import { useSettingsSubsections } from "./useSettingsSubsections";
import { desktopRelaunchScheduler } from "./useDesktopRelaunchGuard";
import { useStore } from "../../store";
import { SourceControlSettingsPanel } from "./SourceControlSettings";

const WORKTREE_PROJECTS = [
  { id: "projectA", title: "Project A" },
  { id: "projectB", title: "Project B" },
];

const authAccessHarness = vi.hoisted(() => {
  type Snapshot = AuthAccessSnapshot;
  let snapshot: Snapshot = {
    pairingLinks: [],
    clientSessions: [],
  };
  let revision = 1;
  const listeners = new Set<(event: AuthAccessStreamEvent) => void>();

  const emitEvent = (event: AuthAccessStreamEvent) => {
    for (const listener of listeners) {
      listener(event);
    }
  };

  return {
    reset() {
      snapshot = {
        pairingLinks: [],
        clientSessions: [],
      };
      revision = 1;
      listeners.clear();
    },
    setSnapshot(next: Snapshot) {
      snapshot = next;
    },
    emitSnapshot() {
      emitEvent({
        version: 1 as const,
        revision,
        type: "snapshot" as const,
        payload: snapshot,
      });
      revision += 1;
    },
    emitEvent,
    listenerCount: () => listeners.size,
    emitPairingLinkUpserted(pairingLink: Snapshot["pairingLinks"][number]) {
      emitEvent({
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: pairingLink,
      });
      revision += 1;
    },
    emitPairingLinkRemoved(id: string) {
      emitEvent({
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id },
      });
      revision += 1;
    },
    emitClientUpserted(clientSession: Snapshot["clientSessions"][number]) {
      emitEvent({
        version: 1,
        revision,
        type: "clientUpserted",
        payload: clientSession,
      });
      revision += 1;
    },
    emitClientRemoved(sessionId: string) {
      emitEvent({
        version: 1,
        revision,
        type: "clientRemoved",
        payload: {
          sessionId: AuthSessionId.make(sessionId),
        },
      });
      revision += 1;
    },
    subscribe(listener: (event: AuthAccessStreamEvent) => void) {
      listeners.add(listener);
      listener({
        version: 1,
        revision: 1,
        type: "snapshot",
        payload: snapshot,
      });
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

const mockConnectDesktopSshEnvironment = vi.hoisted(() => vi.fn());
const activeDesktopTurns = vi.hoisted(() => ({ count: 0 as number | null }));

vi.mock("../../desktopRelaunchGuard.logic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../desktopRelaunchGuard.logic")>()),
  countActiveDesktopTurns: () => activeDesktopTurns.count,
}));
const mockUpdateEnvironmentServerSettings = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const originalNavigatorPlatform = navigator.platform;

// The saved-machine switch reaches the real runtime the mock above stands in for.
vi.mock("../../environments/runtime/savedEnvironmentSwitch", () => ({
  setSavedEnvironmentEnabled: vi.fn(),
}));

vi.mock("../../environments/runtime", () => {
  const primaryConnection = {
    kind: "primary" as const,
    knownEnvironment: {
      id: "environment-local",
      label: "Local environment",
      source: "manual" as const,
      environmentId: EnvironmentId.make("environment-local"),
      target: {
        httpBaseUrl: "http://localhost:3000",
        wsBaseUrl: "ws://localhost:3000",
      },
    },
    environmentId: EnvironmentId.make("environment-local"),
    client: {
      server: {
        subscribeAuthAccess: (listener: Parameters<typeof authAccessHarness.subscribe>[0]) =>
          authAccessHarness.subscribe(listener),
        getAdvertisedEndpoints: async () => [],
      },
    },
    ensureBootstrapped: async () => undefined,
    reconnect: async () => undefined,
    dispose: async () => undefined,
  };

  return {
    getEnvironmentHttpBaseUrl: () => "http://localhost:3000",
    getSavedEnvironmentRecord: () => null,
    getSavedEnvironmentRuntimeState: () => null,
    hasSavedEnvironmentRegistryHydrated: () => true,
    listSavedEnvironmentRecords: () => [],
    resetSavedEnvironmentRegistryStoreForTests: () => undefined,
    resetSavedEnvironmentRuntimeStoreForTests: () => undefined,
    resolveEnvironmentHttpUrl: (_environmentId: unknown, path: string) =>
      new URL(path, "http://localhost:3000").toString(),
    waitForSavedEnvironmentRegistryHydration: async () => undefined,
    addSavedEnvironment: vi.fn(),
    connectPrimaryEnvironment: () => primaryConnection,
    connectDesktopWorkspaceEnvironment: vi.fn(),
    connectDesktopSshEnvironment: mockConnectDesktopSshEnvironment,
    disconnectPrimaryEnvironment: vi.fn(),
    disconnectSavedEnvironment: vi.fn(),
    ensureEnvironmentConnectionBootstrapped: async () => undefined,
    getPrimaryEnvironmentConnection: () => primaryConnection,
    readEnvironmentConnection: () => primaryConnection,
    reconnectSavedEnvironment: vi.fn(),
    removeSavedEnvironment: vi.fn(),
    requireEnvironmentConnection: () => primaryConnection,
    resetEnvironmentServiceForTests: () => undefined,
    startEnvironmentConnectionService: () => undefined,
    subscribeEnvironmentConnections: () => () => {},
    updateEnvironmentServerSettings: mockUpdateEnvironmentServerSettings,
    // Stores with nothing saved; shared settings rows read them outside React too.
    useSavedEnvironmentRegistryStore: Object.assign(
      (selector: (state: { byId: Record<string, never> }) => unknown) => selector({ byId: {} }),
      { getState: () => ({ byId: {} }), subscribe: () => () => undefined },
    ),
    useSavedEnvironmentRuntimeStore: Object.assign(
      (selector: (state: { byId: Record<string, never> }) => unknown) => selector({ byId: {} }),
      { getState: () => ({ byId: {} }), subscribe: () => () => undefined },
    ),
  };
});

function createBaseServerConfig(): ServerConfig {
  return {
    environment: {
      environmentId: EnvironmentId.make("environment-local"),
      label: "Local environment",
      platform: { os: "darwin" as const, arch: "arm64" as const },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        threadSettlement: false,
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie", "bearer-session-token"],
      sessionCookieName: "ryco_session",
    },
    cwd: "/repo/project",
    keybindingsConfigPath: "/repo/project/.ryco-keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: ["cursor"],
    observability: {
      logsDirectoryPath: "/repo/project/.ryco/logs",
      localTracingEnabled: true,
      otlpTracesUrl: "http://localhost:4318/v1/traces",
      otlpTracesEnabled: true,
      otlpMetricsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
  };
}

function createOutdatedProvider(driver: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-05-04T10:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      message: "Update available.",
      checkedAt: "2026-05-04T10:00:00.000Z",
      updateCommand: "npm install -g openai/codex@latest",
      canUpdate: true,
    },
  };
}

function makeUtc(value: string) {
  return DateTime.makeUnsafe(Date.parse(value));
}

function makePairingLink(input: {
  readonly id: string;
  readonly credential: string;
  readonly role: "owner" | "client";
  readonly subject: string;
  readonly label?: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}): AuthAccessSnapshot["pairingLinks"][number] {
  return {
    ...input,
    createdAt: makeUtc(input.createdAt),
    expiresAt: makeUtc(input.expiresAt),
  };
}

function makeClientSession(input: {
  readonly sessionId: string;
  readonly subject: string;
  readonly role: "owner" | "client";
  readonly method: "browser-session-cookie";
  readonly client?: {
    readonly label?: string;
    readonly ipAddress?: string;
    readonly userAgent?: string;
    readonly deviceType?: "desktop" | "mobile" | "tablet" | "bot" | "unknown";
    readonly os?: string;
    readonly browser?: string;
  };
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastConnectedAt?: string | null;
  readonly connected: boolean;
  readonly current: boolean;
}): AuthAccessSnapshot["clientSessions"][number] {
  return {
    ...input,
    client: {
      deviceType: "unknown",
      ...input.client,
    },
    sessionId: AuthSessionId.make(input.sessionId),
    issuedAt: makeUtc(input.issuedAt),
    expiresAt: makeUtc(input.expiresAt),
    lastConnectedAt:
      input.lastConnectedAt === undefined || input.lastConnectedAt === null
        ? null
        : makeUtc(input.lastConnectedAt),
  };
}

function installSettingsNativeApi(input?: {
  readonly updateSettings?: LocalApi["server"]["updateSettings"];
  readonly setClientSettings?: LocalApi["persistence"]["setClientSettings"];
  readonly clientSettings?: Awaited<ReturnType<LocalApi["persistence"]["getClientSettings"]>>;
  readonly confirm?: LocalApi["dialogs"]["confirm"];
}) {
  const updateSettings =
    input?.updateSettings ??
    vi.fn<LocalApi["server"]["updateSettings"]>().mockResolvedValue(DEFAULT_SERVER_SETTINGS);
  const setClientSettings =
    input?.setClientSettings ??
    vi.fn<LocalApi["persistence"]["setClientSettings"]>().mockResolvedValue(undefined);
  window.nativeApi = {
    persistence: {
      getClientSettings: vi.fn().mockResolvedValue(input?.clientSettings ?? null),
      setClientSettings,
      getSavedEnvironmentRegistry: vi.fn().mockResolvedValue([]),
      setSavedEnvironmentRegistry: vi.fn().mockResolvedValue(undefined),
      getSavedEnvironmentSecret: vi.fn().mockResolvedValue(null),
      setSavedEnvironmentSecret: vi.fn().mockResolvedValue(true),
      removeSavedEnvironmentSecret: vi.fn().mockResolvedValue(undefined),
    },
    server: {
      getConfig: vi.fn().mockResolvedValue(createBaseServerConfig()),
      refreshProviders: vi.fn().mockResolvedValue({
        providers: [],
      }),
      upsertKeybinding: vi.fn().mockResolvedValue({
        keybindings: [],
      }),
      getSettings: vi.fn().mockResolvedValue(DEFAULT_SERVER_SETTINGS),
      updateSettings,
      discoverSourceControl: vi.fn().mockResolvedValue({
        versionControlSystems: [],
        sourceControlProviders: [],
      } satisfies SourceControlDiscoveryResult),
    },
    shell: {
      openInEditor: vi.fn().mockResolvedValue(undefined),
      openExternal: vi.fn().mockResolvedValue(undefined),
    },
    dialogs: {
      pickFolder: vi.fn().mockResolvedValue(null),
      confirm: input?.confirm ?? vi.fn().mockResolvedValue(false),
    },
    contextMenu: {
      show: vi.fn().mockResolvedValue(null),
    },
  } as unknown as LocalApi;
  return window.nativeApi;
}

const createDesktopBridgeStub = (overrides?: {
  readonly discoverSshHosts?: DesktopBridge["discoverSshHosts"];
  readonly serverExposureState?: Awaited<ReturnType<DesktopBridge["getServerExposureState"]>>;
  readonly advertisedEndpoints?: Awaited<ReturnType<DesktopBridge["getAdvertisedEndpoints"]>>;
  readonly setServerExposureMode?: DesktopBridge["setServerExposureMode"];
  readonly getHubLaunchConfig?: DesktopBridge["getHubLaunchConfig"];
  readonly setHubLaunchConfig?: DesktopBridge["setHubLaunchConfig"];
  readonly restartApp?: NonNullable<DesktopBridge["restartApp"]>;
  readonly getHostedIdentityState?: NonNullable<DesktopBridge["getHostedIdentityState"]>;
  readonly connectHostedIdentity?: NonNullable<DesktopBridge["connectHostedIdentity"]>;
  readonly disconnectHostedIdentity?: NonNullable<DesktopBridge["disconnectHostedIdentity"]>;
  readonly connectHostedGitHub?: NonNullable<DesktopBridge["connectHostedGitHub"]>;
  readonly disconnectHostedGitHub?: NonNullable<DesktopBridge["disconnectHostedGitHub"]>;
  readonly cancelHostedGitHubConnection?: NonNullable<
    DesktopBridge["cancelHostedGitHubConnection"]
  >;
  readonly confirm?: DesktopBridge["confirm"];
  readonly openExternal?: DesktopBridge["openExternal"];
}): DesktopBridge => {
  const idleUpdateState: DesktopUpdateState = {
    enabled: false,
    status: "idle",
    channel: "latest",
    currentVersion: "0.0.0-test",
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };

  return {
    getHubLaunchConfig:
      overrides?.getHubLaunchConfig ??
      (async () => ({
        enabled: false,
        origin: null,
        nodeName: null,
        allowFileSecretStore: false,
        fileSecretStoreFallbackSupported: true,
        hostedIdentitySupported: true,
      })),
    setHubLaunchConfig:
      overrides?.setHubLaunchConfig ?? vi.fn().mockResolvedValue({ relaunching: true }),
    ...(overrides?.restartApp === undefined ? {} : { restartApp: overrides.restartApp }),
    ...(overrides?.getHostedIdentityState === undefined
      ? {}
      : { getHostedIdentityState: overrides.getHostedIdentityState }),
    ...(overrides?.connectHostedIdentity === undefined
      ? {}
      : { connectHostedIdentity: overrides.connectHostedIdentity }),
    ...(overrides?.disconnectHostedIdentity === undefined
      ? {}
      : { disconnectHostedIdentity: overrides.disconnectHostedIdentity }),
    ...(overrides?.connectHostedGitHub === undefined
      ? {}
      : { connectHostedGitHub: overrides.connectHostedGitHub }),
    ...(overrides?.disconnectHostedGitHub === undefined
      ? {}
      : { disconnectHostedGitHub: overrides.disconnectHostedGitHub }),
    ...(overrides?.cancelHostedGitHubConnection === undefined
      ? {}
      : {
          cancelHostedGitHubConnection: overrides.cancelHostedGitHubConnection,
        }),
    getAppBranding: vi.fn().mockReturnValue(null),
    getLocalEnvironmentBootstrap: () => ({
      label: "Local environment",
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
      bootstrapToken: "desktop-bootstrap-token",
    }),
    getClientSettings: vi.fn().mockResolvedValue(null),
    setClientSettings: vi.fn().mockResolvedValue(undefined),
    getSavedEnvironmentRegistry: vi.fn().mockResolvedValue([]),
    setSavedEnvironmentRegistry: vi.fn().mockResolvedValue(undefined),
    getSavedEnvironmentSecret: vi.fn().mockResolvedValue(null),
    setSavedEnvironmentSecret: vi.fn().mockResolvedValue(true),
    removeSavedEnvironmentSecret: vi.fn().mockResolvedValue(undefined),
    discoverSshHosts: overrides?.discoverSshHosts ?? vi.fn().mockResolvedValue([]),
    ensureSshEnvironment: vi.fn().mockImplementation(async (target) => ({
      target,
      httpBaseUrl: "http://127.0.0.1:3774/",
      wsBaseUrl: "ws://127.0.0.1:3774/",
      pairingToken: "ssh-pairing-token",
    })),
    disconnectSshEnvironment: vi.fn().mockResolvedValue(undefined),
    fetchSshEnvironmentDescriptor: vi.fn().mockResolvedValue({
      environmentId: "environment-ssh",
      label: "SSH environment",
      platform: {
        os: "linux",
        arch: "x64",
      },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        threadSettlement: false,
      },
    }),
    bootstrapSshBearerSession: vi.fn().mockResolvedValue({
      authenticated: true,
      role: "owner",
      sessionMethod: "bearer-session-token",
      expiresAt: "2026-05-01T12:00:00.000Z",
      sessionToken: "ssh-bearer-token",
    }),
    fetchSshSessionState: vi.fn().mockResolvedValue({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie", "bearer-session-token"],
        sessionCookieName: "ryco_session",
      },
      role: "owner",
      sessionMethod: "bearer-session-token",
      expiresAt: "2026-05-01T12:00:00.000Z",
    }),
    issueSshWebSocketToken: vi.fn().mockResolvedValue({
      token: "ssh-ws-token",
      expiresAt: "2026-05-01T12:05:00.000Z",
    }),
    onSshPasswordPrompt: vi.fn(() => () => {}),
    resolveSshPasswordPrompt: vi.fn().mockResolvedValue(undefined),
    getServerExposureState: vi.fn().mockResolvedValue(
      overrides?.serverExposureState ?? {
        mode: "local-only",
        endpointUrl: null,
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
    ),
    setServerExposureMode:
      overrides?.setServerExposureMode ??
      vi.fn().mockImplementation(async (mode) => ({
        mode,
        endpointUrl: mode === "network-accessible" ? "http://192.168.1.44:3773" : null,
        advertisedHost: mode === "network-accessible" ? "192.168.1.44" : null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      })),
    setTailscaleServeEnabled: vi.fn().mockImplementation(async (input) => ({
      mode: overrides?.serverExposureState?.mode ?? "network-accessible",
      endpointUrl: overrides?.serverExposureState?.endpointUrl ?? "http://192.168.1.44:3773",
      advertisedHost: overrides?.serverExposureState?.advertisedHost ?? "192.168.1.44",
      tailscaleServeEnabled: input.enabled,
      tailscaleServePort: input.port ?? 443,
    })),
    getAdvertisedEndpoints: vi.fn().mockResolvedValue(overrides?.advertisedEndpoints ?? []),
    pickFolder: vi.fn().mockResolvedValue(null),
    confirm: overrides?.confirm ?? vi.fn().mockResolvedValue(false),
    setTheme: vi.fn().mockResolvedValue(undefined),
    showContextMenu: vi.fn().mockResolvedValue(null),
    openExternal: overrides?.openExternal ?? vi.fn().mockResolvedValue(true),
    onMenuAction: () => () => {},
    getUpdateState: vi.fn().mockResolvedValue(idleUpdateState),
    checkForUpdate: vi.fn().mockResolvedValue({ checked: false, state: idleUpdateState }),
    downloadUpdate: vi.fn().mockResolvedValue({
      accepted: false,
      completed: false,
      state: idleUpdateState,
    }),
    installUpdate: vi.fn().mockResolvedValue({
      accepted: false,
      completed: false,
      state: idleUpdateState,
    }),
    onUpdateState: () => () => {},
    respondToRemoteInstall: vi.fn().mockResolvedValue(idleUpdateState),
  };
};

describe("GeneralSettingsPanel observability", () => {
  let mounted:
    | (Awaited<ReturnType<typeof render>> & {
        cleanup?: () => Promise<void>;
        unmount?: () => Promise<void>;
      })
    | null = null;

  beforeEach(async () => {
    resetServerStateForTests();
    await __resetLocalApiForTests();
    localStorage.clear();
    useUiStateStore.setState({ defaultAdvertisedEndpointKey: null });
    authAccessHarness.reset();
    useTierOverrideStore.setState({ override: null });
    mockConnectDesktopSshEnvironment.mockReset();
    mockUpdateEnvironmentServerSettings.mockClear();
  });

  afterEach(async () => {
    if (mounted) {
      const teardown = mounted.cleanup ?? mounted.unmount;
      await teardown?.call(mounted).catch(() => {});
    }
    mounted = null;
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, "platform", {
      value: originalNavigatorPlatform,
      configurable: true,
    });
    Reflect.deleteProperty(window, "desktopBridge");
    Reflect.deleteProperty(window, "nativeApi");
    document.body.innerHTML = "";
    resetServerStateForTests();
    await __resetLocalApiForTests();
    authAccessHarness.reset();
    useTierOverrideStore.setState({ override: null });
    activeDesktopTurns.count = 0;
    desktopRelaunchScheduler.cancel();
  });

  function WorktreeSettingsHarness({
    disabled = false,
    olderNode = false,
  }: {
    disabled?: boolean;
    olderNode?: boolean;
  }) {
    const [projectId, setProjectId] = useState("");
    const [config, setConfig] = useState<ServerConfig>(() => ({
      ...createBaseServerConfig(),
      environment: {
        ...createBaseServerConfig().environment,
        capabilities: {
          ...createBaseServerConfig().environment.capabilities,
          ...(olderNode ? {} : { worktreeSubmoduleSettings: true }),
        },
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        worktreeRoot: "/volumes/default",
        projectWorktreeRoots: { projectA: "/volumes/project-a" },
      },
    }));
    mockUpdateEnvironmentServerSettings.mockImplementation(async (_environmentId, patch) => {
      if (patch.worktreeRoot === "relative/path")
        throw new Error(
          "Worktree root must be an absolute directory on this node or start with ~/.",
        );
      setConfig((current) => ({
        ...current,
        settings: applyServerSettingsPatch(current.settings, patch),
      }));
    });
    return (
      <AppAtomRegistryProvider>
        <SettingsTargetProvider
          value={{
            environmentId: config.environment.environmentId,
            nodeLabel: "Remote test node",
            serverConfig: config,
            primary: false,
            connected: true,
            canManage: !disabled,
          }}
        >
          <ProjectScopeSelect
            projects={WORKTREE_PROJECTS}
            value={projectId}
            onChange={setProjectId}
            disabled={disabled}
          />
          <WorktreeSubmoduleEditor
            projectId={projectId}
            projects={WORKTREE_PROJECTS}
            disabled={disabled}
          />
          <WorktreeRootEditor
            projectId={projectId}
            projects={WORKTREE_PROJECTS}
            disabled={disabled}
          />
        </SettingsTargetProvider>
      </AppAtomRegistryProvider>
    );
  }

  it("saves all submodule choices to the selected node and resets project inheritance", async () => {
    await page.viewport(1280, 800);
    mounted = await render(<WorktreeSettingsHarness />);
    const mode = page.getByRole("combobox", { name: "Worktree submodule initialization" });
    for (const [label, value] of [
      ["Top-level only", "top-level"],
      ["None", "none"],
      ["Recursive", "recursive"],
    ] as const) {
      await mode.click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await expect
        .poll(() => mockUpdateEnvironmentServerSettings.mock.calls.at(-1))
        .toEqual(["environment-local", { worktreeSubmodules: value }]);
      await expect.element(mode).toHaveTextContent(label);
    }
    await page.getByRole("combobox", { name: "Project default scope" }).click();
    await page.getByRole("option", { name: "Project A", exact: true }).click();
    await expect.element(mode).toMatchTextContent("Inherit");
    await mode.click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await expect
      .poll(() => mockUpdateEnvironmentServerSettings.mock.calls.at(-1))
      .toEqual(["environment-local", { projectWorktreeSubmodules: { projectA: "none" } }]);
    await mode.click();
    await page.getByRole("option", { name: "Inherit", exact: true }).click();
    await expect
      .poll(() => mockUpdateEnvironmentServerSettings.mock.calls.at(-1))
      .toEqual(["environment-local", { projectWorktreeSubmodules: { projectA: null } }]);
    await expect.element(mode).toMatchTextContent("Inherit");
  });

  it("keeps submodule settings disabled for unavailable mutation authority", async () => {
    mounted = await render(<WorktreeSettingsHarness disabled />);
    await expect
      .element(page.getByRole("combobox", { name: "Worktree submodule initialization" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("combobox", { name: "Project default scope" }))
      .toBeDisabled();
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();
  });

  it("guards submodule settings when an older node would ignore the patch", async () => {
    mounted = await render(<WorktreeSettingsHarness olderNode />);
    mockUpdateEnvironmentServerSettings.mockImplementation(async () => DEFAULT_SERVER_SETTINGS);
    await expect
      .element(page.getByRole("combobox", { name: "Worktree submodule initialization" }))
      .toBeDisabled();
    await expect
      .element(
        page.getByText("This node does not support configurable submodules.", { exact: false }),
      )
      .toBeVisible();
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();
  });

  it("shows submodule save failures while retaining the saved selection", async () => {
    mounted = await render(<WorktreeSettingsHarness />);
    mockUpdateEnvironmentServerSettings.mockRejectedValueOnce(
      new Error("Reconnect before changing node settings."),
    );
    const mode = page.getByRole("combobox", { name: "Worktree submodule initialization" });
    await mode.click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Reconnect before changing node settings.");
    await expect.element(mode).toMatchTextContent("Recursive");
  });

  it("saves worktree roots to the selected environment and resets project inheritance", async () => {
    mockUpdateEnvironmentServerSettings.mockClear();
    await page.viewport(1280, 800);
    mounted = await render(<WorktreeSettingsHarness />);
    const directory = page.getByRole("textbox", { name: "Worktree root directory" });
    await directory.fill("/volumes/new-default");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => mockUpdateEnvironmentServerSettings.mock.calls.at(-1))
      .toEqual(["environment-local", { worktreeRoot: "/volumes/new-default" }]);
    await page.getByRole("combobox", { name: "Project default scope" }).click();
    await page.getByRole("option", { name: "Project A", exact: true }).click();
    await expect.element(directory).toHaveValue("/volumes/project-a");
    await page.getByRole("button", { name: "Use device default for worktree root" }).click();
    await expect
      .poll(() => mockUpdateEnvironmentServerSettings.mock.calls.at(-1))
      .toEqual(["environment-local", { projectWorktreeRoots: { projectA: null } }]);
    await expect.element(page.getByText("Inherited: /volumes/new-default")).toBeVisible();
    await directory.fill("/volumes/new-project");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Effective: /volumes/new-project")).toBeVisible();
    await page.getByRole("combobox", { name: "Project default scope" }).click();
    await page.getByRole("option", { name: "All projects", exact: true }).click();
    await page.getByRole("button", { name: "Reset worktree root to default" }).click();
    await expect.element(page.getByText("Effective: Ryco-managed directory")).toBeVisible();
  });

  it("shows root validation errors without changing the saved effective root", async () => {
    await page.viewport(1280, 800);
    mounted = await render(<WorktreeSettingsHarness />);
    await page.getByRole("textbox", { name: "Worktree root directory" }).fill("relative/path");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alert")).toMatchTextContent("absolute directory");
    await expect.element(page.getByText("Effective: /volumes/default")).toBeVisible();
  });

  it("disables worktree root editing without node mutation permission", async () => {
    mockUpdateEnvironmentServerSettings.mockClear();
    mounted = await render(<WorktreeSettingsHarness disabled />);
    await expect
      .element(page.getByRole("textbox", { name: "Worktree root directory" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("combobox", { name: "Project default scope" }))
      .toBeDisabled();
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();
  });

  it("hides owner pairing tools in browser-served loopback builds without remote exposure", async () => {
    Reflect.deleteProperty(window, "desktopBridge");
    authAccessHarness.setSnapshot({
      pairingLinks: [],
      clientSessions: [
        makeClientSession({
          sessionId: "session-owner",
          subject: "browser-owner",
          role: "owner",
          method: "browser-session-cookie",
          client: {
            label: "Chrome on Mac",
            deviceType: "desktop",
            os: "macOS",
            browser: "Chrome",
            ipAddress: "127.0.0.1",
          },
          issuedAt: "2036-04-07T00:00:00.000Z",
          expiresAt: "2036-05-07T00:00:00.000Z",
          connected: true,
          current: true,
        }),
      ],
    });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/session")) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            auth: createBaseServerConfig().auth,
            role: "owner",
            sessionMethod: "browser-session-cookie",
            expiresAt: "2036-05-07T00:00:00.000Z",
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }

      throw new Error(`Unhandled fetch GET ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Direct access")).toBeInTheDocument();
    await expect.element(page.getByLabelText("Enable network access")).toBeDisabled();
    await expect
      .element(
        page.getByText(
          "This backend is only reachable on this machine. Restart it with a non-loopback host to enable remote pairing.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText("Authorized clients")).not.toBeInTheDocument();
    await expect.element(page.getByText("Chrome on Mac")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Remote environments", exact: true }))
      .toBeInTheDocument();
    // "Pairing link" in search and first-run setup lands on the row that says why it cannot pair.
    expect(document.getElementById(PAIRING_LINK_TARGET_ID)?.querySelector("h3")?.textContent).toBe(
      "Network access",
    );
  });

  it("hides advertised endpoint rows when desktop network access is disabled", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "local-only",
        endpointUrl: null,
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      advertisedEndpoints: [
        {
          id: "loopback",
          label: "This machine",
          provider: {
            id: "desktop-core",
            label: "Desktop",
            kind: "manual",
            isAddon: false,
          },
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          reachability: "loopback",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-core",
          status: "available",
          isDefault: true,
        },
        {
          id: "tailscale-ip",
          label: "Tailscale IP",
          provider: {
            id: "tailscale",
            label: "Tailscale",
            kind: "private-network",
            isAddon: true,
          },
          httpBaseUrl: "http://100.105.39.17:3773/",
          wsBaseUrl: "ws://100.105.39.17:3773/",
          reachability: "private-network",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-addon",
          status: "available",
        },
      ],
    });
    authAccessHarness.setSnapshot({
      pairingLinks: [],
      clientSessions: [],
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Limited to this machine.")).toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "This machine", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Tailscale IP", exact: true }))
      .not.toBeInTheDocument();
  });

  it("collapses advertised endpoints behind the network access summary", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.86.39:3773",
        advertisedHost: "192.168.86.39",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      advertisedEndpoints: [
        {
          id: "desktop-loopback:3773",
          label: "This machine",
          provider: {
            id: "desktop-core",
            label: "Desktop",
            kind: "manual",
            isAddon: false,
          },
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          reachability: "loopback",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-core",
          status: "available",
        },
        {
          id: "desktop-lan:http://192.168.86.39:3773",
          label: "Local network",
          provider: {
            id: "desktop-core",
            label: "Desktop",
            kind: "manual",
            isAddon: false,
          },
          httpBaseUrl: "http://192.168.86.39:3773/",
          wsBaseUrl: "ws://192.168.86.39:3773/",
          reachability: "lan",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-core",
          status: "available",
          isDefault: true,
        },
        {
          id: "tailscale-ip:http://100.105.39.17:3773",
          label: "Tailscale IP",
          provider: {
            id: "tailscale",
            label: "Tailscale",
            kind: "private-network",
            isAddon: true,
          },
          httpBaseUrl: "http://100.105.39.17:3773/",
          wsBaseUrl: "ws://100.105.39.17:3773/",
          reachability: "private-network",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-addon",
          status: "available",
        },
      ],
    });
    authAccessHarness.setSnapshot({
      pairingLinks: [],
      clientSessions: [],
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("http://192.168.86.39:3773/")).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "+2", exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Local network", exact: true }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "+2", exact: false }).click();

    await expect
      .element(page.getByRole("heading", { name: "Local network", exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Default", { exact: true })).toBeInTheDocument();
    await page.getByRole("button", { name: "Set as default" }).first().click();
    await expect.element(page.getByText("http://127.0.0.1:3773/").first()).toBeInTheDocument();
  });

  it("shows mixed-content warnings for HTTP advertised endpoints", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.86.39:3773",
        advertisedHost: "192.168.86.39",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      advertisedEndpoints: [
        {
          id: "desktop-lan:http://192.168.86.39:3773",
          label: "Local network",
          provider: {
            id: "desktop-core",
            label: "Desktop",
            kind: "core",
            isAddon: false,
          },
          httpBaseUrl: "http://192.168.86.39:3773/",
          wsBaseUrl: "ws://192.168.86.39:3773/",
          reachability: "lan",
          compatibility: {
            hostedHttpsApp: "mixed-content-blocked",
            desktopApp: "compatible",
          },
          source: "desktop-core",
          status: "available",
          isDefault: true,
        },
      ],
    });
    authAccessHarness.setSnapshot({
      pairingLinks: [],
      clientSessions: [],
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    // What the address is for, in place of a warning about the website.
    await expect.element(page.getByText(/a browser opened at this address/)).toBeInTheDocument();
    await expect.element(page.getByText(/blocked/i)).not.toBeInTheDocument();
  });

  it("shows diagnostics inside About with a single logs-folder action", async () => {
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("About")).toBeInTheDocument();
    await expect.element(page.getByText("Diagnostics")).toBeInTheDocument();
    await expect.element(page.getByText("Open logs folder")).toBeInTheDocument();
    await expect
      .element(page.getByText("/repo/project/.ryco/logs", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Local trace file. OTLP exporting traces to http://localhost:4318/v1/traces.",
        ),
      )
      .toBeInTheDocument();
  });

  it("labels browser and node settings independently inside General", async () => {
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    expect(
      page
        .getByText("Time format", { exact: true })
        .element()
        .closest("[data-setting-scope]")
        ?.getAttribute("data-setting-scope"),
    ).toBe("Ryco Web · current browser");
    expect(
      page
        .getByText("Provider update checks", { exact: true })
        .element()
        .closest("[data-setting-scope]")
        ?.getAttribute("data-setting-scope"),
    ).toBe("Local environment");
  });

  it("shows only local controls in this browser's General settings", async () => {
    installSettingsNativeApi();
    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="client">
          <GeneralSettingsPanel />
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );
    await expect.element(page.getByText("Time format", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Provider update checks", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Add project starts in", { exact: true }))
      .not.toBeInTheDocument();
  });

  it("labels and writes node settings against the explicitly selected remote node", async () => {
    const environmentId = EnvironmentId.make("environment-qa");
    const remoteConfig = {
      ...createBaseServerConfig(),
      environment: {
        ...createBaseServerConfig().environment,
        environmentId,
        label: "Ryco Multi-node QA",
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        enableProviderUpdateChecks: false,
      },
    };

    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="node">
          <SettingsTargetProvider
            value={{
              environmentId,
              nodeLabel: "Ryco Multi-node QA",
              serverConfig: remoteConfig,
              primary: false,
              connected: true,
            }}
          >
            <GeneralSettingsPanel />
          </SettingsTargetProvider>
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );

    expect(
      page
        .getByText("Provider update checks", { exact: true })
        .element()
        .closest("[data-setting-scope]")
        ?.getAttribute("data-setting-scope"),
    ).toBe("Ryco Multi-node QA");

    await expect.element(page.getByText("Time format", { exact: true })).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Archive confirmation", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Auto-collapse wide composer labels"))
      .not.toBeInTheDocument();
    const providerUpdateSwitch = page.getByLabelText("Check providers for updates");
    await expect.element(providerUpdateSwitch).not.toBeChecked();
    await providerUpdateSwitch.click();
    await vi.waitFor(() => {
      expect(mockUpdateEnvironmentServerSettings).toHaveBeenCalledWith(environmentId, {
        enableProviderUpdateChecks: true,
      });
    });
  });

  it("turns agent CPU priority off on a node that supports it", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    const environmentId = EnvironmentId.make("environment-priority");
    const base = createBaseServerConfig();
    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="node">
          <SettingsTargetProvider
            value={{
              environmentId,
              nodeLabel: "Build node",
              serverConfig: {
                ...base,
                environment: {
                  ...base.environment,
                  capabilities: { ...base.environment.capabilities, agentProcessPriority: true },
                },
              },
              primary: false,
              connected: true,
            }}
          >
            <GeneralSettingsPanel />
          </SettingsTargetProvider>
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );

    const prioritySwitch = page.getByLabelText("Lower agent CPU priority");
    await expect.element(prioritySwitch).toBeChecked();
    await expect.element(prioritySwitch).toBeEnabled();
    await prioritySwitch.click();
    await vi.waitFor(() => {
      expect(mockUpdateEnvironmentServerSettings).toHaveBeenCalledWith(environmentId, {
        lowerAgentProcessPriority: false,
      });
    });
  });

  it("disables agent CPU priority on a node without the capability", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="node">
          <SettingsTargetProvider
            value={{
              environmentId: EnvironmentId.make("environment-old-node"),
              nodeLabel: "Old node",
              serverConfig: createBaseServerConfig(),
              primary: false,
              connected: true,
            }}
          >
            <GeneralSettingsPanel />
          </SettingsTargetProvider>
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByLabelText("Lower agent CPU priority")).toBeDisabled();
    await expect
      .element(
        page.getByText(
          "This node does not support agent priority. Update the node to change this setting.",
        ),
      )
      .toBeVisible();
    await page.getByLabelText("Lower agent CPU priority").click({ force: true });
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();
  });

  it("validates, saves, clears and resets the selected node's worktree branch prefix", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    const environmentId = EnvironmentId.make("environment-prefix");
    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="node">
          <SettingsTargetProvider
            value={{
              environmentId,
              nodeLabel: "Build node",
              serverConfig: {
                ...createBaseServerConfig(),
                settings: { ...DEFAULT_SERVER_SETTINGS, worktreeBranchPrefix: "team" },
              },
              primary: false,
              connected: true,
            }}
          >
            <GeneralSettingsPanel />
          </SettingsTargetProvider>
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );

    const input = page.getByRole("textbox", { name: "Worktree branch prefix" });
    await expect.element(input).toHaveValue("team");
    // Thread alerts belong to this device, not to the node being edited.
    await expect.element(page.getByText("Thread alerts", { exact: true })).not.toBeInTheDocument();
    await input.fill("  team/agent  ");
    await userEvent.keyboard("{Enter}");
    expect(mockUpdateEnvironmentServerSettings).toHaveBeenLastCalledWith(environmentId, {
      worktreeBranchPrefix: "team/agent",
    });

    mockUpdateEnvironmentServerSettings.mockClear();
    await input.fill("invalid..prefix");
    await userEvent.keyboard("{Enter}");
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();

    await input.fill("");
    await userEvent.keyboard("{Enter}");
    expect(mockUpdateEnvironmentServerSettings).toHaveBeenLastCalledWith(environmentId, {
      worktreeBranchPrefix: "",
    });

    await page.getByRole("button", { name: "Reset worktree branch prefix to default" }).click();
    expect(mockUpdateEnvironmentServerSettings).toHaveBeenLastCalledWith(environmentId, {
      worktreeBranchPrefix: "ryco",
    });
  });

  it.each([
    { connected: false, canManage: true },
    { connected: true, canManage: false },
  ])("refuses node writes without current access: %o", async (access) => {
    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsEditingScopeProvider value="node">
          <SettingsTargetProvider
            value={{
              environmentId: EnvironmentId.make("environment-denied"),
              nodeLabel: "Unavailable node",
              serverConfig: createBaseServerConfig(),
              primary: false,
              ...access,
            }}
          >
            <GeneralSettingsPanel />
          </SettingsTargetProvider>
        </SettingsEditingScopeProvider>
      </AppAtomRegistryProvider>,
    );
    // Shared rows offer no control for a device this client cannot write now.
    await expect.element(page.getByLabelText("Check providers for updates")).toBeDisabled();
    expect(mockUpdateEnvironmentServerSettings).not.toHaveBeenCalled();
  });

  it("chooses how responses stream and confirms the legacy token mode", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
    const confirm = vi
      .fn<LocalApi["dialogs"]["confirm"]>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const updateSettings = vi
      .fn<LocalApi["server"]["updateSettings"]>()
      .mockImplementation(async (patch) => ({
        ...DEFAULT_SERVER_SETTINGS,
        responseStreamingMode:
          patch.responseStreamingMode ?? DEFAULT_SERVER_SETTINGS.responseStreamingMode,
      }));
    installSettingsNativeApi({ confirm, updateSettings });
    const config = createBaseServerConfig();
    setServerConfigSnapshot({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, responseStreamingModes: true },
      },
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    const select = page.getByLabelText("Response streaming");
    await expect.element(select).toHaveTextContent("Paragraphs");
    await expect
      .element(page.getByText("Each paragraph or code block appears once it is finished."))
      .toBeInTheDocument();

    await select.click();
    await page.getByRole("option", { name: "Whole messages" }).click();
    await vi.waitFor(() =>
      expect(updateSettings).toHaveBeenLastCalledWith({ responseStreamingMode: "turn" }),
    );
    await expect.element(select).toHaveTextContent("Whole messages");
    expect(confirm).not.toHaveBeenCalled();

    await select.click();
    await page.getByRole("option", { name: "Token by token (legacy)" }).click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    await expect.element(select).toHaveTextContent("Whole messages");

    await select.click();
    await page.getByRole("option", { name: "Token by token (legacy)" }).click();
    await vi.waitFor(() => {
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(updateSettings).toHaveBeenLastCalledWith({ responseStreamingMode: "token" });
    });
    await expect.element(select).toHaveTextContent("Token by token");
    await expect.element(select).not.toHaveTextContent("(legacy)");
  });

  it("keeps response streaming read-only on a node that predates the modes", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
    installSettingsNativeApi();
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    const select = page.getByLabelText("Response streaming");
    await expect.element(select).toBeDisabled();
    // The client cannot tell what such a node does, so it claims no mode for it.
    await expect.element(select).toHaveTextContent("Set by the node");
    await expect.element(select).not.toHaveTextContent("Paragraphs");
    await expect
      .element(page.getByText("Each paragraph or code block appears once it is finished."))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText(/This node does not support response streaming modes/))
      .toBeInTheDocument();
  });

  it("does not call a node unsupported before its config has loaded", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
    installSettingsNativeApi();

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByLabelText("Response streaming")).toBeDisabled();
    await expect
      .element(page.getByText(/This node does not support response streaming modes/))
      .not.toBeInTheDocument();
  });

  it("edits locally without depending on a node editor", async () => {
    installSettingsNativeApi();
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      availableEditors: [],
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <KeybindingsSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Saved in this app")).toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Restore defaults" })).toBeEnabled();
    expect(page.getByRole("button", { name: "Open file" }).elements()).toHaveLength(0);
  });

  it("labels the default editor file-manager option as Finder on macOS", async () => {
    Object.defineProperty(navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings });
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      availableEditors: ["cursor", "vscode", "file-manager"],
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByLabelText("Default editor").click();
    await expect.element(page.getByRole("option", { name: /Cursor/ })).toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /VS Code/ })).toBeInTheDocument();
    await expect.element(page.getByRole("option", { name: /Finder/ })).toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: /File Manager/ }))
      .not.toBeInTheDocument();

    await page.getByRole("option", { name: /VS Code/ }).click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        preferredEditor: "vscode",
      });
    });
  });

  it("labels the default editor file-manager option as Explorer on Windows", async () => {
    Object.defineProperty(navigator, "platform", {
      value: "Win32",
      configurable: true,
    });
    installSettingsNativeApi();
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      availableEditors: ["cursor", "vscode", "file-manager"],
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByLabelText("Default editor").click();
    await expect.element(page.getByRole("option", { name: /Explorer/ })).toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: /File Manager/ }))
      .not.toBeInTheDocument();
  });

  it("persists the diff behavior toggles", async () => {
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({
      setClientSettings,
      clientSettings: {
        ...DEFAULT_CLIENT_SETTINGS,
        diffWordWrap: false,
        diffIgnoreWhitespace: true,
      },
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <SourceControlPreferences />
      </AppAtomRegistryProvider>,
    );

    const wordWrapSwitch = page.getByLabelText("Wrap diff lines by default");
    await expect.element(wordWrapSwitch).not.toBeChecked();
    await wordWrapSwitch.click();
    await expect.element(wordWrapSwitch).toBeChecked();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        diffWordWrap: true,
        diffIgnoreWhitespace: true,
      });
    });

    const ignoreWhitespaceSwitch = page.getByLabelText("Hide whitespace changes by default");
    await expect.element(ignoreWhitespaceSwitch).toBeChecked();
    await ignoreWhitespaceSwitch.click();
    await expect.element(ignoreWhitespaceSwitch).not.toBeChecked();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        diffWordWrap: true,
        diffIgnoreWhitespace: false,
      });
    });
  });

  it("persists the send shortcut and chat width and names the follow-up shortcut left", async () => {
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings, clientSettings: DEFAULT_CLIENT_SETTINGS });
    setServerConfigSnapshot(createBaseServerConfig());
    const mac = isMacPlatform(navigator.platform);

    mounted = await render(
      <AppAtomRegistryProvider>
        <ComposerSettings />
        <ChatWidthSetting />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(page.getByText(`${mac ? "⌘↵" : "Ctrl+Enter"} does the opposite.`, { exact: false }))
      .toBeVisible();
    await page.getByRole("combobox", { name: "Send shortcut" }).click();
    await page
      .getByRole("option", { name: `Always ${mac ? "⌘↵" : "Ctrl+Enter"}`, exact: true })
      .click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        sendShortcut: "mod-enter",
      });
    });
    await expect
      .element(
        page.getByText(`${mac ? "⇧⌘↵" : "Ctrl+Shift+Enter"} does the opposite.`, { exact: false }),
      )
      .toBeVisible();

    await page.getByRole("combobox", { name: "Chat width" }).click();
    await page.getByRole("option", { name: "Wide", exact: true }).click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        sendShortcut: "mod-enter",
        chatWidth: "wide",
      });
    });
  });

  it("turns the Claude resume review off and back on for this device", async () => {
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings, clientSettings: DEFAULT_CLIENT_SETTINGS });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ComposerSettings />
      </AppAtomRegistryProvider>,
    );

    const review = page.getByRole("switch", { name: "Review large Claude resumes" });
    await expect.element(review).toBeChecked();
    await review.click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        claudeResumeReview: false,
      });
    });
    await page.getByRole("button", { name: "Reset Claude resume review to default" }).click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith(DEFAULT_CLIENT_SETTINGS);
    });
    await expect.element(review).toBeChecked();
  });

  it("chooses thread alerts in the browser and asks for notification permission", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings, clientSettings: DEFAULT_CLIENT_SETTINGS });
    setServerConfigSnapshot(createBaseServerConfig());
    const notification = { permission: "default", requestPermission: vi.fn() };
    notification.requestPermission.mockImplementation(async () => {
      notification.permission = "granted";
      return "granted";
    });
    vi.stubGlobal("Notification", notification);

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    const mode = page.getByRole("combobox", { name: "Thread alerts" });
    await expect.element(mode).toMatchTextContent("Notifications");
    await expect.element(page.getByRole("button", { name: "Allow notifications" })).toBeVisible();

    await mode.click();
    await page.getByRole("option", { name: "Notifications and sound", exact: true }).click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        notifyOnTurnCompleteWhenUnfocused: true,
        threadNotificationSound: true,
      });
    });
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    await expect
      .element(page.getByRole("button", { name: "Allow notifications" }))
      .not.toBeInTheDocument();

    await mode.click();
    await page.getByRole("option", { name: "Sound", exact: true }).click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        notifyOnTurnCompleteWhenUnfocused: false,
        threadNotificationSound: true,
      });
    });

    await page.getByLabelText("Show in-app alerts for other threads").click();
    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        notifyOnTurnCompleteWhenUnfocused: false,
        threadNotificationSound: true,
        threadNotificationToasts: false,
      });
    });
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it("says when the browser blocks thread notifications", async () => {
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
    installSettingsNativeApi({ clientSettings: DEFAULT_CLIENT_SETTINGS });
    setServerConfigSnapshot(createBaseServerConfig());
    vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn() });

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(
        page.getByText("Notifications are blocked in this browser. Badges and sound still work."),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Allow notifications" }))
      .not.toBeInTheDocument();
  });

  it("shows separate remote Git and PR workflow refresh controls", async () => {
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <SourceControlPreferences />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Remote Git status", { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByText("PR & workflow updates", { exact: true }))
      .toBeInTheDocument();

    const refreshMode = page.getByLabelText("PR and workflow update mode");
    await expect.element(refreshMode).toMatchTextContent("Automatic");
    await refreshMode.click();
    await page.getByRole("option", { name: "Reduced", exact: true }).click();

    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        sourceControlRefreshMode: "reduced",
      });
    });
    await expect.element(refreshMode).toMatchTextContent("Reduced");
  });

  it("chooses where pull request links in chat open", async () => {
    const setClientSettings = vi
      .fn<LocalApi["persistence"]["setClientSettings"]>()
      .mockResolvedValue(undefined);
    installSettingsNativeApi({ setClientSettings });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <SourceControlPreferences />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(page.getByText("Pull request links in chat", { exact: true }))
      .toBeInTheDocument();
    const linkTarget = page.getByLabelText("Where pull request links open");
    await expect.element(linkTarget).toMatchTextContent("Ryco");
    await linkTarget.click();
    await page.getByRole("option", { name: "Browser", exact: true }).click();

    await vi.waitFor(() => {
      expect(setClientSettings).toHaveBeenLastCalledWith({
        ...DEFAULT_CLIENT_SETTINGS,
        changeRequestLinkTarget: "browser",
      });
    });
    await expect.element(linkTarget).toMatchTextContent("Browser");
  });

  it("adds a device through the dialog and lists its link when network access is enabled", async () => {
    await page.viewport(1280, 800);
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.1.44:3773",
        advertisedHost: "192.168.1.44",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      advertisedEndpoints: [
        {
          id: "desktop-loopback:3773",
          label: "This machine",
          provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          reachability: "loopback",
          compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
          source: "desktop-core",
          status: "available",
        },
        {
          id: "desktop-lan:http://192.168.1.44:3773",
          label: "Local network",
          provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
          httpBaseUrl: "http://192.168.1.44:3773/",
          wsBaseUrl: "ws://192.168.1.44:3773/",
          reachability: "lan",
          compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
          source: "desktop-core",
          status: "available",
        },
      ],
    });
    // An owner who once made loopback the default: the QR code still never encodes it.
    useUiStateStore.setState({ defaultAdvertisedEndpointKey: "desktop-core:loopback:http" });
    let pairingLinks: Array<AuthAccessSnapshot["pairingLinks"][number]> = [];
    let clientSessions: Array<AuthAccessSnapshot["clientSessions"][number]> = [
      makeClientSession({
        sessionId: "session-owner",
        subject: "desktop-bootstrap",
        role: "owner",
        method: "browser-session-cookie",
        client: {
          label: "This Mac",
          deviceType: "desktop",
          os: "macOS",
          browser: "Electron",
          ipAddress: "127.0.0.1",
        },
        issuedAt: "2036-04-07T00:00:00.000Z",
        expiresAt: "2036-05-07T00:00:00.000Z",
        connected: true,
        current: true,
      }),
    ];
    authAccessHarness.setSnapshot({
      pairingLinks,
      clientSessions,
    });
    const revokedPairingLinkIds: string[] = [];
    let mintedCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/auth/pairing-links/revoke") && method === "POST") {
          revokedPairingLinkIds.push((JSON.parse(String(init?.body)) as { id: string }).id);
          return new Response(JSON.stringify({ revoked: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.endsWith("/api/auth/pairing-token") && method === "POST") {
          mintedCount += 1;
          if (mintedCount === 1) {
            // The code the dialog mints when it opens, before it has a name.
            return new Response(
              JSON.stringify({
                id: "pairing-link-0",
                credential: "first-token",
                expiresAt: "2036-04-10T00:05:00.000Z",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          pairingLinks = [
            makePairingLink({
              id: "pairing-link-1",
              credential: "pairing-token",
              role: "client",
              subject: "one-time-token",
              label: "Julius iPhone",
              createdAt: "2036-04-07T00:00:00.000Z",
              expiresAt: "2036-04-10T00:05:00.000Z",
            }),
          ];
          clientSessions = [
            ...clientSessions,
            makeClientSession({
              sessionId: "session-client",
              subject: "one-time-token",
              role: "client",
              method: "browser-session-cookie",
              client: {
                label: "Julius iPhone",
                deviceType: "mobile",
                os: "iOS",
                browser: "Safari",
                ipAddress: "192.168.1.88",
              },
              issuedAt: "2036-04-07T00:01:00.000Z",
              expiresAt: "2036-05-07T00:01:00.000Z",
              connected: false,
              current: false,
            }),
          ];
          authAccessHarness.setSnapshot({
            pairingLinks,
            clientSessions,
          });
          return new Response(
            JSON.stringify({
              id: "pairing-link-1",
              credential: "pairing-token",
              label: "Julius iPhone",
              expiresAt: "2036-04-10T00:05:00.000Z",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }

        throw new Error(`Unhandled fetch ${method} ${url}`);
      }),
    );

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Authorized clients")).toBeInTheDocument();
    await expect.element(page.getByText("Revoke others")).toBeInTheDocument();
    await expect.element(page.getByText("This Mac", { exact: true })).toBeInTheDocument();
    // One entry in the backend header, the same one in Authorized clients.
    await expect.element(page.getByRole("button", { name: "Create link" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Add a device" }).last().click();
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByLabelText("Device name (optional)").fill("Julius iPhone");
    await page.getByRole("button", { name: "New code with this name" }).click();
    await expect
      .element(page.getByRole("img", { name: "Pairing link — scan to open on another device" }))
      .toBeInTheDocument();
    await page.getByRole("tab", { name: "Computer" }).click();
    await expect
      .element(page.getByText("http://192.168.1.44:3773", { exact: true }))
      .toBeInTheDocument();
    authAccessHarness.emitPairingLinkUpserted(pairingLinks[0]!);
    await page.getByRole("button", { name: "Close" }).click();
    authAccessHarness.emitClientUpserted(clientSessions[1]!);
    await expect
      .element(page.getByText("Client · Mobile · iOS · Safari · 192.168.1.88"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /^Copy pairing URL for:/ }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Revoke others")).toBeInTheDocument();
    // Naming the device replaced only the dialog's own unused code.
    expect(revokedPairingLinkIds).toEqual(["pairing-link-0"]);
  });

  it("shows a pairing code from Add a device, with no access subscription until then", async () => {
    await page.viewport(1280, 800);
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "local-only",
        endpointUrl: null,
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <AddDeviceSettings hubAccount={false} />
      </AppAtomRegistryProvider>,
    );
    const card = page.getByRole("button", { name: "Show code" });
    await expect.element(card).toBeVisible();
    expect(authAccessHarness.listenerCount()).toBe(0);

    await card.click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(authAccessHarness.listenerCount()).toBe(1);
  });

  it("keeps Access free of the header Add a device button, which has a page of its own", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "local-only",
        endpointUrl: null,
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
    });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings part="access" />
      </AppAtomRegistryProvider>,
    );
    await expect.element(page.getByText("Direct access")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Add a device" }))
      .not.toBeInTheDocument();
    // Saved environments live on Devices & connections, not here.
    await expect.element(page.getByText("Remote environments")).not.toBeInTheDocument();
  });

  it("revokes all other paired clients from settings", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.1.44:3773",
        advertisedHost: "192.168.1.44",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
    });
    let clientSessions: Array<AuthAccessSnapshot["clientSessions"][number]> = [
      makeClientSession({
        sessionId: "session-owner",
        subject: "desktop-bootstrap",
        role: "owner",
        method: "browser-session-cookie",
        client: {
          label: "This Mac",
          deviceType: "desktop",
          os: "macOS",
          browser: "Electron",
        },
        issuedAt: "2036-04-05T00:00:00.000Z",
        expiresAt: "2036-05-05T00:00:00.000Z",
        connected: true,
        current: true,
      }),
      makeClientSession({
        sessionId: "session-client",
        subject: "one-time-token",
        role: "client",
        method: "browser-session-cookie",
        client: {
          label: "Julius iPhone",
          deviceType: "mobile",
          os: "iOS",
          browser: "Safari",
          ipAddress: "192.168.1.88",
        },
        issuedAt: "2036-04-05T00:01:00.000Z",
        expiresAt: "2036-05-05T00:01:00.000Z",
        connected: false,
        current: false,
      }),
    ];
    authAccessHarness.setSnapshot({
      pairingLinks: [],
      clientSessions,
    });

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/auth/clients/revoke-others") && method === "POST") {
        clientSessions = clientSessions.filter((session) => session.current);
        authAccessHarness.setSnapshot({
          pairingLinks: [],
          clientSessions,
        });
        authAccessHarness.emitClientRemoved("session-client");
        return new Response(JSON.stringify({ revokedCount: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`Unhandled fetch ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Julius iPhone")).toBeInTheDocument();
    await page.getByRole("button", { name: "Revoke others", exact: true }).click();
    await expect.element(page.getByText("This Mac", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("Julius iPhone")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  });

  it("lists owner pairing links beside client ones, to revoke but never to share", async () => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.1.44:3773",
        advertisedHost: "192.168.1.44",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
    });
    authAccessHarness.setSnapshot({
      pairingLinks: [
        // `ryco setup` and `ryco auth pairing create --role owner` mint these.
        makePairingLink({
          id: "pairing-link-owner",
          credential: "owner-pairing-token",
          role: "owner",
          subject: "one-time-token",
          label: "ryco setup",
          createdAt: "2036-04-07T00:00:00.000Z",
          expiresAt: "2036-04-07T00:15:00.000Z",
        }),
        makePairingLink({
          id: "pairing-link-client",
          credential: "client-pairing-token",
          role: "client",
          subject: "one-time-token",
          label: "Julius iPhone",
          createdAt: "2036-04-07T00:00:00.000Z",
          expiresAt: "2036-04-10T00:05:00.000Z",
        }),
      ],
      clientSessions: [],
    });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/auth/pairing-links/revoke") && method === "POST") {
        authAccessHarness.emitPairingLinkRemoved("pairing-link-owner");
        return new Response(JSON.stringify({ revoked: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`Unhandled fetch ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("ryco setup", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("Julius iPhone", { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByText("Grants full access to this node, so its link is not shown here."))
      .toBeInTheDocument();
    // Only the client link offers its URL, code and QR code; both can be revoked.
    expect(page.getByRole("button", { name: /^Copy pairing URL for:/ }).elements()).toHaveLength(1);
    expect(page.getByRole("button", { name: "Show QR code" }).elements()).toHaveLength(1);
    const revokeButtons = page.getByRole("button", { name: "Revoke", exact: true });
    expect(revokeButtons.elements()).toHaveLength(2);

    await revokeButtons.first().click();
    await expect.element(page.getByText("ryco setup", { exact: true })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input).endsWith("/api/auth/pairing-links/revoke") &&
          String(init?.body).includes("pairing-link-owner"),
      ),
    ).toBe(true);
    await expect.element(page.getByText("Julius iPhone", { exact: true })).toBeInTheDocument();
  });

  it("shows a disabled network access toggle with guidance in desktop builds", async () => {
    const desktopBridge = createDesktopBridgeStub();
    window.desktopBridge = desktopBridge;

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    const networkAccessToggle = page.getByLabelText("Enable network access");
    await expect.element(networkAccessToggle).not.toBeDisabled();
    await networkAccessToggle.click();
    await expect.element(page.getByText("Enable network access?")).toBeInTheDocument();
    await expect
      .element(page.getByText("Ryco will restart to expose this environment over the network."))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Restart and enable", exact: true }).click();
    await vi.waitFor(() => {
      expect(desktopBridge.setServerExposureMode).toHaveBeenCalledWith("network-accessible");
    });
    await expect
      .element(page.getByText("http://192.168.1.44:3773", { exact: false }))
      .toBeInTheDocument();
  });

  it("saves deferred network access before waiting for running turns", async () => {
    activeDesktopTurns.count = 1;
    const desktopBridge = createDesktopBridgeStub();
    window.desktopBridge = desktopBridge;
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await page.getByLabelText("Enable network access").click();
    await page.getByRole("button", { name: "Restart and enable", exact: true }).click();
    await page.getByRole("button", { name: "Restart after they finish" }).click();
    await vi.waitFor(() => {
      expect(desktopBridge.setServerExposureMode).toHaveBeenCalledWith("network-accessible", {
        deferRelaunch: true,
      });
    });
    expect(desktopRelaunchScheduler.pending()).toBe(true);
  });

  it("shows network access saved for the next launch and withdraws it in place", async () => {
    // Once its waiting notice was dismissed, a deferred change was invisible:
    // the switch shows the running mode, so nothing could take it back before
    // a later restart applied it.
    const restartApp = vi.fn().mockResolvedValue(undefined);
    const desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "local-only",
        endpointUrl: null,
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
        pendingMode: "network-accessible",
      },
      restartApp,
    });
    window.desktopBridge = desktopBridge;
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Saved to turn on when Ryco restarts.")).toBeVisible();
    await expect.element(page.getByLabelText("Enable network access")).not.toBeChecked();

    await page.getByRole("button", { name: "Restart", exact: true }).click();
    await vi.waitFor(() => expect(restartApp).toHaveBeenCalledOnce());

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    // The running mode: Desktop withdraws the saved change without relaunching.
    await vi.waitFor(() =>
      expect(desktopBridge.setServerExposureMode).toHaveBeenCalledWith("local-only"),
    );
    await expect
      .element(page.getByText("Saved to turn on when Ryco restarts."))
      .not.toBeInTheDocument();
  });

  it("shows Tailscale HTTPS saved for the next launch and withdraws it in place", async () => {
    const desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "network-accessible",
        endpointUrl: "http://192.168.1.44:3773",
        advertisedHost: "192.168.1.44",
        tailscaleServeEnabled: true,
        tailscaleServePort: 443,
        pendingTailscaleServe: { enabled: false, port: 443 },
      },
    });
    window.desktopBridge = desktopBridge;
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Saved to turn off when Ryco restarts.")).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await vi.waitFor(() =>
      expect(desktopBridge.setTailscaleServeEnabled).toHaveBeenCalledWith({
        enabled: true,
        port: 443,
      }),
    );
    await expect
      .element(page.getByText("Saved to turn off when Ryco restarts."))
      .not.toBeInTheDocument();
  });

  it("adds desktop ssh environments from the add-environment dialog", async () => {
    const discoverSshHosts = vi.fn().mockResolvedValue([
      {
        alias: "devbox",
        hostname: "devbox.example.com",
        username: "julius",
        port: 22,
        source: "ssh-config" as const,
      },
    ]);
    window.desktopBridge = createDesktopBridgeStub({
      discoverSshHosts,
    });
    mockConnectDesktopSshEnvironment.mockResolvedValue({
      environmentId: EnvironmentId.make("environment-devbox"),
      label: "Build box",
      wsBaseUrl: "ws://127.0.0.1:3774/",
      httpBaseUrl: "http://127.0.0.1:3774/",
      createdAt: "2036-04-07T00:00:00.000Z",
      lastConnectedAt: "2036-04-07T00:00:00.000Z",
      desktopSsh: {
        alias: "devbox.example.com",
        hostname: "devbox.example.com",
        username: "julius",
        port: 2222,
      },
    });

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ConnectionsSettings />
      </AppAtomRegistryProvider>,
    );

    await page.getByRole("button", { name: "Add environment", exact: true }).click();
    const addEnvironmentDialog = page.getByRole("dialog", {
      name: "Add Environment",
    });
    await expect
      .element(
        addEnvironmentDialog.getByRole("heading", {
          name: "Add Environment",
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await addEnvironmentDialog.getByRole("button", { name: /^SSH\b/ }).click();
    await vi.waitFor(() => {
      expect(discoverSshHosts).toHaveBeenCalledTimes(1);
    });
    await expect
      .element(page.getByRole("heading", { name: "devbox", exact: true }))
      .toBeInTheDocument();

    await addEnvironmentDialog.getByLabelText("SSH host or alias").fill("devbox.example.com");
    await addEnvironmentDialog.getByLabelText("Username").fill("julius");
    await addEnvironmentDialog.getByLabelText("Port").fill("2222");
    await addEnvironmentDialog
      .getByRole("button", { name: "Add environment", exact: true })
      .first()
      .click();

    await vi.waitFor(() => {
      expect(mockConnectDesktopSshEnvironment).toHaveBeenCalledWith(
        {
          alias: "devbox.example.com",
          hostname: "devbox.example.com",
          username: "julius",
          port: 2222,
        },
        { label: "" },
      );
    });
  });

  it("opens the logs folder in the preferred editor", async () => {
    const openInEditor = vi.fn<LocalApi["shell"]["openInEditor"]>().mockResolvedValue(undefined);
    window.nativeApi = {
      shell: {
        openInEditor,
      },
    } as unknown as LocalApi;

    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    const openLogsButton = page.getByText("Open logs folder");
    await openLogsButton.click();

    expect(openInEditor).toHaveBeenCalledWith("/repo/project/.ryco/logs", "cursor");
  });

  it("shows an OpenCode server URL field in provider settings", async () => {
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByRole("button", { name: "Edit OpenCode default provider instance" }).click();

    // The unified provider-instance card renders field labels without a
    // driver-name prefix (the driver name is already shown in the card
    // header), so the labels read "Server URL" / "Server password"
    // rather than the old "OpenCode server URL" / "OpenCode server password".
    await expect.element(page.getByText("Server URL")).toBeInTheDocument();
    await expect.element(page.getByPlaceholder("http://127.0.0.1:4096")).toBeInTheDocument();
    await expect.element(page.getByText("Server password")).toBeInTheDocument();
    await expect.element(page.getByPlaceholder("Optional")).toBeInTheDocument();
  });

  it("opens the existing instance wizard from the master list", async () => {
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByRole("button", { name: "Add provider instance" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Add provider instance" }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Step 1", { exact: true })).toBeInTheDocument();
  });

  it("opens the instance and the prefilled add dialog the providers table asks for", async () => {
    const config = createBaseServerConfig();
    setServerConfigSnapshot(config);
    const environmentId = config.environment.environmentId;
    requestProviderEditor({
      kind: "edit",
      environmentId,
      instanceId: ProviderInstanceId.make("claudeAgent"),
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <SettingsTargetProvider
          value={{
            environmentId,
            nodeLabel: "Local environment",
            serverConfig: config,
            primary: true,
            connected: true,
          }}
        >
          <ProvidersSettingsPanel />
        </SettingsTargetProvider>
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByRole("region", { name: "Edit Claude" })).toBeInTheDocument();
    expect(useProviderEditorRequest.getState().request).toBeNull();

    // A request for another device waits for that device.
    const other = {
      kind: "add" as const,
      environmentId: EnvironmentId.make("environment-other"),
      preset: {
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Work",
        instanceId: ProviderInstanceId.make("claudeAgent_work"),
      },
    };
    requestProviderEditor(other);
    await expect
      .element(page.getByRole("heading", { name: "Add provider instance" }))
      .not.toBeInTheDocument();
    expect(useProviderEditorRequest.getState().request).toEqual(other);

    requestProviderEditor({ ...other, environmentId });
    await expect
      .element(page.getByRole("heading", { name: "Add provider instance" }))
      .toBeInTheDocument();
    // Identity, filled in: the new instance joins the row it was added from.
    await expect.element(page.getByRole("textbox", { name: /^Instance ID/ })).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: /^Instance ID/ }))
      .toHaveValue("claudeAgent_work");
    await expect.element(page.getByRole("textbox", { name: /^Label/ })).toHaveValue("Work");
    useProviderEditorRequest.setState({ request: null });
  });

  it("keeps multiple instances scannable and supports arrow-key editor selection", async () => {
    const workInstanceId = ProviderInstanceId.make("codex_work");
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [workInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            displayName: "Work Codex",
          },
        },
      },
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(page.getByRole("navigation", { name: "Provider instances" }))
      .toBeInTheDocument();
    const workRow = page.getByRole("button", {
      name: "Edit Work Codex custom provider instance",
    });
    await expect.element(workRow).toBeInTheDocument();
    workRow.element().focus();
    await userEvent.keyboard("{ArrowDown}");

    const claudeRow = page.getByRole("button", {
      name: "Edit Claude default provider instance",
    });
    await expect.element(claudeRow).toHaveAttribute("aria-current", "true");
    await expect.element(page.getByRole("region", { name: "Edit Claude" })).toBeInTheDocument();
  });

  it("requires confirmation before deleting a custom instance", async () => {
    const customInstanceId = ProviderInstanceId.make("codex_work");
    const updateSettings = vi
      .fn<LocalApi["server"]["updateSettings"]>()
      .mockResolvedValue(DEFAULT_SERVER_SETTINGS);
    installSettingsNativeApi({ updateSettings });
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [customInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            displayName: "Work Codex",
          },
        },
      },
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByRole("button", { name: "Edit Work Codex custom provider instance" }).click();
    await page
      .getByRole("button", { name: `Delete provider instance ${customInstanceId}` })
      .click();

    await expect
      .element(page.getByRole("heading", { name: "Delete Work Codex?" }))
      .toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Delete instance" }).click();
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings.mock.calls[0]?.[0]).toMatchObject({ providerInstances: {} });
  });

  it("requires confirmation before resetting a customized default instance", async () => {
    const driver = ProviderDriverKind.make("codex");
    const instanceId = defaultInstanceIdForDriver(driver);
    const updateSettings = vi
      .fn<LocalApi["server"]["updateSettings"]>()
      .mockResolvedValue(DEFAULT_SERVER_SETTINGS);
    installSettingsNativeApi({ updateSettings });
    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: {
            driver,
            enabled: true,
            displayName: "Primary Codex",
          },
        },
      },
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page
      .getByRole("button", { name: "Reset Primary Codex provider settings to default" })
      .click();
    await expect
      .element(page.getByRole("heading", { name: "Reset Primary Codex?" }))
      .toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Reset settings" }).click();
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings.mock.calls[0]?.[0]).toMatchObject({ providerInstances: {} });
  });

  it("runs one-click provider updates from the provider card", async () => {
    const updateProvider = vi.fn<LocalApi["server"]["updateProvider"]>().mockResolvedValue({
      providers: [createOutdatedProvider("codex")],
    });
    window.nativeApi = {
      persistence: {
        getClientSettings: vi.fn().mockResolvedValue(null),
        setClientSettings: vi.fn().mockResolvedValue(undefined),
      },
      server: {
        updateProvider,
      },
    } as unknown as LocalApi;

    setServerConfigSnapshot({
      ...createBaseServerConfig(),
      providers: [createOutdatedProvider("codex")],
    });

    mounted = await render(
      <AppAtomRegistryProvider>
        <ProvidersSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await page.getByRole("button", { name: "Update available — view details" }).click();
    await expect.element(page.getByRole("button", { name: "Update now" })).toBeInTheDocument();
    await page.getByRole("button", { name: "Update now" }).click();

    expect(updateProvider).toHaveBeenCalledWith({
      provider: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex"),
    });
  });
});

describe("SourceControlSettingsPanel discovery states", () => {
  let mounted:
    | (Awaited<ReturnType<typeof render>> & {
        cleanup?: () => Promise<void>;
        unmount?: () => Promise<void>;
      })
    | null = null;

  beforeEach(async () => {
    resetAppAtomRegistryForTests();
    await __resetLocalApiForTests();
    document.body.innerHTML = "";
  });

  afterEach(async () => {
    if (mounted) {
      const teardown = mounted.cleanup ?? mounted.unmount;
      await teardown?.call(mounted).catch(() => {});
    }
    mounted = null;
    Reflect.deleteProperty(window, "nativeApi");
    document.body.innerHTML = "";
    await __resetLocalApiForTests();
    resetAppAtomRegistryForTests();
  });

  function setSourceControlDiscoveryStub(
    discoverSourceControl: () => Promise<SourceControlDiscoveryResult>,
  ) {
    window.nativeApi = {
      server: {
        discoverSourceControl,
      },
    } as LocalApi;
  }

  function renderSourceControlSettingsPanel() {
    return render(
      <AppAtomRegistryProvider>
        <SourceControlSettingsPanel />
      </AppAtomRegistryProvider>,
    );
  }

  it("shows skeleton sections while the first source control scan is pending", async () => {
    setSourceControlDiscoveryStub(() => new Promise(() => {}));

    mounted = await renderSourceControlSettingsPanel();

    await expect.element(page.getByText("Version control")).toBeInTheDocument();
    await expect.element(page.getByText("Hosting accounts", { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Rescan server environment" }))
      .toBeDisabled();
    await expect.element(page.getByText("Nothing detected yet")).not.toBeInTheDocument();
    // Writing settings are node settings, not scan results: they never wait for the scan.
    await expect
      .element(page.getByText("Commit & pull request writing", { exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByRole("combobox", { name: "Writing style" })).toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Commit message instructions" }))
      .toBeInTheDocument();
  });

  it("uses the shared empty state when discovery completes without tools", async () => {
    setSourceControlDiscoveryStub(async () => ({
      versionControlSystems: [],
      sourceControlProviders: [],
    }));

    mounted = await renderSourceControlSettingsPanel();

    await expect.element(page.getByText("Nothing detected yet")).toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Install Git on the server, add optional hosting integrations or credentials your workspace needs, then rescan.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Scan" })).toBeInTheDocument();
  });

  it("keeps discovered rows instead of showing the empty state", async () => {
    setSourceControlDiscoveryStub(async () => ({
      versionControlSystems: [
        {
          kind: "git",
          label: "Git",
          executable: "git",
          implemented: true,
          status: "available",
          version: Option.some("git version 2.50.0"),
          installHint: "Install Git.",
          detail: Option.none(),
        },
      ],
      sourceControlProviders: [],
    }));

    mounted = await renderSourceControlSettingsPanel();

    await expect
      .element(page.getByRole("heading", { name: "Git", exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Nothing detected yet")).not.toBeInTheDocument();
  });

  it("does not rescan on remount while the discovery atom is fresh", async () => {
    let calls = 0;
    setSourceControlDiscoveryStub(async () => {
      calls += 1;
      return {
        versionControlSystems: [
          {
            kind: "git",
            label: "Git",
            executable: "git",
            implemented: true,
            status: "available",
            version: Option.some("git version 2.50.0"),
            installHint: "Install Git.",
            detail: Option.none(),
          },
        ],
        sourceControlProviders: [],
      };
    });

    mounted = await renderSourceControlSettingsPanel();

    await expect
      .element(page.getByRole("heading", { name: "Git", exact: true }))
      .toBeInTheDocument();
    expect(calls).toBe(1);

    const teardown = mounted.cleanup ?? mounted.unmount;
    await teardown?.call(mounted).catch(() => {});
    mounted = null;
    document.body.innerHTML = "";

    mounted = await renderSourceControlSettingsPanel();

    await expect
      .element(page.getByRole("heading", { name: "Git", exact: true }))
      .toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it("turns pull request templates off on a node that reads them", async () => {
    resetServerStateForTests();
    const updateSettings = vi
      .fn<LocalApi["server"]["updateSettings"]>()
      .mockResolvedValue({ ...DEFAULT_SERVER_SETTINGS, pullRequestTemplates: false });
    installSettingsNativeApi({ updateSettings });
    const config = createBaseServerConfig();
    setServerConfigSnapshot({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, changeRequestTemplates: true },
      },
    });

    mounted = await renderSourceControlSettingsPanel();

    const toggle = page.getByRole("switch", { name: "Use pull request templates" });
    await expect.element(toggle).toBeChecked();
    await expect.element(toggle).toBeEnabled();
    await toggle.click();
    await vi.waitFor(() =>
      expect(updateSettings).toHaveBeenLastCalledWith({ pullRequestTemplates: false }),
    );
    await expect.element(toggle).not.toBeChecked();
  });

  it("asks a node that cannot read pull request templates to update", async () => {
    resetServerStateForTests();
    const updateSettings = vi.fn<LocalApi["server"]["updateSettings"]>();
    installSettingsNativeApi({ updateSettings });
    setServerConfigSnapshot(createBaseServerConfig());

    mounted = await renderSourceControlSettingsPanel();

    await expect
      .element(page.getByRole("switch", { name: "Use pull request templates" }))
      .toBeDisabled();
    await expect
      .element(page.getByText("Update this node to use pull request templates."))
      .toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

/** Connections under the settings page's reveal, as the palette and first-run setup reach it. */
function RevealingConnectionsSettings({ target }: { target: SettingsSearchTarget }) {
  const { contentRef } = useSettingsSubsections("connections", false, target);
  return (
    <div ref={contentRef}>
      <ConnectionsSettings />
    </div>
  );
}

describe("ConnectionsSettings Hub section", () => {
  let mounted:
    | (Awaited<ReturnType<typeof render>> & {
        cleanup?: () => Promise<void>;
        unmount?: () => Promise<void>;
      })
    | undefined;

  beforeEach(() => {
    resetAppAtomRegistryForTests();
    resetServerStateForTests();
    __resetLocalApiForTests();
    authAccessHarness.reset();
    localStorage.clear();
    useUiStateStore.setState({ defaultAdvertisedEndpointKey: null });
  });

  afterEach(async () => {
    await mounted?.cleanup?.();
    await mounted?.unmount?.();
    mounted = undefined;
    vi.unstubAllGlobals();
    delete window.desktopBridge;
    delete window.nativeApi;
    activeDesktopTurns.count = 0;
    desktopRelaunchScheduler.cancel();
  });

  /**
   * Serve the hub control plane from a fetch stub.
   *
   * The panel reads these three routes on every poll, so a test that omits one
   * would exercise the error path rather than the state it means to.
   */
  const stubHubFetch = (hub: {
    readonly status: unknown;
    readonly identity: unknown;
    readonly enrollment?: unknown;
  }) => {
    const json = (body: unknown, code = 200) =>
      new Response(JSON.stringify(body), {
        status: code,
        headers: { "content-type": "application/json" },
      });
    let status = hub.status;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/session")) {
        return json({
          authenticated: true,
          auth: createBaseServerConfig().auth,
          role: "owner",
          sessionMethod: "browser-session-cookie",
          expiresAt: "2036-05-07T00:00:00.000Z",
        });
      }
      if (url.endsWith("/api/hub/status")) return json(status);
      if (url.endsWith("/api/hub/pause")) {
        status = { ...baseStatus, state: "disabled", paused: true };
        return json(status);
      }
      if (url.endsWith("/api/hub/resume")) {
        status = { ...baseStatus, state: "connecting" };
        return json(status);
      }
      if (url.endsWith("/api/hub/identity")) return json(hub.identity);
      if (url.endsWith("/api/hub/enrollment")) {
        return hub.enrollment === undefined
          ? json({ message: "No Hub enrollment is pending." }, 404)
          : json(hub.enrollment);
      }
      throw new Error(`Unhandled fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  const renderHub = async (
    hubConfig?: Partial<Awaited<ReturnType<DesktopBridge["getHubLaunchConfig"]>>>,
    bridgeOverrides?: Parameters<typeof createDesktopBridgeStub>[0],
    revealTarget?: SettingsSearchTarget,
  ) => {
    window.desktopBridge = createDesktopBridgeStub({
      serverExposureState: {
        mode: "local-only",
        endpointUrl: "http://127.0.0.1:3773",
        advertisedHost: null,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      },
      getHubLaunchConfig: async () => ({
        enabled: false,
        origin: null,
        nodeName: null,
        allowFileSecretStore: false,
        fileSecretStoreFallbackSupported: true,
        hostedIdentitySupported: true,
        ...hubConfig,
      }),
      ...bridgeOverrides,
    });
    setServerConfigSnapshot(createBaseServerConfig());
    mounted = await render(
      <AppAtomRegistryProvider>
        {revealTarget ? (
          <RevealingConnectionsSettings target={revealTarget} />
        ) : (
          <ConnectionsSettings />
        )}
      </AppAtomRegistryProvider>,
    );
  };

  const baseStatus = {
    transitionedAt: "2036-04-07T00:00:00.000Z",
    activeChannels: 0,
    queuedBytes: 0,
  };

  it("offers enabling when nothing is enrolled", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub();

    await expect
      .element(page.getByRole("heading", { name: "Hub", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Connection", exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Not connected")).toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
    // Nothing enrolled, so its name there is still open.
    await expect.element(page.getByRole("textbox", { name: "Hub node name" })).toBeEnabled();
  });

  it("stops a connection that keeps failing at once, and starts it again without a restart", async () => {
    // It used to reconnect forever with nothing to press and no reason given.
    activeDesktopTurns.count = 2;
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: false });
    const fetchMock = stubHubFetch({
      status: {
        ...baseStatus,
        state: "degraded",
        degradedMode: "backing_off",
        failure: "network_unavailable",
        reconnectAttempt: 12,
        nextRetryAt: new Date(Date.now() + 45_000).toISOString(),
      },
      identity: { enrolled: "active" },
    });
    const calls = (path: string) =>
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith(path)).length;
    await renderHub({ enabled: true, origin: "https://app.ryco.space" }, { setHubLaunchConfig });

    await expect.element(page.getByText("Reconnecting")).toBeVisible();
    await expect.element(page.getByText(/Can't reach the Hub/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Retry now" })).toBeVisible();
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect.element(page.getByText("Turned off", { exact: true })).toBeVisible();
    expect(calls("/api/hub/pause")).toBe(1);
    expect(setHubLaunchConfig.mock.calls).toEqual([[{ enabled: false }]]);

    await page.getByRole("button", { name: "Turn on" }).click();
    await expect.element(page.getByText("Connecting", { exact: true })).toBeVisible();
    expect(calls("/api/hub/resume")).toBe(1);
    expect(setHubLaunchConfig.mock.calls).toEqual([[{ enabled: false }], [{ enabled: true }]]);
    // Two agents are working, and neither press was about them.
    await expect
      .element(page.getByText("Restart while agents are working?"))
      .not.toBeInTheDocument();
  });

  it("turns the connection on again with a sign-in, in place", async () => {
    const connectHostedIdentity = vi.fn().mockResolvedValue({ status: "ready" as const });
    const fetchMock = stubHubFetch({
      status: { ...baseStatus, state: "disabled", paused: true },
      identity: { enrolled: "active" },
    });
    const restartApp = vi.fn();
    await renderHub(
      { enabled: true, origin: "https://app.ryco.space" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
        connectHostedIdentity,
        restartApp,
      },
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/hub/resume")),
      ).toBe(true),
    );
    expect(restartApp).not.toHaveBeenCalled();
  });

  it("says that a connection it could not save as off comes back", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "connecting" },
      identity: { enrolled: "active" },
    });
    await renderHub(
      { enabled: true, origin: "https://app.ryco.space" },
      { setHubLaunchConfig: vi.fn().mockRejectedValue(new Error("disk full")) },
    );
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect.element(page.getByText(/It connects again at the next start/)).toBeVisible();
    await expect.element(page.getByText("Turned off", { exact: true })).toBeVisible();
  });

  it("shows the Hub address and where it comes from, with nothing to type", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ origin: "https://hub.example.com", originSource: "environment" });
    await expect.element(page.getByText("https://hub.example.com")).toBeVisible();
    await expect.element(page.getByText(/Set by RYCO_HUB_ORIGIN/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Use app.ryco.space" }))
      .not.toBeInTheDocument();
  });

  it("goes back to app.ryco.space from an address of an earlier version", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(
      { origin: "https://hub.example.com", originSource: "saved" },
      { setHubLaunchConfig },
    );
    await page.getByRole("button", { name: "Use app.ryco.space" }).click();
    await vi.waitFor(() => expect(setHubLaunchConfig).toHaveBeenCalledWith({ resetOrigin: true }));
  });

  // First-run setup's tour links here, and the "Pairing link" search result jumps by id.
  it.each([
    [PAIRING_LINK_TARGET_ID, "Network access"],
    ["Remote environments", "Remote environments"],
    ["Hub", "Hub"],
  ])("reveals the %s target that setup links to", async (targetId, heading) => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, undefined, { targetId });

    await vi.waitFor(() =>
      expect(document.activeElement?.querySelector("h2, h3")?.textContent).toBe(heading),
    );
  });

  it("uses account setup instead of a second manual enrollment on Desktop", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
        connectHostedIdentity: vi.fn().mockResolvedValue({ status: "ready" }),
      },
    );

    await expect.element(page.getByText("Sign in to add this computer")).toBeVisible();
    await expect.element(page.getByText(/this computer joins it by itself/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Start enrollment" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("relaunches at once when no agent turn would be stopped", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ origin: "https://hub.example.com" }, { setHubLaunchConfig });

    await page.getByRole("button", { name: "Turn on" }).click();
    await vi.waitFor(() => expect(setHubLaunchConfig).toHaveBeenCalledWith({ enabled: true }));
    await expect
      .element(page.getByText("Restart while agents are working?"))
      .not.toBeInTheDocument();
  });

  it("asks before a relaunch would stop running agent turns", async () => {
    // Relaunching stopped the backend and killed in-flight provider turns
    // without a word; now the operator chooses.
    activeDesktopTurns.count = 2;
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ origin: "https://hub.example.com" }, { setHubLaunchConfig });

    await page.getByRole("button", { name: "Turn on" }).click();
    await expect.element(page.getByText("Restart while agents are working?")).toBeVisible();
    await expect.element(page.getByText(/2 agent turns are still running/)).toBeVisible();
    expect(setHubLaunchConfig).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect
      .element(page.getByText("Restart while agents are working?"))
      .not.toBeInTheDocument();
    expect(setHubLaunchConfig).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Turn on" }).click();
    await page.getByRole("button", { name: "Restart now" }).click();
    await vi.waitFor(() => expect(setHubLaunchConfig).toHaveBeenCalledWith({ enabled: true }));
  });

  it("asks before a relaunch while running turns cannot be counted yet", async () => {
    // An unknown local environment used to count as no running turns.
    activeDesktopTurns.count = null;
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ origin: "https://hub.example.com" }, { setHubLaunchConfig });

    await page.getByRole("button", { name: "Turn on" }).click();
    await expect.element(page.getByText("Restart while agents are working?")).toBeVisible();
    await expect.element(page.getByText(/Agent turns may still be running/)).toBeVisible();
    expect(setHubLaunchConfig).not.toHaveBeenCalled();
  });

  it("saves a deferred change at once and relaunches once the running turns finish", async () => {
    // A deferred change used to live only in renderer memory, so quitting or
    // crashing before the turns finished silently dropped it.
    activeDesktopTurns.count = 1;
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    const restartApp = vi.fn().mockResolvedValue(undefined);
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ origin: "https://hub.example.com" }, { setHubLaunchConfig, restartApp });

    await page.getByRole("button", { name: "Turn on" }).click();
    await page.getByRole("button", { name: "Restart after they finish" }).click();
    await vi.waitFor(() =>
      expect(setHubLaunchConfig).toHaveBeenCalledWith({ enabled: true, deferRelaunch: true }),
    );
    // The waiting notice is an app toast; this harness renders no toast viewport.
    await vi.waitFor(() => expect(desktopRelaunchScheduler.pending()).toBe(true));
    expect(restartApp).not.toHaveBeenCalled();

    activeDesktopTurns.count = 0;
    useStore.setState({});
    await vi.waitFor(() => expect(restartApp).toHaveBeenCalledOnce());
    expect(setHubLaunchConfig).toHaveBeenCalledOnce();
  });

  it("finishes account setup in place when the backend runs a standby connector", async () => {
    // Account sign-in used to enable the connector and relaunch Desktop,
    // killing running turns. A standby connector claims the node in place.
    activeDesktopTurns.count = 1;
    const restartApp = vi.fn().mockResolvedValue(undefined);
    const connectHostedIdentity = vi.fn().mockResolvedValue({ status: "ready" as const });
    stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub(
      { enabled: false, origin: "https://hub.example.com", restartRequired: false },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
        connectHostedIdentity,
        restartApp,
      },
    );

    await page.getByRole("button", { name: "Sign in" }).click();
    await vi.waitFor(() => expect(connectHostedIdentity).toHaveBeenCalledOnce());
    // The status poll is a static stub here; the account side is what settles.
    await expect
      .element(page.getByText("Signed in · This computer is not added yet").first())
      .toBeVisible();
    expect(restartApp).not.toHaveBeenCalled();
    await expect
      .element(page.getByText("Restart while agents are working?"))
      .not.toBeInTheDocument();
  });

  it("asks before account setup relaunches a connector that was turned off", async () => {
    activeDesktopTurns.count = 1;
    const restartApp = vi.fn().mockResolvedValue(undefined);
    let restartRequired = false;
    const connectHostedIdentity = vi.fn().mockImplementation(async () => {
      // Main persisted the enable; the running backend has the connector off.
      restartRequired = true;
      return { status: "ready" as const };
    });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, {
      getHubLaunchConfig: async () => ({
        enabled: false,
        origin: "https://hub.example.com",
        nodeName: null,
        allowFileSecretStore: false,
        fileSecretStoreFallbackSupported: true,
        hostedIdentitySupported: true,
        restartRequired,
      }),
      getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
      connectHostedIdentity,
      restartApp,
    });

    await page.getByRole("button", { name: "Sign in" }).click();
    await expect.element(page.getByText("Restart while agents are working?")).toBeVisible();
    expect(restartApp).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Restart now" }).click();
    await vi.waitFor(() => expect(restartApp).toHaveBeenCalledOnce());
  });

  it("records enrollment from a standby connector without restarting", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: false });
    const fetchMock = stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub({ enabled: false, origin: "https://hub.example.com" }, { setHubLaunchConfig });

    await page.getByRole("button", { name: "Start enrollment" }).click();
    await vi.waitFor(() =>
      expect(setHubLaunchConfig).toHaveBeenCalledWith({ enabled: true, applyOnNextLaunch: true }),
    );
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/hub/enrollment")),
      ).toBe(true),
    );
  });

  it("records the enrollment enable before the launch configuration has loaded", async () => {
    // Skipping the record left the new identity to standby, which turns any
    // existing identity off at the next launch.
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: false });
    const fetchMock = stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, {
      setHubLaunchConfig,
      getHubLaunchConfig: () => new Promise(() => undefined),
    });

    await page.getByRole("button", { name: "Start enrollment" }).click();
    await vi.waitFor(() =>
      expect(setHubLaunchConfig).toHaveBeenCalledWith({ enabled: true, applyOnNextLaunch: true }),
    );
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/hub/enrollment")),
      ).toBe(true),
    );
  });

  it("does not start enrollment when the enable cannot be recorded", async () => {
    const setHubLaunchConfig = vi.fn().mockRejectedValue(new Error("write failed"));
    const fetchMock = stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub({ enabled: false, origin: "https://hub.example.com" }, { setHubLaunchConfig });

    await page.getByRole("button", { name: "Start enrollment" }).click();
    await expect.element(page.getByText(/couldn't save the Hub connection setting/)).toBeVisible();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/hub/enrollment")),
    ).toBe(false);
  });

  it("offers device-code enrollment where native account setup cannot run", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com", hostedIdentitySupported: false },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "unavailable" }),
        connectHostedIdentity: vi.fn().mockResolvedValue({ status: "unavailable" }),
      },
    );

    await expect.element(page.getByText("Ready to enrol")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Start enrollment" })).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Ryco account", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("holds enrollment back while saved Hub settings wait on a restart", async () => {
    // The running connector enrols against the Hub it launched with, while the
    // approval hint named the saved address the restart would switch to.
    stubHubFetch({
      status: { ...baseStatus, state: "enrolling" },
      identity: { enrolled: "none" },
    });
    await renderHub({
      enabled: true,
      origin: "https://new-hub.example.com",
      hostedIdentitySupported: false,
      restartRequired: true,
    });

    await expect.element(page.getByRole("button", { name: "Restart Ryco" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Start enrollment" }))
      .not.toBeInTheDocument();
  });

  it("offers to add this computer when account login completed before the local node claim", async () => {
    const connectHostedIdentity = vi
      .fn()
      .mockResolvedValue({ status: "ready" as const, computerJoined: true as const });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(
      { enabled: false, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "ready" }),
        connectHostedIdentity,
      },
    );

    await expect
      .element(page.getByText("Signed in · This computer is not added yet").first())
      .toBeVisible();
    await expect
      .element(
        page.getByText("You are signed in. This computer is not in your account yet.").first(),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Turn on" })).not.toBeInTheDocument();
    // Signing out and in again stays in reach while the computer is out.
    await expect.element(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    await page.getByRole("button", { name: "Add this computer" }).click();
    expect(connectHostedIdentity).toHaveBeenCalledOnce();
  });

  it("says why a signed-in computer stayed out, and what the button does about it", async () => {
    // Removed from the account: the backend still holds its identity, so only
    // main can say that it is out. The press joins it again.
    const connectHostedIdentity = vi
      .fn()
      .mockResolvedValue({ status: "ready" as const, computerJoined: true as const });
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "degraded",
        degradedMode: "backing_off",
        failure: "authentication_failed",
      },
      identity: { enrolled: "active" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi
          .fn()
          .mockResolvedValue({ status: "ready", computerProblem: "removed" }),
        connectHostedIdentity,
      },
    );

    await expect
      .element(page.getByText(/This computer was removed from your account/))
      .toBeVisible();
    await expect
      .element(page.getByText("Signed in · This computer is not added yet"))
      .toBeVisible();
    await page.getByRole("button", { name: "Add this computer" }).click();
    expect(connectHostedIdentity).toHaveBeenCalledOnce();
    await expect
      .element(page.getByText("Signed in · This computer is in your account"))
      .toBeVisible();
    await expect
      .element(page.getByText(/This computer was removed from your account/))
      .not.toBeInTheDocument();
  });

  it.each([
    ["unreachable", /could not reach your account/, "Try again"],
    ["key-store", /cannot open this computer's key store/, "Try again"],
    ["environment-taken", /Another computer uses this computer's identity/, "Try again"],
    ["refused", /did not accept this computer/, "Try again"],
    ["connection-off", /connection is turned off/, "Add this computer"],
    ["restart-needed", /has to restart once/, "Restart Ryco"],
  ] as const)(
    "names the %s problem in plain words with one button",
    async (problem, text, button) => {
      stubHubFetch({
        status: { ...baseStatus, state: "disabled" },
        identity: { enrolled: "none" },
      });
      await renderHub(
        { enabled: false, origin: "https://hub.example.com" },
        {
          getHostedIdentityState: vi
            .fn()
            .mockResolvedValue({ status: "ready", computerProblem: problem }),
          connectHostedIdentity: vi.fn().mockResolvedValue({ status: "ready" }),
        },
      );

      await expect.element(page.getByText(text).first()).toBeVisible();
      await expect.element(page.getByRole("button", { name: button }).first()).toBeVisible();
      // Never a code, an id, or what a Hub said.
      expect(document.body.textContent).not.toContain(problem);
      expect(document.body.textContent).not.toContain("{");
    },
  );

  it("restarts through the guard and nothing else when the connection had been turned off", async () => {
    // "Turn off", a restart, then the press: the backend was started without
    // its connection, main saved the enable, and only a relaunch runs it.
    activeDesktopTurns.count = 1;
    const restartApp = vi.fn().mockResolvedValue(undefined);
    let restartRequired = false;
    const connectHostedIdentity = vi.fn().mockImplementation(async () => {
      restartRequired = true;
      return { status: "ready" as const, computerProblem: "restart-needed" as const };
    });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, {
      getHubLaunchConfig: async () => ({
        enabled: restartRequired,
        origin: "https://hub.example.com",
        nodeName: null,
        allowFileSecretStore: false,
        fileSecretStoreFallbackSupported: true,
        hostedIdentitySupported: true,
        restartRequired,
      }),
      getHostedIdentityState: vi
        .fn()
        .mockResolvedValue({ status: "ready", computerProblem: "connection-off" }),
      connectHostedIdentity,
      restartApp,
    });

    await page.getByRole("button", { name: "Add this computer" }).click();
    await expect.element(page.getByText("Restart while agents are working?")).toBeVisible();
    expect(restartApp).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Restart now" }).click();
    await vi.waitFor(() => expect(restartApp).toHaveBeenCalledOnce());
  });

  it("lets a person sign in, or add the computer, on its own Access page", async () => {
    // The page had the hint and the state, and nothing to press.
    const connectHostedIdentity = vi.fn().mockResolvedValue({ status: "ready" as const });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    window.desktopBridge = createDesktopBridgeStub({
      getHubLaunchConfig: async () => ({
        enabled: false,
        origin: "https://hub.example.com",
        nodeName: null,
        allowFileSecretStore: false,
        fileSecretStoreFallbackSupported: true,
        hostedIdentitySupported: true,
      }),
      getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
      connectHostedIdentity,
    });
    setServerConfigSnapshot(createBaseServerConfig());
    mounted = await render(
      <AppAtomRegistryProvider>
        <HubSection desktopBridge={window.desktopBridge} part="computer" />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Sign in to add this computer")).toBeVisible();
    await page.getByRole("button", { name: "Sign in" }).click();
    expect(connectHostedIdentity).toHaveBeenCalledOnce();
    // Signed in, and still out: the same row now adds it.
    await expect.element(page.getByRole("button", { name: "Add this computer" })).toBeVisible();
    await expect
      .element(page.getByText("Signed in · This computer is not added yet"))
      .toBeVisible();
  });

  it("restarts Desktop when the startup credential store was unavailable", async () => {
    const restartApp = vi.fn().mockResolvedValue(undefined);
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "degraded",
        degradedMode: "operator_action_required",
        failure: "identity_store_unavailable",
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" }, { restartApp });

    await page.getByRole("button", { name: "Restart Ryco" }).click();

    expect(restartApp).toHaveBeenCalledOnce();
  });

  it("runs automatic native account setup without exposing Hub identifiers", async () => {
    const connectHostedIdentity = vi
      .fn()
      .mockResolvedValue({ status: "ready" as const, computerJoined: true as const });
    stubHubFetch({
      status: { ...baseStatus, state: "online" },
      identity: { enrolled: "active" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue({ status: "signed-out" }),
        connectHostedIdentity,
      },
    );

    await expect.element(page.getByText("Not signed in")).toBeInTheDocument();
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect
      .element(page.getByText("Signed in · This computer is in your account"))
      .toBeInTheDocument();
    expect(connectHostedIdentity).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("account-");
    expect(document.body.textContent).not.toContain("node-");
  });

  it("connects and disconnects GitHub through bounded Desktop outcomes", async () => {
    const disconnected = {
      status: "ready" as const,
      github: { linkAvailable: true, identity: null },
    };
    const connected = {
      status: "ready" as const,
      github: {
        linkAvailable: true,
        identity: {
          provider: "github" as const,
          login: "octocat",
          displayName: "The Octocat",
          connectedAt: 1_700_000_000_000,
          lastUsedAt: null,
        },
      },
    };
    const connectHostedGitHub = vi.fn().mockResolvedValue({
      outcome: "committed" as const,
      state: connected,
    });
    const disconnectHostedGitHub = vi.fn().mockResolvedValue({
      outcome: "committed" as const,
      state: disconnected,
    });
    stubHubFetch({
      status: { ...baseStatus, state: "online" },
      identity: { enrolled: "active" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue(disconnected),
        connectHostedGitHub,
        disconnectHostedGitHub,
      },
    );

    await page.getByRole("button", { name: "Connect GitHub" }).click();
    await expect.element(page.getByText("GitHub · @octocat")).toBeVisible();
    expect(connectHostedGitHub).toHaveBeenCalledWith(undefined);
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    expect(disconnectHostedGitHub).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Disconnect GitHub", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Connect GitHub" })).toBeVisible();
    expect(disconnectHostedGitHub).toHaveBeenCalledWith(undefined);
    expect(document.body.textContent).not.toContain("providerSubject");
    expect(document.body.textContent).not.toContain("accessToken");
  });

  it("discards the Desktop staged GitHub link when step-up is cancelled", async () => {
    const state = {
      status: "ready" as const,
      github: { linkAvailable: true, identity: null },
    };
    const cancelHostedGitHubConnection = vi.fn().mockResolvedValue(undefined);
    stubHubFetch({
      status: { ...baseStatus, state: "online" },
      identity: { enrolled: "active" },
    });
    await renderHub(
      { enabled: true, origin: "https://hub.example.com" },
      {
        getHostedIdentityState: vi.fn().mockResolvedValue(state),
        connectHostedGitHub: vi.fn().mockResolvedValue({
          outcome: "step-up-required",
          state,
        }),
        cancelHostedGitHubConnection,
      },
    );

    await page.getByRole("button", { name: "Connect GitHub" }).click();
    await expect.element(page.getByLabelText("Authenticator code")).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await vi.waitFor(() => expect(cancelHostedGitHubConnection).toHaveBeenCalledOnce());
  });

  it("saves a trimmed pre-enrollment node name", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ nodeName: "Build node" }, { setHubLaunchConfig });

    const input = page.getByRole("textbox", { name: "Hub node name" });
    await expect.element(input).toHaveValue("Build node");
    await input.fill("  Release node  ");
    await page.getByRole("button", { name: "Save and restart" }).click();
    expect(setHubLaunchConfig).toHaveBeenCalledWith({
      nodeName: "Release node",
    });
  });

  it("settles a reverted change that the running backend already serves", async () => {
    // Desktop saves a change back to what runs without relaunching. The panel
    // used to keep saving and keep the stale restart notice until remount.
    const config = {
      enabled: false,
      origin: null,
      nodeName: "Release node",
      allowFileSecretStore: false,
      fileSecretStoreFallbackSupported: true,
      hostedIdentitySupported: true,
      restartRequired: true,
    };
    const setHubLaunchConfig = vi.fn().mockImplementation(async () => {
      config.nodeName = "Build node";
      config.restartRequired = false;
      return { relaunching: false };
    });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, {
      setHubLaunchConfig,
      getHubLaunchConfig: async () => ({ ...config }),
    });

    await expect
      .element(page.getByText("Saved Hub settings apply after Ryco restarts."))
      .toBeVisible();
    const input = page.getByRole("textbox", { name: "Hub node name" });
    await expect.element(input).toHaveValue("Release node");
    await input.fill("Build node");
    await page.getByRole("button", { name: "Save and restart" }).click();
    await vi.waitFor(() =>
      expect(setHubLaunchConfig).toHaveBeenCalledWith({ nodeName: "Build node" }),
    );
    await expect
      .element(page.getByText("Saved Hub settings apply after Ryco restarts."))
      .not.toBeInTheDocument();
    await expect.element(input).toBeEnabled();
    await expect.element(page.getByRole("button", { name: "Saving…" })).not.toBeInTheDocument();
  });

  it("resets a configured node name to automatic", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub({ nodeName: "Build node" }, { setHubLaunchConfig });

    const input = page.getByRole("textbox", { name: "Hub node name" });
    await input.fill("");
    await page.getByRole("button", { name: "Save and restart" }).click();
    expect(setHubLaunchConfig).toHaveBeenCalledWith({ nodeName: null });
  });

  it("rejects an overlong node name before it reaches the desktop bridge", async () => {
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, { setHubLaunchConfig });

    await page.getByRole("textbox", { name: "Hub node name" }).fill("N".repeat(101));

    await expect.element(page.getByText("Use 100 characters or fewer.")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Save and restart" }))
      .not.toBeInTheDocument();
    expect(setHubLaunchConfig).not.toHaveBeenCalled();
  });

  it("keeps the Hub and the name once an identity exists, and offers leaving", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: false, origin: "https://hub.example.com", originSource: "saved" });

    // Status is identical to the previous test; only the identity summary differs.
    await expect.element(page.getByText("Turned off")).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Use app.ryco.space" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("textbox", { name: "Hub node name" })).toBeDisabled();
    await expect
      .element(page.getByText(/Leave this Hub to go back to app\.ryco\.space/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/Rename it on its page under Overview/))
      .toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Leave this Hub" })).toBeInTheDocument();
  });

  it("renders the enrollment comparison with every field the approval screen shows", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "awaiting_approval" },
      identity: { enrolled: "pending" },
      enrollment: {
        deviceCode: "K7P2-N4QX",
        fingerprint: `SHA256:${"A".repeat(43)}`,
        label: "Laurin's MacBook Pro",
        platformOs: "darwin",
        platformArch: "arm64",
        clientVersion: "0.0.17",
        algorithm: "ed25519",
        expiresAt: "2036-04-07T00:10:00.000Z",
        pollIntervalMs: 5_000,
      },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await expect.element(page.getByText("Waiting for approval on the Hub")).toBeInTheDocument();
    for (const field of [
      "Label",
      "Platform",
      "Version",
      "Algorithm",
      "Fingerprint",
      "Expires",
      "Device code",
    ]) {
      await expect.element(page.getByText(field, { exact: true })).toBeInTheDocument();
    }
    await expect.element(page.getByText(`SHA256:${"A".repeat(43)}`)).toBeInTheDocument();
    await expect.element(page.getByText("K7P2-N4QX")).toBeInTheDocument();
    // The compare instruction has to be present, or the fields are decoration.
    await expect
      .element(
        page.getByText(
          "If the fingerprint on the Hub differs by even one character, deny it there and cancel here.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("tries again at once for a person who does not want to wait", async () => {
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "degraded",
        degradedMode: "backing_off",
        failure: "network_unavailable",
        reconnectAttempt: 3,
        nextRetryAt: "2099-01-01T00:00:00.000Z",
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await expect.element(page.getByText("Reconnecting")).toBeInTheDocument();
    await page.getByRole("button", { name: "Retry now" }).click();
    await expect.element(page.getByText("Connecting", { exact: true })).toBeVisible();
  });

  it("offers a retry for a duplicate process, which schedules none of its own", async () => {
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "degraded",
        degradedMode: "operator_action_required",
        failure: "connection_replaced",
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await expect
      .element(page.getByText("Another process connected as this machine"))
      .toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Retry now" })).toBeInTheDocument();
  });

  it("says a revoked node will not retry, rather than looking stuck", async () => {
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "revoked",
        failure: "authentication_failed",
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await expect.element(page.getByText("Revoked at the Hub")).toBeInTheDocument();
    await expect.element(page.getByText(/will not retry/)).toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Leave this Hub" })).toBeInTheDocument();
  });

  it("warns before erasing the key, and names what leaving does not do", async () => {
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "revoked",
        failure: "authentication_failed",
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await page.getByRole("button", { name: "Leave this Hub" }).click();

    await expect.element(page.getByText("Leave this Hub?")).toBeInTheDocument();
    await expect.element(page.getByText(/join as a new machine/)).toBeInTheDocument();
    // The orphan record is the thing an operator will otherwise be surprised by.
    await expect.element(page.getByText(/until an owner removes it/)).toBeInTheDocument();
  });

  it("shows the session count and the role explainer while online", async () => {
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "online",
        protocolMajor: 1,
        protocolMinor: 2,
        activeChannels: 2,
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" });

    await expect.element(page.getByText("Connected")).toBeInTheDocument();
    await expect.element(page.getByText("2 active sessions")).toBeInTheDocument();
    await expect.element(page.getByText(/Managed on the Hub, not here/)).toBeInTheDocument();
  });

  it("keeps advanced launch settings collapsed until they are requested", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub();

    await expect.element(page.getByRole("button", { name: /Show advanced options/ })).toBeVisible();
    await expect.element(page.getByText("Protected key fallback")).not.toBeInTheDocument();

    await page.getByRole("button", { name: /Show advanced options/ }).click();

    await expect.element(page.getByText("Protected key fallback")).toBeVisible();
    await expect
      .element(
        page.getByRole("switch", {
          name: "Allow permissioned-file Hub key storage",
        }),
      )
      .toBeEnabled();
    await expect.element(page.getByText(/--hub-connector-enabled/, { exact: false })).toBeVisible();
  });

  it("confirms and restarts before enabling permissioned-file key storage", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const setHubLaunchConfig = vi.fn().mockResolvedValue({ relaunching: true });
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "none" },
    });
    await renderHub(undefined, { confirm, setHubLaunchConfig });

    await page.getByRole("button", { name: /Show advanced options/ }).click();
    await page.getByRole("switch", { name: "Allow permissioned-file Hub key storage" }).click();

    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("Ryco will restart. Existing keys are not moved."),
    );
    expect(setHubLaunchConfig).toHaveBeenCalledWith({
      allowFileSecretStore: true,
    });
  });

  it("locks key custody after enrollment and explains why", async () => {
    stubHubFetch({
      status: { ...baseStatus, state: "disabled" },
      identity: { enrolled: "active" },
    });
    await renderHub({ allowFileSecretStore: false });

    await page.getByRole("button", { name: /Show advanced options/ }).click();

    await expect
      .element(
        page.getByRole("switch", {
          name: "Allow permissioned-file Hub key storage",
        }),
      )
      .toBeDisabled();
    await expect.element(page.getByText(/Locked while this machine holds/)).toBeVisible();
  });

  it("shows bounded relay diagnostics and opens the standalone guide", async () => {
    const openExternal = vi.fn().mockResolvedValue(true);
    stubHubFetch({
      status: {
        ...baseStatus,
        state: "online",
        protocolMajor: 1,
        protocolMinor: 2,
        activeChannels: 3,
        queuedBytes: 1536,
      },
      identity: { enrolled: "active" },
    });
    await renderHub({ enabled: true, origin: "https://hub.example.com" }, { openExternal });

    await page.getByRole("button", { name: /Show advanced options/ }).click();

    await expect.element(page.getByText("1.2", { exact: true })).toBeVisible();
    await expect.element(page.getByText("1.5 KiB", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Open relay guide" }).click();
    expect(openExternal).toHaveBeenCalledWith(expect.stringContaining("relay-architecture"));
  });
});
