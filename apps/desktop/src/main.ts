import { canReadSavedReviews } from "./desktopReviewAccess.ts";
import { createQuitShortcutGuard } from "./quitShortcut.ts";
import {
  desktopAppIconResourceName,
  isDesktopAppIconPlatform,
  macDockIconAction,
} from "./appIcon.ts";
import type { DesktopCliCommandEnvironment } from "./desktopCliCommand.ts";
import type { ExpectedTeamId, NightlyHandoffEnvironment } from "./nightlyHandoff.ts";
import { buildEditMenu, resolvePasteAsTextTarget } from "./editMenu.ts";
import { navigateWindow, swipeNavigation } from "./desktopNavigationCommands.ts";
import { createQuitCleanupHandler } from "./quitCleanup.ts";
import {
  createQuitGuardRequester,
  createRunningChatsQuitConfirmation,
  createSystemShutdownNotice,
  type QuitDialogOptions,
} from "./quitConfirmation.ts";
import { DESKTOP_QUIT_GUARD_IPC } from "./quitGuardChannels.ts";
import { Duplex } from "node:stream";
import {
  attachDesktopResourceTelemetry,
  type DesktopBackendPipe,
} from "./desktopResourceTelemetry.ts";
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopComputerUseRuntime } from "./computerUse/runtime.ts";
import type { DesktopWindowCapture } from "./windowCapture.ts";

import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  Notification,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  webContents,
  WebContentsView,
} from "electron";
import type { MenuItemConstructorOptions } from "electron";
import {
  DESKTOP_PASTE_AS_TEXT_MENU_ACTION,
  EnvironmentId,
  type DesktopAppBranding,
  type DesktopHostedIdentityActionResult,
  type DesktopHostedIdentityMissing,
  type DesktopComputerJoinProblem,
  type DesktopHostedIdentityState,
  type DesktopServerExposureMode,
  type DesktopServerExposureState,
  type DesktopUpdateChannel,
  type DesktopRemoteInstallState,
  type DesktopDatabaseCompactionState,
  type DesktopUpdateState,
  type DesktopWorkspaceTransportActivation,
  type ScopedThreadRef,
} from "@ryco/contracts";
import type { DesktopHubNodeLinkResult } from "@ryco/contracts/node-link-relay";
import type { AppUpdater, UpdateDownloadedEvent } from "electron-updater";

import {
  desktopAppAutomaticUpdateMode,
  type DesktopAppUpdateRequestFrame,
  type DesktopBackendLifecycleFrame,
} from "@ryco/shared/desktopResourceTelemetry";
import { isRemoteEditorLink } from "@ryco/shared/remoteEditorLink";
import { AsyncRotatingFileSink, DESKTOP_BACKEND_LOG_FILE_NAME } from "@ryco/shared/logging";
import { normalizeHubNodeName } from "@ryco/shared/nodeIdentity";

import { rycoDesktopFlavorIdentity, updateFilesBelongToFlavor } from "@ryco/shared/desktopFlavor";
import {
  flavorImportAllowedSourceHome,
  takeFlavorImportLaunchToken,
} from "@ryco/shared/flavorImport";
import { readEnv } from "@ryco/shared/runtimeEnv";
import { parsePersistedServerObservabilitySettings } from "@ryco/shared/serverSettings";
import {
  applyShellEnvironment,
  applyShellEnvironmentCache,
  captureShellEnvironment,
  createShellEnvironmentCacheRecord,
  readShellEnvironmentCache,
  type ShellEnvironment,
  writeShellEnvironmentCache,
} from "@ryco/shared/shellEnvironment";
import type { RemoteRycoRunnerOptions } from "@ryco/ssh/tunnel";
import {
  hasPriorDesktopRendererState,
  readDesktopRendererOriginPort,
  resolveDesktopPersistedBackendPort,
  resolveDesktopBackendPort,
  resolveDesktopBackendStartPort,
  shouldPersistDesktopBackendPort,
  writeDesktopRendererOriginPort,
} from "./backendPort.ts";
import {
  isCodeCachedAsset,
  parseRendererCodeCacheMarker,
  planRendererCodeCachePrune,
  serializeRendererCodeCacheMarker,
} from "./rendererCodeCachePrune.ts";
import {
  type AppLoadRequest,
  type BackendAppWindowMoment,
  EARLY_APP_LOAD_COMMIT_TIMEOUT_MS,
  isAppLoadAwaitingCommit,
  isAppLoadRequestCurrent,
  isEarlyAppLoadStalled,
  resolveBackendAppWindowAction,
  resolveCrashedAppWindowRecovery,
} from "./backendAppWindowLoad.ts";
import {
  createDesktopBackendChildEnv,
  DESKTOP_BACKEND_BOOTSTRAP_FD,
  DESKTOP_BACKEND_TELEMETRY_FD,
  desktopBackendSpawnArgs,
  discardEarlyDesktopBackend,
  type DesktopBackendChild,
  isEarlyDesktopBackendStale,
  readDesktopLaunchRecord,
  resolveDesktopBackendEntry,
  spawnDesktopBackend,
  stopDesktopBackendChild,
  takeEarlyDesktopBackend,
  terminateDesktopBackendChild,
} from "./backendLauncher.ts";
import {
  BackendOutputCapture,
  BackendOutputTail,
  BackendPortMismatchError,
  BackendReadinessTracker,
  type BackendReadySource,
  createBackendFailurePolicy,
} from "./backendStartup.ts";
import { pruneStaleDesktopCompileCaches } from "./compileCacheDirectory.ts";
import { createDesktopWorkspaceActivity } from "./desktopBackgroundSignal.ts";
import type { DesktopHostedIdentityResumeRetry } from "./desktopHostedIdentityRetry.ts";
import {
  resetDesktopWorkspaceRenderer,
  watchDesktopWorkspaceRenderer,
} from "./desktopWorkspaceRendererLifetime.ts";
import { readDesktopFlavor } from "./desktopFlavor.ts";
import {
  configuredDesktopBaseDir,
  resolveDesktopPaths,
  resolveDesktopUserDataPath,
} from "./desktopPaths.ts";
import { registerDeferredIpcHandlers } from "./deferredIpc.ts";
import { DESKTOP_HUB_ORIGIN_ENVIRONMENT, resolveDesktopHubAddress } from "./desktopHubAddress.ts";
import {
  DESKTOP_STARTUP_MARKS_CHANNEL,
  formatRendererStartupMarks,
  parseRendererStartupReport,
} from "./startupMarks.ts";
import {
  type DesktopHubConnectorLaunch,
  type DesktopSettings,
  type DesktopTailscaleServeLaunch,
  DEFAULT_DESKTOP_SETTINGS,
  desktopHubAllowsBackgroundNodeClaim,
  desktopHubLaunchNeedsRestart,
  isDesktopHostedIdentitySupported,
  pendingDesktopServerExposureMode,
  pendingDesktopTailscaleServe,
  readDesktopSettings,
  resolveDesktopHubConnectorLaunch,
  resolveDesktopTailscaleServeLaunch,
  setDesktopServerExposurePreference,
  resolveDefaultDesktopSettings,
  setDesktopHubPreference,
  writeDesktopSettings,
} from "./desktopSettings.ts";
import {
  BackendAgentWorkTracker,
  DESKTOP_KEEP_AWAKE_RECHECK_MS,
  DesktopKeepAwakeController,
  isDesktopNodeReachable,
} from "./desktopKeepAwake.ts";
import { writeFileAtomicallySync } from "./atomicFileWrite.ts";
import {
  createLaunchAtLogin,
  LAUNCHED_AT_LOGIN_ARG,
  MAC_LOGIN_ITEMS_SETTINGS_URL,
  resolveLinuxAutostartPath,
  wasLaunchedAtLogin,
} from "./launchAtLogin.ts";
import { createLocalNetworkCertificates } from "./localNetworkCertificates.ts";

import { isBackendReadinessAborted, waitForHttpReady } from "./backendReadiness.ts";
import { createBackendRestartBackoff } from "./backendRestartBackoff.ts";
import { sanitizeLogValue } from "./logValue.ts";
import {
  canReplaceDatabaseInPlace,
  DATABASE_LIST_TIMEOUT_MS,
  DATABASE_RESTORE_TIMEOUT_MS,
  pickRestorableBackup,
  readRestoreOutcome,
  type RestorableBackup,
  runServerCli,
  type ServerCliLaunch,
} from "./databaseRecovery.ts";
import {
  applyDoctorProgress,
  compactionRecord,
  DATABASE_COMPACTION_COMMAND,
  DATABASE_COMPACTION_RECORD_FILE,
  DATABASE_COMPACTION_TIMEOUT_MS,
  parseDoctorProgressLine,
  readCompactionOutcome,
  startingState,
} from "./databaseCompaction.ts";
import { runRecoveryDialogLoop } from "./recoveryDialog.ts";
import {
  attachRendererCrashRecovery,
  type RendererCrashRecovery,
  type RendererRecoveryAttempt,
} from "./rendererCrashRecovery.ts";
import { watchUpdateDownload, type WatchedUpdateDownload } from "./updateDownloadWatchdog.ts";
import {
  createDesktopWindowStateStore,
  DESKTOP_WINDOW_MIN_SIZE,
  DESKTOP_WINDOW_STATE_FILE_NAME,
  type DesktopWindowBounds,
  isWindowPositionUnreported,
} from "./windowState.ts";

import {
  resolveDesktopCoreAdvertisedEndpoints,
  resolveDesktopServerExposure,
} from "./serverExposure.ts";
import type { DesktopSshEnvironmentBridge } from "./sshEnvironment.ts";
import { DESKTOP_SSH_INVOKE_CHANNELS } from "./sshEnvironmentChannels.ts";
import { createStartupTiming, formatStartupTimingEntry } from "./startupTiming.ts";
import { waitForBackendStartupReady } from "./backendStartupReadiness.ts";
import { getAutoUpdateDisabledReason, shouldBroadcastDownloadProgress } from "./updateState.ts";
import { doesVersionMatchDesktopUpdateChannel } from "./updateChannels.ts";
import { AutomaticAppUpdates } from "./automaticAppUpdates.ts";
import {
  DESKTOP_UPDATE_INSTALL_RECORD_FILE,
  removeDesktopUpdateInstallRecord,
  settleDesktopUpdateInstallRecord,
  writeDesktopUpdateInstallRecord,
} from "./updateInstallRecord.ts";
import { createRemoteAppInstaller, REMOTE_INSTALL_COUNTDOWN_MS } from "./remoteAppInstall.ts";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";
import { resolveDesktopAppBranding } from "./appBranding.ts";
import { installAppPermissionHandlers } from "./appPermissions.ts";
import { isAppWindowNavigationAllowed } from "./appWindowNavigation.ts";
import { createAppMenuActionDispatch, createAppWindowRegistry } from "./appWindows.ts";
import { createThreadWindows, threadWindowUrl, projectThreadWindowState } from "./threadWindows.ts";
import { handleAppInvoke, INVALID_APP_SENDER_MESSAGE } from "./appInvoke.ts";
import { bindFirstRevealTrigger, type RevealSubscription } from "./windowReveal.ts";
import {
  createWindowTranslucencyController,
  type WindowMaterialAddon,
} from "./windowTranslucency.ts";

import { installThreadNotificationIpc } from "./threadNotifications.ts";
import {
  createUnsignedMacUpdateInstallScript,
  parseMacCodeSignatureKind,
  resolveMacAppBundlePath,
  resolveMacUpdateTargetAppPath,
  shouldUseUnsignedMacUpdateInstaller,
  type MacCodeSignatureKind,
} from "./unsignedMacUpdateInstaller.ts";
import { lazyAsyncResource } from "./lazyAsyncResource.ts";
import type { DesktopNativeSecurityHelper } from "./nativeSecurityHelper.ts";
import {
  type DesktopProtectedRecordStore,
  desktopProtectedRecordExists,
} from "./protectedRecordStore.ts";
import {
  createDesktopNativeAuthorization,
  DesktopAuthorizationCallbackBroker,
  desktopAuthorizationCallbackUri,
  findDesktopAuthorizationCallback,
  resolveDesktopAuthorizationCallback,
  type DesktopAuthorizationVariant,
} from "./nativeAuthorization.ts";
import { desktopComputerJoinState } from "./desktopComputerJoin.ts";
import type {
  DesktopHostedGitHubActionResult,
  DesktopHostedIdentityCoordinator,
  DesktopHostedIdentityStatus,
} from "./desktopHostedIdentity.ts";
import type { DesktopHubAccountResult } from "@ryco/contracts/desktop-hub-account";
import type * as DesktopHubStack from "./desktopHubStack.ts";
import type { DesktopNativeE2eeHandshakeService } from "./desktopNativeE2eeHandshake.ts";
import type { DesktopThreadContentCache } from "./desktopThreadContentCache.ts";
import type {
  DesktopWorkspaceClient,
  DesktopWorkspaceClientSnapshot,
} from "./desktopWorkspaceClient.ts";

import { registerAppPreferencesIpc } from "./appPreferencesIpc.ts";
import { registerAppToolsIpc } from "./appToolsIpc.ts";
import { registerClientPersistenceIpc } from "./clientPersistenceIpc.ts";
import { registerServerAccessIpc } from "./serverAccessIpc.ts";
import { registerUpdateIpc } from "./updateIpc.ts";
import { registerWindowShellIpc } from "./windowShellIpc.ts";
import {
  DESKTOP_WORKSPACE_IPC,
  DESKTOP_WORKSPACE_LEASE_EXPIRED_REPLY,
  isDesktopWorkspaceLeaseExpiredError,
} from "./desktopWorkspaceChannels.ts";
import type { DesktopWorkspaceRelayManager, ThreadRelayOwner } from "./desktopWorkspaceRelay.ts";
import { createResilientStdIoWriter } from "./resilientStdIo.ts";
import {
  GET_APP_BRANDING_CHANNEL,
  GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL,
  GET_THREAD_WINDOW_CHANNEL,
  OPEN_THREAD_WINDOW_CHANNEL,
  MENU_ACTION_CHANNEL,
  SYSTEM_RESUMED_CHANNEL,
  DATABASE_COMPACTION_STATE_CHANNEL,
  UPDATE_STATE_CHANNEL,
  QUIT_SHORTCUT_FEEDBACK_CHANNEL,
  GET_HOSTED_IDENTITY_STATUS_CHANNEL,
  CONNECT_HOSTED_IDENTITY_CHANNEL,
  DISCONNECT_HOSTED_IDENTITY_CHANNEL,
  CONNECT_HOSTED_GITHUB_CHANNEL,
  DISCONNECT_HOSTED_GITHUB_CHANNEL,
  CANCEL_HOSTED_GITHUB_CONNECTION_CHANNEL,
  CREATE_HUB_NODE_LINK_CHANNEL,
  HUB_ACCOUNT_CHANNEL,
  NEARBY_DEVICES_CHANNEL,
  WINDOWS_FIREWALL_CHANNEL,
  LOCAL_NETWORK_CERTIFICATES_CHANNEL,
  DESKTOP_COMPUTER_USE_IPC,
} from "./desktopIpcChannels.ts";

const desktopLaunchRecord = readDesktopLaunchRecord();
const desktopStartupTiming = createStartupTiming();
// Electron's performance origin is process start: make the time spent before
// this mark (Electron itself, then loading this bundle) visible in the log.
desktopStartupTiming.mark(
  "desktop.launch",
  `processUptimeMs=${Math.round(desktopStartupTiming.origin)}${
    desktopLaunchRecord === null
      ? ""
      : ` entryStartMs=${Math.round(desktopLaunchRecord.entryStartedAtMs)} mainModuleLoadMs=${Math.round(
          desktopStartupTiming.origin - desktopLaunchRecord.entryStartedAtMs,
        )} compileCache=${desktopLaunchRecord.compileCacheDir === null ? "off" : "on"}`
  }`,
);
const STARTUP_TIMING_STDOUT = readEnv("RYCO_DESKTOP_STARTUP_TIMING_STDOUT")?.trim() === "1";
const DESKTOP_OPEN_DEVTOOLS = readEnv("RYCO_DESKTOP_OPEN_DEVTOOLS")?.trim() === "1";
const DESKTOP_DISABLE_GPU = readEnv("RYCO_DESKTOP_DISABLE_GPU")?.trim() === "1";

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const isDesktopAuthorizationCallbackRelay =
  isDevelopment && process.env.RYCO_DESKTOP_CALLBACK_RELAY === "1";
/** Ryco or Ryco Nightly (`@ryco/shared/desktopFlavor`): the data home, profile and update channel follow it. */
const DESKTOP_FLAVOR = readDesktopFlavor({ appPath: app.getAppPath(), isPackaged: app.isPackaged });
const DESKTOP_FLAVOR_IDENTITY = rycoDesktopFlavorIdentity(DESKTOP_FLAVOR);
/** The one channel this app updates from; it never takes a version outside it, nor a downgrade. */
const DESKTOP_UPDATE_CHANNEL: DesktopUpdateChannel = DESKTOP_FLAVOR_IDENTITY.updateChannel;
const DESKTOP_PATHS = resolveDesktopPaths({
  configuredBaseDir: configuredDesktopBaseDir(DESKTOP_FLAVOR),
  isDevelopment,
  flavor: DESKTOP_FLAVOR,
});
const BACKEND_BASE_DIR = DESKTOP_PATHS.backendBaseDir;
/**
 * Ryco Nightly only: the one Ryco data home its backend may copy from when Ryco asked for a copy
 * (`@ryco/shared/flavorImport`): the home Ryco handed over when it opened Nightly, else `~/.ryco`.
 * Never Nightly's own home. Ryco itself sends none, so its backend never takes a copy.
 */
const FLAVOR_IMPORT_SOURCE_HOME =
  DESKTOP_FLAVOR === "nightly"
    ? flavorImportAllowedSourceHome({
        env: process.env,
        homeDir: OS.homedir(),
        nightlyHome: BACKEND_BASE_DIR,
      })
    : null;
/**
 * Ryco Nightly only: the token of the launch Ryco opened it with to take a copy. Taken out of this
 * process's environment so nothing it starts inherits it; the backend takes only that request.
 */
const FLAVOR_IMPORT_TOKEN =
  DESKTOP_FLAVOR === "nightly" ? takeFlavorImportLaunchToken(process.env) : null;
const STATE_DIR = DESKTOP_PATHS.stateDir;
const DESKTOP_SETTINGS_PATH = DESKTOP_PATHS.desktopSettingsPath;
const CLIENT_SETTINGS_PATH = Path.join(STATE_DIR, "client-settings.json");
const DESKTOP_WINDOW_STATE_PATH = Path.join(STATE_DIR, DESKTOP_WINDOW_STATE_FILE_NAME);
const SAVED_ENVIRONMENT_REGISTRY_PATH = Path.join(STATE_DIR, "saved-environments.json");
const SHELL_ENVIRONMENT_CACHE_PATH = DESKTOP_PATHS.shellEnvironmentCachePath;
const DESKTOP_WORKSPACE_CLIENT_DIR = Path.join(STATE_DIR, "desktop-workspace-client");
const DESKTOP_WORKSPACE_CACHE_PATH = Path.join(DESKTOP_WORKSPACE_CLIENT_DIR, "metadata-v1.json");
const DESKTOP_WORKSPACE_WARM_SET_PATH = Path.join(DESKTOP_WORKSPACE_CLIENT_DIR, "warm-set-v1.json");
const DESKTOP_SCHEME = "ryco";
const DESKTOP_BOOT_HOST = "app";
const DESKTOP_BOOT_PATH = "/desktop-boot.html";
const ROOT_DIR = Path.resolve(__dirname, "../../..");
// Dev-only SSH launcher override. Set this to an absolute path on the SSH host
// for a built server entry, for example:
// "/Users/julius/Development/Work/codething-mvp/apps/server/dist/bin.mjs"
const DEV_REMOTE_SERVER_ENTRY_PATH = readEnv("RYCO_DEV_REMOTE_SERVER_ENTRY_PATH")?.trim() ?? "";
const desktopAppBranding: DesktopAppBranding = resolveDesktopAppBranding({
  isDevelopment,
  appVersion: app.getVersion(),
  flavor: DESKTOP_FLAVOR,
});
const APP_DISPLAY_NAME = desktopAppBranding.displayName;
const APP_USER_MODEL_ID = isDevelopment
  ? "com.sak0a.ryco.dev"
  : DESKTOP_FLAVOR_IDENTITY.appUserModelId;
const LINUX_DESKTOP_ENTRY_NAME = isDevelopment
  ? "ryco-dev.desktop"
  : `${DESKTOP_FLAVOR_IDENTITY.linuxName}.desktop`;
const LINUX_WM_CLASS = isDevelopment ? "ryco-dev" : DESKTOP_FLAVOR_IDENTITY.linuxName;
// Opens Ryco when the user signs in, so a restarted machine is reachable again by itself.
const desktopLaunchAtLogin = createLaunchAtLogin({
  platform: process.platform,
  packaged: app.isPackaged,
  loginItems: app,
  execPath: process.execPath,
  appImagePath: readEnv("APPIMAGE"),
  linuxAutostartPath: resolveLinuxAutostartPath({
    xdgConfigHome: readEnv("XDG_CONFIG_HOME"),
    home: OS.homedir(),
    linuxName: DESKTOP_FLAVOR_IDENTITY.linuxName,
  }),
  displayName: APP_DISPLAY_NAME,
  fileSystem: {
    read: (path) => {
      try {
        return FS.readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    write: (path, contents) => writeFileAtomicallySync(path, contents, { fileMode: 0o644 }),
    remove: (path) => FS.rmSync(path, { force: true }),
  },
  log: (message) => logDesktopEvent(message),
});
const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const COMMIT_HASH_DISPLAY_LENGTH = 12;
const LOG_DIR = DESKTOP_PATHS.logDir;
const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
// Parity with the provider logs: a crash-loop investigation needs the last few
// files, not 200 MiB of history.
const LOG_FILE_MAX_FILES = 3;
// The backup depth before LOG_FILE_MAX_FILES dropped to 3: upgraded installs
// may still hold backups up to this index, which every launch removes.
const LEGACY_LOG_FILE_MAX_FILES = 10;
const APP_RUN_ID = Crypto.randomBytes(6).toString("hex");
const SERVER_SETTINGS_PATH = Path.join(STATE_DIR, "settings.json");
const AUTO_UPDATE_STARTUP_DELAY_MS = 15_000;
// electron-updater costs ~30 ms to load; nothing needs it while the app boots.
const AUTO_UPDATE_CONFIGURE_DELAY_MS = 3_000;
// The HTTP probe is only a last resort behind the backend's own readiness frame
// and its "Listening on" line; probing earlier just lands in the bind window.
const BACKEND_HTTP_READINESS_FALLBACK_DELAY_MS = 3_000;
const SHELL_ENVIRONMENT_WORKER_PATH = Path.join(__dirname, "shellEnvironmentWorker.cjs");
// A cached shell environment is refreshed this long after the backend is ready.
const SHELL_ENVIRONMENT_REFRESH_DELAY_MS = 5_000;
const COMPILE_CACHE_HOOK_PATH = Path.join(__dirname, "compileCache.cjs");
const RENDERER_CACHE_VERSION_FILE = "renderer-cache-version";
const AUTO_UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;
const UNSIGNED_MAC_UPDATE_INSTALLER_DIR = Path.join(STATE_DIR, "update-installers");
const UPDATE_INSTALL_RECORD_PATH = Path.join(STATE_DIR, DESKTOP_UPDATE_INSTALL_RECORD_FILE);
const UNSIGNED_MAC_UPDATE_INSTALLER_LOG_PATH = Path.join(LOG_DIR, "unsigned-mac-update.log");
const NATIVE_SECURITY_DIR = Path.join(STATE_DIR, "native-security");

if (!isDevelopment) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: DESKTOP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        codeCache: true,
      },
    },
  ]);
}

const DESKTOP_LOOPBACK_HOST = "127.0.0.1";
const DESKTOP_REQUIRED_PORT_PROBE_HOSTS = ["0.0.0.0", "::"] as const;
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_COLOR = "#01000000"; // #00000000 does not work correctly on Linux
const TITLEBAR_LIGHT_SYMBOL_COLOR = "#1f2937";
const TITLEBAR_DARK_SYMBOL_COLOR = "#f8fafc";

type WindowTitleBarOptions = Pick<
  BrowserWindowConstructorOptions,
  "titleBarOverlay" | "titleBarStyle" | "trafficLightPosition"
>;

type DesktopUpdateErrorContext = DesktopUpdateState["errorContext"];
type LinuxDesktopNamedApp = Electron.App & {
  setDesktopName?: (desktopName: string) => void;
};

let mainWindow: BrowserWindow | null = null;
let computerUseRuntime: DesktopComputerUseRuntime | null = null;
/** Registers the Computer-use and project browser IPC once its stack has loaded. */
let registerComputerUseStackIpc: ((runtime: DesktopComputerUseRuntime) => void) | null = null;
let desktopWindowCapture: DesktopWindowCapture | null = null;
/** Registers composer window capture IPC once its module has loaded (macOS only). */
let registerWindowCaptureIpc: (() => void) | null = null;
const desktopAuthorizationBroker = new DesktopAuthorizationCallbackBroker();
let desktopHostedIdentityCoordinator: DesktopHostedIdentityCoordinator | null = null;
let desktopHostedIdentityStatus: DesktopHostedIdentityStatus = {
  status: "signed-out",
};
let desktopHostedIdentityControlGeneration = "";
let desktopNativeIdentityContext: {
  readonly origin: string;
  readonly installationId: string;
  readonly records: DesktopProtectedRecordStore;
  readonly security: DesktopNativeSecurityHelper;
  readonly forget: () => Promise<void>;
  readonly trust: InstanceType<typeof DesktopHubStack.DesktopE2eeTrustStore>;
  readonly prekey: InstanceType<typeof DesktopHubStack.DesktopE2eePrekeyIssuer>;
  readonly nativeE2eePlatform: ReturnType<typeof DesktopHubStack.createDesktopNativeE2eePlatform>;
} | null = null;
let loadedDesktopHubStack: typeof DesktopHubStack | null = null;
let desktopNativeE2eeHandshakeService: DesktopNativeE2eeHandshakeService | null = null;
let desktopWorkspaceClient: DesktopWorkspaceClient | null = null;
let desktopWorkspaceRelayManager: DesktopWorkspaceRelayManager | null = null;
let disposeDesktopWorkspaceSubscription: (() => void) | null = null;
let desktopKeepAwake: DesktopKeepAwakeController | null = null;
// What the running backend reports about agent work, over its pipe.
const backendAgentWork = new BackendAgentWorkTracker({
  onChange: () => {
    desktopKeepAwake?.sync();
  },
});
// Window and power lifecycle for the workspace client: it backgrounds a while
// after the window leaves sight, never on blur, and keeps machine presence fresh.
/** The workspace is backgrounded (window out of sight past its grace); see the activity below. */
let desktopWorkspaceBackgrounded = false;
/** The account session socket (`desktopHubSession.ts`), created with the relay manager. */
let desktopHubSession: ReturnType<typeof DesktopHubStack.startDesktopHubSession> | null = null;
/**
 * The background Hub session resume, retried while it ends `unavailable` with
 * a stored session (`desktopHostedIdentityRetry.ts`). Created with the Hub
 * stack by the first backend start; each backend start runs a fresh series,
 * and sign-out and account revocation stop it.
 */
let desktopHostedIdentityResumeRetry: DesktopHostedIdentityResumeRetry | null = null;
function ensureDesktopHostedIdentityResumeRetry(
  stack: typeof DesktopHubStack,
): DesktopHostedIdentityResumeRetry {
  desktopHostedIdentityResumeRetry ??= stack.createDesktopHostedIdentityResumeRetry({
    resume: async () => {
      try {
        // The workspace keeps the machines of a session the Hub could not be asked
        // about; whether to ask again is for the Hub's own answer to say.
        await (await ensureDesktopWorkspaceClient()).resume();
        return desktopHostedIdentityStatus.status;
      } catch {
        return (await runDesktopHostedIdentity(false)).status;
      }
    },
    canRetry: () =>
      desktopHostedIdentityStatus.status === "unavailable" &&
      desktopSettings.hubOrigin !== null &&
      desktopProtectedRecordExists({ directory: NATIVE_SECURITY_DIR, name: "hub-session-token" }),
    onRetry: (attempt, delayMs) =>
      writeDesktopLogHeader(
        `native hosted identity resume retry attempt=${attempt} delayMs=${delayMs}`,
      ),
  });
  return desktopHostedIdentityResumeRetry;
}
/**
 * The network may have changed (a wake, an unlock, the renderer saw the
 * browser go `online`): the account session socket re-checks itself instead
 * of looking online until its heartbeat notices, and a failed sign-in resume
 * is tried again.
 */
