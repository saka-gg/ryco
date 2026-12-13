/**
 * IosSimulatorBackend - the one DeviceBackend implementation today.
 *
 * Split by capability:
 *
 * - Discovery, boot/shutdown, install/launch/openurl, screenshots, and screen
 *   recordings go through `xcrun simctl`, which is public, stable, and needs
 *   no permissions.
 * - Input injection, the accessibility tree, and the video stream need private
 *   CoreSimulator/SimulatorKit APIs, so they go through the native helper
 *   (see `helperClient.ts`), compiled on demand against the user's Xcode.
 *
 * Availability is modelled rather than inferred from errors: the pane renders a
 * checklist (`DeviceAvailability`) instead of a stack trace, so every probe
 * here maps onto exactly one setup step.
 *
 * @module device/IosSimulatorBackend
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants as fsConstants, existsSync } from "node:fs";
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";

import type {
  DeviceAvailability,
  DeviceTestingInput,
  DeviceCapabilityId,
  DeviceDescribeUiResult,
  DeviceDescriptor,
  DeviceGeometry,
  DeviceHardwareButton,
  DeviceInstallAppResult,
  DeviceKeyModifier,
  DeviceLaunchAppResult,
  DeviceOrientation,
  DeviceScreenshotResult,
  DeviceSetupStep,
  DeviceStartRecordingResult,
  DeviceStopRecordingResult,
} from "@ryco/contracts";

import {
  DEVICE_HELPER_BINARY_NAME,
  DEVICE_HELPER_CACHE_SEGMENTS,
  DEVICE_HELPER_SOURCE_DIR_ENV,
  deviceHelperCacheKey,
  readDeviceHelperSourceRevision,
} from "@ryco/shared/deviceHelperCache";

import { planIosTestingAction } from "./iosTestingActions.ts";
import type { DeviceBackendDetail } from "./DeviceBackend.ts";

/** Built by `build.sh` next to the helper; runs inside a simulator. */
const SIM_SETTINGS_TOOL_NAME = "ryco-sim-settings";

import { PNG_SIGNATURE } from "../imageMime.ts";
import { runProcess, type ProcessRunResult } from "../processRunner.ts";
import {
  DeviceBackendError,
  type DeviceBackend,
  type DeviceFrameListener,
  type DeviceKeyEvent,
  type DeviceListOptions,
  type DeviceLogQuery,
  type DeviceLogResult,
  type DeviceScreenshotOptions,
  type DeviceSwipeGesture,
  type DeviceTouchPhase,
} from "./DeviceBackend.ts";
import { readDeviceTypeCatalogue, type DeviceTypeCatalogue } from "./deviceTypeCatalogue.ts";
import {
  availabilityFromProbe,
  capabilityUnavailableMessage,
  parseHelperProbe,
  type HelperInputTransport,
  type HelperProbeResult,
} from "./helperCapabilities.ts";
import { HELPER_METHODS, HelperClient, type DeviceHelperError } from "./helperClient.ts";
import { inputRetryFor, type InputRetry } from "./helperInputErrors.ts";
import {
  SANDBOX_OPT_OUT_ENV,
  sandboxedHelperCommand,
  type HelperSandboxCommand,
} from "./helperSandbox.ts";
import { normalizeUiNode } from "./uiTreeTargeting.ts";

const SIMCTL_TIMEOUT_MS = 30_000;
/**
 * How long one `simctl list devices` answer is reused. Every inventory read
 * asks for availability and then the listing, which ran simctl twice back to
 * back; boot and shutdown drop the cached answer.
 */
const DEVICE_LISTING_REUSE_MS = 2_000;
/** `xcode-select -p` only changes when someone re-points the toolchain. */
const XCODE_SELECT_CACHE_MS = 60_000;
/**
 * A successful `xcodebuild -version` (license accepted, helper cache key) holds
 * for the toolchain it was read from; a re-pointed toolchain reads again.
 */
const XCODE_VERSION_CACHE_MS = 5 * 60_000;
const BOOT_TIMEOUT_MS = 120_000;
const RECORDING_START_TIMEOUT_MS = 10_000;
const RECORDING_STOP_GRACE_MS = 15_000;
const RECORDING_KILL_GRACE_MS = 1_000;
const MAX_RECORDING_STDERR_LENGTH = 64 * 1024;
/** Screenshots are PNG on stdout-adjacent temp files; cap what we will read. */
const MAX_SCREENSHOT_BYTES = 32 * 1024 * 1024;
/**
 * How long a failed helper build answers for itself before it is tried again
 * on the same toolchain. Agent device tools read the accessibility tree
 * around every action, and on a Mac whose helper cannot build each read would
 * otherwise rerun the build (up to five minutes) only to fail the same way. A
 * new Xcode builds at once; a fix that keeps the Xcode is retried after this.
 */
const HELPER_BUILD_RETRY_MS = 60_000;
/**
 * Characters per `text` RPC. The helper paces keystrokes at roughly 36 ms each
 * and every RPC shares a 15 s deadline (13 s of it for input), so a long
 * string sent whole timed out and the retry typed it a second time.
 */
const TEXT_CHUNK_LENGTH = 120;

export const DEVICE_HELPER_CACHE_ROOT = path.join(homedir(), ...DEVICE_HELPER_CACHE_SEGMENTS);

/**
 * Resolve the helper sources in both execution layouts.
 *
 * Source modules live under `src/device`, while tsdown collapses the server into
 * `dist/index.*` and the build copies the helper beside that bundle. Checking
 * the bundled layout first makes packaged desktop and published CLI builds use
 * their staged asset without changing the development path.
 */
export function resolveDeviceHelperSourceDir(
  moduleDirectory: string,
  sourceExists: (candidate: string) => boolean = (candidate) =>
    existsSync(path.join(candidate, "build.sh")),
  configuredDirectory: string | undefined = process.env[DEVICE_HELPER_SOURCE_DIR_ENV],
): string {
  if (configuredDirectory) {
    const external = path.resolve(configuredDirectory);
    if (sourceExists(external)) return external;
  }
  const bundled = path.resolve(moduleDirectory, "device-helper");
  if (sourceExists(bundled)) return bundled;
  return path.resolve(moduleDirectory, "..", "..", "native", "device-helper");
}

export type SpawnRecordingProcess = (
  command: string,
  args: readonly string[],
) => ChildProcessWithoutNullStreams;

export interface IosSimulatorBackendOptions {
  /** Overridden in tests; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Absolute path to `apps/server/native/device-helper`. */
  readonly helperSourceDir?: string;
  readonly helperCacheRoot?: string;
  readonly run?: typeof runProcess;
  readonly makeHelperClient?: (
    binaryPath: string,
    env?: NodeJS.ProcessEnv,
    launch?: HelperSandboxCommand,
  ) => HelperClient;
  /** Keeps the long-lived simctl process controllable in tests. */
  readonly spawnProcess?: SpawnRecordingProcess;
  /** Tests isolate output without changing the user's normal save location. */
  readonly recordingDirectory?: string;
  readonly now?: () => number;
  /** Overridden in tests to exercise DEVELOPER_DIR without mutating process.env. */
  readonly processEnv?: NodeJS.ProcessEnv;
  /** Where the host writes crash reports; tests point it at a temp directory. */
  readonly diagnosticReportsDir?: string;
  /** Test hook: idle time before the helper process stops ({@link HELPER_IDLE_STOP_MS}). */
  readonly helperIdleStopMs?: number;
}

/**
 * The helper process stops after this long without a call while it streams nothing; the next
 * call starts it again and re-attaches (every call re-asserts its attachment anyway).
 */
export const HELPER_IDLE_STOP_MS = 5 * 60_000;

interface ActiveRecording {
  readonly child: ChildProcessWithoutNullStreams;
  readonly path: string;
  startedAt: string;
  stderr: string;
}

interface SimctlDevice {
  readonly udid?: unknown;
  readonly name?: unknown;
  readonly state?: unknown;
  readonly isAvailable?: unknown;
  readonly deviceTypeIdentifier?: unknown;
}

function mapSimctlState(raw: unknown): DeviceDescriptor["state"] {
  switch (String(raw)) {
    case "Booted":
      return "booted";
    case "Booting":
      return "booting";
    case "Shutting Down":
      return "shutting-down";
    default:
      return "shutdown";
  }
}

/** `com.apple.CoreSimulator.SimRuntime.iOS-26-0` -> `iOS 26.0`. */
export function formatRuntimeIdentifier(identifier: string): string {
  const tail = identifier.split(".").pop() ?? identifier;
  const match = /^([A-Za-z]+)-(.+)$/u.exec(tail);
  if (!match) return tail;
  return `${match[1]} ${match[2]!.replace(/-/gu, ".")}`;
}

/**
 * Parse `simctl list devices --json`. Unavailable devices (runtime deleted,
 * profile missing) are dropped: showing them in the picker only produces boots
 * that fail.
 */
