import { readComputerAuditHistory } from "@ryco/shared/computerAuditHistory";
import {
  computerAppApprovalsPath,
  readComputerAppApprovals,
  removeComputerAppApproval,
} from "@ryco/shared/computerAppApprovals";
import { ComputerGetAuditHistoryInput } from "@ryco/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, statSync } from "node:fs";
import { app, dialog, powerMonitor, shell, systemPreferences, type BrowserWindow } from "electron";
import * as Schema from "effect/Schema";
import {
  ComputerEvent,
  ComputerTurnIntent,
  ThreadId,
  type ComputerApprovedApp,
  type ComputerBetaPreferences,
  type ComputerBetaSetup,
  type ComputerBetaState,
  type ComputerBetaUpdate,
  type ComputerSetupPermission,
  type DesktopAppSnapPermissionKind,
} from "@ryco/contracts";
import type { CuaPreviewTarget } from "@ryco/shared/cuaDriverProtocol";
import { DesktopAppSnapManager } from "../appSnapManager.ts";
import { CuaDriverHost } from "../cuaDriverHost.ts";
import { OriginalCua, originalPreview } from "./originalCua.ts";
import { ComputerFrameTapPool } from "../computerFrameTap.ts";
import { EscapeKillSwitchMonitor } from "../escapeKillSwitchMonitor.ts";
import { registerComputerDesktopLifecycle } from "../computerDesktopLifecycle.ts";
import { DESKTOP_COMPUTER_USE_IPC } from "../desktopIpcChannels.ts";
import { macPrivacySettingsUrl } from "../macAppBundle.ts";
import {
  asNodeSpawn,
  sharedComputerUseGrantRuntime,
  type ComputerUseGrantRuntime,
} from "./permissionTarget.ts";
import { COMPUTER_USE_HELPER_EXECUTABLE } from "@ryco/shared/computerUseHelperApp";
import { record, textArg } from "./native.ts";
import type { ComputerActivityIndicator } from "./activityIndicator.ts";
import { appNameForPid } from "./processAppName.ts";
import {
  ComputerConsentSheets,
  ComputerTaskConsent,
  type ComputerConsentRequest,
  type ComputerConsentShown,
} from "./taskConsent.ts";

/** Computer Use needs these two; Input Monitoring only adds the physical Escape stop. */
const REQUIRED_PERMISSIONS: readonly ComputerSetupPermission[] = [
  "accessibility",
  "screenRecording",
];
const PERMISSIONS = ["accessibility", "inputMonitoring", "screenRecording"] as const;
const SETUP_FILE = "computer-setup.json";
const preferencesSchema = Schema.Struct({
  defaultEnabled: Schema.Boolean,
  codexDefaultEnabled: Schema.optionalKey(Schema.Boolean),
  autoPreview: Schema.Boolean,
  backgroundOnly: Schema.optionalKey(Schema.Boolean),
  previewSize: Schema.Literals(["compact", "large"]),
  cursorColor: Schema.NullOr(Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i))),
});
const defaults: ComputerBetaPreferences = {
  defaultEnabled: false,
  autoPreview: true,
  previewSize: "compact",
  cursorColor: null,
};
interface Task {
  threadId: string;
  turnId: string;
  controller: AbortController;
  consent: ComputerTaskConsent;
  originalMode: "full-access" | "auto" | null;
  temporary: boolean;
  label: string;
  driver?: Promise<OriginalCua>;
}
const taskKey = (task: { threadId: string; turnId: string }) =>
  JSON.stringify([task.threadId, task.turnId]);
const INDICATOR_PREFIX = "cua:";
const indicatorKey = (threadId: string) => `${INDICATOR_PREFIX}${threadId}`;

/** Desktop ownership and presentation only. Tool authority remains server-owned. */
export class DesktopComputerBeta {
  readonly host: CuaDriverHost;
  private catalog?: Promise<Record<string, unknown>[]>;
  private readonly permissions: DesktopAppSnapManager;
  private readonly monitor: EscapeKillSwitchMonitor;
  private readonly taps: ComputerFrameTapPool;
  private readonly hostOptions: ConstructorParameters<typeof CuaDriverHost>[0];
  private readonly getWindow: () => BrowserWindow | null;
  private readonly indicator: ComputerActivityIndicator | undefined;
  private readonly settingsPath: string;
  private readonly setupPath: string;
  private readonly auditLogPath: string;
  private readonly approvalsPath: string;
  private approvedApps: readonly ComputerApprovedApp[] = [];
  private readonly cuaApprovalsPath: string;
  private approvedCuaThreads = new Set<string>();
  private readonly temporaryCuaThreads = new Set<string>();
  /** The build that last had every required grant; a different build missing one is stale. */
  private grantedBuild: string | null = null;
  /** The bundle that had them. Another bundle now holding the grants means Computer Use moved. */
  private grantedBundleId: string | null = null;
  /** The one-time "Computer Use moved to Ryco Computer Use" dialog was shown. */
  private moveNoticeShown = false;
  private readonly build: string;
  private readonly grantBundleId: string;
  private readonly helperApp: boolean;
  private readonly hostHadGrants: () => boolean;
  private preferences: ComputerBetaPreferences = defaults;
  private epoch = randomUUID();
  private readonly generations = new Map<string, number>();
  private readonly tasks = new Map<string, Task>();
  private readonly endedTasks = new Set<string>();
  private readonly visible = new Set<string>();
  private endpoint = "";
  private readonly previewTargets = new Map<
    string,
    { turnId: string; targetId: string; label: string }
  >();
  private error: string | null = null;
  private readonly removeLifecycle: () => void;
  private closed = false;
  /** Consent sheets go up one at a time, so each dialog's lifetime starts when it shows. */
  private readonly consentSheets = new ComputerConsentSheets((request, signal, onShown) =>
    this.showConsent(request, signal, onShown),
  );