function onDesktopNetworkMayHaveChanged(reason: "wake" | "network"): void {
  desktopHubSession?.manager.networkChanged();
  desktopHostedIdentityResumeRetry?.nudge(reason);
}
const desktopWorkspaceActivity = createDesktopWorkspaceActivity({
  setBackgrounded: (backgrounded) => {
    desktopWorkspaceBackgrounded = backgrounded;
    void desktopWorkspaceClient?.setBackgrounded(backgrounded).catch(() => undefined);
    desktopHubSession?.sync();
  },
  refreshCatalog: () => {
    void desktopWorkspaceClient?.refreshCatalog().catch(() => undefined);
  },
  onReturn: (event) => {
    if (event === "focus") desktopHostedIdentityResumeRetry?.nudge("focus");
    else onDesktopNetworkMayHaveChanged("wake");
  },
  isWindowInSight: () =>
    appWindows.list().some((window) => window.isVisible() && !window.isMinimized()),
});
// The Hub connector configuration the running backend was launched with.
let backendHubLaunch: DesktopHubConnectorLaunch | null = null;
// The Tailscale Serve configuration the running backend was launched with. A
// change saved for a deferred relaunch must not read as already served.
let backendTailscaleServe: DesktopTailscaleServeLaunch | null = null;
let backendProcess: ChildProcess.ChildProcess | null = null;
let backendPort = 0;
let backendBindHost = DESKTOP_LOOPBACK_HOST;
let backendBootstrapToken = "";
// Never exposed through preload or renderer IPC. A fresh value belongs to one
// exact backend child and authenticates Desktop-main-only local control calls.
let backendControlToken = "";
let backendHttpUrl = "";
// Main-only local control over the running backend child (per-child secret).
// Loaded on first use: its node-claim schemas share a module with the Hub
// identity schemas, which must not be evaluated before Electron is ready.
const loadDesktopHubControl = lazyAsyncResource(async () => {
  const { createDesktopHubControlClient } = await import("./desktopHubControl.ts");
  return createDesktopHubControlClient({
    baseUrl: () => backendHttpUrl,
    controlToken: () => backendControlToken,
  });
});
// Whether the running backend reports other devices can reach it through the
// Hub. Main has no push channel from the child, so it asks; false until known.
let backendHubReachable = false;
// Whether the running backend runs its connector at all: a standby launch can
// resolve to off. `null` until the backend has answered.
let backendHubConnectorEnabled: boolean | null = null;
let desktopHubReachabilityProbe: Promise<void> | null = null;
let backendWsUrl = "";
let backendEndpointUrl: string | null = null;
let backendAdvertisedHost: string | null = null;
let backendReadinessAbortController: AbortController | null = null;
let backendInitialWindowOpenInFlight: Promise<void> | null = null;
let developmentInitialWindowOpenInFlight: Promise<void> | null = null;
// Set by bootstrap once its IPC handlers exist; from then on every dev backend child is waited on (see ensureInitialBackendWindowOpen).
let developmentReadinessWatchArmed = false;
let backendReadiness: BackendReadinessTracker | null = null;
const backendRestartBackoff = createBackendRestartBackoff({
  initialDelayMs: 500,
  maxDelayMs: 10_000,
});
const backendFailurePolicy = createBackendFailurePolicy();
// Set while a deterministic start failure is shown; nothing restarts the backend.
let backendStartupHalted = false;
// Whether any backend of this app run reached readiness (once-per-run work).
let backendEverReady = false;
// Documents whose app shell became usable (reported by the preload). Only such
// a renderer can reconnect in place after a backend crash restart; an error page
// or a half-booted app still needs a fresh load.
const appShellUsableContents = new WeakSet<Electron.WebContents>();
// The app's own pages (one per `createWindow`), which load the preload and answer menu actions.
const appWindowContents = new WeakSet<Electron.WebContents>();
// The app's windows (one per `createWindow`). `BrowserWindow.getAllWindows()` also lists the
// embedded browser's hidden tab hosts, overlays and sign-in popups: never count or pick app
// windows from it.
const appWindows = createAppWindowRegistry<BrowserWindow>({
  // Outside macOS the app quits with its last window, whatever non-app windows remain
  // (`window-all-closed` would wait for the hidden tab hosts, which live until quit).
  onLastClosed: () => {
    if (process.platform !== "darwin" && !isQuitting) app.quit();
  },
});
interface ThreadDocument extends ThreadRelayOwner {
  readonly target: ScopedThreadRef;
}
const threadDocuments = new WeakMap<Electron.WebContents, ThreadDocument>();

function currentThreadAccess(environmentId: EnvironmentId): ThreadRelayOwner["access"] {
  const snapshot = desktopWorkspaceClient?.snapshot();
  if (
    snapshot?.status !== "ready" ||
    !snapshot.accountId ||
    environmentId === snapshot.localEnvironmentId
  )
    return null;
  const machine = snapshot.catalog.find((candidate) => candidate.environmentId === environmentId);
  return machine?.nodeId ? { accountId: snapshot.accountId, nodeId: machine.nodeId } : null;
}

// The main document remains the sole owner of workspace planning, global shortcuts,
// background updates and notifications, even while only a thread window is visible.
let mainHiddenForThreads = false;
const threadWindows = createThreadWindows<BrowserWindow>({
  create: (ref) => {
    const window = createWindow(ref);
    if (!isDevelopment && backendProcess !== null && backendReadyChild === backendProcess) {
      requestPackagedAppLoad(window, "thread-window");
    }
    return window;
  },
  reveal: revealWindow,
  canReuse: (window) => {
    const owner = threadDocuments.get(window.webContents);
    if (!owner) return false;
    const access = currentThreadAccess(owner.environmentId);
    return owner.access?.accountId === access?.accountId && owner.access?.nodeId === access?.nodeId;
  },
  lastClosed: () => {
    if (mainHiddenForThreads && !isQuitting && mainWindow && !mainWindow.isDestroyed())
      mainWindow.close();
  },
});

function threadDocumentForIpc(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  if (
    !appWindowContents.has(event.sender) ||
    event.sender.isDestroyed() ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    !isAppDocumentUrl(event.senderFrame.url)
  ) {
    throw new Error(INVALID_APP_SENDER_MESSAGE);
  }
  return threadDocuments.get(event.sender);
}

// Reopens the window where it was (bounds and maximized state).
const desktopWindowState = createDesktopWindowStateStore({
  filePath: DESKTOP_WINDOW_STATE_PATH,
  log: logDesktopEvent,
  now: () => performance.now(),
  positionReported: !isWindowPositionUnreported({
    platform: process.platform,
    sessionType: readEnv("XDG_SESSION_TYPE"),
    waylandDisplay: readEnv("WAYLAND_DISPLAY"),
    ozonePlatform: app.commandLine.getSwitchValue("ozone-platform"),
  }),
});
// Reloads each app window whose renderer process died (keyed like appWindowContents).
const rendererCrashRecoveries = new WeakMap<Electron.WebContents, RendererCrashRecovery>();
// The backend child each window's app document was requested from, and when.
// A load requested when the backend bound its port is not repeated at its
// readiness (unless it failed or the backend took too long; see
// EARLY_APP_LOAD_MAX_HOLD_MS).
const appLoadRequestedFrom = new WeakMap<
  Electron.WebContents,
  AppLoadRequest<ChildProcess.ChildProcess>
>();
let shellEnvironmentRefreshScheduled = false;
// Whether this launch's port may become the persisted one: never for a
// RYCO_PORT override or a fallback taken because the preferred port was busy.
let backendPortPersistable = false;
// Clearing caches left by another version; the first app load waits for it.
let rendererCacheMaintenance: Promise<void> = Promise.resolve();
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
/**
 * The login item started this run: the main window loads but stays in the background (hidden, or
 * minimized on Windows) until a person asks for it. Any explicit reveal ends the hold.
 */
let holdStartupReveal = false;
let desktopProtocolRegistered = false;
let aboutCommitHashCache: string | null | undefined;
let desktopLogSink: AsyncRotatingFileSink | null = null;
let backendLogSink: AsyncRotatingFileSink | null = null;
let restoreStdIoCapture: (() => void) | null = null;
let backendObservabilitySettings = readPersistedBackendObservabilitySettings();
/**
 * Read settings without letting a corrupt file stop the app from starting.
 *
 * `readDesktopSettings` throws rather than silently resetting, so a damaged file
 * is never quietly overwritten with defaults. That is the right contract, but it
 * runs at module scope: letting it escape would make an unparseable settings file
 * an unbootable app with no in-product way back.
 *
 * So: fall back to defaults in memory, and record that the on-disk file was not
 * understood. Nothing writes over it until the user changes a setting, which is
 * an explicit act.
 */
let desktopSettingsUnreadable = false;
const savedDesktopSettings = ((): DesktopSettings => {
  try {
    return readDesktopSettings(
      DESKTOP_SETTINGS_PATH,
      app.getVersion(),
      {
        hasRetainedHubSession: () => {
          try {
            return desktopProtectedRecordExists({
              directory: NATIVE_SECURITY_DIR,
              name: "hub-session-token",
            });
          } catch {
            // Unreadable: assume a session, which only keeps the connector off.
            return true;
          }
        },
      },
      DESKTOP_FLAVOR,
    );
  } catch {
    desktopSettingsUnreadable = true;
    return resolveDefaultDesktopSettings(app.getVersion(), DESKTOP_FLAVOR);
  }
})();
const desktopHubAddress = resolveDesktopHubAddress({
  environment: readEnv(DESKTOP_HUB_ORIGIN_ENVIRONMENT),
  saved: savedDesktopSettings.hubOrigin,
  warn: (message) => console.warn(`[desktop] ${message}`),
});
let desktopSettings = desktopHubAddress.inUse(savedDesktopSettings);
let desktopServerExposureMode: DesktopServerExposureMode = desktopSettings.serverExposureMode;

const expectedBackendExitChildren = new WeakSet<ChildProcess.ChildProcess>();
const initialUpdateState = (): DesktopUpdateState =>
  createInitialDesktopUpdateState(app.getVersion(), DESKTOP_UPDATE_CHANNEL);

function logTimestamp(): string {
  return new Date().toISOString();
}

function logScope(scope: string): string {
  return `${scope} run=${APP_RUN_ID}`;
}

function readPersistedBackendObservabilitySettings(): {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
} {
  try {
    if (!FS.existsSync(SERVER_SETTINGS_PATH)) {
      return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
    }
    return parsePersistedServerObservabilitySettings(FS.readFileSync(SERVER_SETTINGS_PATH, "utf8"));
  } catch (error) {
    console.warn("[desktop] failed to read persisted backend observability settings", error);
    return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
  }
}

function resolveConfiguredDesktopBackendPort(rawPort: string | undefined): number | undefined {
  if (!rawPort) {
    return undefined;
  }

  const parsedPort = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535) {
    return undefined;
  }

  return parsedPort;
}

function resolveDesktopDevServerUrl(): string {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
  if (!devServerUrl) {
    throw new Error("VITE_DEV_SERVER_URL is required in desktop development.");
  }

  return devServerUrl;
}

function resolveDesktopBootUrl(): string {
  return `${DESKTOP_SCHEME}://${DESKTOP_BOOT_HOST}${DESKTOP_BOOT_PATH}`;
}

function resolveDesktopBootFilePath(): string | null {
  const staticRoot = resolveDesktopStaticDir();
  if (!staticRoot) {
    return null;
  }
  const bootPath = Path.join(staticRoot, DESKTOP_BOOT_PATH.replace(/^\/+/, ""));
  return FS.existsSync(bootPath) ? bootPath : null;
}

function isDesktopBootUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "file:") {
      return Path.basename(fileURLToPath(url)) === Path.basename(DESKTOP_BOOT_PATH);
    }
    return (
      url.protocol === `${DESKTOP_SCHEME}:` &&
      url.hostname === DESKTOP_BOOT_HOST &&
      url.pathname === DESKTOP_BOOT_PATH
    );
  } catch {
    return false;
  }
}

/** A desktop document or a page on one of the app's own origins (backend, dev server). */
function isAppDocumentUrl(url: string): boolean {
  return isAppWindowNavigationAllowed({
    url,
    appUrls: isDevelopment ? [backendHttpUrl, resolveDesktopDevServerUrl()] : [backendHttpUrl],
    isDesktopDocumentUrl: (candidate) => isDesktopBootUrl(candidate) || isDesktopAppUrl(candidate),
  });
}

function isDesktopAppUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === `${DESKTOP_SCHEME}:` &&
      url.hostname === DESKTOP_BOOT_HOST &&
      url.pathname !== DESKTOP_BOOT_PATH
    );
  } catch {
    return false;
  }
}

function warnIfDesktopSettingsUnreadable(): void {
  if (!desktopSettingsUnreadable) return;
  writeDesktopLogHeader(
    "desktop settings file could not be parsed; running with defaults and leaving the file untouched",
  );
}

function backendChildEnv(): NodeJS.ProcessEnv {
  return createDesktopBackendChildEnv(process.env, {
    isDevelopment,
    isPackaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    ...(DESKTOP_FLAVOR === "nightly" ? { nightlyHome: BACKEND_BASE_DIR } : {}),
  });
}

const shellEnvironmentAbortController = new AbortController();
// The latest login-shell environment this module captured or read from the
// cache. It travels in the bootstrap envelope: a backend started before it was
// known (the launch entry starts one without waiting for a shell) applies it
// before building anything. Merging is idempotent, so a backend that already
// inherited it is unaffected.
let desktopShellEnvironment: ShellEnvironment | null = null;
// Captured before this module applies a cached environment (the launch entry
// records its own when it applies one first).
const desktopInheritedPath = process.env.PATH;

/**
 * The environment shell probes start from: as inherited, before any cached
 * shell values were applied, so a refreshed cache never carries forward
 * entries that only ever came from an earlier cache.
 */
function inheritedShellProbeEnvironment(): NodeJS.ProcessEnv {
  const inheritedPath = desktopLaunchRecord?.inheritedPath ?? desktopInheritedPath;
  return { ...process.env, PATH: inheritedPath };
}

async function synchronizeDesktopShellEnvironment(reason: string): Promise<boolean> {
  markDesktopStartupPhase("desktop.shell-env.refresh.start", `reason=${reason}`);
  const captured = await captureShellEnvironment({
    workerPath: SHELL_ENVIRONMENT_WORKER_PATH,
    env: inheritedShellProbeEnvironment(),
    signal: shellEnvironmentAbortController.signal,
  });
  if (!captured || shellEnvironmentAbortController.signal.aborted) {
    // Whatever PATH is already in effect (a cached one included) stays.
    markDesktopStartupPhase("desktop.shell-env.refresh.skipped", `reason=${reason}`);
    return false;
  }
  for (const message of captured.warnings) {
    writeDesktopLogHeader(`shell environment warning message=${sanitizeLogValue(message)}`);
  }
  const environment: ShellEnvironment = captured.environment;
  applyShellEnvironment(process.env, environment);
  if (Object.keys(environment).length > 0) {
    desktopShellEnvironment = environment;
    try {
      writeShellEnvironmentCache(
        SHELL_ENVIRONMENT_CACHE_PATH,
        createShellEnvironmentCacheRecord({ environment, shell: process.env.SHELL }),
      );
    } catch (error) {
      writeDesktopLogHeader(
        `shell environment cache write failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    }
  }
  markDesktopStartupPhase("desktop.shell-env.refresh.end", `reason=${reason}`);
  return true;
}

/**
 * Stale-while-revalidate: any readable cache is applied at once and refreshed
 * after the backend is up (for the next launch, and for backends this run
 * restarts, which inherit the desktop's environment). Only a launch with no
 * cache at all waits for a shell, and on a packaged launch the backend is
 * already loading meanwhile: the envelope written afterwards carries the
 * captured environment.
 */
async function prepareDesktopShellEnvironmentForBackend(): Promise<void> {
  markDesktopStartupPhase("desktop.shell-env.prepare.start");
  if (desktopLaunchRecord?.shellEnvironmentApplied === true) {
    markDesktopStartupPhase("desktop.shell-env.cache.hit", "appliedBy=entry");
    shellEnvironmentRefreshScheduled = true;
    return;
  }
  const cached = readShellEnvironmentCache(SHELL_ENVIRONMENT_CACHE_PATH, {
    currentShell: process.env.SHELL ?? null,
  });
  if (cached.kind === "hit") {
    applyShellEnvironmentCache(process.env, cached.record);
    desktopShellEnvironment = cached.record.environment;
    markDesktopStartupPhase(
      "desktop.shell-env.cache.hit",
      `capturedAt=${cached.record.capturedAt} ageMs=${Math.round(cached.ageMs)}`,
    );
    shellEnvironmentRefreshScheduled = true;
    return;
  }

  markDesktopStartupPhase("desktop.shell-env.cache.miss", `reason=${cached.reason}`);
  await synchronizeDesktopShellEnvironment("cache-miss");
}

/**
 * Refresh a cached shell environment after startup. Readiness is when the
 * renderer boots and the backend serves its first snapshot, so the login shell
 * (which can run nvm or conda for a second) waits a little longer.
 */
function refreshDesktopShellEnvironmentAfterStart(): void {
  if (!shellEnvironmentRefreshScheduled) return;
  shellEnvironmentRefreshScheduled = false;
  setTimeout(() => {
    if (isQuitting) return;
    void synchronizeDesktopShellEnvironment("stale-while-revalidate");
  }, SHELL_ENVIRONMENT_REFRESH_DELAY_MS).unref();
}

function runningTailscaleServe(): DesktopTailscaleServeLaunch {
  return backendTailscaleServe ?? resolveDesktopTailscaleServeLaunch(desktopSettings);
}

function getDesktopServerExposureState(): DesktopServerExposureState {
  const tailscaleServe = runningTailscaleServe();
  // A change saved for a relaunch stays visible, and so withdrawable, until then.
  const pendingMode = pendingDesktopServerExposureMode(desktopSettings, desktopServerExposureMode);
  const pendingTailscaleServe = pendingDesktopTailscaleServe(desktopSettings, tailscaleServe);
  return {
    mode: desktopServerExposureMode,
    endpointUrl: backendEndpointUrl,
    advertisedHost: backendAdvertisedHost,
    tailscaleServeEnabled: tailscaleServe.enabled,
    tailscaleServePort: tailscaleServe.port,
    ...(pendingMode === null ? {} : { pendingMode }),
    ...(pendingTailscaleServe === null ? {} : { pendingTailscaleServe }),
  };
}

async function getDesktopAdvertisedEndpoints() {
  const networkInterfaces = OS.networkInterfaces();
  const exposure = resolveDesktopServerExposure({
    mode: desktopServerExposureMode,
    port: backendPort,
    networkInterfaces,
    ...(backendAdvertisedHost ? { advertisedHostOverride: backendAdvertisedHost } : {}),
  });
  const coreEndpoints = resolveDesktopCoreAdvertisedEndpoints({
    port: backendPort,
    exposure,
    customHttpsEndpointUrls: resolveCustomHttpsEndpointUrls(),
  });
  const tailscaleServe = runningTailscaleServe();
  if (desktopServerExposureMode !== "network-accessible" && !tailscaleServe.enabled) {
    return coreEndpoints;
  }

  // Tailscale discovery pulls in the Effect platform HTTP client; load it only here.
  const { resolveTailscaleAdvertisedEndpoints } = await import("./tailscaleEndpointProvider.ts");
  const tailscaleEndpoints = await resolveTailscaleAdvertisedEndpoints({
    port: backendPort,
    serveEnabled: tailscaleServe.enabled,
    servePort: tailscaleServe.port,
    networkInterfaces,
  });
  return [...coreEndpoints, ...tailscaleEndpoints];
}

function getDesktopSecretStorage() {
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (value: string) => safeStorage.encryptString(value),
    decryptString: (value: Buffer) => safeStorage.decryptString(value),
  } as const;
}

function desktopAuthorizationVariant(): DesktopAuthorizationVariant {
  if (isDevelopment) return "development";
  // Ryco Nightly, and the in-place nightly it replaces, never claim the stable `ryco://` scheme.
  return DESKTOP_FLAVOR === "nightly" || desktopAppBranding.stageLabel === "Nightly"
    ? "preview"
    : "production";
}

/**
 * Ryco Nightly is a node of its own in the same account: name it apart from Ryco's node on
 * this computer unless the user chose a name.
 */
function desktopDefaultHubNodeName(): string | null {
  if (DESKTOP_FLAVOR !== "nightly") return null;
  try {
    return normalizeHubNodeName(`${desktopHostedDeviceLabel()} Nightly`);
  } catch {
    return null;
  }
}

function desktopHostedDeviceLabel(): string {
  const hostname = OS.hostname()
    .replace(/\.local$/i, "")
    .trim();
  return hostname.length > 0 ? hostname : APP_DISPLAY_NAME;
}

/** The Hub/E2EE/workspace stack, loaded the first time anything needs it. */
const loadDesktopHubStack = lazyAsyncResource(async () => {
  const stack = await import("./desktopHubStack.ts");
  loadedDesktopHubStack = stack;
  return stack;
});

const desktopSecurityHelperPath = (stack: Awaited<ReturnType<typeof loadDesktopHubStack>>) =>
  stack.resolveDesktopNativeSecurityHelperPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    moduleDirectory: __dirname,
  });

/** Whether this PC has a TPM does not change while Ryco runs; a failed check is asked again. */
const checkedDesktopAccountKeyHardware = lazyAsyncResource(async () => {
  const stack = await loadDesktopHubStack();
  const missing = await stack.checkDesktopAccountKeyHardware(
    stack.createNativeSecurityHelperRunner(desktopSecurityHelperPath(stack), { timeoutMs: 8_000 }),
  );
  if (missing === "check-failed") throw new Error("Windows did not say whether it has a TPM.");
  return missing;
});

const desktopHostedIdentityMissing = async (): Promise<DesktopHostedIdentityMissing | null> =>
  process.platform === "win32"
    ? checkedDesktopAccountKeyHardware().catch(() => "check-failed" as const)
    : null;

/** Signs out and ends an installation whose keys are in Windows' own key store. */
async function forgetDesktopAccountKeysWithoutChip(): Promise<void> {
  if (!desktopSettings.hubAccountKeysWithoutChip) return;
  await disconnectDesktopHostedIdentity();
  // Signed out, these keys open nothing any more: one that cannot be deleted
  // must not keep the person from ending this.
  await ensureDesktopNativeIdentityContext()
    .then((context) => context.forget())
    .catch(() => writeDesktopLogHeader("account keys without a chip could not be deleted"));
}

const ensureDesktopNativeIdentityContext = lazyAsyncResource(
  async (): Promise<NonNullable<typeof desktopNativeIdentityContext>> => {
    if (desktopNativeIdentityContext !== null) return desktopNativeIdentityContext;
    if (!isDesktopHostedIdentitySupported(process.platform) || desktopSettings.hubOrigin === null) {
      throw new Error("Desktop native Hub identity is unavailable.");
    }
    const stack = await loadDesktopHubStack();
    const {
      createDesktopNativeE2eePlatform,
      createNativeSecurityHelperRunner,
      desktopKeyCustody,
      DesktopE2eePrekeyIssuer,
      DesktopE2eeTrustStore,
      openDesktopAccountKeys,
    } = stack;
    const custody = desktopKeyCustody(process.platform, desktopSettings.hubAccountKeysWithoutChip);
    const { installationId, records, security, forget } = await openDesktopAccountKeys({
      origin: desktopSettings.hubOrigin,
      variant: desktopAuthorizationVariant(),
      directory: NATIVE_SECURITY_DIR,
      protection: getDesktopSecretStorage(),
      custody,
      run: createNativeSecurityHelperRunner(desktopSecurityHelperPath(stack), { custody }),
    });
    // Without a key there is no identity to keep: a PC whose person then allows
    // keys without a chip gets one at the next try, without a restart.
    await security.getSigningKey();
    const prekey = new DesktopE2eePrekeyIssuer({
      origin: desktopSettings.hubOrigin,
      security,
      records,
    });
    const context = {
      origin: desktopSettings.hubOrigin,
      installationId,
      records,
      security,
      forget,
      trust: new DesktopE2eeTrustStore(records),
      prekey,
      nativeE2eePlatform: createDesktopNativeE2eePlatform({
        origin: desktopSettings.hubOrigin,
        installationId,
        appVersion: app.getVersion(),
        deviceLabel: desktopHostedDeviceLabel,
        security,
        records,
        prekey,
      }),
    };
    desktopNativeIdentityContext = context;
    return context;
  },
);

const ensureDesktopHostedIdentityCoordinator = lazyAsyncResource(
  async (): Promise<DesktopHostedIdentityCoordinator> => {
    if (desktopHostedIdentityCoordinator !== null) return desktopHostedIdentityCoordinator;
    const context = await ensureDesktopNativeIdentityContext();
    const {
      createDesktopDpopSigner,
      createDesktopHostedHubApi,
      createDesktopHostedSessionCredentials,
      DesktopHostedIdentityCoordinator,
    } = await loadDesktopHubStack();
    const credentials = createDesktopHostedSessionCredentials(context.records);
    const nativeAuthorization = createDesktopNativeAuthorization({
      variant: desktopAuthorizationVariant(),
      deviceLabel: desktopHostedDeviceLabel,
      broker: desktopAuthorizationBroker,
      openExternal: async (url) => await shell.openExternal(url, { activate: true }),
    });
    const api = await createDesktopHostedHubApi({
      origin: context.origin,
      credentials,
      security: context.security,
      nativeAuthorization,
    });
    const coordinator = new DesktopHostedIdentityCoordinator({
      origin: context.origin,
      installationId: context.installationId,
      api,
      credentials,
      security: context.security,
      records: context.records,
      trust: context.trust,
      nativeE2eePlatform: context.nativeE2eePlatform,
      nativeE2eeRecovery: desktopNativeE2eeEnrollmentRecovery,
      relayDpopSigner: await createDesktopDpopSigner(context.security),
      allowsBackgroundNodeClaim: () => desktopHubAllowsBackgroundNodeClaim(desktopSettings),
      beforeInteractiveNodeClaim: enableDesktopHubConnectorForAccountSetup,
      control: await loadDesktopHubControl(),
    });
    desktopHostedIdentityCoordinator = coordinator;
    coordinator.subscribeNativeE2eeEnrollment(onDesktopNativeE2eeEnrollmentChange);
    return coordinator;
  },
);

/**
 * Desktop main is always "foreground" for enrollment recovery: a transient
 * failure retries on the coordinator's capped backoff. A Hub revocation is
 * re-checked when the machine wakes or unlocks, the closest Desktop analogue
 * of a phone returning to the foreground.
 */
const desktopNativeE2eeEnrollmentRecovery = {
  timers: {
    setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  },
  isForeground: () => true,
  subscribeForeground: (listener: () => void) => {
    let fired = false;
    const once = () => {
      if (fired) return;
      fired = true;
      unsubscribe();
      listener();
    };
    const unsubscribe = () => {
      powerMonitor.off("resume", once);
      powerMonitor.off("unlock-screen", once);
    };
    powerMonitor.on("resume", once);
    powerMonitor.on("unlock-screen", once);
    return unsubscribe;
  },
};

let lastLoggedDesktopNativeE2eeEnrollment: string | null = null;
let lastPublishedDesktopAccountE2ee: string | null = null;

/**
 * Enrollment can settle long after sign-in (first enrollment, or a retry after
 * a transient Hub failure). Remote machines become account-trusted only when
 * it does, so re-project the catalog on every change of the published state,
 * and log each settled outcome with its bounded reason code.
 */
function onDesktopNativeE2eeEnrollmentChange(): void {
  const coordinator = desktopHostedIdentityCoordinator;
  const state = coordinator?.nativeE2eeEnrollmentState;
  if (!coordinator || !state) return;
  const logged = `status=${state.status}${state.errorCode === null ? "" : ` error=${state.errorCode}`}`;
  if (logged !== lastLoggedDesktopNativeE2eeEnrollment) {
    lastLoggedDesktopNativeE2eeEnrollment = logged;
    writeDesktopLogHeader(`native e2ee enrollment ${logged}`);
  }
  const identity = desktopHostedIdentityStatus;
  if (identity.status !== "ready") return;
  const published = coordinator.accountE2eeState(identity.accountId);
  if (published === lastPublishedDesktopAccountE2ee) return;
  lastPublishedDesktopAccountE2ee = published;
  void desktopWorkspaceClient?.refreshCatalog().catch(() => undefined);
}

const ensureDesktopWorkspaceRelayManager = lazyAsyncResource(
  async (): Promise<DesktopWorkspaceRelayManager> => {
    if (desktopWorkspaceRelayManager !== null) return desktopWorkspaceRelayManager;
    const context = await ensureDesktopNativeIdentityContext();
    const coordinator = await ensureDesktopHostedIdentityCoordinator();
    const { DesktopWorkspaceRelayManager, startDesktopHubSession } = await loadDesktopHubStack();
    // One account socket for every machine channel, on a Hub that offers it.
    desktopHubSession ??= startDesktopHubSession({
      identity: coordinator,
      authority: () => {
        const snapshot = desktopWorkspaceClient?.snapshot();
        return snapshot?.status === "ready" ? snapshot.accountId : null;
      },
      isForeground: () => !desktopWorkspaceBackgrounded,
      onDirectoryInvalidated: () => {
        void desktopWorkspaceClient?.refreshCatalog().catch(() => undefined);
      },
      revalidateSession: () => desktopWorkspaceClient?.refreshCatalog(),
    });
    const manager = new DesktopWorkspaceRelayManager({
      sessionStream: () => desktopHubSession?.manager.streamFactory(),
      onSuspect: () => desktopHubSession?.manager.probe(),
      authority: {
        resolveTarget: async (environmentId, pairingOnly) => {
          const client = await ensureDesktopWorkspaceClient();
          const snapshot = client.snapshot();
          if (snapshot.status !== "ready" || snapshot.accountId === null) return null;
          const machine = snapshot.catalog.find(
            (candidate) => candidate.environmentId === environmentId,
          );
          const eligible = pairingOnly
            ? machine?.presence.online === true &&
              (machine.nativeTrust === "unverified" ||
                machine.nativeTrust === "unknown" ||
                machine.nativeTrust === "account-trusted") &&
              machine.revokedAt === null &&
              !machine.removed
            : machine?.canConnect === true &&
              (machine.nativeTrust === "verified" || machine.nativeTrust === "account-trusted");
          if (!machine?.nodeId || !eligible) {
            return null;
          }
          const relayUrl = new URL("/v1/relay/client", context.origin);
          relayUrl.protocol = relayUrl.protocol === "https:" ? "wss:" : "ws:";
          return {
            accountId: snapshot.accountId,
            nodeId: machine.nodeId,
            environmentId,
            relayUrl: relayUrl.toString(),
            nativeTrust: machine.nativeTrust,
          };
        },
        prepareE2ee: async (target, pairingOnly) =>
          (await ensureDesktopNativeE2eeHandshakeService()).prepare({
            accountId: target.accountId,
            nodeId: target.nodeId,
            allowPairing: pairingOnly,
            expectedTrust: pairingOnly
              ? target.nativeTrust === "account-trusted"
                ? "account-trusted"
                : "unverified"
              : target.nativeTrust === "account-trusted"
                ? "account-trusted"
                : "verified",
          }),
        handshake: ensureDesktopNativeE2eeHandshakeService,
        issueTicket: (target) => coordinator.issueRelayTicket(target.nodeId),
        authorizeUpgrade: (target) => coordinator.authorizeRelayUpgrade(target.relayUrl),
        onAccountAuthorizationRevoked: invalidateDesktopNativeE2eeAccess,
      },
      emit: (event) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(DESKTOP_WORKSPACE_IPC.transportEvent, event);
      },
    });
    desktopWorkspaceRelayManager = manager;
    return manager;
  },
);