export function parseSimctlDevices(
  json: string,
  catalogue: DeviceTypeCatalogue = new Map(),
): readonly DeviceDescriptor[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new DeviceBackendError("Could not parse simctl device list");
  }
  const devicesByRuntime = (parsed as { devices?: unknown }).devices;
  if (typeof devicesByRuntime !== "object" || devicesByRuntime === null) return [];

  const devices: DeviceDescriptor[] = [];
  for (const [runtimeIdentifier, rawList] of Object.entries(
    devicesByRuntime as Record<string, unknown>,
  )) {
    if (!Array.isArray(rawList)) continue;
    const runtime = formatRuntimeIdentifier(runtimeIdentifier);
    for (const raw of rawList as readonly SimctlDevice[]) {
      if (raw.isAvailable === false) continue;
      const udid = typeof raw.udid === "string" ? raw.udid : null;
      const name = typeof raw.name === "string" ? raw.name : null;
      if (!udid || !name) continue;
      const deviceType =
        typeof raw.deviceTypeIdentifier === "string"
          ? catalogue.get(raw.deviceTypeIdentifier)
          : undefined;
      devices.push({
        platform: "ios-simulator",
        udid,
        name,
        runtime,
        state: mapSimctlState(raw.state),
        // Discovery cannot attribute a boot; DeviceManager overrides the ones
        // it booted itself.
        bootSource: "user",
        // Known from the device type profile, so the pane can draw the right
        // chassis the moment a device is picked rather than after it streams.
        ...(deviceType ? { family: deviceType.family, geometry: deviceType.geometry } : {}),
      });
    }
  }
  return devices;
}

/** Whether `xcode-select -p` points at a full Xcode, not the standalone command line tools. */
function isXcodeDeveloperDir(developerDir: string | null): developerDir is string {
  return developerDir !== null && !developerDir.includes("CommandLineTools");
}

export function hasBootableIosRuntime(devices: readonly DeviceDescriptor[]): boolean {
  return devices.length > 0;
}

export async function selectRecordingDirectory(
  candidates: readonly string[],
  fallback: string,
): Promise<string> {
  for (const directory of candidates) {
    const usable = await stat(directory).then(
      async (info) => {
        if (!info.isDirectory()) return false;
        return await access(directory, fsConstants.W_OK).then(
          () => true,
          () => false,
        );
      },
      () => false,
    );
    if (usable) return directory;
  }
  return fallback;
}

export class IosSimulatorBackend implements DeviceBackend {
  readonly platform = "ios-simulator" as const;

  private readonly osPlatform: NodeJS.Platform;
  private readonly helperSourceDir: string;
  private readonly helperCacheRoot: string;
  private readonly run: typeof runProcess;
  private readonly makeHelperClient: (
    binaryPath: string,
    env?: NodeJS.ProcessEnv,
    launch?: HelperSandboxCommand,
  ) => HelperClient;
  /** One warning per backend when the helper runs unconfined. */
  private warnedUnsandboxed = false;
  /** Input transports already logged, so each is named once per backend. */
  private readonly loggedInputTransports = new Set<HelperInputTransport>();
  /** Settles when the last queued helper call has; see serializeHelper. */
  private helperTail: Promise<void> = Promise.resolve();
  /** Helper calls queued or running; the idle stop waits for none. */
  private helperCallsInFlight = 0;
  private helperIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly helperIdleStopMs: number;
  private readonly spawnProcess: SpawnRecordingProcess;
  private readonly recordingDirectoryOverride: string | undefined;
  private readonly now: () => number;
  /** Injected so a test can set DEVELOPER_DIR without touching the real process. */
  private readonly processEnv: NodeJS.ProcessEnv;
  private readonly diagnosticReportsDir: string;
  /** App executables by `udid:bundleId`, for log reads (see `deviceLogs.ts`). */
  private readonly executables = new Map<string, Promise<string>>();

  /** Geometry learned from helper attachments, keyed by udid. */
  private readonly deviceGeometry = new Map<string, DeviceGeometry>();
  /**
   * Screen geometry and product family per device type, read from the installed
   * simulator profiles. Cached for the process lifetime and shared by concurrent
   * callers: it only changes when a runtime is installed, and rebuilding it on
   * every listing would spawn a hundred processes per picker open.
   */
  private deviceTypes: Promise<DeviceTypeCatalogue> | null = null;
  /**
   * Toolchain and listing answers shared by concurrent and back-to-back
   * callers, timed on a monotonic clock (`now` is injectable for file names).
   * Only answers that need no user action are kept: a missing Xcode or an
   * unaccepted license is re-read so the setup checklist sees it change.
   */
  private deviceListing: {
    readonly at: number;
    readonly devices: Promise<readonly DeviceDescriptor[]>;
  } | null = null;
  private xcodeSelect: { readonly at: number; readonly path: Promise<string | null> } | null = null;
  private xcodeVersion: {
    readonly at: number;
    readonly developerDir: string | null;
    readonly result: Promise<ProcessRunResult | null>;
  } | null = null;
  private helper: HelperClient | null = null;
  private helperBuildFailure: string | null = null;
  /** The last failed build, by toolchain key, on the monotonic clock. */
  private failedHelperBuild: {
    readonly key: string;
    readonly at: number;
    readonly message: string;
  } | null = null;
  private helperCompilation: Promise<string> | null = null;
  /** Keyed on the binary so a rebuilt helper is re-probed rather than assumed. */
  private helperProbe: { binaryPath: string; result: HelperProbeResult } | null = null;
  private readonly recordings = new Map<string, ActiveRecording>();
  private readonly recordingStarts = new Map<string, Promise<DeviceStartRecordingResult>>();
  private readonly recordingStops = new Map<string, Promise<DeviceStopRecordingResult>>();
  private readonly reservedRecordingPaths = new Set<string>();
  private disposed = false;
  // Testing commands may outlive awaits in discovery, toolchain resolution or
  // simctl. Lifecycle entry invalidates them before its first asynchronous step.
  private readonly testingLifecycles = new Map<string, { generation: number; pending: number }>();

  private readonly allTestingLifecycle = { generation: 0, pending: 0 };
  /** The last location Ryco set per device, or null once cleared; see `testing`. */
  private readonly appliedLocations = new Map<
    string,
    { readonly latitude: number; readonly longitude: number } | null
  >();

  suspendTesting(udid?: string): () => void {
    const state =
      udid === undefined
        ? this.allTestingLifecycle
        : (this.testingLifecycles.get(udid) ?? { generation: 0, pending: 0 });
    state.generation += 1;
    state.pending += 1;
    if (udid !== undefined) this.testingLifecycles.set(udid, state);
    return () => {
      state.pending -= 1;
    };
  }

  private testingGuard(udid: string): () => void {
    const generation = this.testingLifecycles.get(udid)?.generation ?? 0;
    const allGeneration = this.allTestingLifecycle.generation;
    return () => {
      const current = this.testingLifecycles.get(udid);
      if (
        this.disposed ||
        this.allTestingLifecycle.pending > 0 ||
        this.allTestingLifecycle.generation !== allGeneration ||
        (current?.pending ?? 0) > 0 ||
        (current?.generation ?? 0) !== generation
      ) {
        throw new DeviceBackendError(
          "Simulator testing was superseded by a lifecycle change. Earlier steps may already have applied.",
        );
      }
    };
  }

  constructor(options: IosSimulatorBackendOptions = {}) {
    this.osPlatform = options.platform ?? process.platform;
    this.processEnv = options.processEnv ?? process.env;
    this.helperSourceDir =
      options.helperSourceDir ??
      resolveDeviceHelperSourceDir(
        import.meta.dirname,
        undefined,
        this.processEnv[DEVICE_HELPER_SOURCE_DIR_ENV],
      );
    this.helperCacheRoot = options.helperCacheRoot ?? DEVICE_HELPER_CACHE_ROOT;
    this.run = options.run ?? runProcess;
    this.makeHelperClient =
      options.makeHelperClient ??
      ((binaryPath, env, launch) => new HelperClient({ binaryPath, env, launch }));
    this.spawnProcess =
      options.spawnProcess ??
      ((command, args) => spawn(command, [...args], { stdio: "pipe", windowsHide: true }));
    this.recordingDirectoryOverride = options.recordingDirectory;
    this.now = options.now ?? Date.now;
    this.helperIdleStopMs = options.helperIdleStopMs ?? HELPER_IDLE_STOP_MS;
    this.diagnosticReportsDir =
      options.diagnosticReportsDir ?? path.join(homedir(), "Library", "Logs", "DiagnosticReports");
  }

  // ── Availability ───────────────────────────────────────────────────