  constructor(options: {
    stateDir: string;
    auditLogPath?: string;
    resourcesDir: string;
    getWindow(): BrowserWindow | null;
    /** The shared menu-bar status; it names the app each task uses, never the action. */
    indicator?: ComputerActivityIndicator;
    /** Who holds the grants and how programs that need them start (tests inject it). */
    grants?: ComputerUseGrantRuntime;
    /** Ryco itself still has a grant from before Ryco Computer Use (tests inject it). */
    hostHadGrants?: () => boolean;
  }) {
    this.getWindow = options.getWindow;
    this.indicator = options.indicator;
    this.settingsPath = join(options.stateDir, "computer-beta.json");
    this.auditLogPath = options.auditLogPath ?? join(options.stateDir, "computer-audit.jsonl");
    // The backend owns this file and writes it beside the audit log.
    this.approvalsPath = computerAppApprovalsPath(dirname(this.auditLogPath));
    // Kept out of renderer-writable preferences. Only a native sheet can add a thread.
    this.cuaApprovalsPath = join(options.stateDir, "computer-cua-approvals.json");
    try {
      const ids = Schema.decodeUnknownSync(Schema.Array(ThreadId.check(Schema.isMaxLength(256))))(
        JSON.parse(readFileSync(this.cuaApprovalsPath, "utf8")),
      );
      this.approvedCuaThreads = new Set(ids);
    } catch {
      // Missing or malformed approvals grant nothing.
    }
    this.setupPath = join(options.stateDir, SETUP_FILE);
    try {
      this.preferences = Schema.decodeUnknownSync(preferencesSchema)(
        JSON.parse(readFileSync(this.settingsPath, "utf8")),
      );
    } catch {
      /* Missing or invalid preferences retain disabled defaults. */
    }
    try {
      const saved = JSON.parse(readFileSync(this.setupPath, "utf8")) as {
        grantedBuild?: unknown;
        grantedBundleId?: unknown;
        moveNoticeShown?: unknown;
      };
      if (typeof saved.grantedBuild === "string") this.grantedBuild = saved.grantedBuild;
      if (typeof saved.grantedBundleId === "string") this.grantedBundleId = saved.grantedBundleId;
      this.moveNoticeShown = saved.moveNoticeShown === true;
    } catch {
      /* No build has had every grant yet. */
    }
    const executablePath = app.getPath("exe");
    const grants =
      options.grants ??
      sharedComputerUseGrantRuntime({
        executablePath,
        platform: process.platform,
        appName: app.getName(),
        isPackaged: app.isPackaged,
      });
    const target = grants.target;
    // Every program that needs the grants starts as a child of the bundle that holds them.
    const spawn = asNodeSpawn(grants.spawn);
    this.grantBundleId = target.bundleId;
    this.helperApp = target.helper !== undefined;
    this.hostHadGrants =
      options.hostHadGrants ??
      (() =>
        process.platform === "darwin" &&
        (systemPreferences.isTrustedAccessibilityClient(false) ||
          systemPreferences.getMediaAccessStatus("screen") === "granted"));
    // The grants follow the code identity of the bundle that holds them.
    this.build = buildIdentity(
      target.helper && target.bundlePath
        ? join(target.bundlePath, "Contents", "MacOS", COMPUTER_USE_HELPER_EXECUTABLE)
        : executablePath,
      target.helper?.version ?? app.getVersion(),
    );
    const helperPath = join(options.resourcesDir, "ryco-computer-ui-helper");
    this.permissions = new DesktopAppSnapManager({
      platform: process.platform,
      helperPath,
      ...(spawn ? { spawn } : {}),
      captureDirectory: join(options.stateDir, "computer-captures"),
      // Ryco's own windows, not the helper's: Ryco is never a capture target.
      excludedBundleId: target.hostBundleId,
      appDisplayName: target.displayName,
      ...(target.bundlePath ? { appBundlePath: target.bundlePath } : {}),
      onState: () => this.publishState(),
      onCaptured: () => undefined,
      onError: (error) => {
        this.error = error.message;
        this.publishState();
      },
      openSettingsPane: (pane) => {
        void shell.openExternal(macPrivacySettingsUrl(pane));
      },
    });
    this.taps = new ComputerFrameTapPool({
      helperPath,
      ...(spawn ? { spawn } : {}),
      // The pool only forwards frames of a visible thread's current target.
      onFrame: (frame, target) => {
        const turnId = target.task.turnId;
        if (!turnId || !this.tasks.has(taskKey({ threadId: target.task.threadId, turnId }))) return;
        this.send({
          type: "frame",
          threadId: target.task.threadId,
          turnId,
          targetId: `cua:${target.pid}:${target.windowId}`,
          sequence: frame.seq,
          mimeType: "image/jpeg",
          bytes: frame.jpeg,
        });
      },
      onError: (threadId, error) => {
        const turnId = this.taps.target(threadId)?.task.turnId;
        if (turnId)
          this.send({
            type: "error",
            threadId,
            turnId,
            message: error instanceof Error ? error.message : "Preview unavailable.",
          });
      },
    });
    this.monitor = new EscapeKillSwitchMonitor({
      helperPath,
      ...(spawn ? { spawn } : {}),
      onEscape: () => {
        this.stopOriginal();
        this.host.emergencyStopInput();
      },
      onPhysicalInput: (event) => {
        this.host.physicalInput(event);
      },
      onStateChange: (state) => {
        // Without Input Monitoring the listener is not used, so its state stops nothing.
        if (this.escapeStop() && !state.ready && state.error !== "input_monitor_starting")
          this.stopOriginal();
        if (this.escapeStop()) this.host.inputMonitorStateChanged(state);
        this.publishState();
      },
      onError: (message) => {
        this.error = message;
        this.publishState();
      },
    });
    this.hostOptions = {
      binaryPath: join(options.resourcesDir, "cua-driver", "cua-driver"),
      observerPath: join(options.resourcesDir, "cua-driver", "cua-observer"),
      backgroundOnly: () => this.preferences.backgroundOnly === true,
      // Advisory for the driver's permission report: the bundle that holds the grants.
      bundleId: target.bundleId,
      ...(grants.spawn ? { spawn: grants.spawn } : {}),
      capability: randomBytes(32).toString("base64url"),
      setup: async () => {
        await this.setup();
      },
      checkPermissions: async () => {
        const state = await this.permissions.refreshState(PERMISSIONS);
        return {
          accessibility: state.accessibilityPermission === "granted",
          // Optional: reported only when granted, so a missing grant is never a missing
          // requirement for the backend.
          ...(state.inputMonitoringPermission === "granted" ? { inputMonitoring: true } : {}),
          screenRecording: state.screenRecordingPermission === "granted",
        };
      },
      releaseHeldInput: async () => {
        if (!(await this.permissions.releaseHeldInput()))
          throw new Error("Native input cleanup was not acknowledged.");
      },
      // Without Input Monitoring there is no Escape listener to wait for: the host runs
      // without the physical kill switch, and Stop in chat or the menu bar ends the task.
      inputMonitorState: () => (this.escapeStop() ? this.monitor.state : { ready: true }),
      activateInputMonitor: () => (this.escapeStop() ? this.monitor.activate() : Promise.resolve()),
      onInputMonitorArmedChange: (armed) =>
        this.monitor.setArmed((armed || this.hasOriginal()) && this.escapeStop()),
      cursorStyle: () =>
        this.preferences.cursorColor ? { fill: this.preferences.cursorColor } : null,
      frameTap: {
        update: (target, delivery) => {
          this.taps.setTarget(target);
          if (!target.task.turnId) return;
          this.send({
            type: "target",
            threadId: target.task.threadId,
            turnId: target.task.turnId,
            targetId: `cua:${target.pid}:${target.windowId}`,
            label: target.task.label ?? "Computer",
          });
          this.noteActivity(target, delivery?.foreground === true);
        },
        endTask: async (task) => {
          // The status is per thread: a newer turn of the same thread keeps it.
          if (![...this.tasks.values()].some((live) => live.threadId === task.threadId))
            this.indicator?.end(indicatorKey(task.threadId));
          await this.taps.endTask(task);
        },
        stop: async () => {
          this.indicator?.endAll(INDICATOR_PREFIX);
          await this.taps.stopAll();
        },
        dispose: () => this.taps.dispose(),
      },
    };
    this.host = new CuaDriverHost(this.hostOptions);
    this.removeLifecycle = registerComputerDesktopLifecycle(
      powerMonitor,
      {
        // The backend clears chat approvals given before the interruption; answers here that
        // no request collected yet are dropped too.
        pauseDesktop: (reason) => {
          this.stopOriginal();
          for (const task of this.tasks.values()) task.consent.discardUnclaimedAnswers();
          return this.host.pauseDesktop(reason);
        },
        resumeDesktop: (reason) => this.host.resumeDesktop(reason),
      },
      () => {
        this.error = "Computer input paused after a desktop lifecycle change.";
        this.publishState();
      },
    );
  }
  async start(): Promise<void> {
    if (process.platform === "darwin") this.endpoint = await this.host.listen();
    await this.refreshApprovedApps();
    if (process.platform === "darwin" && this.preferences.defaultEnabled) this.prewarm();
  }
  /**
   * On in every chat: the first send should not pay for a cold permission probe. One check
   * records a complete report; Ryco Computer Use then idles out. The Escape listener starts
   * when a task arms it (input waits for it to report ready) and stops after the last one.
   */
  private prewarm(): void {
    void this.check().catch(() => undefined);
  }
  binding() {
    this.stop();
    this.hostOptions.capability = randomBytes(32).toString("base64url");
    return this.endpoint
      ? { endpoint: this.endpoint, capability: this.hostOptions.capability }
      : undefined;
  }
  state(): ComputerBetaState {
    return {
      supported: process.platform === "darwin",
      preferences: this.preferences,
      targets: [...this.previewTargets].map(([threadId, target]) => ({
        threadId,
        turnId: target.turnId,
        targetId: target.targetId,
        label: target.label,
      })),
      permissions: this.permissions.getState(),
      inputMonitorReady: this.monitor.state.ready,
      setup: this.setupState(),
      approvedApps: this.approvedApps,
      approvedCuaThreadIds: [...this.approvedCuaThreads, ...this.temporaryCuaThreads],
      error: this.error,
    };
  }
  /** Input Monitoring is granted, so the Escape listener guards input. */
  private escapeStop(): boolean {
    return this.permissions.getState().inputMonitoringPermission === "granted";
  }
  private missingPermissions(): ComputerSetupPermission[] {
    const permissions = this.permissions.getState();
    return REQUIRED_PERMISSIONS.filter((key) => permissions[`${key}Permission`] !== "granted");
  }
  /**
   * The required permissions a completed check reported as not granted. A check that timed out
   * or failed leaves a permission unknown, which is not a missing grant.
   */
  private reportedMissingPermissions(): ComputerSetupPermission[] {
    const permissions = this.permissions.getState();
    return REQUIRED_PERMISSIONS.filter((key) => {
      const value = permissions[`${key}Permission`];
      return value !== undefined && value !== "unknown" && value !== "granted";
    });
  }
  /**
   * What blocks a default send: a missing grant a check reported. A permission left unknown
   * (a cold helper start, a timed-out probe) counts as its last reported answer in this session,
   * else as granted once a build of this bundle had every grant; the host still checks the
   * grants before each action.
   */
  private blockingPermissions(): ComputerSetupPermission[] {
    const permissions = this.permissions.getState();
    const grantedBefore =
      this.grantedBuild !== null &&
      (this.grantedBundleId ?? this.grantBundleId) === this.grantBundleId;
    return REQUIRED_PERMISSIONS.filter((key) => {
      const value = permissions[`${key}Permission`];
      if (value !== undefined && value !== "unknown") return value !== "granted";
      const last = this.lastReported.get(key);
      return last !== undefined ? last !== "granted" : !grantedBefore;
    });
  }
  /** Each required permission's last answer from a completed check in this session. */
  private readonly lastReported = new Map<ComputerSetupPermission, "granted" | "missing">();
  private noteReportedPermissions(): void {
    const permissions = this.permissions.getState();
    for (const key of REQUIRED_PERMISSIONS) {
      const value = permissions[`${key}Permission`];
      if (value !== undefined && value !== "unknown")
        this.lastReported.set(key, value === "granted" ? "granted" : "missing");
    }
  }
  private setupState(): ComputerBetaSetup {
    const missing = this.missingPermissions();
    // Only a completed check that reports a grant missing explains it; unknown is not missing.
    const reported = this.reportedMissingPermissions().length > 0;
    const moved = reported && this.movedToHelper();
    return {
      missing,
      escapeStop: this.escapeStop(),
      // A move to Ryco Computer Use is not an old build in the list: it says so instead.
      staleGrant:
        !moved &&
        reported &&
        this.grantedBuild !== null &&
        this.grantedBuild !== this.build &&
        (this.grantedBundleId ?? this.grantBundleId) === this.grantBundleId,
      movedToHelper: moved,
    };
  }
  /**
   * Computer Use had its grants on another bundle (Ryco itself, before Ryco Computer Use): the
   * user granted it once and must allow the helper app once more.
   */
  private movedToHelper(): boolean {
    if (!this.helperApp) return false;
    if (this.grantedBuild !== null)
      // Files from before the helper recorded no bundle: those grants belonged to Ryco.
      return (this.grantedBundleId ?? "") !== this.grantBundleId;
    // Asked once: these read Ryco's own grants, which only the user changes.
    if (this.hostGrantsSeen === undefined)
      try {
        this.hostGrantsSeen = this.hostHadGrants();
      } catch {
        this.hostGrantsSeen = false;
      }
    return this.hostGrantsSeen;
  }
  private hostGrantsSeen: boolean | undefined;
  private saveSetup(): void {
    try {
      writeAtomically(
        this.setupPath,
        JSON.stringify({
          grantedBuild: this.grantedBuild,
          grantedBundleId: this.grantedBundleId,
          moveNoticeShown: this.moveNoticeShown,
        }),
      );
    } catch {
      /* Only the stale-grant and move hints depend on it. */
    }
  }
  /**
   * Once, the first time Computer Use would run after it moved: one line and a way to set it up.
   * Never blocks the send that triggered it.
   */
  private noticeMove(): void {
    if (this.moveNoticeShown || !this.setupState().movedToHelper) return;
    const owner = this.getWindow();
    if (!owner || owner.isDestroyed()) return;
    this.moveNoticeShown = true;
    this.saveSetup();
    const name = this.permissions.getState().appDisplayName || "Ryco Computer Use";
    void dialog
      .showMessageBox(owner, {
        type: "info",
        title: "Computer Use",
        message: `Computer Use now runs as its own app, ${name}.`,
        detail: `Allow ${name} once in System Settings and your agents can use the computer again. You can remove Ryco from those lists.`,
        buttons: ["Later", "Set up"],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
      })
      .then((response) => (response.response === 1 ? this.setup() : undefined))
      .catch(() => undefined);
  }
  /** Remembers the build that had every required grant, to explain a later stale grant. */
  private noteGrantedBuild(): void {
    if (
      this.missingPermissions().length > 0 ||
      (this.grantedBuild === this.build && this.grantedBundleId === this.grantBundleId)
    )
      return;
    this.grantedBuild = this.build;
    this.grantedBundleId = this.grantBundleId;
    this.saveSetup();
  }
  private async refreshApprovedApps(): Promise<void> {
    this.approvedApps = await readComputerAppApprovals(this.approvalsPath);
  }
  /** State for settings, with the always-allowed apps the backend may have added re-read. */
  async currentState(): Promise<ComputerBetaState> {
    await this.refreshApprovedApps();
    return this.state();
  }
  readHistory(input: unknown = {}) {
    return readComputerAuditHistory(
      this.auditLogPath,
      Schema.decodeUnknownSync(ComputerGetAuditHistoryInput)(input),
    );
  }
  private send(update: ComputerBetaUpdate): void {
    if (update.type === "target")
      this.previewTargets.set(update.threadId, {
        turnId: update.turnId,
        targetId: update.targetId,
        label: update.label,
      });
    if (
      update.type === "ended" &&
      this.previewTargets.get(update.threadId)?.turnId === update.turnId
    )
      this.previewTargets.delete(update.threadId);
    const window = this.getWindow();
    if (!this.closed && window && !window.isDestroyed())
      window.webContents.send(DESKTOP_COMPUTER_USE_IPC.betaUpdate, update);
  }
  /** Names the target's app in the menu-bar status while its task is still live. */
  private noteActivity(target: CuaPreviewTarget, foreground: boolean): void {
    const indicator = this.indicator;
    const turnId = target.task.turnId;
    if (!indicator || !turnId) return;
    const key = taskKey({ threadId: target.task.threadId, turnId });
    void appNameForPid(target.pid).then((app) => {
      if (this.closed || !this.tasks.has(key)) return;
      indicator.touch(
        indicatorKey(target.task.threadId),
        app ?? "an app",
        foreground ? "foreground" : "background",
      );
    });
  }
  private publishState(): void {
    if (this.permissions && this.monitor) this.send({ type: "state", state: this.state() });
  }
  async check(): Promise<ComputerBetaState> {
    await Promise.all([this.permissions.refreshState(PERMISSIONS), this.refreshApprovedApps()]);
    this.noteReportedPermissions();
    this.noteGrantedBuild();
    return this.state();
  }
  /** Guides the required permissions that are still missing, Accessibility first. */
  async setup(): Promise<ComputerBetaState> {
    await this.check();
    const missing = this.missingPermissions();
    if (missing.length === 0) return this.state();
    return this.guide(missing);
  }
  /** Guides one permission; Input Monitoring is the optional Escape stop. */
  async setupPermission(permission: DesktopAppSnapPermissionKind): Promise<ComputerBetaState> {
    return this.guide([permission]);
  }
  private async guide(
    permissions: readonly DesktopAppSnapPermissionKind[],
  ): Promise<ComputerBetaState> {
    await this.host.stop();
    await this.permissions.startPermissionSetup(permissions);
    return this.state();
  }
  /** The one Turn on button: available in every chat, then the missing permissions. */
  async turnOn(): Promise<ComputerBetaState> {
    if (!this.preferences.defaultEnabled)
      this.update({ ...this.preferences, defaultEnabled: true });
    return this.setup();
  }
  async revokeApp(key: unknown): Promise<ComputerBetaState> {
    if (typeof key !== "string" || !key || key.length > 256) throw new Error("Unknown app.");
    this.approvedApps = await removeComputerAppApproval(this.approvalsPath, key);
    this.publishState();
    return this.state();
  }
  private saveCuaThreads(ids: Set<string>): void {
    writeAtomically(this.cuaApprovalsPath, JSON.stringify([...ids]));
    this.approvedCuaThreads = ids;
  }
  async revokeCuaThread(threadId: string): Promise<ComputerBetaState> {
    if (this.approvedCuaThreads.has(threadId)) {
      const next = new Set(this.approvedCuaThreads);
      next.delete(threadId);
      this.saveCuaThreads(next);
    } else if (!this.temporaryCuaThreads.delete(threadId)) {
      return this.state();
    }
    this.publishState();
    if ([...this.tasks.values()].some((t) => t.threadId === threadId && t.originalMode === "auto"))
      await this.stopTask(threadId);
    return this.state();
  }
  update(raw: unknown): ComputerBetaState {
    const next = Schema.decodeUnknownSync(preferencesSchema)(raw);
    writeAtomically(this.settingsPath, JSON.stringify(next));
    if (
      this.preferences.defaultEnabled !== next.defaultEnabled ||
      !!this.preferences.backgroundOnly !== !!next.backgroundOnly
    )
      this.stop();
    this.preferences = next;
    this.publishState();
    return this.state();
  }
  private generation(threadId: string): string {
    return `${this.epoch}:${this.generations.get(threadId) ?? 0}:${createHash("sha256").update(threadId).digest("hex")}`;
  }
  /**
   * The intent one send carries. An explicit `/computer-use` task reports what blocks it; a
   * default (every chat) send that cannot use the computer just goes without it.
   */
  async prepare(threadId: string, explicit: boolean): Promise<ComputerTurnIntent | null> {
    if (!explicit && !this.preferences.defaultEnabled) return null;
    if (process.platform !== "darwin") {
      if (!explicit) return null;
      throw new Error("Computer Use beta is available on macOS desktop.");
    }
    await this.check();
    if (!explicit && this.blockingPermissions().length > 0) {
      this.noticeMove();
      return null;
    }
    if (explicit && this.missingPermissions().length > 0) {
      const moved = this.setupState().movedToHelper;
      await this.setup();
      throw new Error(
        moved
          ? `Computer Use now runs as its own app, ${this.permissions.getState().appDisplayName}. Allow it in System Settings, then send your task again. Your prompt has not been sent.`
          : "Complete Computer Use setup, then send your task again. Your prompt has not been sent.",
      );
    }
    if (!existsSync(this.hostOptions.binaryPath)) {
      if (!explicit) return null;
      throw new Error(
        "The Computer driver is missing. Rebuild or reinstall Ryco before sending this task.",
      );
    }
    if (this.escapeStop()) {
      // A default send never waits for the listener: it starts now, and each action still
      // waits for it (the host fences input until it is ready). Only `/computer-use` reports it.
      if (!explicit) {
        void this.monitor.activate(true).catch(() => undefined);
      } else {
        await this.monitor.activate(true);
        if (!this.monitor.state.ready) {
          throw new Error(
            "The Escape listener is not ready. Check Computer Use in Settings and send again.",
          );
        }
      }
    }
    return {
      mode: explicit ? "request" : "chat",
      generation: this.generation(threadId),
      ...(this.originalEnabled() ? { originalCua: true as const } : {}),
    };
  }
  private originalEnabled() {
    return process.platform === "darwin" && !this.preferences.backgroundOnly;
  }
  private hasOriginal() {
    return [...this.tasks.values()].some(
      (task) => task.originalMode && !task.controller.signal.aborted,
    );
  }
  private stopOriginal() {
    for (const task of this.tasks.values())
      if (task.originalMode && !task.controller.signal.aborted) void this.stopTask(task.threadId);
  }
  private launchOriginal(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.originalEnabled() || !this.hostOptions.observerPath)
      throw new Error("Original Cua is disabled.");
    return new OriginalCua(
      this.hostOptions.observerPath,
      signal,
      asNodeSpawn(this.hostOptions.spawn),
    );
  }
  private async originalCatalog() {
    const controller = new AbortController();
    try {
      return await this.launchOriginal(controller.signal).catalog;
    } finally {
      controller.abort();
    }
  }
  private async approveOriginal(task: Task) {
    const owner = this.getWindow();
    if (!owner || owner.isDestroyed()) throw new Error("Ryco window unavailable.");
    if (task.originalMode === "full-access") return;
    if (task.originalMode !== "auto") throw new Error("Not an original Cua turn.");
    if (this.approvedCuaThreads.has(task.threadId) || this.temporaryCuaThreads.has(task.threadId))
      return;
    const signal = task.controller.signal;
    const answer = await dialog.showMessageBox(owner, {
      type: "warning",
      title: "Computer Use",
      message: "Allow Cua Driver to control this Mac?",
      detail: [
        task.label ? `Requested by “${task.label}”` : "",
        "The agent can control apps and browsers, read the clipboard and record the screen. Cua applies its own policy. Ryco’s app and clipboard prompts, target checks and input cleanup are unavailable. Stop ends the task but cannot undo actions.",
        task.temporary
          ? "Approval for this temporary chat lasts until Ryco quits."
          : "You can revoke chat access in Settings → Computer Use.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      buttons: [
        "Cancel",
        "Allow for this task",
        task.temporary ? "Allow for this chat" : "Always allow in this chat",
      ],
      defaultId: 0,
      cancelId: 0,
      signal,
    });
    signal.throwIfAborted();
    if (answer.response === 1) return;
    if (answer.response !== 2) throw new Error("Cua task declined.");
    if (task.temporary) this.temporaryCuaThreads.add(task.threadId);
    else this.saveCuaThreads(new Set(this.approvedCuaThreads).add(task.threadId));
    this.publishState();
  }
  private async startOriginal(task: Task) {
    const signal = task.controller.signal;
    await this.approveOriginal(task);
    signal.throwIfAborted();
    if (this.escapeStop()) await this.monitor.activate();
    signal.throwIfAborted();
    if (this.missingPermissions().length || (this.escapeStop() && !this.monitor.state.ready))
      throw new Error("Check Computer Use permissions.");
    signal.addEventListener(
      "abort",
      () => {
        this.indicator?.end(indicatorKey(task.threadId));
        if (![...this.tasks.values()].some((t) => t !== task)) this.monitor.setArmed(false);
      },
      { once: true },
    );
    const driver = this.launchOriginal(signal);
    await driver.catalog;
    return driver;
  }
  preview(threadId: string, visible: boolean): void {
    if (visible) this.visible.add(threadId);
    else this.visible.delete(threadId);
    this.taps.setVisible(threadId, visible);
  }
  async stopTask(threadId: string): Promise<void> {
    this.generations.set(threadId, (this.generations.get(threadId) ?? 0) + 1);
    for (const [key, task] of this.tasks) {
      if (task.threadId !== threadId) continue;
      task.controller.abort();
      this.tasks.delete(key);
      await this.host.stopTaskByUser({ threadId, turnId: task.turnId });
      this.send({ type: "ended", threadId, turnId: task.turnId });
    }
  }
  stop(): void {
    this.epoch = randomUUID();
    this.generations.clear();
    for (const task of this.tasks.values()) {
      task.controller.abort();
      this.send({ type: "ended", threadId: task.threadId, turnId: task.turnId });
    }
    this.tasks.clear();
    this.indicator?.endAll(INDICATOR_PREFIX);
    void this.host.stop().catch((error: unknown) => {
      this.error = error instanceof Error ? error.message : "Computer stop failed.";
      this.publishState();
    });
  }
  /** Only the authenticated backend calls this, never renderer/model supplied task claims. */
  async request(raw: unknown): Promise<unknown> {
    const input = record(raw);
    const operation = textArg(input, "operation");
    if (operation === "state")
      return {
        ...this.state(),
        visibleThreads: [...this.visible],
        backgroundOnly: this.preferences.backgroundOnly === true,
        // The backend decides foreground use from this: it needs the Escape stop.
        escapeStop: { granted: this.escapeStop(), listener: this.monitor.state },
      };
    const threadId = textArg(input, "threadId", 256);
    if (operation === "originalCatalog") {
      if (!this.originalEnabled() || input.generation !== this.generation(threadId))
        throw new Error("Cua task expired.");
      this.catalog ??= this.originalCatalog().catch((error: unknown) => {
        delete this.catalog;
        throw error;
      });
      return { tools: await this.catalog };
    }
    const turnId = textArg(input, "turnId", 256);
    const key = taskKey({ threadId, turnId });
    if (operation === "end") {
      this.noteEnded(key);
      if (!this.tasks.has(key)) return { ended: true };
    }
    if (operation === "begin") {
      const intent = Schema.decodeUnknownSync(ComputerTurnIntent)(input.intent);
      if (
        this.endedTasks.has(key) ||
        intent.generation !== this.generation(threadId) ||
        (intent.mode === "chat" && !this.preferences.defaultEnabled)
      )
        throw new Error("Computer task expired or was stopped. Send a new request to resume.");
      let originalMode: Task["originalMode"] = null;
      if (input.original === true) {
        if (
          !this.originalEnabled() ||
          !intent.originalCua ||
          (input.runtimeMode !== "auto" && input.runtimeMode !== "full-access")
        )
          throw new Error("This task is not eligible for original Cua.");
        originalMode = input.runtimeMode;
      }
      if (this.tasks.has(key) && this.tasks.get(key)?.originalMode !== originalMode)
        throw new Error("Task driver changed.");
      if (!this.tasks.has(key)) {
        if (
          [...this.tasks.values()].some(
            (task) => task.threadId !== threadId && (originalMode || task.originalMode),
          )
        )
          throw new Error("Finish the current desktop task before using original Cua.");
        // A newer turn of the thread replaces the one before it, which would otherwise stay
        // until the task limit (and keep its menu-bar entry).
        const replaced = [...this.tasks].filter(([, live]) => live.threadId === threadId);
        for (const [replacedKey, live] of replaced) {
          this.noteEnded(replacedKey);
          this.endTask(replacedKey, live);
        }
        if (this.tasks.size >= 64) throw new Error("Too many active Computer tasks.");
        const controller = new AbortController();
        this.tasks.set(key, {
          threadId,
          turnId,
          controller,
          originalMode,
          temporary: input.temporary === true,
          label:
            typeof input.label === "string"
              ? input.label.replace(/\s+/g, " ").trim().slice(0, 100)
              : "",
          consent: new ComputerTaskConsent(this.consentSheets.prompt, controller.signal),
        });
        this.send({ type: "target", threadId, turnId, targetId: "pending", label: "Computer" });
        for (const [, live] of replaced) await this.stopEndedTask(live);
      }
      return { ready: true };
    }
    const task = this.tasks.get(key);
    if (!task || task.controller.signal.aborted)
      throw new Error("Computer task is no longer active.");
    if (operation === "end") {
      this.endTask(key, task);
      await this.stopEndedTask(task);
      return { ended: true };
    }
    if (operation === "originalCall") {
      if (!task.originalMode || !this.originalEnabled())
        throw new Error("Not an original Cua turn.");
      const name = textArg(input, "name", 81);
      const args = record(input.args);
      task.driver ??= this.startOriginal(task);
      const driver = await task.driver;
      task.controller.signal.throwIfAborted();
      if (this.escapeStop() && !this.monitor.state.ready)
        throw new Error("Escape listener unavailable.");
      this.indicator?.touch(indicatorKey(threadId), "Cua Driver", "background");
      const result = await driver.call(name, args);
      task.controller.signal.throwIfAborted();
      const preview = originalPreview(name, result);
      if (preview) {
        const { window, targetId, label, frame } = preview;
        if (window) {
          this.hostOptions.frameTap?.update({ task: { threadId, turnId, label }, ...window });
        } else {
          // clear() detaches the old tap synchronously, before it waits for exit.
          void this.taps.clear(threadId).catch(() => undefined);
          this.send({ type: "target", threadId, turnId, targetId, label });
        }
        if (
          frame &&
          this.visible.has(threadId) &&
          Date.now() - this.taps.frameAt(threadId) >= 1500
        ) {
          this.send({
            type: "frame",
            threadId,
            turnId,
            targetId,
            sequence: 0,
            mimeType: frame.mimeType,
            bytes: Buffer.from(frame.data, "base64"),
          });
        }
      }
      return result;
    }
    if (operation === "consent") {
      const reply = await task.consent.request(consentRequest(input));
      // The backend has just added an always-allowed app; settings lists it.
      if (reply.scope === "always")
        void this.refreshApprovedApps().then(
          () => this.publishState(),
          () => undefined,
        );
      return reply;
    }
    if (operation === "event") {
      const event = Schema.decodeUnknownSync(ComputerEvent)(input.event);
      this.send({ type: "event", event });
      return { visible: this.visible.has(threadId) };
    }
    if (operation === "frame") {
      if (this.visible.has(threadId)) {
        const targetId = textArg(input, "targetId");
        if (typeof input.startedAt !== "number" || input.startedAt < this.taps.changedAt(threadId))
          return { visible: true };
        const target = this.taps.target(threadId);
        if (target && targetId !== `cua:${target.pid}:${target.windowId}`)
          await this.taps.clear(threadId);
        if (this.previewTargets.get(threadId)?.targetId !== targetId)
          this.send({
            type: "target",
            threadId,
            turnId,
            targetId,
            label: targetId.startsWith("browser:") ? "Browser" : "Computer",
          });
        if (
          target?.task.turnId === turnId &&
          targetId === `cua:${target.pid}:${target.windowId}` &&
          Date.now() - this.taps.frameAt(threadId) < 1500
        )
          return { visible: true };
        const data = textArg(input, "data", 6 * 1024 * 1024);
        const mimeType = input.mimeType === "image/jpeg" ? "image/jpeg" : "image/png";
        this.send({
          type: "frame",
          threadId,
          turnId,
          targetId: textArg(input, "targetId"),
          sequence: typeof input.sequence === "number" ? input.sequence : 0,
          mimeType,
          bytes: Buffer.from(data, "base64"),
        });
      }
      return { visible: this.visible.has(threadId) };
    }
    throw new Error("Unknown Computer request.");
  }
  private noteEnded(key: string): void {
    this.endedTasks.add(key);
    while (this.endedTasks.size > 256)
      this.endedTasks.delete(this.endedTasks.values().next().value!);
  }
  /** Retires a task at once; `stopEndedTask` then stops its input and tells the renderer. */
  private endTask(key: string, task: Task): void {
    task.controller.abort();
    this.tasks.delete(key);
  }
  private async stopEndedTask(task: Task): Promise<void> {
    await this.host.stopTaskByUser({ threadId: task.threadId, turnId: task.turnId });
    this.send({ type: "ended", threadId: task.threadId, turnId: task.turnId });
  }
  /** One dialog on the Ryco window; the backend decides what its answer means. */
  private async showConsent(
    request: ComputerConsentRequest,
    signal: AbortSignal,
    onShown: () => void,
  ): Promise<ComputerConsentShown> {
    const owner = this.getWindow();
    if (!owner || owner.isDestroyed()) return "unavailable";
    onShown();
    const stop = this.escapeStop()
      ? "Stop in chat, the menu bar or the Escape key ends the task."
      : "Stop in chat or the menu bar ends the task.";
    if (request.kind === "clipboard") {
      const response = await dialog.showMessageBox(owner, {
        type: "question",
        title: "Allow clipboard access?",
        message: "Allow this task to access your clipboard?",
        detail: stop,
        buttons: ["Don't allow", "Allow"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      });
      return response.response === 1 ? "accept" : "decline";
    }
    const { name, canAlwaysAllow } = request.app;
    const buttons = canAlwaysAllow
      ? ["Don't allow", "Allow for this chat", "Always allow"]
      : ["Don't allow", "Allow for this chat"];
    const response = await dialog.showMessageBox(owner, {
      type: "question",
      title: "Computer Use",
      message: canAlwaysAllow
        ? `Allow Ryco to use ${name}?`
        : `Allow Ryco to use ${name} in this chat?`,
      detail: canAlwaysAllow
        ? `The agent can click, type and read in ${name}. ${stop}`
        : `The agent could not name the app it wants to use. ${stop}`,
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal,
    });
    return response.response === 2 && canAlwaysAllow
      ? "always"
      : response.response === 1
        ? "accept"
        : "decline";
  }
  async dispose(): Promise<void> {
    this.closed = true;
    this.stop();
    this.removeLifecycle();
    this.monitor.dispose();
    this.permissions.dispose();
    await this.host.dispose();
  }
}

/** A build differs when the version or the executable changed (rebuild, update). */
function buildIdentity(executablePath: string, version: string): string {
  try {
    return `${version}:${Math.trunc(statSync(executablePath).mtimeMs)}`;
  } catch {
    return version;
  }
}

function writeAtomically(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, contents, { mode: 0o600 });
  renameSync(temporary, path);
}

/** The bridge's consent request: a clipboard call, or the app an action targets. */
function consentRequest(input: Record<string, unknown>): ComputerConsentRequest {
  if (input.clipboard === true) return { kind: "clipboard" };
  const app = record(input.app);
  const key = textArg(app, "key", 256);
  const name = textArg(app, "name", 256);
  if (!key || !name) throw new Error("Invalid Computer consent app.");
  return { kind: "app", app: { key, name, canAlwaysAllow: app.canAlwaysAllow === true } };
}