function emitDesktopWorkspaceState(snapshot: DesktopWorkspaceClientSnapshot): void {
  // A snapshot only exists once the stack that projects it has loaded.
  if (!mainWindow || mainWindow.isDestroyed() || loadedDesktopHubStack === null) return;
  const state = loadedDesktopHubStack.projectDesktopWorkspaceState(snapshot);
  mainWindow.webContents.send(DESKTOP_WORKSPACE_IPC.stateChanged, state);
  for (const window of threadWindows.list()) {
    const contents = window.webContents;
    const owner = threadDocuments.get(contents);
    if (!owner || contents.isDestroyed() || contents.isCrashed()) continue;
    const scoped = projectThreadWindowState(state, owner);
    if (!scoped.machines.some((machine) => machine.canConnect)) {
      desktopWorkspaceRelayManager?.closeRenderer(owner);
    }
    contents.send(DESKTOP_WORKSPACE_IPC.stateChanged, scoped);
  }
}

/**
 * Recent conversation text for the signed-in account's machines, encrypted
 * with the OS-protected key and bounded by the shared display-content policy.
 * Its module is small and has no Hub dependencies, but is only needed once a
 * Hub origin is configured.
 */
const loadDesktopThreadContentModule = lazyAsyncResource(
  () => import("./desktopThreadContentCache.ts"),
);
const ensureDesktopThreadContentCache = lazyAsyncResource(
  async (): Promise<DesktopThreadContentCache> => {
    const origin = desktopSettings.hubOrigin;
    if (origin === null) throw new Error("Desktop Hub is unavailable.");
    const { createDesktopThreadContentCache } = await loadDesktopThreadContentModule();
    return createDesktopThreadContentCache({
      directory: DESKTOP_WORKSPACE_CLIENT_DIR,
      hubOrigin: origin,
      protection: getDesktopSecretStorage(),
    });
  },
);

/** The app window's live renderer, which holds the workspace's connections, or null. */
function desktopWorkspaceRendererContents(): Electron.WebContents | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const contents = mainWindow.webContents;
  return contents.isDestroyed() || contents.isCrashed() ? null : contents;
}

/**
 * The app window's renderer document is gone (`desktopWorkspaceRendererLifetime.ts`):
 * its transports close and its leases and connections are dropped, so the next
 * document is asked to connect again. Neither owner is created for it.
 */
function resetDesktopWorkspaceRendererState(): void {
  resetDesktopWorkspaceRenderer({
    client: desktopWorkspaceClient,
    relay: { closeAll: () => desktopWorkspaceRelayManager?.closeRenderer() },
  });
}

/** Signs this app out of the account. Never fails: what the Hub did not hear, it forgets itself. */
async function disconnectDesktopHostedIdentity(): Promise<void> {
  desktopHostedIdentityResumeRetry?.stop();
  if (desktopWorkspaceClient) {
    await desktopWorkspaceClient.signOut().catch(() => undefined);
    return;
  }
  desktopNativeE2eeHandshakeService?.dispose();
  await desktopHostedIdentityCoordinator?.disconnect().catch(() => undefined);
  desktopHostedIdentityStatus = { status: "signed-out" };
}

async function ensureDesktopWorkspaceClient(): Promise<DesktopWorkspaceClient> {
  if (desktopWorkspaceClient !== null) return desktopWorkspaceClient;
  const origin = desktopSettings.hubOrigin;
  if (origin === null) throw new Error("Desktop Hub is unavailable.");
  const [
    {
      createDesktopWorkspaceMetadataCache,
      createDesktopWorkspaceWarmSetStore,
      DesktopWorkspaceClient,
    },
    { withThreadContentPurges },
    threadContent,
  ] = await Promise.all([
    loadDesktopHubStack(),
    loadDesktopThreadContentModule(),
    ensureDesktopThreadContentCache(),
  ]);
  // Another caller may have finished while the stack loaded.
  if (desktopWorkspaceClient !== null) return desktopWorkspaceClient;
  // Constructing the workspace (including getState IPC) must not create keys.
  // Native credentials are needed only for an existing session or user sign-in.
  const client = new DesktopWorkspaceClient({
    hubOrigin: origin,
    identity: {
      resume: () => runDesktopHostedIdentity(false),
      connect: () => runDesktopHostedIdentity(true),
      disconnect: async () => {
        desktopHostedIdentityResumeRetry?.stop();
        desktopWorkspaceRelayManager?.dispose();
        desktopNativeE2eeHandshakeService?.dispose();
        await desktopHostedIdentityCoordinator?.disconnect();
        desktopHostedIdentityStatus = { status: "signed-out" };
      },
      listNodes: async () => desktopHostedIdentityCoordinator?.listNodes() ?? [],
      accountE2ee: (accountId) =>
        desktopHostedIdentityCoordinator?.accountE2eeState(accountId) ?? "unavailable",
      renameNode: async (nodeId, label) => {
        if (!desktopHostedIdentityCoordinator) throw new Error("Sign in to rename a device.");
        await desktopHostedIdentityCoordinator.renameNode(nodeId, label);
      },
    },
    trust: {
      read: async (...args) => (await ensureDesktopNativeIdentityContext()).trust.read(...args),
    },
    // Conversation text is forgotten wherever the metadata cache forgets.
    cache: withThreadContentPurges(
      createDesktopWorkspaceMetadataCache(DESKTOP_WORKSPACE_CACHE_PATH),
      threadContent,
    ),
    // The last warm set, restored at the next launch.
    warmSet: createDesktopWorkspaceWarmSetStore(DESKTOP_WORKSPACE_WARM_SET_PATH),
    // The renderer makes every connection and reports back; a command sent
    // here is all main does. Without a live app document nobody is asked, so
    // a connect fails and the demand state records no connection.
    connection: {
      connect: async ({ environmentId, delayMs }) => {
        const contents = desktopWorkspaceRendererContents();
        if (contents === null) throw new Error("Desktop workspace renderer is unavailable.");
        contents.send(DESKTOP_WORKSPACE_IPC.connectionCommand, {
          action: "connect",
          environmentId,
          delayMs,
        });
      },
      release: async (environmentId) => {
        desktopWorkspaceRendererContents()?.send(DESKTOP_WORKSPACE_IPC.connectionCommand, {
          action: "release",
          environmentId,
          delayMs: 0,
        });
      },
    },
    verification: {
      begin: async ({ environmentId }) => {
        const manager = await ensureDesktopWorkspaceRelayManager();
        const handle = manager.prepareVerification(environmentId);
        await manager.activate(handle);
        return { handle };
      },
      cancel: async (handle) => {
        desktopWorkspaceRelayManager?.close(handle);
      },
      verifyApproval: async ({ accountId, nodeId, environmentId, payload }) => {
        const context = await ensureDesktopNativeIdentityContext();
        await context.trust.promoteCrossDeviceApproval({
          payload,
          hubOrigin: context.origin,
          accountId,
          nodeId,
          environmentId,
          clientIdentityPublicKey: await context.security.getSigningPublicKey(),
          now: Date.now(),
        });
      },
    },
  });
  disposeDesktopWorkspaceSubscription?.();
  let reviewAccessKey = "";
  disposeDesktopWorkspaceSubscription = client.subscribe((snapshot) => {
    if (snapshot.status === "ready" && snapshot.accountId) {
      const ids = snapshot.catalog.flatMap((entry) =>
        entry.nodeId && canReadSavedReviews(entry)
          ? [[entry.environmentId, entry.nodeId] as const]
          : [],
      );
      const key = JSON.stringify([snapshot.accountId, ids]);
      if (key !== reviewAccessKey) {
        reviewAccessKey = key;
        void threadContent.restrictReviews(snapshot.accountId, new Map(ids)).catch(() => {
          reviewAccessKey = "";
        });
      }
    }
    emitDesktopWorkspaceState(snapshot);
    desktopHubSession?.sync();
  });
  desktopWorkspaceClient = client;
  return client;
}

const ensureDesktopNativeE2eeHandshakeService = lazyAsyncResource(
  async (): Promise<DesktopNativeE2eeHandshakeService> => {
    if (desktopNativeE2eeHandshakeService !== null) return desktopNativeE2eeHandshakeService;
    const context = await ensureDesktopNativeIdentityContext();
    const { DesktopNativeE2eeHandshakeService } = await loadDesktopHubStack();
    const service = new DesktopNativeE2eeHandshakeService({
      origin: context.origin,
      security: context.security,
      records: context.records,
      trust: context.trust,
      prekey: context.prekey,
      identityStatus: () => desktopHostedIdentityStatus,
      accountAuthority: {
        enrollmentState: () => desktopHostedIdentityCoordinator?.nativeE2eeEnrollmentState ?? null,
        resolve: (input) =>
          ensureDesktopHostedIdentityCoordinator().then((coordinator) =>
            coordinator.resolveNativeE2eeTrust(input),
          ),
        revoked: invalidateDesktopNativeE2eeAccess,
      },
    });
    desktopNativeE2eeHandshakeService = service;
    return service;
  },
);

function invalidateDesktopNativeE2eeAccess(): void {
  // This `unavailable` is a revocation, not a failed resume: never retried.
  desktopHostedIdentityResumeRetry?.stop();
  const revokedIdentity = desktopHostedIdentityStatus;
  desktopHostedIdentityStatus = { status: "unavailable" };
  if (revokedIdentity.status === "ready") {
    void ensureDesktopThreadContentCache()
      .then((threadContent) => threadContent.purgeAccount(revokedIdentity.accountId))
      .catch(() => undefined);
  }
  desktopWorkspaceClient?.invalidateAccess();
  desktopNativeE2eeHandshakeService?.dispose();
  desktopWorkspaceRelayManager?.dispose();
  void desktopHostedIdentityCoordinator?.invalidateNativeE2ee("revoked");
}

async function runDesktopHostedIdentity(
  interactive: boolean,
): Promise<DesktopHostedIdentityStatus> {
  try {
    if (
      !interactive &&
      desktopHostedIdentityCoordinator === null &&
      !desktopProtectedRecordExists({
        directory: NATIVE_SECURITY_DIR,
        name: "hub-session-token",
      })
    ) {
      desktopHostedIdentityStatus = { status: "signed-out" };
      return desktopHostedIdentityStatus;
    }
    const coordinator = await ensureDesktopHostedIdentityCoordinator();
    desktopHostedIdentityStatus = interactive
      ? await coordinator.connect()
      : await coordinator.resume();
  } catch {
    desktopHostedIdentityStatus =
      desktopSettings.hubOrigin !== null ? { status: "unavailable" } : { status: "signed-out" };
  }
  // A closed code, never an id or anything a Hub said: why "it does nothing" has an answer.
  writeDesktopLogHeader(
    `native hosted identity status=${desktopHostedIdentityStatus.status}${
      desktopHostedIdentityStatus.status === "ready"
        ? ` computer=${
            desktopHostedIdentityStatus.nodeId !== null
              ? "joined"
              : (desktopComputerJoinProblemNow() ?? "waiting")
          }`
        : ""
    }`,
  );
  // A Connect that settled the status ends a background retry series; the
  // series watches its own resumes.
  if (interactive)
    desktopHostedIdentityResumeRetry?.noteOutcome(desktopHostedIdentityStatus.status);
  return desktopHostedIdentityStatus;
}

/** Why this computer is not in the signed-in account right now; see `desktopComputerJoinState`. */
function desktopComputerJoinProblemNow(): DesktopComputerJoinProblem | undefined {
  return desktopComputerJoinState({
    status: desktopHostedIdentityStatus,
    connectionTurnedOff:
      desktopSettings.hubConnectorDisabledByUser && !desktopSettings.hubConnectorEnabled,
    restartRequired: desktopHubRestartRequired(),
  });
}

/**
 * Interactive account sign-in is the Desktop onboarding action: once it holds
 * a durable session, the colocated node connector becomes an explicit part of
 * this installation. Recorded before the node claim, because a standby launch
 * resolves to disabled for any existing identity: a claim that outlived an
 * unrecorded enable would leave the node off after the next restart.
 */
function enableDesktopHubConnectorForAccountSetup(): void {
  if (desktopSettings.hubOrigin === null || desktopSettings.hubConnectorEnabled) return;
  const nextSettings = setDesktopHubPreference(desktopSettings, { enabled: true });
  writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopHubAddress.stored(nextSettings));
  desktopSettings = nextSettings;
  desktopKeepAwake?.sync();
}

function resumeDesktopHostedIdentityForBackend(): void {
  if (
    backendControlToken.length === 0 ||
    desktopHostedIdentityControlGeneration === backendControlToken
  ) {
    return;
  }
  desktopNativeE2eeHandshakeService?.dispose();
  // The backend restarted, the account did not change: the machines connect again.
  desktopWorkspaceRelayManager?.closeAll();
  desktopHostedIdentityControlGeneration = backendControlToken;
  markDesktopStartupPhase("desktop.hub.resume.start");
  // The first attempt of a fresh retry series: one that ends `unavailable`
  // (offline at launch, Hub down) is tried again instead of staying so.
  void loadDesktopHubStack()
    .then((stack) => ensureDesktopHostedIdentityResumeRetry(stack).restart())
    .catch(() => runDesktopHostedIdentity(false))
    .finally(() => markDesktopStartupPhase("desktop.hub.resume.end"));
}

/**
 * Restore the hosted Hub session while the backend starts. Only the node
 * claim needs the backend; the credential hydrate and the session round trip
 * do not, and the resume that follows backend readiness adopts this answer.
 * A launch with no stored session does nothing, exactly as its resume would.
 */
function prepareDesktopHostedIdentityResume(): void {
  if (
    desktopSettings.hubOrigin === null ||
    !isDesktopHostedIdentitySupported(process.platform) ||
    !desktopProtectedRecordExists({ directory: NATIVE_SECURITY_DIR, name: "hub-session-token" })
  ) {
    return;
  }
  void ensureDesktopHostedIdentityCoordinator()
    .then((coordinator) => coordinator.prepareResume())
    .catch(() => undefined);
}

function resolveAdvertisedHostOverride(): string | undefined {
  const override = readEnv("RYCO_DESKTOP_LAN_HOST")?.trim();
  return override && override.length > 0 ? override : undefined;
}