  async availability(): Promise<DeviceAvailability> {
    if (this.osPlatform !== "darwin") {
      return { kind: "unsupported-platform", platform: this.osPlatform };
    }
    if (this.helperBuildFailure !== null) {
      return { kind: "helper-unavailable", message: this.helperBuildFailure };
    }

    const steps: DeviceSetupStep[] = [];
    const developerDir = await this.xcodeSelectPath();
    const xcodeInstalled = isXcodeDeveloperDir(developerDir);
    steps.push({
      id: "install-xcode",
      label: "Install Xcode",
      done: xcodeInstalled,
      detail: xcodeInstalled ? undefined : "Install Xcode from the App Store, then open it once.",
    });
    steps.push({
      id: "select-xcode-command-line-tools",
      label: "Point the command line tools at Xcode",
      done: xcodeInstalled,
      detail: xcodeInstalled
        ? undefined
        : "sudo xcode-select -s /Applications/Xcode.app/Contents/Developer",
    });

    const licenseAccepted = xcodeInstalled ? await this.xcodeLicenseAccepted() : false;
    steps.push({
      id: "accept-xcode-license",
      label: "Accept the Xcode license",
      done: licenseAccepted,
      detail: licenseAccepted ? undefined : "sudo xcodebuild -license accept",
    });

    const devices = licenseAccepted ? await this.listDevicesUnchecked() : [];
    const hasSimulator = hasBootableIosRuntime(devices);
    // A runtime with no simulator is a different fix from no runtime at all.
    const runtimeInstalled =
      hasSimulator || (licenseAccepted && (await this.iosRuntimeInstalled()));
    steps.push({
      id: "install-ios-runtime",
      label: "Install an iOS simulator runtime",
      done: runtimeInstalled,
      detail: runtimeInstalled
        ? undefined
        : "Install one in Xcode › Settings › Components, or run: xcodebuild -downloadPlatform iOS",
    });
    if (runtimeInstalled && !hasSimulator) {
      steps.push({
        id: "create-ios-simulator",
        label: "Create an iOS simulator",
        done: false,
        detail:
          'A runtime is installed but no simulator uses it. Add one in Xcode › Window › Devices and Simulators, or run: xcrun simctl create "iPhone" "iPhone 17"',
      });
    }

    // The helper is only built at first attach, so this step reports the cache
    // rather than forcing a compile during a routine availability probe.
    const helperBuilt = hasSimulator ? await this.cachedHelperPath().then(Boolean) : false;
    steps.push({
      id: "build-device-helper",
      label: "Build the Ryco device helper",
      done: helperBuilt,
      detail: helperBuilt ? undefined : "Built automatically the first time you attach a device.",
    });

    if (!steps.every((step) => step.done)) {
      return { kind: "setup-required", steps };
    }

    // Setup is complete, so the remaining question is whether the private
    // symbols the helper needs still exist on this Xcode. A failure there is
    // degraded, not setup-required: nothing is left for the user to install.
    const probe = await this.probeHelperCapabilities();
    return probe === null ? { kind: "available" } : availabilityFromProbe(probe);
  }

  /**
   * Run the built helper's per-capability preflight.
   *
   * Cached for the process lifetime, keyed on the helper binary path: a new
   * selected Xcode or new helper sources produce a different cache key and
   * therefore a different path. The one input it cannot see is the system-wide
   * CoreSimulator, which picks the input transport: installing a newer Xcode
   * while the server runs upgrades it under the same path. The helper itself
   * chooses the transport at each attach, so input follows the new
   * CoreSimulator at once; only the cached `inputTransport` (and with it the
   * symbols `hid` was checked against) stays stale until the next restart.
   * Returns null when no helper is built yet, since there is nothing to probe.
   */
  private async probeHelperCapabilities(): Promise<HelperProbeResult | null> {
    const binaryPath = await this.cachedHelperPath();
    if (binaryPath === null) return null;
    if (this.helperProbe?.binaryPath === binaryPath) return this.helperProbe.result;

    // Confined exactly like the real run: a preflight under looser privileges
    // would report capabilities the sandboxed helper cannot actually deliver.
    const env = await this.toolchainEnv();
    const launch = await this.sandboxFor([binaryPath, "--probe"], env);
    const result = await this.run(launch.command, [...launch.args], {
      timeoutMs: 30_000,
      allowNonZeroExit: true,
      env,
    }).catch(() => null);

    // A helper that will not launch is reported through the same shape, so
    // callers have one path to handle rather than two.
    const probe: HelperProbeResult =
      result === null
        ? {
            ok: false,
            capabilities: [],
            toolchain: undefined,
            error: "The device helper could not be launched.",
          }
        : parseHelperProbe(result.stdout);

    this.helperProbe = { binaryPath, result: probe };
    return probe;
  }

  /**
   * Throw when `capability` is broken on this machine, naming it and the Xcode
   * it broke on. Operations backed by a working capability never call this, so
   * one missing symbol cannot take the rest of the pane down.
   */
  async assertCapability(capability: DeviceCapabilityId): Promise<void> {
    const probe = await this.probeHelperCapabilities();
    if (probe === null) return;
    const status = probe.capabilities.find((entry) => entry.id === capability);
    if (!status || status.ok) return;
    const message = capabilityUnavailableMessage(status, probe.toolchain);
    if (capability !== "hid" || probe.inputTransport !== "dtuhid") {
      throw new DeviceBackendError(message);
    }
    // Name the path that failed: on Xcode 27 the symbols checked are the
    // dtuhidd ones, not the Indigo builders a reader may expect.
    const sentence = message.endsWith(".") ? message.slice(0, -1) : message;
    throw new DeviceBackendError(`${sentence} (dtuhidd input transport).`);
  }

  /** Logs which transport carries input, once per transport per backend. */
  private noteInputTransport(transport: HelperInputTransport | null | undefined): void {
    if (!transport || this.loggedInputTransports.has(transport)) return;
    this.loggedInputTransports.add(transport);
    console.info(`[device] iOS Simulator input goes through ${transport} on this Xcode`);
  }

  // ── Discovery and lifecycle ────────────────────────────────────────

  async listDevices(options: DeviceListOptions = {}): Promise<readonly DeviceDescriptor[]> {
    const devices = await this.listDevicesUnchecked();
    return options.includeShutdown === true
      ? devices
      : devices.filter((device) => device.state !== "shutdown");
  }

  async boot(udid: string): Promise<DeviceDescriptor> {
    const finish = this.suspendTesting(udid);
    this.appliedLocations.delete(udid);
    try {
      const result = await this.simctl(["boot", udid], { timeoutMs: BOOT_TIMEOUT_MS });
      // Booting an already-booted device is success, not failure: the pane and an
      // agent can race on the same device and neither should see an error.
      if (result.code !== 0 && !/current state: Booted/iu.test(result.stderr)) {
        throw this.simctlError("boot", result);
      }
      await this.simctl(["bootstatus", udid], { timeoutMs: BOOT_TIMEOUT_MS });
      const devices = await this.listDevicesUnchecked({ fresh: true });
      const device = devices.find((candidate) => candidate.udid === udid);
      if (!device) throw new DeviceBackendError(`Device ${udid} disappeared after boot`);
      return { ...device, state: "booted" };
    } finally {
      finish();
    }
  }

  async shutdown(udid: string): Promise<void> {
    const finish = this.suspendTesting(udid);
    this.appliedLocations.delete(udid);
    try {
      await this.stopRecordingForLifecycle(udid);
      await this.detachStream(udid);
      // The helper outlives the simulator, and its attachment holds a display
      // descriptor bound to this boot. Dropping it here means the next attach
      // rebinds instead of reusing a descriptor whose framebuffer is gone.
      this.helper?.invalidateAttachment(udid);
      const result = await this.simctl(["shutdown", udid]);
      this.deviceListing = null;
      if (result.code !== 0 && !/current state: Shutdown/iu.test(result.stderr)) {
        throw this.simctlError("shutdown", result);
      }
    } finally {
      finish();
    }
  }

  async install(udid: string, appPath: string): Promise<DeviceInstallAppResult> {
    const bundleId = await this.readBundleIdentifier(appPath);
    const result = await this.simctl(["install", udid, appPath]);
    if (result.code !== 0) throw this.simctlError("install", result);
    return { udid, bundleId };
  }

  async launch(
    udid: string,
    bundleId: string,
    launchArguments: readonly string[] = [],
  ): Promise<DeviceLaunchAppResult> {
    const result = await this.simctl(["launch", udid, bundleId, ...launchArguments]);
    if (result.code !== 0) throw this.simctlError("launch", result);
    // `simctl launch` prints `<bundleId>: <pid>`.
    const match = /:\s*(\d+)\s*$/u.exec(result.stdout.trim());
    return { udid, bundleId, pid: match ? Number.parseInt(match[1]!, 10) : null };
  }