function resolveCustomHttpsEndpointUrls(): readonly string[] {
  return (readEnv("RYCO_DESKTOP_HTTPS_ENDPOINTS") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

async function applyDesktopServerExposureMode(
  mode: DesktopServerExposureMode,
  options?: {
    readonly persist?: boolean;
    readonly rejectIfUnavailable?: boolean;
  },
): Promise<DesktopServerExposureState> {
  const advertisedHostOverride = resolveAdvertisedHostOverride();
  const requestedMode = mode;
  let exposure = resolveDesktopServerExposure({
    mode,
    port: backendPort,
    networkInterfaces: OS.networkInterfaces(),
    ...(advertisedHostOverride ? { advertisedHostOverride } : {}),
  });

  if (requestedMode === "network-accessible" && exposure.endpointUrl === null) {
    if (options?.rejectIfUnavailable) {
      throw new Error("No reachable network address is available for this desktop right now.");
    }
    exposure = resolveDesktopServerExposure({
      mode: "local-only",
      port: backendPort,
      networkInterfaces: OS.networkInterfaces(),
      ...(advertisedHostOverride ? { advertisedHostOverride } : {}),
    });
  }

  desktopServerExposureMode = exposure.mode;
  desktopSettings = setDesktopServerExposurePreference(desktopSettings, requestedMode);
  backendBindHost = exposure.bindHost;
  backendHttpUrl = exposure.localHttpUrl;
  backendWsUrl = exposure.localWsUrl;
  backendEndpointUrl = exposure.endpointUrl;
  backendAdvertisedHost = exposure.advertisedHost;

  if (options?.persist) {
    writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopHubAddress.stored(desktopSettings));
  }

  return getDesktopServerExposureState();
}

/**
 * Refuse to save network access for a later launch when it cannot be served
 * right now, exactly as an immediate change would be refused.
 */
function assertDesktopServerExposureServable(mode: DesktopServerExposureMode): void {
  if (mode !== "network-accessible") return;
  const advertisedHostOverride = resolveAdvertisedHostOverride();
  const exposure = resolveDesktopServerExposure({
    mode,
    port: backendPort,
    networkInterfaces: OS.networkInterfaces(),
    ...(advertisedHostOverride ? { advertisedHostOverride } : {}),
  });
  if (exposure.endpointUrl === null) {
    throw new Error("No reachable network address is available for this desktop right now.");
  }
}

/** Whether the persisted Hub settings differ from what the running backend serves. */
function desktopHubRestartRequired(settings: DesktopSettings = desktopSettings): boolean {
  return (
    backendHubLaunch !== null &&
    desktopHubLaunchNeedsRestart(
      resolveDesktopHubConnectorLaunch(settings, desktopDefaultHubNodeName()),
      backendHubLaunch,
      backendHubConnectorEnabled,
    )
  );
}

/**
 * Ask the running backend whether the Hub can reach it: enrolled, and
 * connected or reconnecting. A saved enable, an enrollment nobody approved, or
 * a connector waiting on a restart is not reachable. The same answer says
 * whether the backend runs its connector at all.
 */
function refreshDesktopHubReachability(): Promise<void> {
  if (desktopHubReachabilityProbe !== null) return desktopHubReachabilityProbe;
  const probe = (async () => {
    const child = backendControlToken;
    const response =
      backendHubLaunch?.enabled === true
        ? await loadDesktopHubControl()
            .then((control) => control.hubReachability())
            .catch(() => null)
        : null;
    // An answer from a backend that has since been replaced says nothing.
    if (child !== backendControlToken) return;
    // Fixed for a backend's lifetime: a failed probe keeps what it said before.
    if (response !== null) backendHubConnectorEnabled = response.connectorEnabled;
    const reachable = response?.reachable ?? false;
    if (reachable === backendHubReachable) return;
    backendHubReachable = reachable;
    desktopKeepAwake?.sync();
  })().finally(() => {
    desktopHubReachabilityProbe = null;
  });
  desktopHubReachabilityProbe = probe;
  return probe;
}

function readDesktopKeepAwakeInputs() {
  return {
    mode: desktopSettings.keepAwakeMode,
    agentWorking: backendAgentWork.agentWorking,
    // What the running backend serves, never a change saved for a relaunch.
    reachable: isDesktopNodeReachable({
      hubReachable: backendHubReachable,
      effectiveServerExposureMode: desktopServerExposureMode,
      tailscaleServeEnabled: runningTailscaleServe().enabled,
    }),
  };
}

function startDesktopKeepAwake(): void {
  if (desktopKeepAwake !== null) return;
  // The connector's reachability changes with enrollment and the network.
  setInterval(() => void refreshDesktopHubReachability(), DESKTOP_KEEP_AWAKE_RECHECK_MS).unref();
  desktopKeepAwake = new DesktopKeepAwakeController({
    blocker: powerSaveBlocker,
    power: powerMonitor,
    read: readDesktopKeepAwakeInputs,
    onChange: (active, reason) => {
      writeDesktopLogHeader(
        active ? `keep-awake acquired reason=${reason ?? "unknown"}` : "keep-awake released",
      );
    },
  });
  desktopKeepAwake.start();
}

function desktopKeepAwakeState() {
  return (
    desktopKeepAwake?.state() ?? {
      ...readDesktopKeepAwakeInputs(),
      onBattery: false,
      active: false,
    }
  );
}

let desktopRelaunchRequested = false;

function relaunchDesktopApp(reason: string): void {
  writeDesktopLogHeader(`desktop relaunch requested reason=${reason}`);
  // A change applied now can follow the renderer's restart for changes saved
  // earlier. Every change persists before it asks to relaunch, so the first
  // request already restarts with all of them; a second must not start
  // another shutdown or spawn a second app instance.
  if (desktopRelaunchRequested) return;
  desktopRelaunchRequested = true;
  setImmediate(() => {
    // app.exit() below emits no window events, so nothing else saves the window.
    desktopWindowState.flushAll();
    isQuitting = true;
    clearUpdatePollTimer();
    // app.exit() still emits "quit", where an armed update would install under the new app.
    automaticAppUpdates.relaunching();
    cancelBackendReadinessWait();
    void stopBackendAndWaitForExit()
      .catch((error) => {
        writeDesktopLogHeader(
          `desktop relaunch backend shutdown warning message=${formatErrorMessage(error)}`,
        );
      })
      .then(() => desktopSshEnvironmentBridge?.dispose().catch(() => undefined))
      .then(() => closeDesktopLogs())
      .finally(() => {
        restoreStdIoCapture?.();
        if (isDevelopment) {
          app.exit(75);
          return;
        }
        app.relaunch({
          execPath: process.execPath,
          args: process.argv.slice(1),
        });
        app.exit(0);
      });
  });
}

function writeDesktopLogHeader(message: string): void {
  if (!desktopLogSink) return;
  void desktopLogSink.write(`[${logTimestamp()}] [${logScope("desktop")}] ${message}\n`);
}

/** A desktop event line: the desktop log when packaged, the terminal otherwise. */
function logDesktopEvent(line: string): void {
  if (desktopLogSink) writeDesktopLogHeader(line);
  else console.warn(`[desktop] ${line}`);
}

/**
 * Let queued log writes land and release the sinks' file handles before the
 * process exits, but never let a stuck disk hold up quitting or relaunching.
 * A line logged afterwards simply reopens its file.
 */
async function closeDesktopLogs(timeoutMs = 1_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([desktopLogSink?.close(), backendLogSink?.close()]).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

function writeDesktopStartupTimingEntry(entry: ReturnType<typeof desktopStartupTiming.mark>): void {
  const formatted = formatStartupTimingEntry(entry);
  writeDesktopLogHeader(formatted);
  if (STARTUP_TIMING_STDOUT) {
    console.log(`[desktop-startup] ${formatted}`);
  }
}

function markDesktopStartupPhase(phase: string, detail?: string): void {
  writeDesktopStartupTimingEntry(desktopStartupTiming.mark(phase, detail));
}

function flushDesktopStartupTimingEntries(): void {
  for (const entry of desktopStartupTiming.entries()) {
    writeDesktopStartupTimingEntry(entry);
  }
}

function writeBackendSessionBoundary(phase: "START" | "END", details: string): void {
  if (!backendLogSink) return;
  const normalizedDetails = sanitizeLogValue(details);
  void backendLogSink.write(
    `[${logTimestamp()}] ---- APP SESSION ${phase} run=${APP_RUN_ID} ${normalizedDetails} ----\n`,
  );
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function getSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    // An editor's own SSH remote link for a thread on another machine, and nothing else of its scheme.
    return isRemoteEditorLink(rawUrl) ? rawUrl : null;
  }

  return parsedUrl.toString();
}

async function waitForBackendHttpReady(
  baseUrl: string,
  options?: Parameters<typeof waitForHttpReady>[1],
): Promise<void> {
  cancelBackendReadinessWait();
  const controller = new AbortController();
  backendReadinessAbortController = controller;

  try {
    await waitForHttpReady(baseUrl, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    if (backendReadinessAbortController === controller) {
      backendReadinessAbortController = null;
    }
  }
}

function cancelBackendReadinessWait(): void {
  backendReadinessAbortController?.abort();
  backendReadinessAbortController = null;
}

// The child whose readiness was last confirmed; a later exit of it is a crash
// after readiness, which restarts instead of counting toward a start failure.
let backendReadyChild: ChildProcess.ChildProcess | null = null;

async function waitForBackendWindowReady(baseUrl: string): Promise<BackendReadySource | "http"> {
  const child = backendProcess;
  const readySource = await waitForBackendStartupReady({
    readyPromise: backendReadiness?.promise ?? null,
    waitForHttpReady: () =>
      waitForBackendHttpReady(baseUrl, {
        timeoutMs: 60_000,
        path: "/.well-known/ryco/environment",
      }),
    cancelHttpWait: cancelBackendReadinessWait,
    httpFallbackDelayMs: BACKEND_HTTP_READINESS_FALLBACK_DELAY_MS,
  });
  backendRestartBackoff.reset();
  backendFailurePolicy.recordReady();
  backendReadyChild = child;
  return readySource;
}

/** Work that only belongs after a backend is serving, off the startup path. */
function handleBackendReady(): void {
  persistDesktopBackendPort();
  refreshDesktopShellEnvironmentAfterStart();
  if (backendEverReady) return;
  backendEverReady = true;
  const compileCacheDir = desktopLaunchRecord?.compileCacheDir ?? null;
  if (compileCacheDir !== null) {
    void pruneStaleDesktopCompileCaches(compileCacheDir).then((removed) => {
      if (removed > 0) writeDesktopLogHeader(`pruned stale compile caches count=${removed}`);
    });
  }
}

/**
 * Remember the port this launch served on, so the renderer origin stays put.
 * A transient fallback never replaces the persisted port (see
 * {@link shouldPersistDesktopBackendPort}).
 */
function persistDesktopBackendPort(): void {
  if (
    isDevelopment ||
    !backendPortPersistable ||
    desktopSettingsUnreadable ||
    desktopSettings.backendPort === backendPort
  ) {
    return;
  }
  const nextSettings: DesktopSettings = { ...desktopSettings, backendPort };
  try {
    writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopHubAddress.stored(nextSettings));
    desktopSettings = nextSettings;
  } catch (error) {
    writeDesktopLogHeader(
      `backend port persist failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
    );
  }
}

async function waitForDevelopmentWindowReady(): Promise<BackendReadySource | "http"> {
  const [backendReadySource] = await Promise.all([
    waitForBackendWindowReady(backendHttpUrl),
    waitForHttpReady(resolveDesktopDevServerUrl(), {
      timeoutMs: 60_000,
    }),
  ]);
  return backendReadySource;
}

/**
 * Development: wait for the current backend child and the Vite dev server, run the post-readiness
 * bookkeeping for that child (ready child, restart backoff, failure policy, Hub identity resume),
 * then open the app window if none exists. Runs for every child, not only the first.
 */
function ensureDevelopmentInitialWindowOpen(): void {
  if (!isDevelopment || developmentInitialWindowOpenInFlight !== null) {
    return;
  }

  const nextOpen = waitForDevelopmentWindowReady()
    .then((source) => {
      markDesktopStartupPhase("desktop.backend.listening", `source=${source}`);
      writeDesktopLogHeader(`bootstrap development resources ready backendSource=${source}`);
      resumeDesktopHostedIdentityForBackend();
      void refreshDesktopHubReachability();
      handleBackendReady();
    })
    .catch((error) => {
      if (isBackendReadinessAborted(error)) {
        return;
      }
      writeDesktopLogHeader(
        `bootstrap development readiness warning message=${formatErrorMessage(error)}`,
      );
      console.warn("[desktop] readiness check timed out during dev bootstrap", error);
    })
    .finally(() => {
      if (appWindows.pick(mainWindow) === null) {
        mainWindow = createWindow();
        writeDesktopLogHeader("bootstrap main window created");
      }
      if (developmentInitialWindowOpenInFlight === nextOpen) {
        developmentInitialWindowOpenInFlight = null;
      }
    });

  developmentInitialWindowOpenInFlight = nextOpen;
}

function ensurePackagedBootstrapWindowOpen(reason: string): BrowserWindow | null {
  if (isDevelopment) {
    return null;
  }

  const existingWindow = appWindows.pick(mainWindow);
  if (existingWindow !== null) {
    return existingWindow;
  }

  mainWindow = createWindow();
  writeDesktopLogHeader(`bootstrap main window created reason=${reason}`);
  return mainWindow;
}

function loadPackagedBackendAppWindow(
  window: BrowserWindow,
  reason: string,
  moment: BackendAppWindowMoment = "ready",
): void {
  if (isDevelopment || window.isDestroyed() || backendHttpUrl.length === 0) {
    return;
  }

  const contents = window.webContents;
  const child = backendProcess;
  const action = resolveBackendAppWindowAction({
    currentUrl: contents.getURL(),
    backendHttpUrl,
    isBootUrl: isDesktopBootUrl,
    shellUsable: appShellUsableContents.has(contents),
    rendererGone: contents.isCrashed(),
    loadRequestedFromThisBackend: isAppLoadRequestCurrent({
      request: appLoadRequestedFrom.get(contents),
      backend: child,
      nowMs: performance.now(),
    }),
    moment,
  });
  if (action === "ignore") return;
  if (action === "reconnect") {
    writeDesktopLogHeader(`backend restarted; renderer reconnects in place reason=${reason}`);
    notifyRenderersToReconnect();
    return;
  }
  requestPackagedAppLoad(window, reason);
}

/** Load the app document from the current backend, once renderer cache maintenance is done. */
function requestPackagedAppLoad(window: BrowserWindow, reason: string): void {
  const contents = window.webContents;
  const child = backendProcess;
  const request: AppLoadRequest<ChildProcess.ChildProcess> | null =
    child === null ? null : { backend: child, requestedAtMs: performance.now(), failed: false };
  if (request !== null) appLoadRequestedFrom.set(contents, request);
  writeDesktopLogHeader(`bootstrap backend app load requested reason=${reason}`);
  markDesktopStartupPhase("desktop.window.app.load-request", `reason=${reason}`);
  void rendererCacheMaintenance.then(() => {
    if (window.isDestroyed()) return;
    // Superseded while waiting: the backend failed before serving (its
    // replacement loads) or a later request took over.
    if (request !== null && appLoadRequestedFrom.get(contents) !== request) return;
    void window.loadURL(threadWindowUrl(backendHttpUrl, threadDocuments.get(contents)?.target));
    if (request !== null) {
      request.navigationStartedAtMs = performance.now();
      watchAppLoadCommit(window, request);
    }
  });
}

/**
 * The bind-time app load usually replaces the boot page before it commits, so
 * until the app document commits the window shows nothing. When the backend's
 * event loop stalls before it serves the document (a long migration), that
 * would be a blank window for seconds: put the boot page back instead, and let
 * readiness load the app. A load that is merely slow over a backend that
 * already serves is left alone, and the window is revealed if nothing else
 * revealed it.
 */
function watchAppLoadCommit(
  window: BrowserWindow,
  request: AppLoadRequest<ChildProcess.ChildProcess>,
): void {
  setTimeout(() => {
    if (window.isDestroyed()) return;
    const contents = window.webContents;
    if (appLoadRequestedFrom.get(contents) !== request || !isAppLoadAwaitingCommit(request)) {
      return;
    }
    const currentUrl = contents.getURL();
    const readiness = backendReadiness;
    if (
      isEarlyAppLoadStalled({
        request,
        currentUrl,
        backendStarting:
          backendProcess === request.backend && readiness !== null && !readiness.settled,
        nowMs: performance.now(),
      })
    ) {
      markDesktopStartupPhase("desktop.window.app.early-load-stalled");
      returnWindowToBootPage(window, "app document not served yet");
      return;
    }
    if (!window.isVisible() && classifyDesktopWindowStartupUrl(currentUrl) === "blank") {
      revealWindowAtStartup(window);
    }
  }, EARLY_APP_LOAD_COMMIT_TIMEOUT_MS).unref();
}

/** Back to the boot page; the next readiness (or the failure dialog) takes over. */
function returnWindowToBootPage(window: BrowserWindow, reason: string): void {
  appLoadRequestedFrom.delete(window.webContents);
  writeDesktopLogHeader(`window returns to the boot page reason=${reason}`);
  loadDesktopBootPage(window);
}

/**
 * Revive a window whose renderer process died (see rendererCrashRecovery.ts).
 * The first automatic reload of a crash streak keeps the route; later ones
 * and the dialog's Reload open the app root, in case the route caused it.
 */
function recoverCrashedAppWindow(window: BrowserWindow, attempt: RendererRecoveryAttempt): void {
  if (window.isDestroyed()) return;
  const contents = window.webContents;
  const keepRoute = attempt === 1;
  if (isDevelopment) {
    logDesktopEvent(`renderer reload attempt=${attempt} via=${keepRoute ? "reload" : "dev-url"}`);
    if (keepRoute) contents.reload();
    else
      void window.loadURL(
        threadWindowUrl(resolveDesktopDevServerUrl(), threadDocuments.get(contents)?.target),
      );
    return;
  }
  const recovery = resolveCrashedAppWindowRecovery({
    currentUrl: contents.getURL(),
    backendHttpUrl,
    // backendReadyChild is never cleared and backendProcess is null once the
    // child exits: equal means the current child is serving.
    backendServing: backendProcess !== null && backendReadyChild === backendProcess,
    keepRoute,
  });
  logDesktopEvent(`renderer reload attempt=${attempt} via=${recovery}`);
  if (recovery === "reload") contents.reload();
  else if (recovery === "load-app") {
    requestPackagedAppLoad(window, `renderer-recovery attempt=${attempt}`);
  } else returnWindowToBootPage(window, "renderer crashed while the backend is not serving");
}

/**
 * The backend serves the app shell (/, /index.html, /assets/*) as soon as its
 * port is bound and holds API and WebSocket requests until its router is
 * attached, so the renderer downloads and parses the boot graph while the
 * backend finishes starting instead of after it.
 */
function loadPackagedBackendAppWindowOnBind(): void {
  if (isDevelopment) return;
  const window = appWindows.pick(mainWindow);
  if (window) loadPackagedBackendAppWindow(window, "backend-bound", "bound");
}

/**
 * A backend that dies before it serves leaves a window that loaded early on a
 * dead document. Put such windows back on the boot page; the replacement
 * backend (or the startup failure dialog) takes over from there.
 */
function returnEarlyLoadedWindowsToBootPage(child: ChildProcess.ChildProcess): void {
  if (isDevelopment) return;
  for (const window of appWindows.list()) {
    const contents = window.webContents;
    if (
      appLoadRequestedFrom.get(contents)?.backend !== child ||
      appShellUsableContents.has(contents)
    ) {
      continue;
    }
    returnWindowToBootPage(window, "backend stopped before serving");
  }
}

function ensureInitialBackendWindowOpen(): void {
  if (isDevelopment) {
    // Bootstrap starts the first child's wait itself, after its IPC handlers exist. A later
    // child (a restart) is waited on here so it is recorded as ready like a packaged one.
    if (developmentReadinessWatchArmed) ensureDevelopmentInitialWindowOpen();
    return;
  }
  if (backendInitialWindowOpenInFlight !== null) return;

  ensurePackagedBootstrapWindowOpen("backend-bootstrap");
  // No live child (it died before this call, or a restart is pending): there
  // is nothing to wait for yet. The next startBackend waits on its own child's
  // signals; probing HTTP now would poll from t=0 and never see that child's
  // readiness frames.
  if (backendReadiness === null) return;

  const nextOpen = waitForBackendWindowReady(backendHttpUrl)
    .then((source) => {
      markDesktopStartupPhase("desktop.backend.listening", `source=${source}`);
      writeDesktopLogHeader(`bootstrap backend ready source=${source}`);
      resumeDesktopHostedIdentityForBackend();
      void refreshDesktopHubReachability();
      const window = ensurePackagedBootstrapWindowOpen("backend-ready");
      if (window) {
        loadPackagedBackendAppWindow(window, "backend-ready");
      }
      for (const auxiliary of threadWindows.list()) {
        if (!appShellUsableContents.has(auxiliary.webContents))
          loadPackagedBackendAppWindow(auxiliary, "thread-backend-ready");
      }
      handleBackendReady();
    })
    .catch((error) => {
      if (isBackendReadinessAborted(error)) {
        return;
      }
      // Captured stdio already lands in the desktop log; one line is enough.
      writeDesktopLogHeader(
        `bootstrap backend readiness warning message=${formatErrorMessage(error)}`,
      );
    })
    .finally(() => {
      if (backendInitialWindowOpenInFlight === nextOpen) {
        backendInitialWindowOpenInFlight = null;
      }
    });

  backendInitialWindowOpenInFlight = nextOpen;
}

function writeDesktopStreamChunk(
  streamName: "stdout" | "stderr",
  chunk: unknown,
  encoding: BufferEncoding | undefined,
): void {
  if (!desktopLogSink) return;
  const buffer = Buffer.isBuffer(chunk)
    ? chunk
    : Buffer.from(String(chunk), typeof chunk === "string" ? encoding : undefined);
  // One batch per chunk: prefix, payload and line end land in a single writev.
  const parts = [Buffer.from(`[${logTimestamp()}] [${logScope(streamName)}] `), buffer];
  if (buffer.length === 0 || buffer[buffer.length - 1] !== 0x0a) {
    parts.push(Buffer.from("\n"));
  }
  void desktopLogSink.writeBatch(parts);
}

function installStdIoCapture(): void {
  if (!app.isPackaged || desktopLogSink === null || restoreStdIoCapture !== null) {
    return;
  }

  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  const createWriter = (streamName: "stdout" | "stderr") => {
    const stream = process[streamName];
    return createResilientStdIoWriter({
      stream,
      originalWrite: streamName === "stdout" ? originalStdoutWrite : originalStderrWrite,
      capture: (chunk, encoding) => writeDesktopStreamChunk(streamName, chunk, encoding),
      onUnavailable: (error) => {
        void desktopLogSink?.write(
          `[${logTimestamp()}] [${logScope("desktop")}] ${streamName} unavailable; continuing with file logging message=${formatErrorMessage(error)}\n`,
        );
      },
    });
  };

  const stdoutWriter = createWriter("stdout");
  const stderrWriter = createWriter("stderr");
  process.stdout.write = stdoutWriter.write;
  process.stderr.write = stderrWriter.write;

  restoreStdIoCapture = () => {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    stdoutWriter.dispose();
    stderrWriter.dispose();
    restoreStdIoCapture = null;
  };
}

function initializePackagedLogging(): void {
  if (!app.isPackaged) return;
  try {
    // Asynchronous, serialized appends: backend log bursts and console output
    // must never block Electron's main thread on disk I/O.
    desktopLogSink = new AsyncRotatingFileSink({
      filePath: Path.join(LOG_DIR, "desktop-main.log"),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
      pruneBackupsUpTo: LEGACY_LOG_FILE_MAX_FILES,
    });
    backendLogSink = new AsyncRotatingFileSink({
      filePath: Path.join(LOG_DIR, DESKTOP_BACKEND_LOG_FILE_NAME),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
      pruneBackupsUpTo: LEGACY_LOG_FILE_MAX_FILES,
    });
    installStdIoCapture();
    writeDesktopLogHeader(`runtime log capture enabled logDir=${LOG_DIR}`);
    flushDesktopStartupTimingEntries();
  } catch (error) {
    // Logging setup should never block app startup.
    console.error("[desktop] failed to initialize packaged logging", error);
  }
}

function captureBackendOutput(
  child: ChildProcess.ChildProcess,
  readiness: BackendReadinessTracker,
  outputTail: BackendOutputTail,
): BackendOutputCapture {
  const capture = new BackendOutputCapture((chunk) => void backendLogSink?.write(chunk));
  const attachStream = (
    stream: NodeJS.ReadableStream | null | undefined,
    streamName: "stdout" | "stderr",
  ): void => {
    stream?.on("data", (chunk: unknown) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      capture.push(buffer, readiness.ready);
      // Until the backend serves, its output may explain a failed start.
      if (!readiness.ready) {
        readiness.pushOutput(buffer);
        outputTail.push(buffer);
      }
      if (isDevelopment || STARTUP_TIMING_STDOUT) {
        process[streamName].write(buffer);
      }
    });
  };

  attachStream(child.stdout, "stdout");
  attachStream(child.stderr, "stderr");
  return capture;
}

initializePackagedLogging();

if (DESKTOP_DISABLE_GPU) {
  app.disableHardwareAcceleration();
  writeDesktopLogHeader("chromium hardware acceleration disabled via RYCO_DESKTOP_DISABLE_GPU=1");
}

if (process.platform === "linux") {
  app.commandLine.appendSwitch("class", LINUX_WM_CLASS);
}

let updatePollTimer: ReturnType<typeof setInterval> | null = null;
let updateStartupTimer: ReturnType<typeof setTimeout> | null = null;
let updateCheckInFlight = false;
let updateDownloadInFlight = false;
let updateInstallInFlight = false;
let updaterConfigured = false;
let loadedAutoUpdater: AppUpdater | null = null;
const ensureAutoUpdaterConfigured = lazyAsyncResource(configureAutoUpdater);

/** The updater; only reachable once `updaterConfigured` is true. */
function requireAutoUpdater(): AppUpdater {
  if (loadedAutoUpdater === null) throw new Error("The desktop updater is not configured.");
  return loadedAutoUpdater;
}

/**
 * Load electron-updater on first use (~30 ms that startup does not need).
 * A CommonJS require on purpose: `import()` would go through Node's ESM
 * interop, whose namespace has no `autoUpdater` (the package defines it with
 * a getter that the CommonJS export scanner does not detect).
 */
function loadElectronUpdater(): typeof import("electron-updater") {
  return require("electron-updater") as typeof import("electron-updater");
}
let updateState: DesktopUpdateState = initialUpdateState();
// The version the last run installed an update from, once this run settled its install record.
let updatedFromVersion: string | null = null;
let downloadedUpdateFilePath: string | null = null;
// Unattended updates, while the node's owner has them on (the backend's `app-update-policy`).
const automaticAppUpdates = new AutomaticAppUpdates({
  mode: desktopAppAutomaticUpdateMode({
    platform: process.platform,
    appImage: process.env.APPIMAGE,
  }),
  state: () => updateState,
  check: (reason) => checkForUpdatesOrJoin(reason),
  download: () => downloadAvailableUpdateOrJoin(),
  setInstallOnQuit: (armed) => {
    if (loadedAutoUpdater !== null) loadedAutoUpdater.autoInstallOnAppQuit = armed;
  },
  log: (line) => console.info(`[desktop-updater] ${line}`),
});
let macCodeSignatureKindCache: MacCodeSignatureKind | null = null;
// The running check and download, so a remote install can wait for their outcome.
let updateCheckTask: Promise<boolean> | null = null;
let updateDownloadTask: Promise<{ accepted: boolean; completed: boolean }> | null = null;
// The running download's stall watchdog; `download-progress` keeps it armed.
let updateDownloadWatch: WatchedUpdateDownload<unknown> | null = null;
// One per live backend generation (normally one); each hears every updater state.
const backendUpdatePipes = new Set<DesktopBackendPipe>();
// Retained so its click handler survives GC, and closed once the countdown ends.
let remoteInstallNotification: Notification | null = null;
// Owns `updateState.remoteInstall`: an update another device asked this app to install.
const remoteAppInstaller = createRemoteAppInstaller({
  updateState: () => updateState,
  publish: (remoteInstall) => {
    if (remoteInstall !== null) {
      console.info(
        `[desktop-updater] Remote install ${remoteInstall.requestId} of ${remoteInstall.targetVersion}: ${remoteInstall.phase}${remoteInstall.message ? ` (${remoteInstall.message})` : ""}.`,
      );
    }
    if (remoteInstall?.phase !== "countdown") closeRemoteInstallNotification();
    setUpdateState({});
  },
  reportRefused: (refused) => {
    console.info(
      `[desktop-updater] Remote install ${refused.requestId} of ${refused.targetVersion} refused: ${refused.message ?? "unknown reason"}.`,
    );
    // The refusal names its own request; the next report restores the running one.
    for (const pipe of backendUpdatePipes) {
      pipe.sendAppUpdateState({ ...updateState, remoteInstall: refused });
      pipe.sendAppUpdateState(updateState);
    }
  },
  prepareUpdater: prepareUpdaterForRemoteInstall,
  checkForUpdate: () => checkForUpdatesOrJoin("remote"),
  downloadUpdate: async () => {
    await downloadAvailableUpdateOrJoin();
  },
  installUpdate: async () => {
    const result = await installDownloadedUpdate();
    if (result.accepted) return null;
    return isQuitting ? "Ryco is already shutting down." : "The update is not ready to install.";
  },
  countdownStarted: notifyRemoteInstallCountdown,
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
});

// The SSH bridge (Effect platform, undici, the SSH package) loads on the first
// SSH request; its IPC channels are registered up front.
let desktopSshEnvironmentBridge: DesktopSshEnvironmentBridge | null = null;

async function loadDesktopSshEnvironmentBridge(): Promise<DesktopSshEnvironmentBridge> {
  if (desktopSshEnvironmentBridge !== null) return desktopSshEnvironmentBridge;
  const ssh = await import("./sshEnvironment.ts");
  desktopSshEnvironmentBridge ??= new ssh.DesktopSshEnvironmentBridge({
    getMainWindow: () => mainWindow,
    resolveCliRunner: (): RemoteRycoRunnerOptions => {
      if (isDevelopment && DEV_REMOTE_SERVER_ENTRY_PATH.length > 0) {
        return { nodeScriptPath: DEV_REMOTE_SERVER_ENTRY_PATH };
      }
      return {
        packageSpec: ssh.resolveRemoteRycoCliPackageSpec({
          appVersion: app.getVersion(),
          updateChannel: DESKTOP_UPDATE_CHANNEL,
          isDevelopment,
        }),
      };
    },
  });
  return desktopSshEnvironmentBridge;
}

function resolveUpdaterErrorContext(): DesktopUpdateErrorContext {
  if (updateInstallInFlight) return "install";
  if (updateDownloadInFlight) return "download";
  if (updateCheckInFlight) return "check";
  return updateState.errorContext;
}

function resolveAppRoot(): string {
  if (!app.isPackaged) {
    return ROOT_DIR;
  }
  return app.getAppPath();
}

/** Read the baked-in app-update.yml config (if applicable). */
function readAppUpdateYml(): Record<string, string> | null {
  try {
    // electron-updater reads from process.resourcesPath in packaged builds,
    // or dev-app-update.yml via app.getAppPath() in dev.
    const ymlPath = app.isPackaged
      ? Path.join(process.resourcesPath, "app-update.yml")
      : Path.join(app.getAppPath(), "dev-app-update.yml");
    const raw = FS.readFileSync(ymlPath, "utf-8");
    // The YAML is simple key-value pairs — avoid pulling in a YAML parser by
    // doing a line-based parse (fields: provider, owner, repo, releaseType, …).
    const entries: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      const match = line.match(/^(\w+):\s*(.+)$/);
      if (match?.[1] && match[2]) entries[match[1]] = match[2].trim();
    }
    return entries.provider ? entries : null;
  } catch {
    return null;
  }
}

function normalizeCommitHash(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!COMMIT_HASH_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed.slice(0, COMMIT_HASH_DISPLAY_LENGTH).toLowerCase();
}

function resolveEmbeddedCommitHash(): string | null {
  const packageJsonPath = Path.join(resolveAppRoot(), "package.json");
  if (!FS.existsSync(packageJsonPath)) {
    return null;
  }

  try {
    const raw = FS.readFileSync(packageJsonPath, "utf8");
    const parsed = JSON.parse(raw) as { rycoCommitHash?: unknown };
    return normalizeCommitHash(parsed.rycoCommitHash);
  } catch {
    return null;
  }
}

function resolveAboutCommitHash(): string | null {
  if (aboutCommitHashCache !== undefined) {
    return aboutCommitHashCache;
  }

  const envCommitHash = normalizeCommitHash(readEnv("RYCO_COMMIT_HASH"));
  if (envCommitHash) {
    aboutCommitHashCache = envCommitHash;
    return aboutCommitHashCache;
  }

  // Only packaged builds are required to expose commit metadata.
  if (!app.isPackaged) {
    aboutCommitHashCache = null;
    return aboutCommitHashCache;
  }

  aboutCommitHashCache = resolveEmbeddedCommitHash();

  return aboutCommitHashCache;
}

function resolveBackendEntry(): string {
  return resolveDesktopBackendEntry(resolveAppRoot());
}

function resolveBackendCwd(): string {
  if (!app.isPackaged) {
    return resolveAppRoot();
  }
  return OS.homedir();
}

function resolveDesktopStaticDir(): string | null {
  const appRoot = resolveAppRoot();
  const candidates = [
    Path.join(appRoot, "apps/server/dist/client"),
    Path.join(appRoot, "apps/web/dist"),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(Path.join(candidate, "index.html"))) {
      return candidate;
    }
  }

  return null;
}

function resolveDesktopStaticPath(staticRoot: string, requestUrl: string): string {
  const url = new URL(requestUrl);
  const rawPath = decodeURIComponent(url.pathname);
  const normalizedPath = Path.posix.normalize(rawPath).replace(/^\/+/, "");
  if (normalizedPath.includes("..")) {
    return Path.join(staticRoot, "index.html");
  }

  const requestedPath = normalizedPath.length > 0 ? normalizedPath : "index.html";
  const resolvedPath = Path.join(staticRoot, requestedPath);

  if (Path.extname(resolvedPath)) {
    return resolvedPath;
  }

  const nestedIndex = Path.join(resolvedPath, "index.html");
  if (FS.existsSync(nestedIndex)) {
    return nestedIndex;
  }

  return Path.join(staticRoot, "index.html");
}

function isStaticAssetRequest(requestUrl: string): boolean {
  try {
    const url = new URL(requestUrl);
    return Path.extname(url.pathname).length > 0;
  } catch {
    return false;
  }
}

function handleFatalStartupError(stage: string, error: unknown): void {
  const message = formatErrorMessage(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  writeDesktopLogHeader(`fatal startup error stage=${stage} message=${message}`);
  console.error(`[desktop] fatal startup error (${stage})`, error);
  if (!isQuitting) {
    isQuitting = true;
    dialog.showErrorBox("Ryco failed to start", `Stage: ${stage}\n${message}${detail}`);
  }
  discardEarlyDesktopBackend();
  restoreStdIoCapture?.();
  app.quit();
}

function registerDesktopProtocol(): void {
  if (isDevelopment || desktopProtocolRegistered) return;

  const staticRoot = resolveDesktopStaticDir();
  if (!staticRoot) {
    throw new Error(
      "Desktop static bundle missing. Build apps/server (with bundled client) first.",
    );
  }

  const staticRootResolved = Path.resolve(staticRoot);
  const staticRootPrefix = `${staticRootResolved}${Path.sep}`;
  const fallbackIndex = Path.join(staticRootResolved, "index.html");

  protocol.registerFileProtocol(DESKTOP_SCHEME, (request, callback) => {
    try {
      const candidate = resolveDesktopStaticPath(staticRootResolved, request.url);
      const resolvedCandidate = Path.resolve(candidate);
      const isInRoot =
        resolvedCandidate === fallbackIndex || resolvedCandidate.startsWith(staticRootPrefix);
      const isAssetRequest = isStaticAssetRequest(request.url);

      if (!isInRoot || !FS.existsSync(resolvedCandidate)) {
        if (isAssetRequest) {
          callback({ error: -6 });
          return;
        }
        callback({ path: fallbackIndex });
        return;
      }

      callback({ path: resolvedCandidate });
    } catch {
      callback({ path: fallbackIndex });
    }
  });

  desktopProtocolRegistered = true;
}

// The focused window only when it is an app window: a popped-out browser tab has no listener.
const appMenuActions = createAppMenuActionDispatch<BrowserWindow>({
  target: () => appWindows.pick(BrowserWindow.getFocusedWindow(), mainWindow),
  isShellUsable: (window) => appShellUsableContents.has(window.webContents),
  send: (window, action) => window.webContents.send(MENU_ACTION_CHANNEL, action),
  reveal: revealWindow,
  open: openMainWindow,
});

function dispatchMenuAction(action: string): void {
  appMenuActions.dispatch(action);
}

function handleCheckForUpdatesMenuClick(): void {
  const disabledReason = resolveAutoUpdateDisabledReason();
  if (disabledReason) {
    console.info("[desktop-updater] Manual update check requested, but updates are disabled.");
    void dialog.showMessageBox({
      type: "info",
      title: "Updates unavailable",
      message: "Automatic updates are not available right now.",
      detail: disabledReason,
      buttons: ["OK"],
    });
    return;
  }

  if (appWindows.pick(mainWindow) === null) openMainWindow();
  void checkForUpdatesFromMenu();
}

async function checkForUpdatesFromMenu(): Promise<void> {
  await ensureAutoUpdaterConfigured().catch(() => undefined);
  await checkForUpdates("menu");

  if (updateState.status === "up-to-date") {
    void dialog.showMessageBox({
      type: "info",
      title: "You're up to date!",
      message: `Ryco ${updateState.currentVersion} is currently the newest version available.`,
      buttons: ["OK"],
    });
  } else if (updateState.status === "error") {
    void dialog.showMessageBox({
      type: "warning",
      title: "Update check failed",
      message: "Could not check for updates.",
      detail: updateState.message ?? "An unknown error occurred. Please try again later.",
      buttons: ["OK"],
    });
  }
}

function configureApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [];

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        {
          label: "Check for Updates...",
          click: () => handleCheckForUpdatesMenuClick(),
        },
        { type: "separator" },
        {
          label: "Settings...",
          accelerator: "CmdOrCtrl+,",
          click: () => dispatchMenuAction("open-settings"),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: `Quit ${APP_DISPLAY_NAME}`, click: () => app.quit() },
      ],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        ...(process.platform === "darwin"
          ? []
          : [
              {
                label: "Settings...",
                accelerator: "CmdOrCtrl+,",
                click: () => dispatchMenuAction("open-settings"),
              },
              { type: "separator" as const },
            ]),
        ...(process.platform === "darwin"
          ? [{ role: "close" as const }]
          : [{ label: `Quit ${APP_DISPLAY_NAME}`, click: () => app.quit() }]),
      ],
    },
    buildEditMenu({
      mac: process.platform === "darwin",
      // Only to the page that has focus, as Electron's edit roles do: unlike other menu
      // actions, never to a window opened for it.
      onPasteAsText: ({ triggeredByAccelerator }) => {
        const focused = webContents.getFocusedWebContents();
        if (!focused || focused.isDestroyed()) return;
        const target = resolvePasteAsTextTarget({
          focused: appWindowContents.has(focused) ? "app" : "page",
          triggeredByAccelerator,
          mac: process.platform === "darwin",
        });
        if (target === "app") focused.send(MENU_ACTION_CHANNEL, DESKTOP_PASTE_AS_TEXT_MENU_ACTION);
        else if (target === "page") focused.pasteAndMatchStyle();
      },
    }),
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
        { role: "zoomIn", accelerator: "CmdOrCtrl+Plus", visible: false },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "Check for Updates...",
          click: () => handleCheckForUpdatesMenuClick(),
        },
      ],
    },
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function resolveResourcePath(fileName: string): string | null {
  const candidates = [
    Path.join(__dirname, "../resources", fileName),
    Path.join(__dirname, "../prod-resources", fileName),
    Path.join(process.resourcesPath, "resources", fileName),
    Path.join(process.resourcesPath, fileName),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function resolveIconPath(ext: "ico" | "icns" | "png"): string | null {
  if (isDevelopment && process.platform === "darwin" && ext === "png") {
    const developmentDockIconPath = Path.join(ROOT_DIR, "assets", "dev", "ryco-macos-1024.png");
    if (FS.existsSync(developmentDockIconPath)) {
      return developmentDockIconPath;
    }
  }

  return resolveResourcePath(`icon.${ext}`);
}

function configureAppIdentity(): void {
  app.setName(APP_DISPLAY_NAME);
  const commitHash = resolveAboutCommitHash();
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    version: commitHash ?? "unknown",
  });

  if (process.platform === "win32") {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  if (process.platform === "linux") {
    (app as LinuxDesktopNamedApp).setDesktopName?.(LINUX_DESKTOP_ENTRY_NAME);
  }
}

/** The chosen icon variant's file for this platform; null for the app's own icon. */
function resolveAppIconVariantPath(): string | null {
  if (!isDesktopAppIconPlatform(process.platform)) return null;
  const name = desktopAppIconResourceName(desktopSettings.appIconVariant, process.platform);
  return name === null ? null : resolveResourcePath(name);
}

/** Whether this run already gave the Dock an icon other than the bundle's. */
let dockIconChangedThisRun = false;

/**
 * The Dock icon for the chosen variant. A packaged build's bundle icon
 * (icon.icns) already carries the default artwork, so it skips the synchronous
 * decode on every launch; a development build sets its own artwork.
 */
function applyDockIcon(): void {
  if (process.platform !== "darwin" || !app.dock) return;
  const action = macDockIconAction({
    variantPath: resolveAppIconVariantPath(),
    defaultIconPath: resolveIconPath("png"),
    isPackaged: app.isPackaged,
    changedThisRun: dockIconChangedThisRun,
  });
  if (action === null) return;
  if (action.kind === "restore") {
    // `null` hands the Dock back the bundle's icon (`[NSApp setApplicationIconImage:nil]`);
    // Electron accepts it although its typings do not say so.
    (app.dock.setIcon as (image: string | null) => void)(null);
    dockIconChangedThisRun = false;
    return;
  }
  app.dock.setIcon(action.path);
  dockIconChangedThisRun = true;
}

/** Windows and Linux draw each window's own icon in the taskbar and title bar. */
function applyWindowIcons(): void {
  if (process.platform === "darwin") return;
  const option = getIconOption();
  if (!("icon" in option)) return;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setIcon(option.icon);
  }
}

/**
 * The parts of the app identity that need `ready`: the name again (the macOS
 * menu bar picks it up only then) and the Dock icon.
 */
function configureAppIdentityAfterReady(): void {
  app.setName(APP_DISPLAY_NAME);
  applyDockIcon();
}

function registerDesktopAuthorizationProtocol(): void {
  const callback = desktopAuthorizationCallbackUri(desktopAuthorizationVariant());
  const scheme = new URL(callback).protocol.slice(0, -1);
  // Packaged builds declare the scheme in their bundle; only write the
  // LaunchServices / registry entry when this build is not the handler yet.
  if (app.isDefaultProtocolClient(scheme)) return;
  // An unpackaged Electron needs to be told which app to start; only Windows takes that.
  const entry = process.defaultApp ? process.argv[1] : undefined;
  if (entry === undefined) app.setAsDefaultProtocolClient(scheme);
  else app.setAsDefaultProtocolClient(scheme, process.execPath, [Path.resolve(entry)]);
}

function handleDesktopAuthorizationCallback(rawUrl: string): boolean {
  if (!desktopAuthorizationBroker.accept(rawUrl)) return false;
  const window = appWindows.pick(mainWindow);
  if (window) revealWindow(window);
  return true;
}

function clearUpdatePollTimer(): void {
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer);
    updateStartupTimer = null;
  }
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
}

function revealWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }
  holdStartupReveal = false;

  if (window.isMinimized()) {
    window.restore();
  }

  if (!window.isVisible()) {
    markDesktopStartupPhase("desktop.window.first-reveal");
    // Maximizing right before the first show keeps it to one visible transition.
    desktopWindowState.beforeFirstShow(window);
    window.show();
  }

  if (process.platform === "darwin") {
    app.focus({ steal: true });
  }

  window.focus();
}

/**
 * The first reveal a window would do by itself once it has painted. A login launch keeps the main
 * window out of the way instead: hidden on macOS (the Dock icon reopens it) and Linux (opening
 * Ryco again reveals it), minimized to the taskbar on Windows.
 */
function revealWindowAtStartup(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (!holdStartupReveal || threadDocuments.has(window.webContents)) {
    revealWindow(window);
    return;
  }
  if (process.platform === "win32" && !window.isVisible() && !window.isMinimized()) {
    // Electron shows a hidden window straight into the minimized state, without a flash.
    window.minimize();
    window.once("restore", () => {
      holdStartupReveal = false;
    });
  }
}

/** Bring the main window forward, opening one when none exists (dock or notification click). */
function revealOrOpenMainWindow(): void {
  const existingWindow = appWindows.pick(mainWindow);
  if (existingWindow) {
    revealWindow(existingWindow);
    return;
  }
  openMainWindow();
}

/**
 * Open the app window the way startup does: a packaged build shows the boot page and loads the
 * app once the backend serves (a bare `createWindow()` would stay on the boot page).
 */
function openMainWindow(): void {
  // Asked for by a person: a window opened now must not stay in the background.
  holdStartupReveal = false;
  if (isDevelopment) {
    ensureDevelopmentInitialWindowOpen();
    return;
  }
  ensureInitialBackendWindowOpen();
}

function schedulePackagedBootReveal(window: BrowserWindow): void {
  const timer = setTimeout(() => {
    if (window.isDestroyed() || window.isVisible()) {
      return;
    }

    const currentUrl = window.webContents.getURL();
    const urlKind = classifyDesktopWindowStartupUrl(currentUrl);
    if (
      urlKind === "blank" &&
      isAppLoadAwaitingCommit(appLoadRequestedFrom.get(window.webContents))
    ) {
      // The app navigation replaced the boot page before it painted. Revealing
      // now would show an empty window; its commit, or watchAppLoadCommit,
      // reveals it instead.
      markDesktopStartupPhase("desktop.window.boot.reveal-deferred", "awaiting=app-commit");
      return;
    }
    if (
      urlKind === "blank" ||
      urlKind === "boot" ||
      (urlKind === "app" && isDesktopAppUrl(currentUrl))
    ) {
      markDesktopStartupPhase("desktop.window.boot.reveal-fallback", `urlKind=${urlKind}`);
      revealWindowAtStartup(window);
    }
  }, 250);
  timer.unref?.();
}

function classifyDesktopWindowStartupUrl(rawUrl: string): "app" | "blank" | "boot" | "other" {
  if (!rawUrl || rawUrl === "about:blank") {
    return "blank";
  }
  if (isDesktopBootUrl(rawUrl)) {
    return "boot";
  }
  if (isDesktopAppUrl(rawUrl)) {
    return "app";
  }
  if (backendHttpUrl.length > 0 && rawUrl.startsWith(backendHttpUrl)) {
    return "app";
  }
  if (isDevelopment) {
    try {
      if (rawUrl.startsWith(resolveDesktopDevServerUrl())) {
        return "app";
      }
    } catch {
      return "other";
    }
  }
  return "other";
}

type DesktopWindowStartupUrlKind = "app" | "blank" | "boot" | "other";

function markDesktopWindowStartupLoad(
  eventName: "did-finish-load" | "dom-ready",
  url: string,
): DesktopWindowStartupUrlKind {
  const urlKind = classifyDesktopWindowStartupUrl(url);
  markDesktopStartupPhase(`desktop.window.${urlKind}.${eventName}`);
  return urlKind;
}

function logDesktopRendererStartupPerformance(
  window: BrowserWindow,
  urlKind: string,
): Promise<void> | null {
  if (!STARTUP_TIMING_STDOUT || urlKind !== "app" || window.isDestroyed()) {
    return null;
  }

  return window.webContents
    .executeJavaScript(
      `(() => {
        const nav = performance.getEntriesByType("navigation")[0];
        const resources = performance
          .getEntriesByType("resource")
          .map((entry) => ({
            name: entry.name.replace(location.origin, ""),
            start: Math.round(entry.startTime),
            duration: Math.round(entry.duration),
            transferSize: entry.transferSize,
            encodedBodySize: entry.encodedBodySize,
          }))
          .sort((left, right) => right.duration - left.duration)
          .slice(0, 12);
        const startup = performance
          .getEntries()
          .filter((entry) => entry.name.startsWith("ryco:startup:"))
          .map((entry) => ({
            name: entry.name,
            entryType: entry.entryType,
            start: Math.round(entry.startTime),
            duration: Math.round(entry.duration),
          }));
        return {
          nav: nav
            ? {
                start: Math.round(nav.startTime),
                redirect: Math.round(nav.redirectEnd - nav.redirectStart),
                dns: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
                connect: Math.round(nav.connectEnd - nav.connectStart),
                requestStart: Math.round(nav.requestStart),
                responseStart: Math.round(nav.responseStart),
                responseEnd: Math.round(nav.responseEnd),
                domInteractive: Math.round(nav.domInteractive),
                domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
                load: Math.round(nav.loadEventEnd),
                transferSize: nav.transferSize,
              }
            : null,
          resources,
          startup,
        };
      })()`,
      true,
    )
    .then((performanceSummary: unknown) => {
      console.info(`[desktop-startup] renderer performance ${JSON.stringify(performanceSummary)}`);
    })
    .catch((error: unknown) => {
      writeDesktopLogHeader(
        `startup renderer performance failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    });
}

function emitUpdateState(): void {
  for (const window of appWindows.list()) {
    window.webContents.send(UPDATE_STATE_CHANNEL, updateState);
  }
  // Repeats are dropped per pipe, so re-emitting for a loaded window sends nothing.
  for (const pipe of backendUpdatePipes) pipe.sendAppUpdateState(updateState);
}

function setUpdateState(patch: Partial<DesktopUpdateState>): void {
  // The remote installer owns `remoteInstall`; resets of the updater state keep it.
  updateState = { ...updateState, ...patch, remoteInstall: remoteAppInstaller.current() };
  emitUpdateState();
}

function createBaseUpdateState(
  channel: DesktopUpdateChannel,
  enabled: boolean,
): DesktopUpdateState {
  return {
    ...createInitialDesktopUpdateState(app.getVersion(), channel),
    enabled,
    status: enabled ? "idle" : "disabled",
    updatedFromVersion,
  };
}

function applyAutoUpdaterChannel(channel: DesktopUpdateChannel): void {
  const autoUpdater = requireAutoUpdater();
  autoUpdater.channel = channel;
  autoUpdater.allowPrerelease = channel === "nightly";
  // Ryco and Ryco Nightly are separate apps: moving between them means opening the other
  // app, never installing an older build over a database a newer one already migrated.
  autoUpdater.allowDowngrade = false;
  console.info(
    `[desktop-updater] Using update channel '${channel}' (allowPrerelease=${channel === "nightly"}, allowDowngrade=false).`,
  );
}

/** Why this build cannot update itself, or `null` when it can. */
function resolveAutoUpdateDisabledReason(): string | null {
  const hasUpdateFeedConfig =
    readAppUpdateYml() !== null || Boolean(readEnv("RYCO_DESKTOP_MOCK_UPDATES"));
  return getAutoUpdateDisabledReason({
    isDevelopment,
    isPackaged: app.isPackaged,
    platform: process.platform,
    appImage: process.env.APPIMAGE,
    disabledByEnv: readEnv("RYCO_DISABLE_AUTO_UPDATE") === "1",
    hasUpdateFeedConfig,
  });
}

function shouldEnableAutoUpdates(): boolean {
  return resolveAutoUpdateDisabledReason() === null;
}

/** Ready the updater for a remote install; resolves with why it cannot run, or `null`. */
async function prepareUpdaterForRemoteInstall(): Promise<string | null> {
  if (isQuitting) return "Ryco is shutting down on this device.";
  const disabledReason = resolveAutoUpdateDisabledReason();
  if (disabledReason !== null) return disabledReason;
  await ensureAutoUpdaterConfigured();
  if (updaterConfigured) return null;
  return isQuitting
    ? "Ryco is shutting down on this device."
    : "The updater is not available right now.";
}

async function checkForUpdates(reason: string): Promise<boolean> {
  if (isQuitting || !updaterConfigured || updateCheckInFlight) return false;
  if (updateState.status === "downloading" || updateState.status === "downloaded") {
    console.info(
      `[desktop-updater] Skipping update check (${reason}) while status=${updateState.status}.`,
    );
    return false;
  }
  updateCheckInFlight = true;
  setUpdateState(reduceDesktopUpdateStateOnCheckStart(updateState, new Date().toISOString()));
  console.info(`[desktop-updater] Checking for updates (${reason})...`);
  const task = runUpdateCheck();
  updateCheckTask = task;
  return task;
}

/** Check now, or wait for the check already running; either way its outcome is in the state. */
async function checkForUpdatesOrJoin(reason: string): Promise<void> {
  if (updateCheckInFlight && updateCheckTask !== null) {
    await updateCheckTask;
    return;
  }
  await checkForUpdates(reason);
}

async function runUpdateCheck(): Promise<boolean> {
  try {
    await requireAutoUpdater().checkForUpdates();
    return true;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setUpdateState(
      reduceDesktopUpdateStateOnCheckFailure(updateState, message, new Date().toISOString()),
    );
    console.error(`[desktop-updater] Failed to check for updates: ${message}`);
    return true;
  } finally {
    updateCheckInFlight = false;
  }
}

async function downloadAvailableUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (
    isQuitting ||
    !updaterConfigured ||
    updateDownloadInFlight ||
    updateState.status !== "available"
  ) {
    return { accepted: false, completed: false };
  }
  downloadedUpdateFilePath = null;
  updateDownloadInFlight = true;
  const version = updateState.availableVersion;
  // Before the download: electron-updater adds its quit installer when it completes, if armed.
  automaticAppUpdates.downloadStarting(version);
  setUpdateState(reduceDesktopUpdateStateOnDownloadStart(updateState));
  const task = runUpdateDownload(version);
  updateDownloadTask = task;
  return task;
}

/** Download now, or wait for the download already running; its outcome is in the state. */
async function downloadAvailableUpdateOrJoin(): Promise<void> {
  if (updateDownloadInFlight && updateDownloadTask !== null) {
    await updateDownloadTask;
    return;
  }
  await downloadAvailableUpdate();
}

async function runUpdateDownload(
  version: string | null,
): Promise<{ accepted: boolean; completed: boolean }> {
  const autoUpdater = requireAutoUpdater();
  console.info("[desktop-updater] Downloading update...");
  const cancellation = new (loadElectronUpdater().CancellationToken)();
  const watch = watchUpdateDownload({
    download: autoUpdater.downloadUpdate(cancellation),
    cancel: () => {
      cancellation.cancel();
      // A differential download checks its token only when the next chunk
      // arrives, and electron-updater hands every later downloadUpdate() the
      // pending download. Failing the updater session's stalled requests lets
      // it settle, so a retry starts a fresh download.
      void autoUpdater.netSession.closeAllConnections().catch(() => undefined);
    },
  });
  updateDownloadWatch = watch;

  try {
    await watch.result;
    return { accepted: true, completed: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    downloadedUpdateFilePath = null;
    automaticAppUpdates.downloadFailed(version);
    setUpdateState(reduceDesktopUpdateStateOnDownloadFailure(updateState, message));
    console.error(`[desktop-updater] Failed to download update: ${message}`);
    return { accepted: true, completed: false };
  } finally {
    if (updateDownloadWatch === watch) updateDownloadWatch = null;
    updateDownloadInFlight = false;
  }
}

function resolveCurrentMacAppBundlePath(): string | null {
  if (process.platform !== "darwin") {
    return null;
  }
  return resolveMacAppBundlePath(process.execPath);
}

function resolveCurrentMacCodeSignatureKind(): MacCodeSignatureKind {
  if (macCodeSignatureKindCache !== null) {
    return macCodeSignatureKindCache;
  }

  const appBundlePath = resolveCurrentMacAppBundlePath();
  if (!appBundlePath) {
    macCodeSignatureKindCache = "unknown";
    return macCodeSignatureKindCache;
  }

  const result = ChildProcess.spawnSync(
    "/usr/bin/codesign",
    ["-dv", "--verbose=4", appBundlePath],
    {
      encoding: "utf8",
    },
  );
  macCodeSignatureKindCache = parseMacCodeSignatureKind({
    exitCode: result.status,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
  });
  console.info(
    `[desktop-updater] macOS code signature kind for ${appBundlePath}: ${macCodeSignatureKindCache}`,
  );
  return macCodeSignatureKindCache;
}

function shouldInstallUpdateWithUnsignedMacInstaller(): boolean {
  if (process.platform !== "darwin" || !app.isPackaged) {
    return false;
  }

  return shouldUseUnsignedMacUpdateInstaller({
    platform: process.platform,
    isPackaged: app.isPackaged,
    signatureKind: resolveCurrentMacCodeSignatureKind(),
    disabledByEnv: readEnv("RYCO_DISABLE_UNSIGNED_MAC_UPDATE_INSTALLER") === "1",
    forcedByEnv: readEnv("RYCO_FORCE_UNSIGNED_MAC_UPDATE_INSTALLER") === "1",
  });
}

function prepareUnsignedMacUpdateInstaller(): {
  readonly scriptPath: string;
  readonly targetAppPath: string;
} {
  if (!downloadedUpdateFilePath) {
    throw new Error("Downloaded update file path is not available.");
  }
  if (!FS.existsSync(downloadedUpdateFilePath)) {
    throw new Error(`Downloaded update file no longer exists: ${downloadedUpdateFilePath}`);
  }

  const currentAppBundlePath = resolveCurrentMacAppBundlePath();
  if (!currentAppBundlePath) {
    throw new Error("Could not resolve the current macOS app bundle path.");
  }

  const targetAppPath = resolveMacUpdateTargetAppPath(currentAppBundlePath);
  const targetParent = Path.dirname(targetAppPath);
  try {
    FS.accessSync(targetParent, FS.constants.W_OK);
  } catch {
    throw new Error(
      `Cannot install update to ${targetAppPath} because ${targetParent} is not writable. Install the update manually from the latest GitHub release.`,
    );
  }

  FS.mkdirSync(UNSIGNED_MAC_UPDATE_INSTALLER_DIR, { recursive: true });
  const scriptPath = Path.join(UNSIGNED_MAC_UPDATE_INSTALLER_DIR, `install-${APP_RUN_ID}.zsh`);
  FS.writeFileSync(
    scriptPath,
    createUnsignedMacUpdateInstallScript({
      appLabel: APP_DISPLAY_NAME,
      expectedBundleId: DESKTOP_FLAVOR_IDENTITY.appId,
      updateZipPath: downloadedUpdateFilePath,
      targetAppPath,
      waitPid: process.pid,
      logPath: UNSIGNED_MAC_UPDATE_INSTALLER_LOG_PATH,
    }),
    "utf8",
  );
  FS.chmodSync(scriptPath, 0o755);

  return { scriptPath, targetAppPath };
}

function launchUnsignedMacUpdateInstaller(input: {
  readonly scriptPath: string;
  readonly targetAppPath: string;
}): void {
  const child = ChildProcess.spawn("/bin/zsh", [input.scriptPath], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  console.info(
    `[desktop-updater] Launched unsigned macOS update installer pid=${child.pid ?? "unknown"} target=${input.targetAppPath}`,
  );
}

/** Records the install about to run, so the next launch can tell whether it took effect. */
function recordUpdateInstall(targetVersion: string | null): void {
  if (targetVersion === null) return;
  const fromVersion = app.getVersion();
  if (targetVersion === fromVersion) return;
  if (
    !writeDesktopUpdateInstallRecord(UPDATE_INSTALL_RECORD_PATH, { fromVersion, targetVersion })
  ) {
    console.warn(`[desktop-updater] Could not record the install of ${targetVersion}.`);
  }
}

/** An install did not start: no install at quit, and never in the background again. */
function noteUpdateInstallFailed(): void {
  removeDesktopUpdateInstallRecord(UPDATE_INSTALL_RECORD_PATH);
  automaticAppUpdates.installFailed(updateState.downloadedVersion);
}

/** How long the installer has to take over on Windows and Linux before the install counts as failed. */
const UPDATE_INSTALL_HANDOFF_TIMEOUT_MS = 10_000;
let updateInstallHandoffTimer: ReturnType<typeof setTimeout> | null = null;

function clearUpdateInstallHandoffTimer(): void {
  if (updateInstallHandoffTimer === null) return;
  clearTimeout(updateInstallHandoffTimer);
  updateInstallHandoffTimer = null;
}

/**
 * An install that did not hand over to the installer. By then the backend is stopped and every
 * window destroyed, and this process still holds the single-instance lock, so without this the
 * app would keep running unseen and a relaunch would do nothing. Bring both back and say why.
 */
function recoverFromUpdateInstallFailure(message: string): void {
  clearUpdateInstallHandoffTimer();
  updateInstallInFlight = false;
  isQuitting = false;
  noteUpdateInstallFailed();
  setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
  remoteAppInstaller.installFailed(message);
  console.error(`[desktop-updater] Failed to install update: ${message}`);
  try {
    startBackend();
    revealOrOpenMainWindow();
  } catch (error: unknown) {
    console.error(
      `[desktop-updater] Could not reopen the app after a failed install: ${formatErrorMessage(error)}`,
    );
  }
}

async function installDownloadedUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (isQuitting || !updaterConfigured || updateState.status !== "downloaded") {
    return { accepted: false, completed: false };
  }

  isQuitting = true;
  updateInstallInFlight = true;
  clearUpdatePollTimer();
  // Ends a remote install's countdown, whoever started this install.
  remoteAppInstaller.installStarting();
  try {
    const unsignedMacInstallPlan = shouldInstallUpdateWithUnsignedMacInstaller()
      ? prepareUnsignedMacUpdateInstaller()
      : null;

    await stopBackendAndWaitForExit();
    recordUpdateInstall(updateState.downloadedVersion);
    if (unsignedMacInstallPlan) {
      launchUnsignedMacUpdateInstaller(unsignedMacInstallPlan);
      for (const win of BrowserWindow.getAllWindows()) {
        win.destroy();
      }
      console.info(
        `[desktop-updater] Quitting to let unsigned macOS update installer replace ${unsignedMacInstallPlan.targetAppPath}.`,
      );
      app.quit();
      return { accepted: true, completed: false };
    }

    // Destroy all windows before launching the NSIS installer to avoid the installer finding live windows it needs to close.
    for (const win of BrowserWindow.getAllWindows()) {
      win.destroy();
    }
    // `quitAndInstall()` only starts the handoff to the updater. The actual
    // install may still fail asynchronously, so keep the action incomplete
    // until we either quit or receive an updater error.
    requireAutoUpdater().quitAndInstall(true, true);
    if (process.platform !== "darwin") {
      // There the updater quits on the next tick once its installer started, and does nothing
      // at all, without an error, when it could not start it. macOS may first finish staging
      // the update, which has no bound, and reports a failure as an updater error.
      clearUpdateInstallHandoffTimer();
      updateInstallHandoffTimer = setTimeout(() => {
        updateInstallHandoffTimer = null;
        // The quit cleanup clears the flag, so a set flag means no quit began.
        if (!updateInstallInFlight) return;
        recoverFromUpdateInstallFailure("The update installer did not start.");
      }, UPDATE_INSTALL_HANDOFF_TIMEOUT_MS);
    }
    return { accepted: true, completed: false };
  } catch (error: unknown) {
    recoverFromUpdateInstallFailure(formatErrorMessage(error));
    return { accepted: true, completed: false };
  }
}

/** A client's update request or the automatic update policy, from a backend over its pipe. */
function handleAppUpdateRequest(
  frame: DesktopAppUpdateRequestFrame,
  pipe: DesktopBackendPipe,
  child: object,
): void {
  if (frame.type === "app-update-policy") {
    // A hint from the backend this app launched; a replaced generation's report is dropped.
    automaticAppUpdates.report(child, frame.automatic);
    return;
  }
  if (frame.type === "app-update-install") {
    console.info(
      `[desktop-updater] Install of ${frame.targetVersion} requested from another device (request ${frame.requestId}).`,
    );
    void remoteAppInstaller.request(frame.requestId, frame.targetVersion);
    return;
  }
  void ensureAutoUpdaterConfigured()
    .catch(() => undefined)
    .then(() => checkForUpdatesOrJoin("remote"))
    .catch(() => undefined)
    .finally(() => {
      // Answer even when the check changed nothing (no feed, a download under way), so
      // the backend never waits for a report that would not come.
      pipe.sendAppUpdateState(updateState, { force: true });
    });
}

/** Nobody may see the window's countdown: say so natively. The countdown runs either way. */
function notifyRemoteInstallCountdown(remoteInstall: DesktopRemoteInstallState): void {
  const windowShown = appWindows
    .list()
    .some((window) => window.isVisible() && !window.isMinimized());
  if (windowShown || !Notification.isSupported()) return;
  closeRemoteInstallNotification();
  const native = new Notification({
    title: "Ryco is about to update",
    body: `Ryco will restart in ${Math.round(REMOTE_INSTALL_COUNTDOWN_MS / 1000)} s to install ${remoteInstall.targetVersion}, requested from another device.`,
  });
  remoteInstallNotification = native;
  native.on("click", () => {
    if (remoteInstallNotification === native) remoteInstallNotification = null;
    revealOrOpenMainWindow();
  });
  native.on("close", () => {
    if (remoteInstallNotification === native) remoteInstallNotification = null;
  });
  native.show();
}

function closeRemoteInstallNotification(): void {
  const native = remoteInstallNotification;
  if (native === null) return;
  remoteInstallNotification = null;
  native.close();
}

/**
 * Settles the install record the last run left: "Updated to X" when its update took effect; when
 * it did not, that version is never installed again in the background.
 */
function settleLastUpdateInstall(): void {
  const outcome = settleDesktopUpdateInstallRecord(UPDATE_INSTALL_RECORD_PATH, app.getVersion());
  if (outcome.kind === "updated") {
    updatedFromVersion = outcome.fromVersion;
    console.info(`[desktop-updater] Updated from ${outcome.fromVersion} to ${outcome.version}.`);
  } else if (outcome.kind === "not-applied") {
    automaticAppUpdates.installFailed(outcome.version);
    console.warn(
      `[desktop-updater] The install of ${outcome.version} did not apply; it waits for Restart.`,
    );
  }
}

/**
 * Load and configure electron-updater. Deferred until after startup (the first
 * check runs 15 s later anyway); anything that needs it earlier awaits
 * {@link ensureAutoUpdaterConfigured}.
 */
async function configureAutoUpdater(): Promise<void> {
  const enabled = shouldEnableAutoUpdates();
  if (enabled) settleLastUpdateInstall();
  setUpdateState(createBaseUpdateState(DESKTOP_UPDATE_CHANNEL, enabled));
  if (!enabled || isQuitting) {
    return;
  }
  const autoUpdater = loadElectronUpdater().autoUpdater;
  loadedAutoUpdater = autoUpdater;

  const githubToken =
    readEnv("RYCO_DESKTOP_UPDATE_GITHUB_TOKEN")?.trim() || process.env.GH_TOKEN?.trim() || "";
  if (githubToken) {
    // When a token is provided, re-configure the feed with `private: true` so
    // electron-updater uses the GitHub API (api.github.com) instead of the
    // public Atom feed (github.com/…/releases.atom) which rejects Bearer auth.
    const appUpdateYml = readAppUpdateYml();
    if (appUpdateYml?.provider === "github") {
      autoUpdater.setFeedURL({
        ...appUpdateYml,
        provider: "github" as const,
        private: true,
        token: githubToken,
      });
    }
  }

  if (readEnv("RYCO_DESKTOP_MOCK_UPDATES")) {
    autoUpdater.setFeedURL({
      provider: "generic",
      url: `http://localhost:${readEnv("RYCO_DESKTOP_MOCK_UPDATE_SERVER_PORT") ?? 3000}`,
    });
  }

  updaterConfigured = true;

  autoUpdater.autoDownload = false;
  // Armed only while the node's owner has automatic updates on (automaticAppUpdates).
  autoUpdater.autoInstallOnAppQuit = false;
  // Added before any download, so it runs before the quit installer electron-updater adds once
  // a download completes armed. A relaunch or a failed exit installs nothing, and neither does a
  // quit during a system shutdown or logout (it disarms here): the update waits for a later quit.
  app.once("quit", (_event, exitCode) => {
    if (updateInstallInFlight) return;
    recordUpdateInstall(
      automaticAppUpdates.quitting({
        exitCode,
        sessionEnding: terminatedBySignal || systemShutdownNotice.active(),
      }),
    );
  });
  applyAutoUpdaterChannel(DESKTOP_UPDATE_CHANNEL);
  let lastLoggedDownloadMilestone = -1;

  autoUpdater.on("checking-for-update", () => {
    console.info("[desktop-updater] Looking for updates...");
  });
  autoUpdater.on("update-available", (info) => {
    downloadedUpdateFilePath = null;
    if (!updateFilesBelongToFlavor(info.files, DESKTOP_FLAVOR)) {
      console.info(
        `[desktop-updater] Ignoring ${info.version}: its files belong to the other app (${info.files.map((file) => file.url).join(", ")}).`,
      );
      setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
      lastLoggedDownloadMilestone = -1;
      return;
    }
    if (!doesVersionMatchDesktopUpdateChannel(info.version, updateState.channel)) {
      console.info(
        `[desktop-updater] Ignoring ${info.version} because it does not match the selected '${updateState.channel}' channel.`,
      );
      setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
      lastLoggedDownloadMilestone = -1;
      return;
    }

    setUpdateState(
      reduceDesktopUpdateStateOnUpdateAvailable(
        updateState,
        info.version,
        new Date().toISOString(),
      ),
    );
    lastLoggedDownloadMilestone = -1;
    console.info(`[desktop-updater] Update available: ${info.version}`);
  });
  autoUpdater.on("update-not-available", () => {
    downloadedUpdateFilePath = null;
    setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
    lastLoggedDownloadMilestone = -1;
    console.info("[desktop-updater] No updates available.");
  });
  autoUpdater.on("error", (error) => {
    const message = formatErrorMessage(error);
    if (updateInstallInFlight) {
      recoverFromUpdateInstallFailure(message);
      return;
    }
    if (!updateCheckInFlight && !updateDownloadInFlight) {
      setUpdateState({
        status: "error",
        message,
        checkedAt: new Date().toISOString(),
        downloadPercent: null,
        errorContext: resolveUpdaterErrorContext(),
        canRetry: updateState.availableVersion !== null || updateState.downloadedVersion !== null,
      });
    }
    console.error(`[desktop-updater] Updater error: ${message}`);
  });
  autoUpdater.on("download-progress", (progress) => {
    updateDownloadWatch?.noteProgress();
    const percent = Math.floor(progress.percent);
    if (
      shouldBroadcastDownloadProgress(updateState, progress.percent) ||
      updateState.message !== null
    ) {
      setUpdateState(reduceDesktopUpdateStateOnDownloadProgress(updateState, progress.percent));
    }
    const milestone = percent - (percent % 10);
    if (milestone > lastLoggedDownloadMilestone) {
      lastLoggedDownloadMilestone = milestone;
      console.info(`[desktop-updater] Download progress: ${percent}%`);
    }
  });
  autoUpdater.on("update-downloaded", (info: UpdateDownloadedEvent) => {
    downloadedUpdateFilePath = info.downloadedFile;
    // Read before electron-updater adds its quit installer, which it does only if armed now.
    automaticAppUpdates.downloaded(info.version, autoUpdater.autoInstallOnAppQuit);
    setUpdateState(reduceDesktopUpdateStateOnDownloadComplete(updateState, info.version));
    console.info(
      `[desktop-updater] Update downloaded: ${info.version} file=${info.downloadedFile}`,
    );
  });

  clearUpdatePollTimer();

  // With automatic updates on, these checks also download what they find.
  updateStartupTimer = setTimeout(() => {
    updateStartupTimer = null;
    void automaticAppUpdates.runScheduledCheck("startup");
  }, AUTO_UPDATE_STARTUP_DELAY_MS);
  updateStartupTimer.unref();

  updatePollTimer = setInterval(() => {
    void automaticAppUpdates.runScheduledCheck("poll");
  }, AUTO_UPDATE_POLL_INTERVAL_MS);
  updatePollTimer.unref();
}
function scheduleBackendRestart(reason: string): void {
  if (isQuitting || restartTimer || backendStartupHalted) return;

  const delayMs = backendRestartBackoff.nextDelayMs();
  console.error(`[desktop] backend exited unexpectedly (${reason}); restarting in ${delayMs}ms`);

  restartTimer = setTimeout(() => {
    restartTimer = null;
    startBackend();
  }, delayMs);
}

function resolveDevelopmentBunExecutable(): string {
  const lifecycleExecutable = readEnv("npm_execpath")?.trim();
  if (lifecycleExecutable && /^bun(?:\.exe)?$/iu.test(Path.basename(lifecycleExecutable))) {
    return lifecycleExecutable;
  }
  return process.platform === "win32" ? "bun.exe" : "bun";
}

function sanitizeStartupPhaseName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "unnamed";
}

/** Lifecycle frames from one backend child, on the telemetry pipe. */
function handleBackendFrame(
  readiness: BackendReadinessTracker,
  frame: DesktopBackendLifecycleFrame,
): void {
  switch (frame.type) {
    case "startup-phase":
      markDesktopStartupPhase(
        `backend.${sanitizeStartupPhaseName(frame.name)}`,
        frame.durationMs === undefined
          ? `serverMs=${Math.round(frame.ms)}`
          : `serverMs=${Math.round(frame.ms)} durationMs=${Math.round(frame.durationMs)}`,
      );
      return;
    case "http-bound":
      markDesktopStartupPhase("desktop.backend.http-bound", `port=${frame.port}`);
      if (backendReadiness === readiness && frame.port === backendPort) {
        loadPackagedBackendAppWindowOnBind();
      }
      return;
    case "startup-ready":
      markDesktopStartupPhase("desktop.backend.startup-ready");
      return;
    case "http-serving":
      markDesktopStartupPhase("desktop.backend.http-serving", `port=${frame.port}`);
      readiness.handleFrame(frame);
      return;
    case "fatal":
      writeDesktopLogHeader(
        `backend fatal startup error code=${sanitizeLogValue(frame.code)} message=${sanitizeLogValue(frame.message)}`,
      );
      readiness.handleFrame(frame);
      return;
  }
}

/**
 * A deterministic start failure: stop restarting and say so in the boot
 * window instead of spinning the splash screen forever.
 */
function haltBackendStartup(
  child: ChildProcess.ChildProcess | null,
  describe: () => string,
  fatalCode: string | null = null,
): void {
  if (isQuitting || backendStartupHalted) return;
  backendStartupHalted = true;
  cancelBackendReadinessWait();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  // Describe the failure once the child's last output (usually the error
  // itself) has been read.
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    void showBackendStartupFailure(describe(), fatalCode);
  };
  if (child === null) {
    show();
    return;
  }
  child.once("close", show);
  setTimeout(show, 500).unref();
}