  async testing(input: DeviceTestingInput): Promise<void> {
    const commands = planIosTestingAction(input);
    const simSettings = commands.some((command) => command.simSettings)
      ? await this.simSettingsTool()
      : null;
    const assertCurrent = this.testingGuard(input.udid);
    assertCurrent();
    // Never boot or attach implicitly: testing must not acquire boot ownership.
    const devices = await this.listDevices({ includeShutdown: true });
    if (!devices.some((device) => device.udid === input.udid && device.state === "booted")) {
      throw new DeviceBackendError("Testing requires the selected simulator to be booted.");
    }
    for (const command of commands) {
      assertCurrent();
      const args =
        command.simSettings && simSettings
          ? ["spawn", input.udid, simSettings, ...command.args]
          : command.args;
      const result = await this.simctl(args, { stdin: command.stdin, assertCurrent });
      assertCurrent();
      if (result.code === 69 && command.simSettings) {
        throw new DeviceBackendError(`This simulator runtime does not support ${command.label}.`);
      }
      if (
        result.code !== 0 &&
        input.action.type === "terminate-app" &&
        /found nothing to terminate|not running/iu.test(result.stderr)
      ) {
        throw new DeviceBackendError(`${input.action.bundleId} is not running.`);
      }
      if (
        result.code !== 0 &&
        input.action.type === "push" &&
        /not authorized/iu.test(result.stderr)
      ) {
        throw new DeviceBackendError(
          `${input.action.bundleId} has not allowed notifications. Allow them in the app, then send the push again.`,
        );
      }
      if (result.timedOut || result.code !== 0) {
        // Do not echo subprocess output: it can contain the supplied push payload.
        throw new DeviceBackendError(
          `Simulator ${command.label} failed. Earlier preset steps may already have applied. Check runtime support and the target app.`,
        );
      }
    }
    // Simulators cannot report their simulated location, so the drawer shows
    // the last one Ryco set, labelled as such.
    if (input.action.type === "location") {
      this.appliedLocations.set(input.udid, {
        latitude: input.action.latitude,
        longitude: input.action.longitude,
      });
    } else if (input.action.type === "clear-location") {
      this.appliedLocations.set(input.udid, null);
    }
  }

  /**
   * Ryco's `ryco-sim-settings`, built beside the helper from its sources. It
   * exists once a device has been attached, which the drawer requires; this
   * never builds anything.
   */
  private async simSettingsTool(): Promise<string> {
    const helper = await this.cachedHelperPath();
    const tool = helper ? path.join(path.dirname(helper), SIM_SETTINGS_TOOL_NAME) : null;
    const exists =
      tool !== null &&
      (await stat(tool).then(
        () => true,
        () => false,
      ));
    if (!exists || tool === null) {
      throw new DeviceBackendError(
        "The simulator settings tool was not built with this Xcode. Accessibility switches other than Increase Contrast are unavailable.",
      );
    }
    return tool;
  }

  /** The drawer's read-back: settings, the foreground app and its permissions. */
  async detail(
    udid: string,
    options: { readonly bundleId?: string | undefined } = {},
  ): Promise<DeviceBackendDetail> {
    // Loaded here so the read-back stays off the server's boot graph.
    const { readIosDeviceDetail } = await import("./iosDeviceDetail.ts");
    return readIosDeviceDetail(
      {
        simctl: (args) => this.simctl(args),
        simSettingsTool: () => this.simSettingsTool(),
        foregroundPid: async () => {
          // Only a helper already bound to this device: a read never attaches.
          if (this.helper?.attachedDevice?.udid !== udid) return null;
          const result = await this.serializeHelper(async () => {
            // Checked again in turn: the idle stop may have ended the helper meanwhile.
            const helper = this.helper;
            if (helper?.attachedDevice?.udid !== udid) return undefined;
            return this.helperRequest(helper, HELPER_METHODS.describeUi, { maxDepth: 0 });
          });
          if (result === undefined) return null;
          const tree = (result as { tree?: { pid?: unknown; label?: unknown } } | null)?.tree;
          return {
            pid: typeof tree?.pid === "number" ? tree.pid : null,
            label: typeof tree?.label === "string" ? tree.label : null,
          };
        },
        appliedLocation: this.appliedLocations.has(udid)
          ? (this.appliedLocations.get(udid) ?? null)
          : undefined,
        dataDirectory: path.join(
          homedir(),
          "Library",
          "Developer",
          "CoreSimulator",
          "Devices",
          udid,
          "data",
        ),
        run: this.run,
      },
      udid,
      options.bundleId,
    );
  }

  async readLogs(udid: string, query: DeviceLogQuery): Promise<DeviceLogResult> {
    // Loaded here so log reading stays off the server's boot graph.
    const { readSimulatorLogs } = await import("./deviceLogs.ts");
    return readSimulatorLogs(
      {
        simctl: (args, timeoutMs) => this.simctl(args, { timeoutMs }),
        simctlError: (action, result) => this.simctlError(action, result),
        diagnosticReportsDir: this.diagnosticReportsDir,
        now: this.now,
        executables: this.executables,
      },
      udid,
      query,
    );
  }

  async openUrl(udid: string, url: string): Promise<void> {
    const result = await this.simctl(["openurl", udid, url]);
    if (result.code !== 0) throw this.simctlError("openurl", result);
  }

  async screenshot(
    udid: string,
    options: DeviceScreenshotOptions = {},
  ): Promise<DeviceScreenshotResult> {
    // Captured to a temp file either way, because `simctl io screenshot` only
    // writes to a path. When the caller wants it kept, it is moved next to the
    // recordings afterwards rather than captured somewhere different. A kept
    // capture stays PNG; JPEG is for previews that only want the bytes small.
    const jpeg = options.format === "jpeg" && options.save !== true;
    const directory = await mkdtemp(path.join(tmpdir(), "ryco-device-"));
    const file = path.join(directory, jpeg ? "screenshot.jpg" : "screenshot.png");
    try {
      const result = await this.simctl([
        "io",
        udid,
        "screenshot",
        ...(jpeg ? ["--type=jpeg"] : []),
        file,
      ]);
      if (result.code !== 0) throw this.simctlError("screenshot", result);
      const info = await stat(file);
      if (info.size > MAX_SCREENSHOT_BYTES) {
        throw new DeviceBackendError("Screenshot exceeded the maximum supported size");
      }
      const bytes = await readFile(file);
      // The JPEG reader loads with the first JPEG capture: hosted previews only.
      const dimensions = jpeg
        ? (await import("../jpegHeader.ts")).jpegDimensions(bytes)
        : readPngDimensions(bytes);
      const savedPath = options.save === true ? await this.saveScreenshotFile(udid, bytes) : null;
      return {
        ...(savedPath ? { path: savedPath } : {}),
        udid,
        name: `simulator-${udid}.${jpeg ? "jpg" : "png"}`,
        mimeType: jpeg ? "image/jpeg" : "image/png",
        width: dimensions?.width ?? 1,
        height: dimensions?.height ?? 1,
        sizeBytes: bytes.byteLength,
        bytesBase64: bytes.toString("base64"),
        capturedAt: new Date().toISOString(),
      };
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Keep a screenshot where the user will find it: the same Desktop/Downloads
   * directory recordings go to, named the same way, so one button's output does
   * not land somewhere different from the other's.
   */
  private async saveScreenshotFile(udid: string, bytes: Buffer): Promise<string> {
    const devices = await this.listDevicesUnchecked();
    const deviceName = devices.find((device) => device.udid === udid)?.name ?? udid;
    const target = await this.nextCapturePath(
      deviceName,
      new Date(this.now()).toISOString(),
      "png",
    );
    try {
      await writeFile(target, bytes);
      return target;
    } finally {
      // The reservation only guards against two captures in the same
      // millisecond choosing one name; the file on disk owns it from here.
      this.reservedRecordingPaths.delete(target);
    }
  }

  async startRecording(udid: string): Promise<DeviceStartRecordingResult> {
    if (this.disposed) throw new DeviceBackendError("The iOS simulator backend is disposed");
    if (this.recordings.has(udid) || this.recordingStarts.has(udid)) {
      throw new DeviceBackendError(`Device ${udid} is already recording`);
    }

    const starting = this.startRecordingProcess(udid);
    this.recordingStarts.set(udid, starting);
    try {
      return await starting;
    } finally {
      if (this.recordingStarts.get(udid) === starting) this.recordingStarts.delete(udid);
    }
  }

  async stopRecording(udid: string): Promise<DeviceStopRecordingResult> {
    const stopping = this.recordingStops.get(udid);
    if (stopping) return await stopping;

    const starting = this.recordingStarts.get(udid);
    if (starting) await starting;
    const resumedStopping = this.recordingStops.get(udid);
    if (resumedStopping) return await resumedStopping;
    const recording = this.recordings.get(udid);
    if (!recording) throw new DeviceBackendError(`Device ${udid} is not recording`);

    const pending = this.finishRecording(udid, recording);
    this.recordingStops.set(udid, pending);
    try {
      return await pending;
    } finally {
      if (this.recordingStops.get(udid) === pending) this.recordingStops.delete(udid);
    }
  }

  // ── Helper-backed capabilities ─────────────────────────────────────
  //
  // Each operation asserts only the capability it actually needs, so a symbol
  // Apple moved in one area cannot disable the others. Screenshots and screen
  // recordings are absent from this list on purpose: both run on public
  // `simctl io`, so they survive even a completely broken framebuffer path.

  /**
   * Send one HID injection, rebinding the helper's input client if the first
   * attempt was accepted but never reached the guest.
   *
   * The helper's HID client is bound to one boot of one simulator. When it goes
   * stale (the app under test relaunched, the device was rebooted outside
   * Ryco, SimulatorKit dropped the connection) the injection silently
   * vanishes. The helper now reports that instead of acking it, and a forced
   * re-attach rebuilds the client, so the retry lands on a live one.
   *
   * Only an operation the helper says sent nothing ("nothing was sent:") is
   * repeated, and how is decided by `inputRetryFor`: replaying a partially
   * delivered one would type text twice or repeat half a gesture. The rule is
   * per helper RPC. A caller that builds on it (agent tools, the pane) sees
   * "nothing was sent" only when its whole call sent nothing; `typeText`
   * rewords a failure after its first chunk (see `partlyTypedError`).
   */
  private async injectInput(
    udid: string,
    method: string,
    buildParams: (helper: HelperClient) => Record<string, unknown>,
  ): Promise<unknown> {
    await this.assertCapability("hid");
    const helper = await this.attachedHelper(udid);
    let retry: InputRetry = "none";
    try {
      return await this.helperRequest(helper, method, buildParams(helper));
    } catch (error) {
      retry = inputRetryFor(error, helper.attachedDevice?.inputTransport);
      if (retry === "none") throw error;
    }
    const target =
      retry === "same-attachment" ? helper : await this.attachedHelper(udid, { force: true });
    return await this.helperRequest(target, method, buildParams(target));
  }

  /**
   * Runs one call that binds the helper at a time, for every device, in call
   * order. The helper holds one attachment and its input and read methods take
   * no udid, so an attach for another device between a call's attach and its
   * request sends that request to the wrong simulator. `typeText` also spans
   * one helper RPC per chunk and a key chord one per key; without this a pane
   * tap or another thread's input could land between them, and the rest of
   * the text would go to whatever has focus by then. The helper's own queue
   * only serializes single RPCs. Waiting here also keeps a queued call's 15 s
   * request timer from starting before its turn.
   */
  private async serializeHelper<A>(operation: () => Promise<A>): Promise<A> {
    this.clearHelperIdleTimer();
    this.helperCallsInFlight += 1;
    const result = this.helperTail.then(operation);
    this.helperTail = result.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await result;
    } finally {
      this.helperCallsInFlight -= 1;
      this.armHelperIdleStop();
    }
  }

  private clearHelperIdleTimer(): void {
    if (this.helperIdleTimer !== null) clearTimeout(this.helperIdleTimer);
    this.helperIdleTimer = null;
  }

  /** Starts the idle countdown once no call is pending and the helper streams nothing. */
  private armHelperIdleStop(): void {
    this.clearHelperIdleTimer();
    if (this.disposed || this.helperCallsInFlight > 0) return;
    if (this.helper === null || this.helper.streaming === true) return;
    const timer = setTimeout(() => {
      if (this.helperIdleTimer !== timer) return;
      this.helperIdleTimer = null;
      void this.stopIdleHelper();
    }, this.helperIdleStopMs);
    timer.unref?.();
    this.helperIdleTimer = timer;
  }

  /** Queued behind any call, so it never stops a helper a call is about to use. */
  private async stopIdleHelper(): Promise<void> {
    const stop = this.helperTail.then(async () => {
      const helper = this.helper;
      if (this.disposed || this.helperCallsInFlight > 0 || helper === null) return;
      if (helper.streaming === true) return;
      this.helper = null;
      await helper.dispose().catch(() => undefined);
    });
    this.helperTail = stop.then(
      () => undefined,
      () => undefined,
    );
    await this.helperTail;
  }

  async tap(udid: string, x: number, y: number): Promise<void> {
    await this.serializeHelper(() =>
      this.injectInput(udid, HELPER_METHODS.tap, (helper) => helper.normalize(x, y)),
    );
  }

  async swipe(udid: string, gesture: DeviceSwipeGesture): Promise<void> {
    await this.serializeHelper(() =>
      this.injectInput(udid, HELPER_METHODS.swipe, (helper) => {
        const start = helper.normalize(gesture.fromX, gesture.fromY);
        const end = helper.normalize(gesture.toX, gesture.toY);
        return {
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          durationMs: gesture.durationMs,
        };
      }),
    );
  }

  /**
   * Types `text` in chunks of at most TEXT_CHUNK_LENGTH characters, in order,
   * with no other input to the device in between. A failure stops at that
   * chunk. If it is the first, the helper's error stands; after that the call
   * was partially delivered whatever the helper says about the failed chunk,
   * so the error says how much was typed and not to replay it whole.
   */
  async typeText(udid: string, text: string): Promise<void> {
    await this.serializeHelper(async () => {
      let typed = "";
      for (const chunk of textChunks(text, TEXT_CHUNK_LENGTH)) {
        try {
          await this.injectInput(udid, HELPER_METHODS.text, () => ({ text: chunk }));
        } catch (error) {
          if (typed.length === 0) throw error;
          throw partlyTypedError(error, typed, text, chunk);
        }
        typed += chunk;
      }
    });
  }

  async keyEvent(udid: string, event: DeviceKeyEvent): Promise<void> {
    // The helper takes one USB HID usage per call and tracks held modifiers
    // itself, so a chord is sent as its modifier keys around the main key,
    // with no other input in between.
    await this.serializeHelper(async () => {
      for (const modifier of event.modifiers) {
        const usage = HID_MODIFIER_USAGES[modifier];
        if (usage === undefined) continue;
        await this.injectInput(udid, HELPER_METHODS.key, () => ({
          usage,
          phase: event.direction,
        }));
      }
      await this.injectInput(udid, HELPER_METHODS.key, () => ({
        usage: event.keyCode,
        phase: event.direction,
      }));
    });
  }

  /**
   * One phase of the pane's live touch. A move the helper says it sent nothing
   * of is retried like any other injection (`injectInput`); a partial failure
   * surfaces, and the caller ends the gesture instead of replaying it.
   */
  async touch(udid: string, phase: DeviceTouchPhase, x: number, y: number): Promise<void> {
    await this.serializeHelper(() =>
      this.injectInput(udid, HELPER_METHODS.touch, (helper) => ({
        phase,
        ...helper.normalize(x, y),
      })),
    );
  }

  /**
   * Paste `text` where the device's focus is: put it on the device's
   * pasteboard, then press Command-V.
   *
   * Typing it key by key would go through US key positions, and the guest
   * reads keys with its own hardware layout (a German simulator types "z" for
   * "y" and "„" for "@"); the pasteboard carries any Unicode exactly and
   * lands in one step. simctl reads stdin in the process locale, so UTF-8 is
   * set explicitly. Like any paste it replaces the device's pasteboard.
   */
  async paste(udid: string, text: string): Promise<void> {
    await this.serializeHelper(async () => {
      const copied = await this.simctl(["pbcopy", udid], {
        stdin: text,
        env: { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      });
      if (copied.code !== 0) throw this.simctlError("pbcopy", copied);
      const press = (usage: number, phase: "down" | "up") =>
        this.injectInput(udid, HELPER_METHODS.key, () => ({ usage, phase }));
      await press(HID_COMMAND_USAGE, "down");
      try {
        await press(HID_V_USAGE, "down");
        await press(HID_V_USAGE, "up");
      } finally {
        await press(HID_COMMAND_USAGE, "up").catch(() => undefined);
      }
    });
  }

  /**
   * Turn the device with the GraphicsServices orientation event Simulator.app
   * itself sends (see the helper's Orientation.swift). It works on a headless
   * boot; the framebuffer stays portrait and the guest turns its interface.
   */
  async setOrientation(udid: string, orientation: DeviceOrientation): Promise<void> {
    await this.serializeHelper(async () => {
      await this.helperRequest(await this.attachedHelper(udid), HELPER_METHODS.orientation, {
        orientation,
      });
    });
  }

  async pressButton(udid: string, button: DeviceHardwareButton): Promise<void> {
    if (button === "back" || button === "recents") {
      throw new DeviceBackendError(
        "Back and Recents buttons are only available on Android emulators.",
      );
    }
    if (button === "rotate") {
      // Rotation is not a HID button. The manager turns `rotate` into
      // `setOrientation`, since only it knows the current orientation.
      throw new DeviceBackendError("Rotate the device with setOrientation.");
    }
    await this.assertCapability("hid");
    await this.serializeHelper(() =>
      this.injectInput(udid, HELPER_METHODS.button, () => ({ name: button })),
    );
  }

  async describeUi(udid: string): Promise<DeviceDescribeUiResult> {
    await this.assertCapability("accessibility");
    const result = await this.serializeHelper(async () =>
      this.helperRequest(await this.attachedHelper(udid), HELPER_METHODS.describeUi, {}),
    );
    const tree = (result as { tree?: unknown } | null)?.tree;
    if (typeof tree !== "object" || tree === null) {
      throw new DeviceBackendError("Device helper returned no accessibility tree");
    }
    return {
      udid,
      capturedAt: new Date().toISOString(),
      root: normalizeUiNode(tree),
    };
  }

  geometry(udid: string): DeviceGeometry | null {
    return this.deviceGeometry.get(udid) ?? null;
  }

  async attachStream(udid: string, onFrame: DeviceFrameListener): Promise<void> {
    // Streaming needs both halves of the pipeline: the framebuffer to read and
    // the encoder to compress it.
    await this.assertCapability("framebuffer");
    await this.assertCapability("encoder");
    // Attaching a device is a deliberate step (the pane, or an agent's attach, once each), not
    // one of the reads around every action, so it tries a failed build again at once: the user
    // may just have fixed what the error named.
    this.failedHelperBuild = null;
    await this.serializeHelper(async () => {
      const helper = await this.attachedHelper(udid);
      await helper.startStream(udid, onFrame);
    });
  }

  async detachStream(udid: string): Promise<void> {
    // The helper holds one attachment, so its stream is this device's stream.
    if (!this.helper || this.helper.attachedDevice?.udid !== udid) return;
    await this.helper.stopStream().catch(() => undefined);
    this.armHelperIdleStop();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHelperIdleTimer();
    const active = Array.from(this.recordings.values());
    await Promise.all(active.map((recording) => this.interruptRecording(recording)));
    await Promise.allSettled(this.recordingStarts.values());
    this.recordings.clear();
    this.reservedRecordingPaths.clear();
    const helper = this.helper;
    this.helper = null;
    await helper?.dispose();
  }

  private async startRecordingProcess(udid: string): Promise<DeviceStartRecordingResult> {
    if (this.osPlatform !== "darwin") {
      throw new DeviceBackendError("iOS simulators are only available on macOS");
    }
    const devices = await this.listDevicesUnchecked();
    const deviceName = devices.find((device) => device.udid === udid)?.name ?? udid;
    const requestedAt = new Date(this.now()).toISOString();
    const outputPath = await this.nextCapturePath(deviceName, requestedAt, "mp4");
    if (this.disposed) {
      this.reservedRecordingPaths.delete(outputPath);
      throw new DeviceBackendError("The iOS simulator backend is disposed");
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnProcess("xcrun", [
        "simctl",
        "io",
        udid,
        "recordVideo",
        "--codec=h264",
        outputPath,
      ]);
    } catch (cause) {
      this.reservedRecordingPaths.delete(outputPath);
      throw new DeviceBackendError(`Could not start simulator recording: ${errorText(cause)}`, {
        cause,
      });
    }

    const recording: ActiveRecording = {
      child,
      path: outputPath,
      startedAt: requestedAt,
      stderr: "",
    };
    this.recordings.set(udid, recording);
    child.stdout.resume();
    child.stderr.on("data", (chunk: Buffer | string) => {
      recording.stderr = `${recording.stderr}${chunk.toString()}`.slice(
        -MAX_RECORDING_STDERR_LENGTH,
      );
    });
    child.once("close", () => {
      if (this.recordings.get(udid) === recording) this.recordings.delete(udid);
      this.reservedRecordingPaths.delete(outputPath);
    });

    try {
      await this.waitForRecordingStart(recording);
      if (processHasExited(child)) {
        throw new DeviceBackendError("simctl recordVideo exited as recording began");
      }
      recording.startedAt = new Date(this.now()).toISOString();
      return { udid, path: outputPath, startedAt: recording.startedAt };
    } catch (cause) {
      await this.interruptRecording(recording);
      if (this.recordings.get(udid) === recording) this.recordings.delete(udid);
      this.reservedRecordingPaths.delete(outputPath);
      await rm(outputPath, { force: true }).catch(() => undefined);
      if (cause instanceof DeviceBackendError) throw cause;
      throw new DeviceBackendError(`Could not start simulator recording: ${errorText(cause)}`, {
        cause,
      });
    }
  }

  private async finishRecording(
    udid: string,
    recording: ActiveRecording,
  ): Promise<DeviceStopRecordingResult> {
    await this.interruptRecording(recording);
    if (this.recordings.get(udid) === recording) this.recordings.delete(udid);
    this.reservedRecordingPaths.delete(recording.path);

    const info = await stat(recording.path).catch((cause: unknown) => {
      throw new DeviceBackendError(
        `Simulator recording finished without a readable file at ${recording.path}`,
        { cause },
      );
    });
    const stoppedAtMs = this.now();
    return {
      udid,
      path: recording.path,
      sizeBytes: info.size,
      durationMs: Math.max(0, Math.floor(stoppedAtMs - Date.parse(recording.startedAt))),
      stoppedAt: new Date(stoppedAtMs).toISOString(),
    };
  }

  private waitForRecordingStart(recording: ActiveRecording): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (result: { readonly error?: DeviceBackendError }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        recording.child.stderr.off("data", onStderr);
        recording.child.off("error", onError);
        recording.child.off("close", onClose);
        if (result.error) reject(result.error);
        else resolve();
      };
      const onStderr = (): void => {
        if (/Recording started/iu.test(recording.stderr)) finish({});
      };
      const onError = (cause: Error): void => {
        finish({
          error: new DeviceBackendError(
            `Could not start simulator recording: ${errorText(cause)}`,
            { cause },
          ),
        });
      };
      const onClose = (): void => {
        const detail = recording.stderr.trim();
        finish({
          error: new DeviceBackendError(
            `simctl recordVideo exited before recording started${detail ? `: ${detail}` : ""}`,
          ),
        });
      };
      const timer = setTimeout(() => {
        finish({
          error: new DeviceBackendError(
            `simctl recordVideo did not start within ${RECORDING_START_TIMEOUT_MS}ms`,
            { retryable: true },
          ),
        });
      }, RECORDING_START_TIMEOUT_MS);
      timer.unref?.();
      recording.child.stderr.on("data", onStderr);
      recording.child.once("error", onError);
      recording.child.once("close", onClose);
      if (processHasExited(recording.child)) onClose();
    });
  }

  private async interruptRecording(recording: ActiveRecording): Promise<void> {
    if (processHasExited(recording.child)) return;
    const gracefulExit = waitForProcessExit(recording.child, RECORDING_STOP_GRACE_MS);
    recording.child.kill("SIGINT");
    if (await gracefulExit) return;

    const forcedExit = waitForProcessExit(recording.child, RECORDING_KILL_GRACE_MS);
    recording.child.kill("SIGKILL");
    await forcedExit;
  }

  private async stopRecordingForLifecycle(udid: string): Promise<void> {
    const starting = this.recordingStarts.get(udid);
    if (starting) await starting.catch(() => undefined);
    if (!this.recordings.has(udid)) return;
    await this.stopRecording(udid).catch(() => undefined);
  }

  /** Unique path for a capture, shared by recordings (mp4) and screenshots (png). */
  private async nextCapturePath(
    deviceName: string,
    startedAt: string,
    extension: "mp4" | "png",
  ): Promise<string> {
    const directory = await this.recordingDirectory();
    const slug = slugDeviceName(deviceName);
    const timestamp = startedAt.replace(/[:.]/gu, "-");
    const base = `simulator-${slug}-${timestamp}`;
    for (let suffix = 1; suffix < Number.MAX_SAFE_INTEGER; suffix += 1) {
      const candidate = path.join(
        directory,
        `${base}${suffix === 1 ? "" : `-${suffix}`}.${extension}`,
      );
      if (this.reservedRecordingPaths.has(candidate)) continue;
      const exists = await stat(candidate).then(
        () => true,
        (cause: unknown) => {
          if (isMissingPathError(cause)) return false;
          throw new DeviceBackendError(`Could not inspect capture path ${candidate}`, { cause });
        },
      );
      if (exists) continue;
      this.reservedRecordingPaths.add(candidate);
      return candidate;
    }
    throw new DeviceBackendError(`Could not choose a unique capture path in ${directory}`);
  }

  private async recordingDirectory(): Promise<string> {
    if (this.recordingDirectoryOverride) return path.resolve(this.recordingDirectoryOverride);
    return await selectRecordingDirectory(
      [path.join(homedir(), "Desktop"), path.join(homedir(), "Downloads")],
      tmpdir(),
    );
  }

  // ── simctl plumbing ────────────────────────────────────────────────

  private async simctl(
    args: readonly string[],
    options: {
      readonly timeoutMs?: number;
      readonly stdin?: string | undefined;
      readonly assertCurrent?: () => void;
      readonly env?: NodeJS.ProcessEnv;
    } = {},
  ): Promise<ProcessRunResult> {
    if (this.osPlatform !== "darwin") {
      throw new DeviceBackendError("iOS simulators are only available on macOS");
    }
    const toolchain = await this.toolchainEnv();
    const env = options.env ? { ...(toolchain ?? this.processEnv), ...options.env } : toolchain;
    options.assertCurrent?.();
    return await this.run("xcrun", ["simctl", ...args], {
      timeoutMs: options.timeoutMs ?? SIMCTL_TIMEOUT_MS,
      stdin: options.stdin,
      allowNonZeroExit: true,
      outputMode: "truncate",
      env,
    });
  }

  private simctlError(action: string, result: ProcessRunResult): DeviceBackendError {
    const detail = result.stderr.trim() || result.stdout.trim();
    return new DeviceBackendError(
      `simctl ${action} failed${detail ? `: ${detail}` : ""}`,
      // A timeout may still be progressing on the device; a refusal will not.
      { retryable: result.timedOut },
    );
  }

  /** Whether any available iOS runtime is installed, simulator or not. */
  private async iosRuntimeInstalled(): Promise<boolean> {
    const result = await this.simctl(["list", "runtimes", "--json"]).catch(() => null);
    if (!result || result.code !== 0) return false;
    try {
      const parsed = JSON.parse(result.stdout) as {
        runtimes?: readonly { platform?: unknown; isAvailable?: unknown; name?: unknown }[];
      };
      return (parsed.runtimes ?? []).some(
        (runtime) =>
          runtime.isAvailable === true &&
          (runtime.platform === "iOS" ||
            (typeof runtime.name === "string" && runtime.name.startsWith("iOS"))),
      );
    } catch {
      return false;
    }
  }

  private async listDevicesUnchecked(
    options: { readonly fresh?: boolean } = {},
  ): Promise<readonly DeviceDescriptor[]> {
    if (this.osPlatform !== "darwin") return [];
    const now = performance.now();
    const cached = this.deviceListing;
    if (options.fresh !== true && cached !== null && now - cached.at < DEVICE_LISTING_REUSE_MS) {
      return await cached.devices;
    }
    const devices = this.readDeviceListing();
    this.deviceListing = { at: now, devices };
    return await devices;
  }

  /** Never rejects: a listing simctl cannot produce is an empty one. */
  private async readDeviceListing(): Promise<readonly DeviceDescriptor[]> {
    const [result, catalogue] = await Promise.all([
      this.simctl(["list", "devices", "--json"]).catch(() => null),
      this.deviceTypeCatalogue(),
    ]);
    if (!result || result.code !== 0) return [];
    try {
      return parseSimctlDevices(result.stdout, catalogue);
    } catch {
      return [];
    }
  }

  private async deviceTypeCatalogue(): Promise<DeviceTypeCatalogue> {
    if (this.osPlatform !== "darwin") return new Map();
    this.deviceTypes ??= readDeviceTypeCatalogue({
      run: this.run,
      env: await this.toolchainEnv(),
      // A failed read means no pre-boot geometry, not a broken pane, so it is
      // not remembered as a failure the way a helper build is.
    }).catch(() => new Map<string, never>());
    return await this.deviceTypes;
  }

  /**
   * The developer directory every simulator command runs against.
   *
   * `DEVELOPER_DIR` wins over the machine-wide selection, because that is how a
   * beta Xcode gets targeted: pointing one process at `Xcode-beta.app` is the
   * whole point, and `sudo xcode-select -s` would move every other build on the
   * machine onto the beta as well. Reading only `xcode-select -p` meant a user
   * who set the variable silently got the stable toolchain instead.
   */
  private developerDirOverride(): string | null {
    const override = this.processEnv.DEVELOPER_DIR?.trim();
    return override !== undefined && override.length > 0 ? override : null;
  }

  /**
   * Environment for `simctl`, `xcodebuild` and the helper build, pinning them
   * all to one toolchain. Without it a child process resolving `xcode-select -p`
   * for itself could pick a different Xcode than the one availability just
   * reported, which is how a beta run ends up half on each.
   */
  private async toolchainEnv(): Promise<NodeJS.ProcessEnv | undefined> {
    const developerDir = await this.xcodeSelectPath();
    return developerDir === null ? undefined : { ...this.processEnv, DEVELOPER_DIR: developerDir };
  }

  private async xcodeSelectPath(): Promise<string | null> {
    const override = this.developerDirOverride();
    if (override !== null) return override;
    const now = performance.now();
    const cached = this.xcodeSelect;
    if (cached !== null && now - cached.at < XCODE_SELECT_CACHE_MS) return await cached.path;
    const pending = this.readXcodeSelectPath();
    this.xcodeSelect = { at: now, path: pending };
    const resolved = await pending;
    // A missing toolchain, or tools not yet pointed at Xcode, is a setup step
    // the user is about to fix; only a usable Xcode answer is kept.
    if (!isXcodeDeveloperDir(resolved) && this.xcodeSelect?.path === pending) {
      this.xcodeSelect = null;
    }
    return resolved;
  }

  private async readXcodeSelectPath(): Promise<string | null> {
    const result = await this.run("xcode-select", ["-p"], {
      timeoutMs: 10_000,
      allowNonZeroExit: true,
    }).catch(() => null);
    if (!result || result.code !== 0) return null;
    const trimmed = result.stdout.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private async xcodeLicenseAccepted(): Promise<boolean> {
    const result = await this.readXcodeVersion();
    return result !== null && result.code === 0;
  }

  /**
   * `xcodebuild -version`, which fails until the license is accepted. One read
   * answers the license step and the helper cache key; a failed read is not
   * kept, so accepting the license shows up on the next check.
   */
  private async readXcodeVersion(): Promise<ProcessRunResult | null> {
    const env = await this.toolchainEnv();
    const developerDir = env?.DEVELOPER_DIR ?? null;
    const cached = this.xcodeVersion;
    if (
      cached !== null &&
      cached.developerDir === developerDir &&
      performance.now() - cached.at < XCODE_VERSION_CACHE_MS
    ) {
      return await cached.result;
    }
    const result = this.run("xcodebuild", ["-version"], {
      timeoutMs: 20_000,
      allowNonZeroExit: true,
      env,
    }).catch(() => null);
    this.xcodeVersion = { at: performance.now(), developerDir, result };
    const resolved = await result;
    if ((resolved === null || resolved.code !== 0) && this.xcodeVersion?.result === result) {
      this.xcodeVersion = null;
    }
    return resolved;
  }

  private async readBundleIdentifier(appPath: string): Promise<string> {
    const plist = path.join(appPath, "Info.plist");
    const result = await this.run(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleIdentifier", plist],
      { timeoutMs: 10_000, allowNonZeroExit: true },
    ).catch(() => null);
    const bundleId = result?.code === 0 ? result.stdout.trim() : "";
    if (bundleId.length === 0) {
      throw new DeviceBackendError(`Could not read CFBundleIdentifier from ${plist}`);
    }
    return bundleId;
  }

  // ── Helper lifecycle ───────────────────────────────────────────────

  /** Sent to the helper the caller attached, never to one started since. */
  private async helperRequest(
    helper: HelperClient,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    try {
      return await helper.request(method, params);
    } catch (error) {
      throw this.helperError(error);
    }
  }

  private helperError(error: unknown): DeviceBackendError {
    const helperError = error as DeviceHelperError;
    return new DeviceBackendError(
      helperError?.message ?? "Device helper failed",
      // A timeout may still be progressing on the device; a refusal will not.
      { retryable: helperError?.code === "helper_timeout", cause: error },
    );
  }

  /**
   * The helper is bound to one simulator at a time and every input and read
   * method acts on that binding, so each call re-asserts it, inside
   * serializeHelper so no other device can rebind it before the request.
   * `attach` is a no-op when the device is already the attached one.
   */
  private async attachedHelper(
    udid: string,
    options: { readonly force?: boolean } = {},
  ): Promise<HelperClient> {
    const helper = await this.requireHelper();
    const remember = () => {
      const attachment = helper.attachedDevice;
      if (attachment?.udid === udid) {
        this.deviceGeometry.set(udid, {
          pointWidth: attachment.pointWidth,
          pointHeight: attachment.pointHeight,
          scale: attachment.scale,
        });
        this.noteInputTransport(attachment.inputTransport);
      }
    };
    try {
      await helper.attach(udid, options);
      remember();
    } catch (error) {
      // A device can also be rebooted outside Ryco (Simulator.app, or simctl
      // in the agent's own shell), which no invalidation hook here can observe.
      // A dead-descriptor failure is therefore retried once with a forced
      // re-attach, which rebinds against the current boot.
      if (!isStaleDescriptorError(error)) throw this.helperError(error);
      try {
        await helper.attach(udid, { force: true });
        remember();
      } catch (retryError) {
        throw this.helperError(retryError);
      }
    }
    return helper;
  }

  /** Called only inside serializeHelper, so two first calls start one helper. */
  private async requireHelper(): Promise<HelperClient> {
    if (this.helper?.running) return this.helper;
    const binaryPath = await this.compileHelperIfNeeded();
    // The helper resolves CoreSimulator out of DEVELOPER_DIR at runtime, so it
    // has to inherit the same toolchain the binary was built against.
    const env = await this.toolchainEnv();
    const helper = this.makeHelperClient(binaryPath, env, await this.sandboxFor([binaryPath], env));
    helper.start();
    this.helper = helper;
    return helper;
  }

  /**
   * Build the helper against the current Xcode, or reuse the cached binary.
   *
   * Keyed by the Xcode build number because the helper links private
   * frameworks whose symbols move between releases: a cache hit from a previous
   * Xcode would crash at runtime rather than fail to compile. Concurrent
   * callers share one compilation, and a build that just failed on this
   * toolchain is not rerun for `HELPER_BUILD_RETRY_MS`.
   */
  async compileHelperIfNeeded(): Promise<string> {
    const cached = await this.cachedHelperPath();
    if (cached) return cached;
    const failed = this.failedHelperBuild;
    if (failed !== null && performance.now() - failed.at < HELPER_BUILD_RETRY_MS) {
      if ((await this.xcodeBuildKey()) === failed.key) {
        throw new DeviceBackendError(failed.message);
      }
    }
    this.helperCompilation ??= this.compileHelper().finally(() => {
      this.helperCompilation = null;
    });
    return await this.helperCompilation;
  }

  private async compileHelper(): Promise<string> {
    const buildScript = path.join(this.helperSourceDir, "build.sh");
    const key = await this.xcodeBuildKey();
    const outputDirectory = path.join(this.helperCacheRoot, key);
    const buildFailure = (message: string) => {
      this.failedHelperBuild = { key, at: performance.now(), message };
      return this.recordHelperFailure(message);
    };
    const result = await this.run("/bin/sh", [buildScript, outputDirectory], {
      timeoutMs: 300_000,
      allowNonZeroExit: true,
      outputMode: "truncate",
      // The helper links this toolchain's private frameworks, so it must build
      // against the same Xcode the rest of the session talks to.
      env: await this.toolchainEnv(),
    }).catch((error: unknown) => {
      throw buildFailure(
        error instanceof Error ? error.message : "Device helper build could not start",
      );
    });
    if (result.code !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw buildFailure(
        `Device helper build failed${detail ? `: ${detail}` : ""}. Verify Xcode is installed and its license accepted.`,
      );
    }
    const binaryPath = path.join(outputDirectory, DEVICE_HELPER_BINARY_NAME);
    const exists = await stat(binaryPath).then(
      () => true,
      () => false,
    );
    if (!exists) {
      throw buildFailure("Device helper build produced no binary");
    }
    this.helperBuildFailure = null;
    this.failedHelperBuild = null;
    return binaryPath;
  }

  private recordHelperFailure(message: string): DeviceBackendError {
    // Remembered so `availability()` reports `helper-unavailable` instead of
    // the pane retrying a build that will keep failing the same way.
    this.helperBuildFailure = message;
    return new DeviceBackendError(message);
  }

  private async cachedHelperPath(): Promise<string | null> {
    if (this.osPlatform !== "darwin") return null;
    const key = await this.xcodeBuildKey().catch(() => null);
    if (key === null) return null;
    const binaryPath = path.join(this.helperCacheRoot, key, DEVICE_HELPER_BINARY_NAME);
    return await stat(binaryPath).then(
      () => binaryPath,
      () => null,
    );
  }

  /**
   * The Seatbelt-wrapped command for a helper run, or the plain one.
   *
   * Shared by the long-lived RPC helper and the one-shot `--probe`: preflighting
   * unconfined while the real run is confined would let a broken profile pass
   * the setup checklist and then hang on attach. Logs once when confinement is
   * skipped, since a silently unconfined helper is the thing worth noticing.
   */
  private async sandboxFor(
    argv: readonly string[],
    env: NodeJS.ProcessEnv | undefined,
  ): Promise<HelperSandboxCommand> {
    const binaryPath = argv[0] ?? "";
    const launch = await sandboxedHelperCommand(argv, {
      binaryPath,
      helperSourceDir: this.helperSourceDir,
      developerDir: await this.xcodeSelectPath(),
      env: env ?? this.processEnv,
    });
    if (launch.profilePath === null && process.platform === "darwin" && !this.warnedUnsandboxed) {
      this.warnedUnsandboxed = true;
      console.warn(
        `[device] the iOS Simulator helper is running WITHOUT its Seatbelt sandbox. It can read` +
          ` your files and open network sockets. Unset ${SANDBOX_OPT_OUT_ENV} to restore` +
          ` confinement.`,
      );
    }
    return launch;
  }

  /**
   * Digest of the helper's sources, so a helper fix invalidates the cache.
   *
   * Derived through the shared reader that `scripts/device-helper-smoke.ts`
   * also uses: a second derivation here is what made the smoke run build into a
   * directory this backend never read.
   */
  private async helperSourceRevision(): Promise<string | undefined> {
    return await readDeviceHelperSourceRevision(this.helperSourceDir, {
      listSources: readdir,
      readFile: (file) => readFile(file, "utf8"),
      join: path.join,
    });
  }

  private async xcodeBuildKey(): Promise<string> {
    const result = await this.readXcodeVersion();
    // Derived by the shared helper so the smoke CLI writes the directory the
    // server reads; deriving it here independently is what let them diverge.
    const key =
      result?.code === 0
        ? deviceHelperCacheKey(result.stdout, await this.helperSourceRevision())
        : null;
    if (key === null) {
      throw this.recordHelperFailure(
        "Could not determine the Xcode version. Install Xcode and run: sudo xcode-select -s /Applications/Xcode.app/Contents/Developer",
      );
    }
    return key;
  }
}