/**
 * A backend that could not even be started (no server entry, no bootstrap
 * pipe) counts toward the start-failure limit like one that exited before it
 * was ready, so a damaged installation halts instead of retrying forever.
 */
function handleBackendStartFailure(
  details: string,
  stopped: ChildProcess.ChildProcess | null,
): void {
  if (isQuitting) return;
  const decision = backendFailurePolicy.recordStartFailure();
  if (decision.action === "restart") {
    scheduleBackendRestart(details);
    ensurePackagedBootstrapWindowOpen("backend-bootstrap");
    return;
  }
  writeDesktopLogHeader(
    `backend start halted reason=${decision.reason} consecutiveFailures=${decision.consecutiveFailures} ${details}`,
  );
  haltBackendStartup(stopped, () =>
    describeBackendStartupFailure({
      reason: decision.reason,
      consecutiveFailures: decision.consecutiveFailures,
      fatal: null,
      exitDetails: details,
      outputLines: [],
    }),
  );
}

async function showBackendStartupFailure(
  detail: string,
  fatalCode: string | null = null,
): Promise<void> {
  const window = appWindows.pick(mainWindow);
  if (window) revealWindow(window);
  // A newer Ryco upgraded the database: offer its newest backup this build opens, where an
  // in-place restore can work at all (it needs lsof or /proc to see other processes).
  const backup =
    fatalCode === "database-schema-newer" && canReplaceDatabaseInPlace(process.platform)
      ? await findRestorableBackup()
      : null;
  const options = {
    type: "error" as const,
    title: `${APP_DISPLAY_NAME} could not start`,
    message: `${APP_DISPLAY_NAME} could not start its local server.`,
    detail,
    buttons: backup
      ? ["Retry", "Open Logs", "Restore Backup…", "Quit"]
      : ["Retry", "Open Logs", "Quit"],
    defaultId: 0,
    cancelId: backup ? 3 : 2,
    noLink: true,
  };
  const retry = () => {
    backendStartupHalted = false;
    backendFailurePolicy.reset();
    backendRestartBackoff.reset();
    startBackend();
  };
  await runRecoveryDialogLoop({
    show: () => showMessageBoxForWindow(window, options),
    isCancelled: () => isQuitting,
    openLogs: () => shell.openPath(LOG_DIR),
    primary: () => {
      writeDesktopLogHeader("backend start retry requested");
      retry();
    },
    extra: backup ? () => restoreDatabaseBackup(window, retry) : undefined,
    quit: () => app.quit(),
  });
}

/** How the desktop runs its own server CLI: like the backend child, with CLI arguments. */
function serverCliLaunch(): ServerCliLaunch {
  return {
    executable: isDevelopment ? resolveDevelopmentBunExecutable() : process.execPath,
    backendEntry: resolveBackendEntry(),
    nodeRuntime: !isDevelopment,
    compileCacheHook: desktopLaunchRecord?.compileCacheDir == null ? null : COMPILE_CACHE_HOOK_PATH,
    cwd: resolveBackendCwd(),
    env: backendChildEnv(),
    baseDir: BACKEND_BASE_DIR,
    devUrl: isDevelopment ? resolveDesktopDevServerUrl() : null,
  };
}

/** Runs the server CLI; quitting the app stops it (SIGTERM, so a restore's swap finishes). */
async function runDatabaseCli(command: ReadonlyArray<string>, timeoutMs: number) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  app.once("before-quit", stop);
  try {
    return await runServerCli(serverCliLaunch(), command, timeoutMs, { signal: abort.signal });
  } finally {
    app.removeListener("before-quit", stop);
  }
}

/** The newest backup this build can restore, or null (none, or `db list` failed). Never rejects. */
async function findRestorableBackup(): Promise<RestorableBackup | null> {
  try {
    const result = await runDatabaseCli(["db", "list"], DATABASE_LIST_TIMEOUT_MS);
    const backup = result.exitCode === 0 ? pickRestorableBackup(result.stdout) : null;
    writeDesktopLogHeader(
      `database backups listed exitCode=${result.exitCode ?? "null"} timedOut=${result.timedOut} restorable=${backup === null ? "none" : sanitizeLogValue(backup.path)}`,
    );
    return backup;
  } catch (error) {
    writeDesktopLogHeader(`database backups not listed message=${sanitizeLogValue(String(error))}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// One-click database compaction (databaseCompaction.ts)
// ---------------------------------------------------------------------------

let databaseCompactionState: DesktopDatabaseCompactionState = { phase: "idle" };
let databaseCompactionAbort: AbortController | null = null;

function publishDatabaseCompactionState(state: DesktopDatabaseCompactionState): void {
  databaseCompactionState = state;
  for (const window of appWindows.list()) {
    window.webContents.send(DATABASE_COMPACTION_STATE_CHANNEL, state);
    window.setProgressBar(state.phase === "running" ? (state.fraction ?? 2) : -1);
  }
}

/** The backend's state directory, where the database and the run's record live. */
function backendStateDir(): string {
  return Path.join(BACKEND_BASE_DIR, isDevelopment ? "dev" : "userdata");
}

/**
 * Stops the server, runs the doctor's copy-and-swap and starts the server again (the window
 * reconnects as after any restart). A run in progress is returned as it is.
 */
async function startDatabaseCompaction(): Promise<DesktopDatabaseCompactionState> {
  if (databaseCompactionState.phase === "running" || isQuitting) return databaseCompactionState;
  const startedAt = new Date();
  const abort = new AbortController();
  databaseCompactionAbort = abort;
  let state = startingState(startedAt);
  publishDatabaseCompactionState(state);
  writeDesktopLogHeader("database compaction started; stopping the backend");
  const stoppedAtMs = Date.now();
  const stopQuit = () => abort.abort();
  app.once("before-quit", stopQuit);
  let finished: Extract<DesktopDatabaseCompactionState, { phase: "finished" }>;
  try {
    await stopBackendAndWaitForExit();
    const result = abort.signal.aborted
      ? { exitCode: null, stdout: "", stderr: "", timedOut: false }
      : await runServerCli(
          serverCliLaunch(),
          DATABASE_COMPACTION_COMMAND,
          DATABASE_COMPACTION_TIMEOUT_MS,
          {
            signal: abort.signal,
            onStderrLine: (line) => {
              const event = parseDoctorProgressLine(line);
              if (event === null || state.phase !== "running") return;
              state = applyDoctorProgress(state, event);
              publishDatabaseCompactionState(state);
            },
          },
        );
    const outcome = readCompactionOutcome(result, abort.signal.aborted);
    writeDesktopLogHeader(
      `database compaction doctor exited exitCode=${result.exitCode ?? "null"} status=${outcome.status} message=${sanitizeLogValue(outcome.message)}`,
    );
    publishDatabaseCompactionState({
      ...state,
      text: "Starting Ryco's server",
      detail: null,
      fraction: null,
      cancellable: false,
    });
    let downtimeMs: number | null = null;
    if (!isQuitting) {
      startBackend();
      try {
        // The startup wait's readiness path: `/` is the app shell, absent in development.
        await waitForHttpReady(backendHttpUrl, {
          timeoutMs: 120_000,
          path: "/.well-known/ryco/environment",
        });
        downtimeMs = Date.now() - stoppedAtMs;
      } catch (error) {
        writeDesktopLogHeader(
          `database compaction: backend not ready message=${sanitizeLogValue(String(error))}`,
        );
      }
    }
    finished = {
      phase: "finished",
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      ...outcome,
      downtimeMs,
    };
  } catch (error) {
    finished = {
      phase: "finished",
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: "failed",
      message: `The compaction could not run: ${String(error)}. The database file was not replaced.`,
      beforeBytes: null,
      afterBytes: null,
      downtimeMs: null,
    };
    if (!isQuitting && !backendProcess) startBackend();
  } finally {
    app.removeListener("before-quit", stopQuit);
    databaseCompactionAbort = null;
  }
  await FS.promises
    .writeFile(
      Path.join(backendStateDir(), DATABASE_COMPACTION_RECORD_FILE),
      `${JSON.stringify(compactionRecord(finished))}\n`,
    )
    .catch(() => undefined);
  writeDesktopLogHeader(
    `database compaction finished status=${finished.status} beforeBytes=${finished.beforeBytes ?? "null"} afterBytes=${finished.afterBytes ?? "null"} downtimeMs=${finished.downtimeMs ?? "null"}`,
  );
  publishDatabaseCompactionState(finished);
  notifyRenderersToReconnect();
  return finished;
}

/** Stops a run while the doctor has not started its swap; later, the swap finishes. */
function cancelDatabaseCompaction(): void {
  if (databaseCompactionState.phase !== "running" || !databaseCompactionState.cancellable) return;
  writeDesktopLogHeader("database compaction cancelled");
  databaseCompactionAbort?.abort();
}

/** The journal an interrupted in-place restore leaves next to the backend's database. */
function databaseRestoreJournalExists(): boolean {
  const stateDir = Path.join(BACKEND_BASE_DIR, isDevelopment ? "dev" : "userdata");
  return FS.existsSync(Path.join(stateDir, "state.sqlite.restore.json"));
}

/**
 * Asks before restoring `backup` in place of the database (`ryco db restore --replace`), runs it,
 * and starts the backend again once it worked. True when it took over; false to show the failure
 * dialog again (cancelled, or the restore failed).
 */
async function restoreDatabaseBackup(
  window: BrowserWindow | null,
  retry: () => void,
): Promise<boolean> {
  // Listed again: a backup refused before, or a restore that went through, must not be offered.
  const backup = await findRestorableBackup();
  if (backup === null) {
    await showMessageBoxForWindow(window, {
      type: "info",
      title: "No backup to restore",
      message: "There is no backup this version of Ryco can restore.",
      buttons: ["OK"],
      noLink: true,
    });
    return false;
  }
  const takenAt = new Date(backup.createdAt).toLocaleString();
  const confirm = await showMessageBoxForWindow(window, {
    type: "warning",
    title: "Restore the database from a backup?",
    message: `Restore the database from the backup taken ${takenAt}?`,
    detail:
      `This version of ${APP_DISPLAY_NAME} can't open its database because a newer version updated it. ` +
      `Installing that newer version again keeps everything.\n\n` +
      `Restoring goes back to the backup from ${takenAt}: everything since then is moved aside (kept, not deleted), ` +
      `and every paired device and integration signs out and pairs again.`,
    buttons: ["Restore Backup", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (confirm.response !== 0 || isQuitting) return false;
  writeDesktopLogHeader(`database restore started backup=${sanitizeLogValue(backup.path)}`);
  if (window && !window.isDestroyed()) window.setProgressBar(2);
  const result = await runDatabaseCli(
    ["db", "restore", backup.path, "--replace"],
    DATABASE_RESTORE_TIMEOUT_MS,
  );
  if (window && !window.isDestroyed()) window.setProgressBar(-1);
  const outcome = readRestoreOutcome(result);
  writeDesktopLogHeader(
    outcome.ok
      ? `database restore finished replacedDir=${sanitizeLogValue(outcome.replacedDir)}`
      : `database restore failed exitCode=${result.exitCode ?? "null"} timedOut=${result.timedOut} message=${sanitizeLogValue(outcome.message)}`,
  );
  if (isQuitting) return true;
  if (!outcome.ok) {
    // A restore stopped after its journal finishes on the next start: say so, and start.
    if (databaseRestoreJournalExists()) {
      await showMessageBoxForWindow(window, {
        type: "warning",
        title: "The restore will finish when Ryco starts",
        message: "The restore stopped part-way. It finishes when the local server starts.",
        detail: `${outcome.message}\n\nNothing was deleted. Paired devices and integrations sign out and pair again.`,
        buttons: ["Start"],
        noLink: true,
      });
      if (!isQuitting) retry();
      return true;
    }
    await showMessageBoxForWindow(window, {
      type: "error",
      title: "The backup was not restored",
      message: "The backup was not restored.",
      detail: outcome.message,
      buttons: ["OK"],
      noLink: true,
    });
    return false;
  }
  await showMessageBoxForWindow(window, {
    type: "info",
    title: "Database restored",
    message: `The database was restored from the backup taken ${takenAt}.`,
    detail:
      `The database it replaced is kept in:\n${outcome.replacedDir}` +
      (outcome.signedOut ? "\n\nPaired devices were signed out: pair them again." : "") +
      (outcome.revoked.integrations > 0
        ? `\n\nIntegrations were signed out too (${outcome.revoked.integrations}): pair them again.`
        : "") +
      (outcome.warnings.length > 0 ? `\n\n${outcome.warnings.join("\n")}` : ""),
    buttons: ["OK"],
    noLink: true,
  });
  if (isQuitting) return true;
  writeDesktopLogHeader("backend start after database restore");
  retry();
  return true;
}

/** A message box as a sheet on `window` while it is open, app-modal otherwise. */
function showMessageBoxForWindow(
  window: BrowserWindow | null,
  options: Electron.MessageBoxOptions,
): Promise<Electron.MessageBoxReturnValue> {
  return window && !window.isDestroyed()
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options);
}

function describeBackendStartupFailure(input: {
  readonly reason: "fatal" | "crash-loop";
  readonly consecutiveFailures: number;
  readonly fatal: { readonly code: string; readonly message: string } | null;
  readonly exitDetails: string;
  readonly outputLines: ReadonlyArray<string>;
}): string {
  const summary =
    input.fatal !== null
      ? `${input.fatal.message} (${input.fatal.code})`
      : input.reason === "fatal"
        ? `The server stopped with a configuration error (${input.exitDetails}).`
        : `The server stopped ${input.consecutiveFailures} times in a row before it was ready (${input.exitDetails}).`;
  const output =
    input.outputLines.length > 0 ? `\n\nLast output:\n${input.outputLines.join("\n")}` : "";
  return `${summary}${output}`;
}

function writeBackendBootstrapEnvelope(
  child: ChildProcess.ChildProcess,
  input: {
    readonly controlToken: string;
    readonly hubLaunch: DesktopHubConnectorLaunch;
    readonly tailscaleServe: DesktopTailscaleServeLaunch;
  },
): boolean {
  const bootstrapStream = child.stdio[DESKTOP_BACKEND_BOOTSTRAP_FD];
  if (
    !bootstrapStream ||
    !("write" in bootstrapStream) ||
    bootstrapStream.destroyed ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    return false;
  }
  const { hubLaunch, tailscaleServe } = input;
  bootstrapStream.write(
    `${JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      port: backendPort,
      rycoHome: BACKEND_BASE_DIR,
      host: backendBindHost,
      ...(isDevelopment ? { devUrl: resolveDesktopDevServerUrl() } : {}),
      desktopBootstrapToken: backendBootstrapToken,
      desktopTelemetryFd: DESKTOP_BACKEND_TELEMETRY_FD,
      desktopControlToken: input.controlToken,
      ...(desktopShellEnvironment === null ? {} : { shellEnvironment: desktopShellEnvironment }),
      ...(computerUseRuntime ? { computerUseBridge: computerUseRuntime.backendBinding() } : {}),
      ...(FLAVOR_IMPORT_SOURCE_HOME === null || FLAVOR_IMPORT_TOKEN === null
        ? {}
        : {
            flavorImport: {
              allowedSourceHome: FLAVOR_IMPORT_SOURCE_HOME,
              requestToken: FLAVOR_IMPORT_TOKEN,
            },
          }),
      tailscaleServeEnabled: tailscaleServe.enabled,
      tailscaleServePort: tailscaleServe.port,
      hubConnectorEnabled: hubLaunch.enabled,
      ...(hubLaunch.standby ? { hubConnectorStandby: true } : {}),
      ...(hubLaunch.origin === null ? {} : { hubOrigin: hubLaunch.origin }),
      ...(hubLaunch.nodeName === null ? {} : { hubNodeName: hubLaunch.nodeName }),
      hubAllowFileSecretStore: hubLaunch.allowFileSecretStore,
      ...(backendObservabilitySettings.otlpTracesUrl
        ? { otlpTracesUrl: backendObservabilitySettings.otlpTracesUrl }
        : {}),
      ...(backendObservabilitySettings.otlpMetricsUrl
        ? { otlpMetricsUrl: backendObservabilitySettings.otlpMetricsUrl }
        : {}),
    })}\n`,
  );
  bootstrapStream.end();
  return true;
}

function launchBackendChild(backendEntry: string): DesktopBackendChild {
  const nodeRuntime = !isDevelopment;
  return spawnDesktopBackend({
    executable: isDevelopment ? resolveDevelopmentBunExecutable() : process.execPath,
    args: desktopBackendSpawnArgs({
      backendEntry,
      nodeRuntime,
      compileCacheHook:
        desktopLaunchRecord?.compileCacheDir == null ? null : COMPILE_CACHE_HOOK_PATH,
    }),
    // Development intentionally uses the pinned Bun runtime. Besides matching
    // the repository toolchain, this keeps Bun.secrets keychain custody stable
    // instead of switching the same dev identity to Electron/keytar at startup.
    cwd: resolveBackendCwd(),
    env: backendChildEnv(),
  });
}

function startBackend(): void {
  if (isQuitting || backendProcess || backendStartupHalted) return;

  backendObservabilitySettings = readPersistedBackendObservabilitySettings();
  // The first backend of a packaged launch is usually already running: the
  // launch entry started it before this bundle loaded.
  let early = takeEarlyDesktopBackend();
  if (early !== null && isEarlyDesktopBackendStale(early, performance.now())) {
    // It would stop waiting for the envelope before it arrives and boot on
    // defaults; start a fresh child instead.
    writeDesktopLogHeader(
      `early backend replaced; its envelope would arrive too late ageMs=${Math.round(performance.now() - early.spawnedAtMs)}`,
    );
    stopDesktopBackendChild(early);
    early = null;
  }
  const backendEntry = resolveBackendEntry();
  if (early === null && !FS.existsSync(backendEntry)) {
    handleBackendStartFailure(`missing server entry at ${backendEntry}`, null);
    return;
  }

  let launched: DesktopBackendChild;
  if (early !== null) {
    writeDesktopStartupTimingEntry(
      desktopStartupTiming.markAt(
        "desktop.backend.spawn",
        early.spawnedAtMs,
        `port=${backendPort} early=1`,
      ),
    );
    launched = early;
  } else {
    markDesktopStartupPhase("desktop.backend.spawn", `port=${backendPort}`);
    launched = launchBackendChild(backendEntry);
  }
  const child = launched.child;
  const childControlToken = Crypto.randomBytes(32).toString("base64url");
  backendControlToken = childControlToken;
  const hubLaunch = resolveDesktopHubConnectorLaunch(desktopSettings, desktopDefaultHubNodeName());
  backendHubLaunch = hubLaunch;
  backendHubConnectorEnabled = null;
  const tailscaleServe = resolveDesktopTailscaleServeLaunch(desktopSettings);
  backendTailscaleServe = tailscaleServe;

  const readiness = new BackendReadinessTracker(backendPort);
  const outputTail = new BackendOutputTail();
  const telemetryPipe = child.stdio[DESKTOP_BACKEND_TELEMETRY_FD];
  if (telemetryPipe instanceof Duplex) {
    const backendPipe = attachDesktopResourceTelemetry(telemetryPipe, {
      onLifecycleFrame: (frame) => handleBackendFrame(readiness, frame),
      onAppUpdateRequest: (frame) => handleAppUpdateRequest(frame, backendPipe, child),
      appUpdateState: () => updateState,
      onAgentWork: (frame) => backendAgentWork.report(child, frame.keepAwake),
    });
    backendUpdatePipes.add(backendPipe);
    child.once("exit", () => {
      backendUpdatePipes.delete(backendPipe);
      backendPipe.close();
    });
  }
  // An early child can have failed before this bundle adopted it; that exit is
  // handled (and counted) below like any other, not as a missing pipe.
  const goneBeforeAdoption =
    launched.spawnError() !== null || child.exitCode !== null || child.signalCode !== null;
  if (
    !goneBeforeAdoption &&
    !writeBackendBootstrapEnvelope(child, {
      controlToken: childControlToken,
      hubLaunch,
      tailscaleServe,
    })
  ) {
    if (backendControlToken === childControlToken) backendControlToken = "";
    expectedBackendExitChildren.add(child);
    child.kill("SIGTERM");
    handleBackendStartFailure("missing desktop bootstrap pipe", child);
    return;
  }
  backendReadiness = readiness;
  backendProcess = child;
  backendAgentWork.begin(child);
  automaticAppUpdates.begin(child);
  let backendSessionClosed = false;
  const closeBackendSession = (details: string) => {
    if (backendSessionClosed) return;
    backendSessionClosed = true;
    writeBackendSessionBoundary("END", details);
  };
  writeBackendSessionBoundary(
    "START",
    `pid=${child.pid ?? "unknown"} port=${backendPort} cwd=${resolveBackendCwd()}`,
  );
  const outputCapture = captureBackendOutput(child, readiness, outputTail);

  if (early !== null) {
    markDesktopStartupPhase("desktop.backend.spawned", `pid=${child.pid ?? "unknown"} early=1`);
  } else {
    child.once("spawn", () => {
      markDesktopStartupPhase("desktop.backend.spawned", `pid=${child.pid ?? "unknown"}`);
    });
  }

  let childGone = false;
  const handleChildGone = (exitCode: number | null, details: string) => {
    if (childGone) return;
    childGone = true;
    readiness.fail(new Error(`backend exited before logging readiness (${details})`));
    if (backendReadiness === readiness) backendReadiness = null;
    const wasExpected = expectedBackendExitChildren.has(child);
    if (backendProcess === child) {
      backendProcess = null;
    }
    // Work it reported keeps the machine awake while its successor starts, unless Ryco quits.
    backendAgentWork.end(child, { holdIfWorking: !isQuitting });
    // Its policy ends with it (until the next backend reports), unless the quit stopped it.
    automaticAppUpdates.end(child, { quitting: isQuitting });
    if (backendControlToken === childControlToken) backendControlToken = "";
    if (!isQuitting && !wasExpected) outputCapture.recordUnexpectedExit(details);
    closeBackendSession(`pid=${child.pid ?? "unknown"} ${details}`);
    if (isQuitting || wasExpected) return;
    const reachedReady = backendReadyChild === child;
    if (!reachedReady) returnEarlyLoadedWindowsToBootPage(child);
    const decision = backendFailurePolicy.recordExit({
      reachedReady,
      exitCode,
      fatal: readiness.fatal !== null,
    });
    if (decision.action === "restart") {
      scheduleBackendRestart(details);
      return;
    }
    writeDesktopLogHeader(
      `backend start halted reason=${decision.reason} consecutiveFailures=${decision.consecutiveFailures} ${details}`,
    );
    haltBackendStartup(
      child,
      () =>
        describeBackendStartupFailure({
          reason: decision.reason,
          consecutiveFailures: decision.consecutiveFailures,
          fatal: readiness.fatal,
          exitDetails: details,
          outputLines: outputTail.lines(),
        }),
      readiness.fatal?.code ?? null,
    );
  };

  // A backend serving another port is unreachable for the renderer; replace it.
  readiness.promise.catch((error: unknown) => {
    if (error instanceof BackendPortMismatchError && !childGone) {
      writeDesktopLogHeader(`backend port mismatch; restarting it message=${error.message}`);
      child.kill("SIGTERM");
    }
  });
  child.on("error", (error) => {
    handleChildGone(null, `error=${error.message}`);
  });
  child.on("exit", (code, signal) => {
    handleChildGone(code, `code=${code ?? "null"} signal=${signal ?? "null"}`);
  });
  // An early child can have failed before this bundle was ready to listen.
  const earlyError = launched.spawnError();
  if (earlyError !== null) {
    handleChildGone(null, `error=${earlyError.message}`);
  } else if (child.exitCode !== null || child.signalCode !== null) {
    handleChildGone(
      child.exitCode,
      `code=${child.exitCode ?? "null"} signal=${child.signalCode ?? "null"}`,
    );
  }
  if (childGone) {
    // Nothing to wait for: the restart (or the halt dialog) takes over. Keep
    // the boot window up meanwhile instead of probing HTTP for a dead child.
    ensurePackagedBootstrapWindowOpen("backend-bootstrap");
    return;
  }

  ensureInitialBackendWindowOpen();
}

async function stopBackendAndWaitForExit(): Promise<void> {
  cancelBackendReadinessWait();
  backendReadiness = null;
  discardEarlyDesktopBackend();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  const child = backendProcess;
  backendProcess = null;
  backendControlToken = "";
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  expectedBackendExitChildren.add(child);
  await terminateDesktopBackendChild(child);
}

/**
 * Tell every window the machine woke or was unlocked. Sockets that were open
 * across a sleep look alive but are usually dead, and a window that stayed
 * visible the whole time gets no browser visibility event to react to.
 */
let systemResumeForwardingRegistered = false;
function forwardSystemResumeToRenderers(): void {
  if (systemResumeForwardingRegistered) return;
  systemResumeForwardingRegistered = true;
  powerMonitor.on("resume", notifyRenderersToReconnect);
  powerMonitor.on("unlock-screen", notifyRenderersToReconnect);
}

/**
 * A system shutdown or logout (macOS, Linux) never waits for a person: quits in the next
 * moments skip the running-chats confirmation, and an open one gives way.
 */
let systemShutdownWatchRegistered = false;
function watchSystemShutdown(): void {
  if (systemShutdownWatchRegistered) return;
  systemShutdownWatchRegistered = true;
  powerMonitor.on("shutdown", () => {
    systemShutdownNotice.mark();
    writeDesktopLogHeader("system shutdown received");
    if (quitCleanupHandler.confirming()) app.quit();
  });
}

/**
 * Ask every window to re-check its connections now: after a wake, or after a
 * backend crash restart, open sockets look alive but are dead.
 */
function notifyRenderersToReconnect(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(SYSTEM_RESUMED_CHANNEL);
  }
}

/**
 * Persist `next`, then publish it as main's current settings. The IPC modules
 * use this; a failed write throws before anything is published.
 */
function commitDesktopSettings(next: DesktopSettings): void {
  writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopHubAddress.stored(next));
  desktopSettings = next;
}