function slugDeviceName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || "device"
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Splits `text` into pieces of at most `size` UTF-16 code units, never inside a
 * surrogate pair: a lone surrogate is not valid in the helper's JSON, so that
 * request would go unanswered until it timed out. Always at least one piece,
 * so an empty string still reaches the helper, which refuses it as before.
 */
export function textChunks(text: string, size: number): readonly string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    const last = text.charCodeAt(end - 1);
    // A high surrogate at the cut belongs with the low one after it.
    if (end < text.length && end - start > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks.length === 0 ? [text] : chunks;
}

/**
 * The error for a `typeText` chunk that failed after earlier chunks were
 * typed. The helper's "nothing was sent" is true of that chunk only; passed on
 * as is, it would tell a caller the whole call is safe to repeat, and the
 * repeat would type the delivered part a second time. So it is reworded, and
 * the message says how much was typed and not to replay the text whole.
 * Characters are counted as code points, as a reader counts them.
 */
export function partlyTypedError(
  error: unknown,
  typed: string,
  text: string,
  chunk: string,
): DeviceBackendError {
  const detail = errorText(error);
  // "nothing was sent" speaks for the failing chunk: the count is exact. Otherwise part of that
  // chunk may have landed too, so the count is a range.
  const done = Array.from(typed).length;
  const count = /nothing was sent/iu.test(detail)
    ? `the first ${done}`
    : `at least the first ${done} (at most ${done + Array.from(chunk).length})`;
  const cause = detail.replace(/nothing was sent/giu, "the rest was not sent");
  return new DeviceBackendError(
    `Typed ${count} of ${Array.from(text).length} characters, ` +
      `then input stopped: the text was partially delivered; do not replay it whole, ` +
      `check the field and send only what is missing. ${cause}`,
    { cause: error },
  );
}

function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function processHasExited(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForProcessExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (processHasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("close", onClose);
      resolve(exited);
    };
    const onClose = (): void => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    child.once("close", onClose);
  });
}

/**
 * Does this failure mean the helper is holding a display descriptor from a
 * previous boot? The helper reports it as a missing framebuffer surface, since
 * from its side the descriptor is valid but has nothing behind it.
 */
export function isStaleDescriptorError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /framebuffer surface|display has no|not attached/iu.test(message);
}

/** USB HID keyboard usage codes for the modifiers the contract exposes. */
/** Left GUI (Command) and V, for the paste chord. */
const HID_COMMAND_USAGE = 0xe3;
const HID_V_USAGE = 0x19;

const HID_MODIFIER_USAGES: Partial<Record<DeviceKeyModifier, number>> = {
  control: 0xe0,
  shift: 0xe1,
  option: 0xe2,
  command: 0xe3,
};

const PNG_SIGNATURE_BYTES = Buffer.from(PNG_SIGNATURE);

/** Width/height live in the IHDR chunk at a fixed offset; no decoder needed. */
export function readPngDimensions(
  bytes: Buffer,
): { readonly width: number; readonly height: number } | null {
  if (bytes.byteLength < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE_BYTES)) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}