function registerIpcHandlers(): void {
  ipcMain.removeAllListeners(GET_THREAD_WINDOW_CHANNEL);
  ipcMain.on(GET_THREAD_WINDOW_CHANNEL, (event) => {
    event.returnValue =
      appWindowContents.has(event.sender) && event.senderFrame === event.sender.mainFrame
        ? (threadDocuments.get(event.sender)?.target ?? null)
        : null;
  });
  handleAppInvoke(
    OPEN_THREAD_WINDOW_CHANNEL,
    (event, raw: unknown) => {
      if (threadDocumentForIpc(event) || isQuitting || event.sender !== mainWindow?.webContents)
        return false;
      return threadWindows.open(raw);
    },
    { requireMainFrame: true },
  );

  ipcMain.removeAllListeners(DESKTOP_STARTUP_MARKS_CHANNEL);
  ipcMain.on(DESKTOP_STARTUP_MARKS_CHANNEL, (event, raw: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const report = parseRendererStartupReport(raw);
    if (report === null) return;
    // Every report follows the primary shell becoming usable.
    appShellUsableContents.add(event.sender);
    rendererCrashRecoveries.get(event.sender)?.noteShellUsable();
    const window = BrowserWindow.fromWebContents(event.sender);
    if (appWindows.has(window)) appMenuActions.shellUsable(window);
    markDesktopStartupPhase(
      `desktop.window.app.${report.phase}`,
      formatRendererStartupMarks(report.marks),
    );
  });

  ipcMain.removeAllListeners(GET_APP_BRANDING_CHANNEL);
  ipcMain.on(GET_APP_BRANDING_CHANNEL, (event) => {
    event.returnValue = desktopAppBranding;
  });

  ipcMain.removeAllListeners(GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL);
  ipcMain.on(GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL, (event) => {
    event.returnValue = {
      label: "Local environment",
      httpBaseUrl: backendHttpUrl || null,
      wsBaseUrl: backendWsUrl || null,
      bootstrapToken: backendBootstrapToken || undefined,
    } as const;
  });

  registerAppToolsIpc({
    databaseCompactionState: () => databaseCompactionState,
    startDatabaseCompaction,
    cancelDatabaseCompaction,
    desktopCliCommandEnvironment,
    nightlyHandoffEnvironment,
    log: logDesktopEvent,
  });
  ipcMain.removeAllListeners(DESKTOP_QUIT_GUARD_IPC.reply);
  ipcMain.on(DESKTOP_QUIT_GUARD_IPC.reply, (event, raw: unknown) => {
    // Only the window that was asked, from its own document, can answer.
    if (event.senderFrame !== event.sender.mainFrame) return;
    quitGuardRequester.receive(event.sender, raw);
  });
  registerAppPreferencesIpc({
    launchAtLogin: desktopLaunchAtLogin,
    openLaunchAtLoginSettings: async () => {
      if (process.platform === "darwin") await shell.openExternal(MAC_LOGIN_ITEMS_SETTINGS_URL);
    },
    desktopSettings: () => desktopSettings,
    commitDesktopSettings,
    applyDockIcon,
    applyWindowIcons,
    quitShortcutGuards: () => quitShortcutGuards,
    clientSettingsPath: CLIENT_SETTINGS_PATH,
  });

  registerClientPersistenceIpc({
    clientSettingsPath: CLIENT_SETTINGS_PATH,
    savedEnvironmentRegistryPath: SAVED_ENVIRONMENT_REGISTRY_PATH,
    getDesktopSecretStorage,
  });

  registerDeferredIpcHandlers(ipcMain, DESKTOP_SSH_INVOKE_CHANNELS, async (registrar) => {
    (await loadDesktopSshEnvironmentBridge()).registerIpcHandlers(registrar);
  });

  registerServerAccessIpc({
    desktopHostedIdentityMissing,
    forgetDesktopAccountKeysWithoutChip,
    desktopSettings: () => desktopSettings,
    desktopHubOriginSource: () => desktopHubAddress.source(desktopSettings),
    commitDesktopSettings,
    desktopServerExposureMode: () => desktopServerExposureMode,
    getDesktopServerExposureState,
    applyDesktopServerExposureMode,
    assertDesktopServerExposureServable,
    getDesktopAdvertisedEndpoints,
    runningTailscaleServe,
    desktopKeepAwakeState,
    syncDesktopKeepAwake: () => desktopKeepAwake?.sync(),
    backendHubLaunch: () => backendHubLaunch,
    backendHubConnectorEnabled: () => backendHubConnectorEnabled,
    refreshDesktopHubReachability,
    desktopHubRestartRequired,
    relaunchDesktopApp,
  });

  const hostedIdentityView = (): DesktopHostedIdentityState => {
    const status = desktopHostedIdentityStatus;
    if (status.status !== "ready") return { status: status.status };
    const computerProblem = desktopComputerJoinProblemNow();
    return {
      status: status.status,
      ...(status.github ? { github: status.github } : {}),
      ...(status.nodeId === null ? {} : { computerJoined: true as const }),
      ...(computerProblem === undefined ? {} : { computerProblem }),
    };
  };
  const hostedIdentityStepUp = (rawInput: unknown): { readonly totpCode?: string } => {
    if (rawInput === undefined || rawInput === null) return {};
    if (typeof rawInput !== "object" || Array.isArray(rawInput)) {
      throw new Error("Desktop hosted account action is unavailable.");
    }
    const totpCode = (rawInput as { readonly totpCode?: unknown }).totpCode;
    if (totpCode === undefined) return {};
    if (typeof totpCode !== "string" || !/^\d{6,16}$/u.test(totpCode)) {
      throw new Error("Desktop hosted account action is unavailable.");
    }
    return { totpCode };
  };
  const adoptHostedGitHubAction = (
    result: DesktopHostedGitHubActionResult,
  ): DesktopHostedIdentityActionResult => {
    if (result.signedOut) {
      desktopHostedIdentityStatus = { status: "signed-out" };
    } else if (desktopHostedIdentityStatus.status === "ready" && result.github !== undefined) {
      desktopHostedIdentityStatus = {
        ...desktopHostedIdentityStatus,
        github: result.github,
      };
    }
    return { outcome: result.outcome, state: hostedIdentityView() };
  };
  ipcMain.removeHandler(GET_HOSTED_IDENTITY_STATUS_CHANNEL);
  ipcMain.handle(GET_HOSTED_IDENTITY_STATUS_CHANNEL, hostedIdentityView);
  ipcMain.removeHandler(CONNECT_HOSTED_IDENTITY_CHANNEL);
  ipcMain.handle(CONNECT_HOSTED_IDENTITY_CHANNEL, async () => {
    try {
      await (await ensureDesktopWorkspaceClient()).connectIdentity();
    } catch {
      await runDesktopHostedIdentity(true);
    }
    // Setup recorded the enable before its node claim; this covers a sign-in
    // whose setup did not reach the claim. A standby backend already runs the
    // connector, so the claim committed in place and nothing restarts. Only a
    // connector the operator had turned off needs a relaunch, which the
    // renderer asks about (running turns would stop) via `restartRequired`. A
    // cancelled sign-in or failed credential write never enables or restarts
    // anything.
    const { shouldEnableDesktopHubConnectorForAccountSetup } = await loadDesktopHubStack();
    if (
      shouldEnableDesktopHubConnectorForAccountSetup({
        hubOrigin: desktopSettings.hubOrigin,
        connectorEnabled: desktopSettings.hubConnectorEnabled,
        hasSessionMaterial:
          desktopHostedIdentityCoordinator?.hasSessionMaterial === true &&
          desktopHostedIdentityStatus.status === "ready",
      })
    ) {
      enableDesktopHubConnectorForAccountSetup();
    }
    // A claim committed in place wakes the connector; keep-awake follows it.
    // Awaited: whether the backend runs its connector at all decides whether
    // the enable recorded above needs a relaunch, which the renderer asks next.
    await refreshDesktopHubReachability();
    return hostedIdentityView();
  });
  ipcMain.removeHandler(DISCONNECT_HOSTED_IDENTITY_CHANNEL);
  ipcMain.handle(DISCONNECT_HOSTED_IDENTITY_CHANNEL, async () => {
    await disconnectDesktopHostedIdentity();
    return hostedIdentityView();
  });
  ipcMain.removeHandler(CONNECT_HOSTED_GITHUB_CHANNEL);
  ipcMain.handle(CONNECT_HOSTED_GITHUB_CHANNEL, async (_event, rawInput: unknown) => {
    const coordinator = await ensureDesktopHostedIdentityCoordinator();
    return adoptHostedGitHubAction(await coordinator.connectGitHub(hostedIdentityStepUp(rawInput)));
  });
  ipcMain.removeHandler(DISCONNECT_HOSTED_GITHUB_CHANNEL);
  ipcMain.handle(DISCONNECT_HOSTED_GITHUB_CHANNEL, async (_event, rawInput: unknown) => {
    const coordinator = await ensureDesktopHostedIdentityCoordinator();
    return adoptHostedGitHubAction(
      await coordinator.disconnectGitHub(hostedIdentityStepUp(rawInput)),
    );
  });
  ipcMain.removeHandler(CANCEL_HOSTED_GITHUB_CONNECTION_CHANNEL);
  ipcMain.handle(CANCEL_HOSTED_GITHUB_CONNECTION_CHANNEL, async () => {
    desktopHostedIdentityCoordinator?.cancelGitHubConnection();
  });
  ipcMain.removeHandler(CREATE_HUB_NODE_LINK_CHANNEL);
  ipcMain.handle(
    CREATE_HUB_NODE_LINK_CHANNEL,
    async (_event, rawInput: unknown): Promise<DesktopHubNodeLinkResult> => {
      // No coordinator yet means no Hub session was ever restored on this launch.
      const coordinator = desktopHostedIdentityCoordinator;
      if (coordinator === null) return { outcome: "refused", reason: "signed-out" };
      return coordinator
        .createNodeLink(rawInput)
        .catch((): DesktopHubNodeLinkResult => ({ outcome: "refused", reason: "unavailable" }));
    },
  );
  const localNetworkCertificates = createLocalNetworkCertificates(session.defaultSession);
  handleAppInvoke(
    LOCAL_NETWORK_CERTIFICATES_CHANNEL,
    (_event, rawCertificates: unknown) => localNetworkCertificates.replace(rawCertificates),
    { requireMainFrame: true },
  );
  if (process.platform === "win32") {
    const loadWindowsFirewall = lazyAsyncResource(async () => {
      const firewall = await import("./windowsFirewall.ts");
      return firewall.createWindowsFirewall({
        resourcesPath: process.resourcesPath,
        executable: process.execPath,
        openExternal: async (url) => await shell.openExternal(url),
      });
    });
    handleAppInvoke(
      WINDOWS_FIREWALL_CHANNEL,
      async (_event, rawCall: unknown) => (await loadWindowsFirewall())(rawCall),
      { requireMainFrame: true },
    );
  }
  const loadNearbyDevices = lazyAsyncResource(async () => {
    const nearby = await import("./nearbyDevices.ts");
    return nearby.createNearbyDevices({
      hubOrigin: () => desktopSettings.hubOrigin,
      name: desktopHostedDeviceLabel,
    });
  });
  handleAppInvoke(
    NEARBY_DEVICES_CHANNEL,
    async (_event, rawCall: unknown) => (await loadNearbyDevices())(rawCall),
    { requireMainFrame: true },
  );
  ipcMain.removeHandler(HUB_ACCOUNT_CHANNEL);
  ipcMain.handle(
    HUB_ACCOUNT_CHANNEL,
    async (_event, rawCall: unknown): Promise<DesktopHubAccountResult> =>
      // No coordinator yet means no Hub session was ever restored on this launch.
      desktopHostedIdentityCoordinator?.callHubAccount(rawCall) ?? {
        ok: false,
        code: "session_invalid",
        status: 401,
      },
  );

  const withDesktopWorkspace = async <A>(
    operation: (
      handlers: ReturnType<typeof DesktopHubStack.createDesktopWorkspaceIpcHandlers>,
    ) => Promise<A>,
  ): Promise<A> => {
    const client = await ensureDesktopWorkspaceClient();
    const { createDesktopWorkspaceIpcHandlers } = await loadDesktopHubStack();
    return operation(
      createDesktopWorkspaceIpcHandlers(client, await ensureDesktopThreadContentCache()),
    );
  };
  for (const channel of [
    DESKTOP_WORKSPACE_IPC.getState,
    DESKTOP_WORKSPACE_IPC.refreshCatalog,
    DESKTOP_WORKSPACE_IPC.renameDevice,
    DESKTOP_WORKSPACE_IPC.publishSnapshot,
    DESKTOP_WORKSPACE_IPC.retainScope,
    DESKTOP_WORKSPACE_IPC.renewScope,
    DESKTOP_WORKSPACE_IPC.releaseScope,
    DESKTOP_WORKSPACE_IPC.setBackgrounded,
    DESKTOP_WORKSPACE_IPC.purgeCache,
    DESKTOP_WORKSPACE_IPC.beginVerification,
    DESKTOP_WORKSPACE_IPC.cancelVerification,
    DESKTOP_WORKSPACE_IPC.verifyApproval,
    DESKTOP_WORKSPACE_IPC.publishThreadContentChanges,
    DESKTOP_WORKSPACE_IPC.publishTaskList,
    DESKTOP_WORKSPACE_IPC.getTaskList,
    DESKTOP_WORKSPACE_IPC.getOfflineReviews,
    DESKTOP_WORKSPACE_IPC.editOfflineReview,
    DESKTOP_WORKSPACE_IPC.getThreadContent,
    DESKTOP_WORKSPACE_IPC.getThreadContentCacheEnabled,
    DESKTOP_WORKSPACE_IPC.setThreadContentCacheEnabled,
  ]) {
    ipcMain.removeHandler(channel);
  }
  ipcMain.removeAllListeners(DESKTOP_WORKSPACE_IPC.publishThreadContent);
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.getState, (event) =>
    withDesktopWorkspace(async (handlers) => {
      const state = await handlers.getState();
      const owner = threadDocumentForIpc(event);
      if (owner) return projectThreadWindowState(state, owner);
      // The app document's bridge reads the state right after subscribing to
      // connection commands: from now on it receives them, so an owed warm
      // restore may connect machines.
      if (event.sender === desktopWorkspaceRendererContents()) {
        desktopWorkspaceClient?.attachRenderer();
      }
      return state;
    }),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.refreshCatalog, () =>
    withDesktopWorkspace((handlers) => handlers.refreshCatalog()),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.renameDevice, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.renameDevice(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.publishSnapshot, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.publishSnapshot(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.retainScope, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.retainScope(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.renewScope, (_event, raw: unknown, reply?: unknown) =>
    withDesktopWorkspace((handlers) => handlers.renewScope(raw, reply)).catch((error: unknown) => {
      // Routine: answered as a value so Electron does not log a stack for it.
      if (isDesktopWorkspaceLeaseExpiredError(error)) return DESKTOP_WORKSPACE_LEASE_EXPIRED_REPLY;
      throw error;
    }),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.releaseScope, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.releaseScope(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.setBackgrounded, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.setBackgrounded(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.purgeCache, (_event, raw?: unknown) =>
    withDesktopWorkspace((handlers) => handlers.purgeCache(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.beginVerification, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.beginVerification(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.cancelVerification, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.cancelVerification(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.verifyApproval, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.verifyApproval(raw)),
  );
  // One-way: a refused or failed publication only means the cache keeps what it had.
  ipcMain.on(
    DESKTOP_WORKSPACE_IPC.publishThreadContent,
    (_event, rawEnvironmentId: unknown, rawContent: unknown) => {
      void withDesktopWorkspace((handlers) =>
        handlers.publishThreadContent(rawEnvironmentId, rawContent),
      ).catch(() => undefined);
    },
  );
  ipcMain.handle(
    DESKTOP_WORKSPACE_IPC.publishThreadContentChanges,
    (_event, rawEnvironmentId: unknown, rawChanges: unknown) =>
      withDesktopWorkspace((handlers) =>
        handlers.publishThreadContentChanges(rawEnvironmentId, rawChanges),
      ).catch(() => false),
  );
  ipcMain.handle(
    DESKTOP_WORKSPACE_IPC.publishTaskList,
    (_event, rawEnvironmentId: unknown, rawList: unknown) =>
      withDesktopWorkspace((handlers) => handlers.publishTaskList(rawEnvironmentId, rawList)).catch(
        () => false,
      ),
  );
  ipcMain.handle(
    DESKTOP_WORKSPACE_IPC.getOfflineReviews,
    (event, id: unknown, account: unknown, nodeId: unknown) => {
      if (threadDocumentForIpc(event) || event.sender !== mainWindow?.webContents) return [];
      return withDesktopWorkspace((handlers) =>
        handlers.getOfflineReviews(id, account, nodeId),
      ).catch(() => []);
    },
  );
  ipcMain.handle(
    DESKTOP_WORKSPACE_IPC.editOfflineReview,
    (event, id: unknown, account: unknown, nodeId: unknown, change: unknown) => {
      if (threadDocumentForIpc(event) || event.sender !== mainWindow?.webContents) return false;
      return withDesktopWorkspace((handlers) =>
        handlers.editOfflineReview(id, account, nodeId, change),
      ).catch(() => false);
    },
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.getTaskList, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.getTaskList(raw)).catch(() => null),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.getThreadContent, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.getThreadContent(raw)),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.getThreadContentCacheEnabled, () =>
    withDesktopWorkspace((handlers) => handlers.getThreadContentCacheEnabled()),
  );
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.setThreadContentCacheEnabled, (_event, raw: unknown) =>
    withDesktopWorkspace((handlers) => handlers.setThreadContentCacheEnabled(raw)),
  );
  for (const channel of [
    DESKTOP_WORKSPACE_IPC.prepareTransport,
    DESKTOP_WORKSPACE_IPC.activateTransport,
    DESKTOP_WORKSPACE_IPC.reportConnection,
    DESKTOP_WORKSPACE_IPC.reportDirectRoute,
  ]) {
    ipcMain.removeHandler(channel);
  }
  for (const channel of [
    DESKTOP_WORKSPACE_IPC.sendTransport,
    DESKTOP_WORKSPACE_IPC.closeTransport,
  ]) {
    ipcMain.removeAllListeners(channel);
  }
  const workspaceEnvironmentId = (raw: unknown): EnvironmentId => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 2_048) {
      throw new Error("Desktop workspace environment is invalid.");
    }
    return EnvironmentId.make(raw);
  };
  const workspaceTransportId = (raw: unknown): string => {
    if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{32}$/u.test(raw)) {
      throw new Error("Desktop workspace transport is invalid.");
    }
    return raw;
  };
  let lastWorkspaceActivationFailure: string | null = null;
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.prepareTransport, async (event, raw: unknown) => {
    const manager = await ensureDesktopWorkspaceRelayManager();
    return {
      transportId: manager.prepare(workspaceEnvironmentId(raw), threadDocumentForIpc(event)),
    };
  });
  ipcMain.handle(
    DESKTOP_WORKSPACE_IPC.activateTransport,
    async (event, raw: unknown): Promise<DesktopWorkspaceTransportActivation> => {
      let transportId: string;
      try {
        transportId = workspaceTransportId(raw);
      } catch {
        return { ok: false, reason: "invalid-transport" };
      }
      try {
        await (
          await ensureDesktopWorkspaceRelayManager()
        ).activate(transportId, threadDocumentForIpc(event));
        lastWorkspaceActivationFailure = null;
        return { ok: true };
      } catch (error) {
        // Expected while the relay is unreachable; the transport already
        // emitted its classified close. Never surface relay details over IPC.
        // The log keeps one line per distinct cause, not one per retry.
        const message = sanitizeLogValue(formatErrorMessage(error));
        if (message !== lastWorkspaceActivationFailure) {
          lastWorkspaceActivationFailure = message;
          writeDesktopLogHeader(
            `desktop workspace transport activation refused message=${message}`,
          );
        }
        return { ok: false, reason: "unavailable" };
      }
    },
  );
  ipcMain.on(
    DESKTOP_WORKSPACE_IPC.sendTransport,
    (event, rawTransportId: unknown, rawData: unknown) => {
      // A transport exists only once the relay stack has loaded.
      if (
        loadedDesktopHubStack === null ||
        !(rawData instanceof Uint8Array) ||
        rawData.byteLength > loadedDesktopHubStack.DESKTOP_WORKSPACE_MAX_RPC_FRAME_BYTES
      ) {
        return;
      }
      try {
        // IPC already delivered a private copy; the relay keeps what it needs.
        desktopWorkspaceRelayManager?.send(
          workspaceTransportId(rawTransportId),
          rawData,
          threadDocumentForIpc(event),
        );
      } catch {
        // The transport emits its own bounded close; never surface relay details over IPC.
      }
    },
  );
  ipcMain.on(DESKTOP_WORKSPACE_IPC.closeTransport, (event, raw: unknown) => {
    try {
      desktopWorkspaceRelayManager?.close(workspaceTransportId(raw), threadDocumentForIpc(event));
    } catch {
      // Closing an already-expired opaque handle is idempotent.
    }
  });
  // Only an app window's own document; the reaction (a session probe, a
  // pending sign-in retry pulled forward) is cheap and bounded either way.
  ipcMain.removeAllListeners(DESKTOP_WORKSPACE_IPC.networkOnline);
  ipcMain.on(DESKTOP_WORKSPACE_IPC.networkOnline, (event) => {
    if (!appWindowContents.has(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    onDesktopNetworkMayHaveChanged("network");
  });
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.reportConnection, async (_event, raw: unknown) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("Desktop workspace connection report is invalid.");
    }
    const report = raw as {
      readonly environmentId?: unknown;
      readonly connected?: unknown;
    };
    if (typeof report.connected !== "boolean") {
      throw new Error("Desktop workspace connection report is invalid.");
    }
    (await ensureDesktopWorkspaceClient()).reportConnection(
      workspaceEnvironmentId(report.environmentId),
      report.connected,
    );
  });
  ipcMain.handle(DESKTOP_WORKSPACE_IPC.reportDirectRoute, async (_event, raw: unknown) => {
    const report = (typeof raw === "object" ? raw : null) as {
      readonly environmentId?: unknown;
      readonly direct?: unknown;
    } | null;
    if (typeof report?.direct !== "boolean") {
      throw new Error("Desktop workspace route report is invalid.");
    }
    (await ensureDesktopWorkspaceClient()).reportDirectRoute(
      workspaceEnvironmentId(report.environmentId),
      report.direct,
    );
  });

  registerWindowShellIpc({
    mainWindow: () => mainWindow,
    windowTranslucency: () => windowTranslucency,
    getSafeExternalUrl,
  });

  installThreadNotificationIpc({
    platform: process.platform,
    ipcMain,
    onWindowFocus: (listener) => app.on("browser-window-focus", listener),
    onBeforeQuit: (listener) => app.on("before-quit", listener),
    getMainWindow: () => appWindows.pick(mainWindow),
    getAllWindows: () => appWindows.list(),
    revealWindow,
    notificationsSupported: () => Notification.isSupported(),
    showNotification: ({ title, body, onClick, onClose }) => {
      const notification = new Notification({ title, body, silent: true });
      notification.on("click", onClick);
      notification.on("close", onClose);
      notification.show();
      return notification;
    },
    setBadgeCount: (count) => app.setBadgeCount(count),
    setOverlayIcon: (window, image, description) => {
      const overlay = image === null ? null : nativeImage.createFromDataURL(image);
      window.setOverlayIcon(overlay?.isEmpty() === false ? overlay : null, description);
    },
  });

  registerUpdateIpc({
    updateState: () => updateState,
    isQuitting: () => isQuitting,
    updaterConfigured: () => updaterConfigured,
    ensureAutoUpdaterConfigured,
    checkForUpdates,
    downloadAvailableUpdate,
    installDownloadedUpdate,
    remoteAppInstaller: () => remoteAppInstaller,
  });
}

function getIconOption(): { icon: string } | Record<string, never> {
  if (process.platform === "darwin") return {}; // macOS uses .icns from app bundle
  const ext = process.platform === "win32" ? "ico" : "png";
  const iconPath = resolveAppIconVariantPath() ?? resolveIconPath(ext);
  return iconPath ? { icon: iconPath } : {};
}

function getInitialWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#0b0b0c" : "#ffffff";
}

function loadWindowMaterialAddon(): WindowMaterialAddon | null {
  const addonPath = resolveResourcePath("ryco-window-material.node");
  if (!addonPath) {
    console.warn("[desktop] Window blur addon not found; translucent windows use vibrancy");
    return null;
  }
  try {
    const addonModule: { exports: Partial<WindowMaterialAddon> } = { exports: {} };
    process.dlopen(addonModule, addonPath);
    const { setBackgroundBlurRadius } = addonModule.exports;
    if (typeof setBackgroundBlurRadius !== "function") {
      throw new Error("setBackgroundBlurRadius export is missing");
    }
    return { setBackgroundBlurRadius };
  } catch (error) {
    console.warn(
      `[desktop] Window blur addon unavailable; translucent windows use vibrancy: ${formatErrorMessage(error)}`,
    );
    return null;
  }
}

const windowTranslucency = createWindowTranslucencyController({
  platform: process.platform,
  opaqueBackgroundColor: getInitialWindowBackgroundColor,
  loadAddon: loadWindowMaterialAddon,
});

function getWindowTitleBarOptions(): WindowTitleBarOptions {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 18 },
    };
  }

  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: TITLEBAR_COLOR,
      height: TITLEBAR_HEIGHT,
      symbolColor: nativeTheme.shouldUseDarkColors
        ? TITLEBAR_DARK_SYMBOL_COLOR
        : TITLEBAR_LIGHT_SYMBOL_COLOR,
    },
  };
}

function syncWindowAppearance(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }

  windowTranslucency.syncBackground(window);
  const { titleBarOverlay } = getWindowTitleBarOptions();
  if (typeof titleBarOverlay === "object") {
    window.setTitleBarOverlay(titleBarOverlay);
  }
}

function syncAllWindowAppearance(): void {
  // Not the overlays (transparent) or browser tab hosts (no title bar overlay to set).
  for (const window of appWindows.list()) {
    syncWindowAppearance(window);
  }
}

nativeTheme.on("updated", syncAllWindowAppearance);

const quitShortcutGuards = new Set<ReturnType<typeof createQuitShortcutGuard>>();

function loadDesktopBootPage(window: BrowserWindow): void {
  const bootFilePath = resolveDesktopBootFilePath();
  if (bootFilePath) {
    void window.loadFile(bootFilePath);
  } else {
    void window.loadURL(resolveDesktopBootUrl());
  }
}

/** Display work areas, primary first (empty when Electron cannot tell). */
function readDisplayWorkAreas(): DesktopWindowBounds[] {
  try {
    const primary = screen.getPrimaryDisplay();
    return [
      primary.workArea,
      ...screen
        .getAllDisplays()
        .filter((display) => display.id !== primary.id)
        .map((display) => display.workArea),
    ];
  } catch (error) {
    logDesktopEvent(
      `window state displays unavailable message=${sanitizeLogValue(formatErrorMessage(error))}`,
    );
    return [];
  }
}

function createWindow(thread?: ScopedThreadRef): BrowserWindow {
  markDesktopStartupPhase("desktop.window.create");
  const restoredWindowState = thread
    ? {
        bounds: { width: 1100, height: 800 },
        maximize: false,
        source: "default" as const,
        clamped: false,
      }
    : desktopWindowState.restore(readDisplayWorkAreas());
  const window = new BrowserWindow({
    ...restoredWindowState.bounds,
    minWidth: DESKTOP_WINDOW_MIN_SIZE.width,
    minHeight: DESKTOP_WINDOW_MIN_SIZE.height,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: getInitialWindowBackgroundColor(),
    // Created transparent wherever the window can turn translucent. A window
    // made clear only later (setBackgroundColor) keeps Chromium treating the
    // page as opaque, and the regions it redraws while busy lose their alpha:
    // opaque blocks of the glass coat on every quick thread switch.
    // Transparency cannot be switched on after creation; an opaque window
    // stays opaque through its background color and the page's own fill.
    transparent: windowTranslucency.supported,
    ...getIconOption(),
    title: APP_DISPLAY_NAME,
    ...getWindowTitleBarOptions(),
    webPreferences: {
      preload: Path.join(__dirname, "preload.cjs"),
      ...(thread ? { additionalArguments: ["--ryco-thread-window"] } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      // Produce a code cache on a script's first run instead of its third, so
      // the launch after an update (every chunk hash changes) is already warm.
      v8CacheOptions: "bypassHeatCheck",
    },
  });
  appWindowContents.add(window.webContents);
  appWindows.track(window);
  const contents = window.webContents;
  if (thread) {
    threadDocuments.set(contents, {
      target: thread,
      environmentId: thread.environmentId,
      access: currentThreadAccess(thread.environmentId),
      emit: (event) => {
        if (!contents.isDestroyed() && !contents.isCrashed())
          contents.send(DESKTOP_WORKSPACE_IPC.transportEvent, event);
      },
    });
  } else {
    desktopWindowState.track(window, restoredWindowState);
    window.on("close", (event) => {
      if (isQuitting || threadWindows.list().length === 0) return;
      event.preventDefault();
      mainHiddenForThreads = true;
      window.hide();
    });
    window.on("show", () => {
      mainHiddenForThreads = false;
    });
  }

  const quitGuard = createQuitShortcutGuard({
    mode: () => desktopSettings.quitShortcutMode,
    mac: process.platform === "darwin",
    quit: () => app.quit(),
    feedback: (state) => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(QUIT_SHORTCUT_FEEDBACK_CHANNEL, state);
    },
  });
  quitShortcutGuards.add(quitGuard);
  // Cancelling here suppresses subsequent keyUp events on macOS. Preload blocks
  // the DOM shortcut instead; this process remains the only owner of quitting.
  window.webContents.on("before-input-event", (_event, input) => {
    quitGuard.input(input);
  });
  window.on("blur", quitGuard.reset);
  window.webContents.on("did-start-navigation", quitGuard.reset);
  window.webContents.on("did-start-navigation", (details) => {
    // A new document has to report a usable shell again.
    if (details.isMainFrame && !details.isSameDocument) {
      appShellUsableContents.delete(window.webContents);
    }
  });
  window.on("closed", () => {
    quitGuard.reset();
    quitShortcutGuards.delete(quitGuard);
  });

  // A trackpad swipe between pages (macOS) moves the focused page shown in this window: the
  // browser panel's, or else the app's. Mouse buttons stay with the page (swipeNavigation).
  window.on("swipe", (_event, direction) => {
    const focused = webContents.getFocusedWebContents();
    navigateWindow({
      navigation: swipeNavigation(direction),
      focusedPage:
        window.contentView.children.find(
          (view): view is WebContentsView =>
            view instanceof WebContentsView && view.webContents === focused,
        )?.webContents ?? null,
      sendToApp: (action) => {
        if (!window.webContents.isDestroyed()) window.webContents.send(MENU_ACTION_CHANNEL, action);
      },
    });
  });

  window.webContents.on("context-menu", (event, params) => {
    event.preventDefault();

    const menuTemplate: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        menuTemplate.push({
          label: suggestion,
          click: () => window.webContents.replaceMisspelling(suggestion),
        });
      }
      if (params.dictionarySuggestions.length === 0) {
        menuTemplate.push({ label: "No suggestions", enabled: false });
      }
      menuTemplate.push({ type: "separator" });
    }

    const externalUrl = getSafeExternalUrl(params.linkURL);
    if (externalUrl) {
      menuTemplate.push(
        {
          label: "Copy Link",
          click: () => {
            void clipboard.writeText(params.linkURL).catch((error: unknown) => {
              console.error("[desktop] failed to copy link", error);
            });
          },
        },
        { type: "separator" },
      );
    }

    if (params.mediaType === "image") {
      menuTemplate.push({
        label: "Copy Image",
        click: () => window.webContents.copyImageAt(params.x, params.y),
      });
      menuTemplate.push({ type: "separator" });
    }

    menuTemplate.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    );

    Menu.buildFromTemplate(menuTemplate).popup({ window });
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    const externalUrl = getSafeExternalUrl(url);
    if (externalUrl) {
      void shell.openExternal(externalUrl);
    }
    return { action: "deny" };
  });

  // Only the app's own documents may hold this window: a foreign page in its top frame would
  // inherit the preload bridge. Links that try anyway open in the user's browser.
  const keepAppWindowOnApp = (event: Electron.Event, url: string) => {
    if (isAppDocumentUrl(url)) return;
    event.preventDefault();
    writeDesktopLogHeader("app window navigation to a foreign origin blocked");
    const externalUrl = getSafeExternalUrl(url);
    if (externalUrl) void shell.openExternal(externalUrl);
  };
  window.webContents.on("will-navigate", (event) => keepAppWindowOnApp(event, event.url));
  window.webContents.on("will-redirect", (event) => {
    if (event.isMainFrame) keepAppWindowOnApp(event, event.url);
  });

  window.on("page-title-updated", (event) => {
    event.preventDefault();
    window.setTitle(APP_DISPLAY_NAME);
  });
  desktopWorkspaceActivity.attachWindow(window);
  watchDesktopWorkspaceRenderer(window, () => {
    const owner = threadDocuments.get(contents);
    if (owner) {
      desktopWorkspaceRelayManager?.closeRenderer(owner);
      return;
    }
    // Only the app window's document holds workspace state. A closed one has
    // already cleared `mainWindow` when its listener ran first.
    if (mainWindow !== null && mainWindow !== window) return;
    resetDesktopWorkspaceRendererState();
  });
  window.webContents.on("dom-ready", () => {
    const currentUrl = window.webContents.getURL();
    markDesktopWindowStartupLoad("dom-ready", currentUrl);
    if (!isDevelopment && isDesktopBootUrl(currentUrl)) {
      revealWindowAtStartup(window);
    }
  });
  window.webContents.on("did-finish-load", () => {
    const currentUrl = window.webContents.getURL();
    const urlKind = classifyDesktopWindowStartupUrl(currentUrl);
    markDesktopStartupPhase(`desktop.window.${urlKind}.did-finish-load`);
    window.setTitle(APP_DISPLAY_NAME);
    emitUpdateState();
    if (desktopWorkspaceClient) emitDesktopWorkspaceState(desktopWorkspaceClient.snapshot());
    void logDesktopRendererStartupPerformance(window, urlKind);
  });

  // On Linux/Wayland with `show: false`, Electron's `ready-to-show` only
  // fires after `show()` is called, deadlocking the standard "wait for
  // ready, then show" pattern. In dev, also fall back to `did-finish-load`
  // so startup remains visible even if Vite/Electron misses ready-to-show.
  // Packaged non-Linux builds keep the no-flash `ready-to-show` path.
  const revealSubscribers: RevealSubscription[] = [(fire) => window.once("ready-to-show", fire)];
  if (process.platform === "linux" || isDevelopment) {
    revealSubscribers.push((fire) => window.webContents.once("did-finish-load", fire));
  }
  bindFirstRevealTrigger(revealSubscribers, () => revealWindowAtStartup(window));

  if (isDevelopment) {
    const devUrl = threadWindowUrl(resolveDesktopDevServerUrl(), thread);
    void window.loadURL(devUrl);
    if (DESKTOP_OPEN_DEVTOOLS) {
      window.webContents.openDevTools({ mode: "detach" });
    }
    window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3 || window.isDestroyed()) {
        return;
      }
      writeDesktopLogHeader(
        `dev renderer load failed code=${errorCode} desc=${errorDescription} url=${validatedURL} — retrying in 1s`,
      );
      setTimeout(() => {
        if (!window.isDestroyed()) {
          void window.loadURL(devUrl);
        }
      }, 1000);
    });
  } else {
    markDesktopStartupPhase("desktop.window.boot.load-request");
    loadDesktopBootPage(window);
    schedulePackagedBootReveal(window);
    window.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (errorCode === -3 || window.isDestroyed()) {
          return;
        }
        writeDesktopLogHeader(
          `packaged renderer load failed code=${errorCode} desc=${errorDescription} url=${validatedURL}`,
        );
        const request = appLoadRequestedFrom.get(window.webContents);
        if (
          request !== undefined &&
          isMainFrame &&
          backendHttpUrl.length > 0 &&
          validatedURL.startsWith(backendHttpUrl)
        ) {
          // Let the backend's readiness (or its replacement) load the app
          // again. The record stays: a backend that dies before serving must
          // still take this window back to the boot page, and the failed load
          // usually lands before the child's exit does.
          request.failed = true;
        }
        if (
          isMainFrame &&
          backendHttpUrl.length > 0 &&
          (isDesktopBootUrl(validatedURL) || isDesktopAppUrl(validatedURL))
        ) {
          writeDesktopLogHeader(
            "packaged desktop protocol load failed; falling back to backend URL",
          );
          void rendererCacheMaintenance.then(() => {
            if (!window.isDestroyed()) void window.loadURL(threadWindowUrl(backendHttpUrl, thread));
          });
        }
      },
    );
    window.webContents.on("did-navigate", (_event, url) => {
      // The early app document committed: its held requests start now, so
      // its readiness hold is measured from here (EARLY_APP_LOAD_MAX_HOLD_MS).
      const request = appLoadRequestedFrom.get(window.webContents);
      if (
        request !== undefined &&
        request.committedAtMs === undefined &&
        backendHttpUrl.length > 0 &&
        url.startsWith(backendHttpUrl)
      ) {
        request.committedAtMs = performance.now();
      }
    });
    window.webContents.on("render-process-gone", () => {
      // A document loaded early is gone; readiness must load the app again
      // instead of treating the earlier request as still in progress.
      const request = appLoadRequestedFrom.get(window.webContents);
      if (request !== undefined) request.failed = true;
      // A dead renderer cannot reconnect in place; a later backend crash
      // restart must reload it instead of nudging it.
      appShellUsableContents.delete(window.webContents);
      // The reload itself is scheduled by the crash recovery attached below.
    });
  }

  rendererCrashRecoveries.set(
    window.webContents,
    attachRendererCrashRecovery(window, {
      appName: APP_DISPLAY_NAME,
      now: () => performance.now(),
      isQuitting: () => isQuitting,
      isWindowClosed: () => window.isDestroyed(),
      // A backend app load requested after the crash (the crash marked any
      // earlier request failed) and still waiting to navigate.
      isLoadPending: () => {
        if (isDevelopment || window.isDestroyed()) return false;
        const request = appLoadRequestedFrom.get(window.webContents);
        return request !== undefined && !request.failed;
      },
      describeUrl: () =>
        window.isDestroyed()
          ? "closed"
          : classifyDesktopWindowStartupUrl(window.webContents.getURL()),
      recover: (attempt) => recoverCrashedAppWindow(window, attempt),
      reveal: () => revealWindow(window),
      showMessageBox: (options) =>
        showMessageBoxForWindow(window, { ...options, buttons: [...options.buttons] }),
      openLogs: () => shell.openPath(LOG_DIR),
      quit: () => app.quit(),
      log: logDesktopEvent,
      onRendererGone: () =>
        !thread &&
        desktopSshEnvironmentBridge?.cancelPendingPasswordPrompts(
          "SSH authentication was cancelled because the app window crashed.",
        ),
    }),
  );

  window.on("closed", () => {
    if (thread) return;
    desktopSshEnvironmentBridge?.cancelPendingPasswordPrompts(
      "SSH authentication was cancelled because the app window closed.",
    );
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  return window;
}

// Override Electron's userData path before the `ready` event so that
// Chromium session data uses a filesystem-friendly directory name.
// Must be called synchronously at the top level — before `app.whenReady()`.
app.setPath("userData", resolveDesktopUserDataPath({ isDevelopment, flavor: DESKTOP_FLAVOR }));

configureAppIdentity();

/**
 * Refuse to run a second copy of this app against the same state directory.
 *
 * This is a UX guard, not the correctness fix. It coordinates only instances of
 * this Electron application: a headless `ryco serve` sharing the state
 * directory is unaffected. Two backends sharing one `RYCO_HOME` would contend
 * over a single node identity, and the Hub displaces one with a bare close
 * rather than an error, so the server arbitrates locally instead: whichever
 * backend's Hub connector starts first holds the identity's process lock, and
 * the other reports `connection_replaced` and takes over on its own once the
 * first exits. Desktop Dev also owns this lock so a macOS `ryco-dev://`
 * callback is delivered to the running broker instead of turning the raw
 * callback Electron process into a second hidden primary instance.
 */
// A packaged launch already holds the lock: the launch entry takes it before
// loading this bundle, so a refused second instance never gets this far.
if (
  !isDesktopAuthorizationCallbackRelay &&
  !app.hasSingleInstanceLock() &&
  !app.requestSingleInstanceLock()
) {
  writeDesktopLogHeader("second instance refused; focusing the existing window");
  app.exit(0);
}

app.on("open-url", (event, url) => {
  if (isDesktopAuthorizationCallbackRelay) {
    event.preventDefault();
    const callback = findDesktopAuthorizationCallback(
      [url],
      desktopAuthorizationCallbackUri(desktopAuthorizationVariant()),
    );
    if (callback !== null) {
      const acquired = app.requestSingleInstanceLock({
        desktopAuthorizationCallback: callback,
      });
      if (acquired) app.releaseSingleInstanceLock();
    }
    app.exit(0);
    return;
  }
  if (!handleDesktopAuthorizationCallback(url)) return;
  event.preventDefault();
});

app.on("second-instance", (_event, commandLine, _workingDirectory, additionalData) => {
  const callback = resolveDesktopAuthorizationCallback({
    commandLine,
    additionalData,
    callbackUri: desktopAuthorizationCallbackUri(desktopAuthorizationVariant()),
  });
  if (callback !== null) handleDesktopAuthorizationCallback(callback);
  // A login launch while Ryco already runs (an old Run value, a second autostart entry) asks
  // for nothing: whatever the person sees stays as it is.
  if (commandLine.includes(LAUNCHED_AT_LOGIN_ARG)) return;
  const existing = appWindows.pick(mainWindow);
  if (existing === null) return;
  // Also shows a main window a login launch kept hidden.
  revealWindow(existing);
});

async function selectDesktopBackendPort(
  configuredBackendPort: number | undefined,
): Promise<{ readonly port: number; readonly persistable: boolean }> {
  if (configuredBackendPort !== undefined) {
    writeDesktopLogHeader(`using configured backend port port=${configuredBackendPort}`);
    return { port: configuredBackendPort, persistable: false };
  }
  const userDataPath = app.getPath("userData");
  const recordedPort = readDesktopRendererOriginPort(userDataPath);
  const persistedPort = resolveDesktopPersistedBackendPort({
    recordedPort,
    settingsPort: desktopSettings.backendPort,
  });
  const hasPriorRendererState = hasPriorDesktopRendererState(userDataPath);
  const startPort = resolveDesktopBackendStartPort({
    persistedPort,
    hasPriorRendererState,
    defaultPort: DESKTOP_FLAVOR_IDENTITY.defaultBackendPort,
  });
  const port = await resolveDesktopBackendPort({
    host: DESKTOP_LOOPBACK_HOST,
    startPort,
    requiredHosts: DESKTOP_REQUIRED_PORT_PROBE_HOSTS,
  });
  writeDesktopLogHeader(
    `selected backend port via sequential scan startPort=${startPort} port=${port}`,
  );
  const persistable = shouldPersistDesktopBackendPort({
    servedPort: port,
    preferredPort: startPort,
    persistedPort,
    hasPriorRendererState,
  });
  if (persistable && recordedPort !== port) {
    // Before any window loads this origin: a launch that never reaches
    // readiness must still leave the record its renderer state belongs to.
    try {
      writeDesktopRendererOriginPort(userDataPath, port);
    } catch (error) {
      writeDesktopLogHeader(
        `renderer origin record write failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    }
  }
  if (port !== startPort) {
    // The renderer origin follows the port: localStorage and caches of the
    // usual origin are not visible to this launch.
    writeDesktopLogHeader(
      persistable
        ? `warning: default backend port ${startPort} is in use on a fresh install; remembering port ${port}`
        : `warning: preferred backend port ${startPort} is in use; this launch serves on port ${port} and keeps ${startPort} as the preferred port`,
    );
  }
  return { port, persistable };
}

async function startDesktopComputerUse(): Promise<void> {
  markDesktopStartupPhase("desktop.computer-use.start");
  try {
    const stack = await import("./computerUse/desktopStack.ts");
    markDesktopStartupPhase("desktop.computer-use.loaded");
    registerComputerUseStackIpc = (runtime) => {
      stack.registerComputerUseIpc(runtime, () => mainWindow);
      stack.registerProjectBrowserIpc(runtime.embedded, () => mainWindow);
      // Other environments' localhost in those tabs, through port forwards the tabs hold.
      stack.registerPreviewForwardIpc(runtime.embedded, () => mainWindow);
    };
    computerUseRuntime = new stack.DesktopComputerUseRuntime({
      stateDir: STATE_DIR,
      auditLogPath: Path.join(
        BACKEND_BASE_DIR,
        isDevelopment ? "dev" : "userdata",
        "computer-audit.jsonl",
      ),
      helperPath: Path.join(
        app.isPackaged ? process.resourcesPath : Path.join(__dirname, "../resources"),
        `ryco-computer-use-helper${process.platform === "win32" ? ".exe" : ""}`,
      ),
      extensionPath: app.isPackaged
        ? Path.join(process.resourcesPath, "browser-extension")
        : Path.join(__dirname, "../browser-extension"),
      getWindow: () => mainWindow,
      changed: (state) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send(DESKTOP_COMPUTER_USE_IPC.changed, state);
      },
    });
    await computerUseRuntime.start();
    markDesktopStartupPhase("desktop.computer-use.ready");
  } catch {
    computerUseRuntime?.dispose();
    computerUseRuntime = null;
    writeDesktopLogHeader("Computer-use bridge unavailable; continuing without desktop control.");
  }
}

/**
 * Loads composer window capture (macOS only) beside the backend start. Arming
 * a saved shortcut runs in the background; it only preflights macOS grants.
 */
async function loadDesktopWindowCapture(): Promise<void> {
  if (process.platform !== "darwin") return;
  try {
    const stack = await import("./windowCapture.ts");
    const capture = stack.createDesktopWindowCapture({
      stateDir: STATE_DIR,
      resourcesDir: app.isPackaged ? process.resourcesPath : Path.join(__dirname, "../resources"),
      executablePath: app.getPath("exe"),
      appDisplayName: app.getName(),
      isPackaged: app.isPackaged,
      shortcutRegistry: globalShortcut,
      openExternal: (url) => void shell.openExternal(url),
      send: (channel, payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
      },
      revealWindow: revealOrOpenMainWindow,
    });
    desktopWindowCapture = capture;
    registerWindowCaptureIpc = () =>
      stack.registerWindowCaptureIpc(ipcMain, capture, () => mainWindow);
    // A saved combo another app held may be free once the user switches back.
    app.on("did-become-active", () => capture.retryHeldShortcut());
    void capture.start().catch((error: unknown) => {
      writeDesktopLogHeader(
        `window capture start failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    });
  } catch (error) {
    writeDesktopLogHeader(
      `window capture unavailable message=${sanitizeLogValue(formatErrorMessage(error))}`,
    );
  }
}

/**
 * On a version change, drop the renderer's V8 code-cache entries the new
 * version left stale, so entries for chunks of earlier builds stop
 * accumulating. Chunks the update did not change (the byte-stable vendor
 * groups) keep their entries; an Electron change clears everything (see
 * {@link planRendererCodeCachePrune}). With `bypassHeatCheck` the next run of
 * each changed script refills it at once. The HTTP cache stays: unchanged
 * content-hashed assets remain valid across versions, and Chromium bounds its
 * size itself.
 */
async function pruneRendererCachesOnVersionChange(origin: string): Promise<void> {
  const markerPath = Path.join(app.getPath("userData"), RENDERER_CACHE_VERSION_FILE);
  const [previousRaw, assets] = await Promise.all([
    FS.promises.readFile(markerPath, "utf8").catch(() => null),
    listRendererCodeCachedAssets(),
  ]);
  const previous = parseRendererCodeCacheMarker(previousRaw);
  const plan = planRendererCodeCachePrune(previous, {
    version: app.getVersion(),
    electron: process.versions.electron,
    assets,
    origin,
  });
  try {
    if (plan.prune.kind === "all") {
      await session.defaultSession.clearCodeCaches({});
    } else if (plan.prune.kind === "urls") {
      await session.defaultSession.clearCodeCaches({ urls: [...plan.prune.urls] });
    }
    // Written only after a successful clear, so a failed one is retried.
    if (plan.marker !== null) {
      await FS.promises.writeFile(
        markerPath,
        serializeRendererCodeCacheMarker(plan.marker),
        "utf8",
      );
    }
    if (plan.prune.kind !== "none") {
      writeDesktopLogHeader(
        `renderer code cache pruned for version change from=${sanitizeLogValue(previous?.version ?? "unknown")} to=${app.getVersion()} scope=${plan.prune.kind === "all" ? "all" : `urls:${plan.prune.urls.length}`}`,
      );
    }
  } catch (error) {
    writeDesktopLogHeader(
      `renderer cache prune failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
    );
  }
}

/** The content-hashed scripts this build serves, or null when they cannot be listed. */
async function listRendererCodeCachedAssets(): Promise<string[] | null> {
  const staticDir = resolveDesktopStaticDir();
  if (staticDir === null) return null;
  try {
    const names = await FS.promises.readdir(Path.join(staticDir, "assets"));
    return names.filter(isCodeCachedAsset);
  } catch {
    return null;
  }
}

/** Never let cache maintenance hold up the first app load for long. */
function boundedRendererCacheMaintenance(work: Promise<void>, timeoutMs = 1_500): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Integration that no part of startup waits for. */
/** What the `ryco` command launcher embeds (`desktopCliCommand.ts`). */
function desktopCliCommandEnvironment(): DesktopCliCommandEnvironment {
  return {
    platform: process.platform,
    isPackaged: app.isPackaged && !isDevelopment,
    flavor: DESKTOP_FLAVOR,
    homeDirectory: OS.homedir(),
    rycoHome: BACKEND_BASE_DIR,
    executable: process.execPath,
    backendEntry: resolveBackendEntry(),
    appImage: process.env.APPIMAGE?.trim() || undefined,
    // The login shell's PATH, applied at launch: what a new terminal runs.
    path: process.env.PATH,
  };
}

/** An installed `ryco` command follows the app when it moves or updates. */
function refreshDesktopCliLauncher(): void {
  void import("./desktopCliCommand.ts")
    .then((cli) => cli.refreshDesktopCliLauncher(desktopCliCommandEnvironment()))
    .catch((error: unknown) => {
      writeDesktopLogHeader(
        `ryco command launcher refresh failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    });
}

let ownTeamIdLookup: Promise<ExpectedTeamId> | null = null;

/** What Ryco and Ryco Nightly read to find and open each other (`nightlyHandoff.ts`). */
async function nightlyHandoffEnvironment(): Promise<NightlyHandoffEnvironment> {
  const handoff = await import("./nightlyHandoff.ts");
  ownTeamIdLookup ??= handoff.ownAppTeamId({
    platform: process.platform,
    isPackaged: app.isPackaged,
    executable: process.execPath,
  });
  return {
    platform: process.platform,
    flavor: DESKTOP_FLAVOR,
    homeDirectory: OS.homedir(),
    rycoHome: BACKEND_BASE_DIR,
    nightlyHome:
      DESKTOP_FLAVOR === "nightly"
        ? BACKEND_BASE_DIR
        : resolveDesktopPaths({
            configuredBaseDir: configuredDesktopBaseDir("nightly"),
            isDevelopment: false,
            flavor: "nightly",
          }).backendBaseDir,
    executable: process.execPath,
    env: process.env,
    expectedTeamId: await ownTeamIdLookup,
  };
}

function configureDeferredDesktopIntegration(): void {
  configureApplicationMenu();
  try {
    registerDesktopAuthorizationProtocol();
  } catch (error) {
    writeDesktopLogHeader(
      `authorization protocol registration failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
    );
  }
  setUpdateState(createBaseUpdateState(DESKTOP_UPDATE_CHANNEL, shouldEnableAutoUpdates()));
  setTimeout(() => {
    void ensureAutoUpdaterConfigured().catch((error: unknown) => {
      writeDesktopLogHeader(
        `auto-updater setup failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
      );
    });
  }, AUTO_UPDATE_CONFIGURE_DELAY_MS).unref();
  setTimeout(refreshDesktopCliLauncher, AUTO_UPDATE_CONFIGURE_DELAY_MS).unref();
}

async function bootstrap(): Promise<void> {
  markDesktopStartupPhase("desktop.bootstrap.start");
  warnIfDesktopSettingsUnreadable();
  const configuredBackendPort = resolveConfiguredDesktopBackendPort(readEnv("RYCO_PORT"));
  if (isDevelopment && configuredBackendPort === undefined) {
    discardEarlyDesktopBackend();
    throw new Error("RYCO_PORT is required in desktop development.");
  }
  // The backend is the critical path. Everything its bootstrap envelope needs
  // comes first, in parallel; windows, IPC and the rest follow its start.
  // Computer use feeds the envelope's bridge binding, which the backend reads
  // once at start: it runs beside the port selection and the shell
  // environment, and the envelope waits for whichever ends last. The
  // `desktop.backend.envelope.*` marks show how long that is (tens of ms).
  const computerUseStart = startDesktopComputerUse();
  const windowCaptureLoad = loadDesktopWindowCapture();
  const selectedPort = await selectDesktopBackendPort(configuredBackendPort);
  backendPort = selectedPort.port;
  backendPortPersistable = selectedPort.persistable;
  backendBootstrapToken = Crypto.randomBytes(24).toString("hex");
  if (desktopSettings.serverExposureMode !== DEFAULT_DESKTOP_SETTINGS.serverExposureMode) {
    writeDesktopLogHeader(
      `bootstrap restoring persisted server exposure mode mode=${desktopSettings.serverExposureMode}`,
    );
  }
  const serverExposureState = await applyDesktopServerExposureMode(
    desktopSettings.serverExposureMode,
    {
      persist: desktopSettings.serverExposureMode !== DEFAULT_DESKTOP_SETTINGS.serverExposureMode,
    },
  );
  writeDesktopLogHeader(`bootstrap resolved backend endpoint baseUrl=${backendHttpUrl}`);
  if (app.isPackaged) {
    // Keyed by the renderer origin, known from here on; every app load waits
    // for it (bounded), and none can start before this point.
    rendererCacheMaintenance = boundedRendererCacheMaintenance(
      pruneRendererCachesOnVersionChange(new URL(backendHttpUrl).origin),
    );
  }
  if (serverExposureState.endpointUrl) {
    writeDesktopLogHeader(
      `bootstrap enabled network access endpointUrl=${serverExposureState.endpointUrl}`,
    );
  } else if (desktopSettings.serverExposureMode === "network-accessible") {
    writeDesktopLogHeader(
      "bootstrap fell back to local-only because no advertised network host was available",
    );
  }

  const shellEnvironmentCapture = prepareDesktopShellEnvironmentForBackend();
  if (!isDevelopment && desktopLaunchRecord?.shellEnvironmentApplied !== true) {
    // A launch without a cached shell environment waits for one before the
    // envelope (the early backend loads its modules meanwhile); show the boot
    // window in the meantime.
    ensurePackagedBootstrapWindowOpen("pre-backend-bootstrap");
  }
  await shellEnvironmentCapture;
  markDesktopStartupPhase("desktop.backend.envelope.shell-ready");
  await computerUseStart;
  markDesktopStartupPhase("desktop.backend.envelope.ready");
  startBackend();
  prepareDesktopHostedIdentityResume();
  writeDesktopLogHeader("bootstrap backend start requested");

  registerIpcHandlers();
  if (computerUseRuntime) registerComputerUseStackIpc?.(computerUseRuntime);
  // Loaded beside the backend start; its handlers exist before any window loads.
  await windowCaptureLoad;
  registerWindowCaptureIpc?.();
  forwardSystemResumeToRenderers();
  watchSystemShutdown();
  desktopWorkspaceActivity.attachPower(powerMonitor);
  startDesktopKeepAwake();
  writeDesktopLogHeader("bootstrap ipc handlers registered");
  configureDeferredDesktopIntegration();

  if (isDevelopment) {
    developmentReadinessWatchArmed = true;
    ensureDevelopmentInitialWindowOpen();
    return;
  }

  ensureInitialBackendWindowOpen();
}

/** A shutdown or logout notice: quits in the next moments must not wait for a person. */
const systemShutdownNotice = createSystemShutdownNotice();

const quitGuardRequester = createQuitGuardRequester<Electron.WebContents>({
  send: (contents, request) => {
    if (contents.isDestroyed() || contents.isCrashed()) return false;
    contents.send(DESKTOP_QUIT_GUARD_IPC.request, request);
    return true;
  },
  watchGone: (contents, onGone) => {
    if (contents.isDestroyed() || contents.isCrashed()) {
      onGone();
      return () => undefined;
    }
    const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) onGone();
    };
    contents.once("destroyed", onGone);
    contents.on("render-process-gone", onGone);
    contents.on("did-start-navigation", navigated);
    return () => {
      contents.off("destroyed", onGone);
      contents.off("render-process-gone", onGone);
      contents.off("did-start-navigation", navigated);
    };
  },
});

/** The app window whose renderer can answer: shell reported usable, not crashed or destroyed. */
function findQuitGuardWindow(): { window: BrowserWindow; contents: Electron.WebContents } | null {
  const candidates = [mainWindow, ...appWindows.list()];
  for (const window of candidates) {
    if (!window || window.isDestroyed()) continue;
    const contents = window.webContents;
    if (contents.isDestroyed() || contents.isCrashed() || !appShellUsableContents.has(contents)) {
      continue;
    }
    return { window, contents };
  }
  return null;
}

function logQuitConfirmation(line: string): void {
  writeDesktopLogHeader(line);
  // Only packaged builds keep a desktop log file.
  if (!app.isPackaged) console.info(`[desktop-quit] ${line}`);
}

async function showQuitConfirmationDialog(
  window: BrowserWindow,
  options: QuitDialogOptions,
  signal: AbortSignal,
): Promise<{ response: number; checkboxChecked: boolean }> {
  // Windows ends a session without a before-quit: an open dialog must not hold it.
  const onSessionEnd = () => {
    systemShutdownNotice.mark();
    logQuitConfirmation("system session end received");
    app.quit();
  };
  if (process.platform === "win32") window.once("query-session-end", onSessionEnd);
  try {
    return await dialog.showMessageBox(window, {
      ...options,
      buttons: [...options.buttons],
      signal,
    });
  } finally {
    window.off("query-session-end", onSessionEnd);
  }
}

const quitConfirmation = createRunningChatsQuitConfirmation({
  // Quitting stops chats only on a backend this process owns.
  findTarget: () => (backendProcess === null ? null : findQuitGuardWindow()),
  requester: quitGuardRequester,
  showDialog: showQuitConfirmationDialog,
  reveal: revealWindow,
  appName: APP_DISPLAY_NAME,
  log: logQuitConfirmation,
});

const quitCleanupHandler = createQuitCleanupHandler({
  confirm: quitConfirmation.confirm,
  mustQuitNow: () => isQuitting || updateInstallInFlight || systemShutdownNotice.active(),
  onAbsorbed: quitConfirmation.revealDialog,
  onConfirmError: (error) =>
    logQuitConfirmation(
      `quit confirmation: failed message=${sanitizeLogValue(formatErrorMessage(error))}`,
    ),
  cleanup: () => {
    isQuitting = true;
    discardEarlyDesktopBackend();
    shellEnvironmentAbortController.abort();
    computerUseRuntime?.dispose();
    desktopWindowCapture?.dispose();
    desktopKeepAwake?.dispose();
    backendAgentWork.dispose();
    updateInstallInFlight = false;
    clearUpdateInstallHandoffTimer();
    remoteAppInstaller.dispose();
    writeDesktopLogHeader("before-quit received");
    clearUpdatePollTimer();
    cancelBackendReadinessWait();
    // A relaunch/update already awaits shutdown. Ordinary quit must also
    // keep Electron alive long enough for the bounded force-stop fallback.
    const pending = backendProcess === null ? undefined : stopBackendAndWaitForExit();
    desktopAuthorizationBroker.cancel();
    desktopNativeE2eeHandshakeService?.dispose();
    disposeDesktopWorkspaceSubscription?.();
    disposeDesktopWorkspaceSubscription = null;
    void desktopSshEnvironmentBridge?.dispose().catch(() => undefined);
    restoreStdIoCapture?.();
    return Promise.resolve(pending).then(() => closeDesktopLogs());
  },
  quit: () => app.quit(),
});

app.on("before-quit", quitCleanupHandler);

app
  .whenReady()
  .then(() => {
    handleTerminationSignals();
    if (isDesktopAuthorizationCallbackRelay) {
      setTimeout(() => app.exit(0), 5_000).unref();
      return;
    }
    markDesktopStartupPhase("desktop.ready");
    configureAppIdentityAfterReady();
    holdStartupReveal = wasLaunchedAtLogin({
      platform: process.platform,
      argv: process.argv,
      loginItems: app,
    });
    if (holdStartupReveal) writeDesktopLogHeader("launched at login: window stays in background");
    try {
      desktopLaunchAtLogin.repair();
    } catch (error) {
      logDesktopEvent(`launch at login repair failed message=${formatErrorMessage(error)}`);
    }
    // Before any window: the boot page may load through the ryco:// scheme.
    registerDesktopProtocol();
    // Before any window: only the app's own top frames may use the microphone (dictation).
    installAppPermissionHandlers(session.defaultSession, {
      isAppWindowContents: (contents) => appWindowContents.has(contents),
      isAppDocumentUrl,
    });
    void bootstrap().catch((error) => {
      if (isBackendReadinessAborted(error) && isQuitting) {
        return;
      }
      handleFatalStartupError("bootstrap", error);
    });

    app.on("activate", revealOrOpenMainWindow);
  })
  .catch((error) => {
    handleFatalStartupError("whenReady", error);
  });

// The last app window's `closed` decides whether to quit (`appWindows`); without a listener
// here Electron would quit on every platform once no window at all is left.
app.on("window-all-closed", () => undefined);

// Log only: Chromium restarts a GPU or utility process itself.
app.on("child-process-gone", (_event, details) => {
  if (isQuitting || details.reason === "clean-exit") return;
  logDesktopEvent(
    `child process gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}${details.name ? ` name=${sanitizeLogValue(details.name)}` : ""}`,
  );
});

/**
 * A termination signal quits without asking anyone. Registered once Electron is ready:
 * Electron's own shutdown-signal handler, installed while it starts, replaces any handler
 * installed before and quits through `before-quit` as if a person had asked, so these never
 * ran and a signal could open the running-chats confirmation. A signal before `ready` takes
 * Electron's quit path (or, in the first moments, the default exit, and the backend follows
 * its parent out); no confirmation can open then, as no backend child or usable window exists.
 */
let terminationSignalsHandled = false;
// SIGTERM arrived (a Linux shutdown, or a `kill`): an update armed for quit waits for a later quit.
let terminatedBySignal = false;
function handleTerminationSignals(): void {
  if (terminationSignalsHandled || process.platform === "win32") return;
  terminationSignalsHandled = true;
  process.on("SIGINT", () => {
    if (isQuitting) return;
    isQuitting = true;
    writeDesktopLogHeader("SIGINT received");
    clearUpdatePollTimer();
    cancelBackendReadinessWait();
    void desktopSshEnvironmentBridge?.dispose().catch(() => undefined);
    restoreStdIoCapture?.();
    app.quit();
  });

  process.on("SIGTERM", () => {
    // A Linux shutdown ends apps with SIGTERM: nothing installs at this quit.
    terminatedBySignal = true;
    if (isQuitting) return;
    isQuitting = true;
    writeDesktopLogHeader("SIGTERM received");
    clearUpdatePollTimer();
    void desktopSshEnvironmentBridge?.dispose().catch(() => undefined);
    restoreStdIoCapture?.();
    app.quit();
  });
}
