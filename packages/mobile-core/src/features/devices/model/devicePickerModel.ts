/**
 * The phone's Devices sheet for a thread: the node's simulators and emulators grouped per
 * platform, which ones the thread has attached, what setup still asks for, and what Start,
 * Attach, Install, Launch and Record send. Grouping, status and the setup gate come from
 * `@ryco/client-runtime/state/device/picker`, which the web panel reads too; this module only
 * shapes them for the sheet and runs the same boot-then-attach sequence the web panel runs.
 * No React or React Native.
 *
 * @module devicePickerModel
 */
import {
  deviceSetupBlocked,
  devicePickerStatus,
  devicePlatformSummary,
  groupPickerDevices,
  threadAttachments,
  type DevicePickerGroup,
  type DevicePickerStatus,
  type DevicePlatformTone,
} from "@ryco/client-runtime/state/device/picker";
import type {
  DeviceAttachPhase,
  DeviceAvailability,
  DeviceDescriptor,
  DeviceHostSummary,
  DeviceInstallAppInput,
  DeviceLaunchAppInput,
  DevicePlatform,
  DevicePlatformAvailability,
  DeviceStartRecordingResult,
  DeviceStopRecordingResult,
  DeviceUdid,
  ThreadDeviceAttachment,
  ThreadDeviceState,
} from "@ryco/contracts";

import { errorMessageOr } from "../../../errorMessage.ts";
import { englishRemoteText, type RemoteText } from "../../../i18n/remoteText.ts";

// ── The device list ──────────────────────────────────────────────────

const STATUS_TEXT = {
  running: "device.running",
  starting: "device.starting",
  stopping: "device.stopping",
  stopped: "device.stopped",
} as const satisfies Record<DevicePickerStatus, string>;

const PLATFORM_TEXT = {
  "ios-simulator": { one: "device.iosSimulator", many: "device.iosSimulators" },
  "android-emulator": { one: "device.androidEmulator", many: "device.androidEmulators" },
} as const satisfies Record<DevicePlatform, { readonly one: string; readonly many: string }>;

export type DeviceRowAction = "start" | "attach";

export interface DeviceListRow {
  readonly device: DeviceDescriptor;
  readonly status: DevicePickerStatus;
  /** "iOS 26.0 · Running · On this thread". */
  readonly detail: string;
  /** The thread has this device attached. */
  readonly attached: boolean;
  /** What a press does: boot and attach a stopped device, attach a running one. */
  readonly action: DeviceRowAction | null;
}

export interface DeviceListSection {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly DeviceListRow[];
}

/** "Android Emulators · build-mac": the platform, with its host once devices are split per host. */
function groupLabel(group: DevicePickerGroup, text: RemoteText): string {
  const [first] = group.devices;
  if (first === undefined) return group.label;
  const platform = text(PLATFORM_TEXT[first.platform].many);
  return group.key === first.platform || first.host === undefined
    ? platform
    : `${platform} · ${first.host.name}`;
}

/**
 * Every device the node can run, grouped as the web picker groups them (iOS, then Android,
 * per host once SSH hosts exist, running devices first), each with what a press does.
 */
export function deviceListSections(input: {
  readonly devices: readonly DeviceDescriptor[];
  readonly hosts?: readonly DeviceHostSummary[] | undefined;
  readonly threadState: ThreadDeviceState | null;
  readonly text?: RemoteText;
}): readonly DeviceListSection[] {
  const text = input.text ?? englishRemoteText;
  const starting = new Set<string>(input.threadState?.startingDeviceUdids ?? []);
  const attachments = threadAttachments(input.threadState);
  return groupPickerDevices(input.devices, { hosts: input.hosts, starting }).map((group) => ({
    key: group.key,
    label: groupLabel(group, text),
    rows: group.devices.map((device) => {
      const status = devicePickerStatus(device, starting);
      const attachment = attachments.find((entry) => entry.udid === device.udid) ?? null;
      // A person's choice keeps the device: attaching one the agent picked makes it theirs.
      const attached = attachment !== null && attachment.source === "user";
      const parts = [device.runtime, text(STATUS_TEXT[status])];
      if (attachment !== null)
        parts.push(text(attachment.source === "agent" ? "device.agents" : "device.onThread"));
      return {
        device,
        status,
        detail: parts.join(" · "),
        attached: attachment !== null,
        action:
          status === "stopped"
            ? ("start" as const)
            : status === "running" && !attached
              ? ("attach" as const)
              : null,
      };
    }),
  }));
}

// ── The thread's devices ─────────────────────────────────────────────

const ATTACH_PHASE_TEXT = {
  booting: "device.booting",
  "waiting-for-display": "device.waitingForDisplay",
  connecting: "device.connecting",
} as const satisfies Record<DeviceAttachPhase, string>;

export interface AttachedDeviceCard {
  readonly udid: DeviceUdid;
  readonly name: string;
  readonly runtime: string | null;
  readonly platform: DevicePlatform | null;
  readonly source: ThreadDeviceAttachment["source"];
  /** What the device is doing, for the status pill. */
  readonly statusLabel: string;
  readonly tone: "running" | "busy" | "stopped" | "error";
  /** Why the last attachment failed, when it did. */
  readonly error: string | null;
  readonly booted: boolean;
}

/** The devices the thread has attached, newest first: the sheet's top section. */
export function attachedDeviceCards(
  threadState: ThreadDeviceState | null,
  devices: readonly DeviceDescriptor[],
  text: RemoteText = englishRemoteText,
): readonly AttachedDeviceCard[] {
  const starting = new Set<string>(threadState?.startingDeviceUdids ?? []);
  return threadAttachments(threadState)
    .toReversed()
    .map((attachment) => {
      const device = devices.find((entry) => entry.udid === attachment.udid) ?? null;
      const status = device ? devicePickerStatus(device, starting) : null;
      const phase = attachment.attachPhase;
      const statusLabel =
        phase !== null
          ? text(ATTACH_PHASE_TEXT[phase])
          : attachment.lastError !== null
            ? text("device.failed")
            : status === null
              ? text("device.unavailable")
              : text(STATUS_TEXT[status]);
      const tone =
        attachment.lastError !== null && phase === null
          ? ("error" as const)
          : phase !== null || status === "starting" || status === "stopping"
            ? ("busy" as const)
            : status === "running"
              ? ("running" as const)
              : ("stopped" as const);
      return {
        udid: attachment.udid,
        name: device?.name ?? text("device.device"),
        runtime: device?.runtime ?? null,
        platform: device?.platform ?? null,
        source: attachment.source,
        statusLabel,
        tone,
        error: attachment.lastError,
        booted: device?.state === "booted",
      };
    });
}

/**
 * The attached device Install, Launch and Record act on: the one the person chose, while it is
 * still attached and running, else the thread's latest running attachment.
 */
export function deviceToolsTarget(
  cards: readonly AttachedDeviceCard[],
  chosen: DeviceUdid | null,
): AttachedDeviceCard | null {
  const booted = cards.filter((card) => card.booted);
  return booted.find((card) => card.udid === chosen) ?? booted[0] ?? null;
}

// ── Setup and availability ───────────────────────────────────────────

export interface DevicePlatformLine {
  readonly platform: DevicePlatform;
  readonly label: string;
  readonly tone: DevicePlatformTone;
  readonly summary: string;
}

export interface DevicesNotice {
  readonly kind:
    | "loading"
    | "unavailable"
    | "setup-due"
    | "off"
    | "unsupported"
    | "helper"
    | "setup";
  readonly title: string;
  readonly detail: string;
  /** Each platform's answer, when the node reported them. */
  readonly platforms: readonly DevicePlatformLine[];
  /** Steps still to do, with the command that does each when the node names one. */
  readonly steps: readonly { readonly label: string; readonly detail: string | null }[];
  /** The owner's way past it from the phone, when there is one. */
  readonly action: { readonly label: string; readonly kind: "finish-setup" | "turn-on" } | null;
}

/** `devicePlatformSummary`'s words, in the reader's language. */
function platformSummaryText(
  availability: DeviceAvailability,
  tone: DevicePlatformTone,
  text: RemoteText,
): string {
  switch (availability.kind) {
    case "available":
      return text("platform.ready");
    case "degraded":
      return text("platform.limited", {
        capabilities: availability.capabilities
          .filter((capability) => !capability.ok)
          .map((capability) => capability.id)
          .join(", "),
      });
    case "setup-required":
      return tone === "ready"
        ? text("platform.helperPending")
        : text("platform.stepsLeft", {
            count: availability.steps.filter((step) => !step.done).length,
          });
    case "unsupported-platform":
      return text("platform.unsupported", { platform: availability.platform });
    case "helper-unavailable":
      return availability.message;
  }
}

/** Each platform's answer in a line, from a node's listing (older nodes report none). */
export function devicePlatformLines(
  platforms: readonly DevicePlatformAvailability[] | undefined,
  text: RemoteText = englishRemoteText,
): readonly DevicePlatformLine[] {
  return (platforms ?? []).map((entry) => {
    const { tone } = devicePlatformSummary(entry.availability);
    return {
      platform: entry.platform,
      label: text(PLATFORM_TEXT[entry.platform].one),
      tone,
      summary: platformSummaryText(entry.availability, tone, text),
    };
  });
}

/**
 * What stands in place of the device list, or null when the list shows: in the web panel's
 * order — no device connection, first-run setup due, simulators turned off, then the node's
 * availability. A helper that stops answering for a moment does not hide a thread whose
 * device is already running.
 */
export function threadDevicesNotice(input: {
  readonly connected: boolean;
  readonly availability: DeviceAvailability | null;
  readonly platforms: readonly DevicePlatformLine[];
  readonly gate: { readonly showSetup: boolean; readonly devicesOff: boolean };
  /** The thread already has a device attached. */
  readonly hasAttachment: boolean;
  /** The thread's attached device is running. */
  readonly attachedRunning: boolean;
  /** This session may change the node's settings. */
  readonly canManage: boolean;
  readonly text?: RemoteText;
}): DevicesNotice | null {
  const text = input.text ?? englishRemoteText;
  const base = { platforms: input.platforms, steps: [], action: null };
  if (!input.connected)
    return {
      ...base,
      kind: "unavailable",
      title: text("notice.offlineTitle"),
      detail: text("notice.offlineDetail"),
    };
  if (input.gate.showSetup && !input.hasAttachment)
    return {
      ...base,
      kind: "setup-due",
      title: text("notice.setupDueTitle"),
      detail: text("notice.setupDueDetail"),
      action: input.canManage ? { label: text("notice.finishSetup"), kind: "finish-setup" } : null,
    };
  if (input.gate.devicesOff)
    return {
      ...base,
      kind: "off",
      title: text("notice.offTitle"),
      detail: text("notice.offDetail"),
      action: input.canManage ? { label: text("notice.turnOn"), kind: "turn-on" } : null,
    };
  const availability = input.availability;
  if (!deviceSetupBlocked(availability)) return null;
  if (availability === null)
    return {
      ...base,
      kind: "loading",
      title: text("notice.checking"),
      detail: "",
    };
  if (availability.kind === "unsupported-platform")
    return {
      ...base,
      kind: "unsupported",
      title: text("notice.unsupportedTitle"),
      detail: text("notice.unsupportedDetail", { platform: availability.platform }),
    };
  if (availability.kind === "helper-unavailable") {
    if (input.attachedRunning) return null;
    return {
      ...base,
      kind: "helper",
      title: text("notice.helperTitle"),
      detail: availability.message,
    };
  }
  if (availability.kind !== "setup-required") return null;
  return {
    ...base,
    kind: "setup",
    title: text("notice.setupTitle"),
    detail: text("notice.setupDetail"),
    steps: availability.steps
      .filter((step) => !step.done && step.id !== "build-device-helper")
      .map((step) => ({ label: step.label, detail: step.detail?.trim() || null })),
  };
}

// ── Actions ──────────────────────────────────────────────────────────

export {
  bootAndAttachDevice,
  freeSlotThenAttach,
  type BootAttachOutcome,
  type DevicePickerApi,
} from "@ryco/client-runtime/state/device/picker";

export function bootLimitText(
  limit: number,
  requestedName: string,
  text: RemoteText = englishRemoteText,
): string {
  return text("bootLimit.text", { limit, name: requestedName });
}

/** An error's own words, or the fallback when it has none. */
export function deviceErrorMessage(error: unknown, fallback: string): string {
  return errorMessageOr(error, fallback);
}

// ── Install and launch ───────────────────────────────────────────────

const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const MAX_APP_PATH_LENGTH = 1_024;
const MAX_BUNDLE_ID_LENGTH = 256;

export type DeviceFormResult<T> =
  | { readonly ok: true; readonly input: T }
  | { readonly ok: false; readonly reason: string | null };

/**
 * The install request for a typed path on the node, or why it cannot go: an absolute path to a
 * built `.app` bundle (iOS) or an `.apk` (Android). An empty field has no reason to show.
 */
export function installAppRequest(
  udid: DeviceUdid,
  platform: DevicePlatform | null,
  typed: string,
  text: RemoteText = englishRemoteText,
): DeviceFormResult<DeviceInstallAppInput> {
  const appPath = typed.trim().replace(/[\\/]+$/, "");
  if (appPath === "") return { ok: false, reason: null };
  if (appPath.length > MAX_APP_PATH_LENGTH) return { ok: false, reason: text("app.pathTooLong") };
  if (!ABSOLUTE_PATH.test(appPath)) return { ok: false, reason: text("app.pathNotAbsolute") };
  const lower = appPath.toLowerCase();
  if (platform === "android-emulator" && !lower.endsWith(".apk"))
    return { ok: false, reason: text("app.needsApk") };
  if (platform === "ios-simulator" && !lower.endsWith(".app"))
    return { ok: false, reason: text("app.needsBundle") };
  return { ok: true, input: { udid, appPath } };
}

/** The launch request for a typed bundle id or package name, or why it cannot go. */
export function launchAppRequest(
  udid: DeviceUdid,
  typed: string,
  text: RemoteText = englishRemoteText,
): DeviceFormResult<DeviceLaunchAppInput> {
  const bundleId = typed.trim();
  if (bundleId === "") return { ok: false, reason: null };
  if (bundleId.length > MAX_BUNDLE_ID_LENGTH || /\s/.test(bundleId))
    return { ok: false, reason: text("app.bundleIdSpaces") };
  return { ok: true, input: { udid, bundleId } };
}

/** Bundle ids installed from this sheet, newest first and once each, offered for Launch. */
export function rememberBundleId(
  recent: readonly string[],
  bundleId: string,
  limit = 4,
): readonly string[] {
  return [bundleId, ...recent.filter((entry) => entry !== bundleId)].slice(0, limit);
}

// ── Screen recording ─────────────────────────────────────────────────

export type DeviceRecordingState =
  | { readonly kind: "idle"; readonly saved: DeviceStopRecordingResult | null }
  | { readonly kind: "starting" }
  | {
      readonly kind: "recording" | "stopping";
      readonly path: string;
      /** Server time, so elapsed time does not count request latency. */
      readonly startedAt: string;
    };

export const DEVICE_RECORDING_IDLE: DeviceRecordingState = Object.freeze({
  kind: "idle",
  saved: null,
});

export function recordingStarted(result: DeviceStartRecordingResult): DeviceRecordingState {
  return { kind: "recording", path: result.path, startedAt: result.startedAt };
}

export function recordingStopping(state: DeviceRecordingState): DeviceRecordingState {
  return state.kind === "recording" ? { ...state, kind: "stopping" } : state;
}

/** "1:05" for a duration in milliseconds. */
export function recordingDurationText(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "1:05" since `startedAt`; never negative when the phone's clock runs behind the node's. */
export function recordingElapsedText(startedAt: string, nowMs: number): string {
  const started = Date.parse(startedAt);
  return recordingDurationText(Number.isFinite(started) ? nowMs - started : 0);
}

/** The recording row's line. */
export function recordingStatusText(
  state: DeviceRecordingState,
  nowMs: number,
  text: RemoteText = englishRemoteText,
): string {
  switch (state.kind) {
    case "starting":
      return text("recording.starting");
    case "recording":
      return text("recording.running", { elapsed: recordingElapsedText(state.startedAt, nowMs) });
    case "stopping":
      return text("recording.saving");
    case "idle":
      return state.saved === null
        ? text("recording.idle")
        : text("recording.saved", {
            duration: recordingDurationText(state.saved.durationMs),
            path: state.saved.path,
          });
  }
}

/**
 * Recordings this app started, per environment and device, for as long as the app runs: the
 * sheet can close and reopen while one goes on. Another client's recording is not known here;
 * the node refuses a second one and says so.
 */
export function createDeviceRecordingStore() {
  let states: ReadonlyMap<string, DeviceRecordingState> = new Map();
  const listeners = new Set<() => void>();
  return {
    key: (environmentId: string, udid: string) => JSON.stringify([environmentId, udid]),
    get: (key: string): DeviceRecordingState => states.get(key) ?? DEVICE_RECORDING_IDLE,
    set: (key: string, state: DeviceRecordingState) => {
      const next = new Map(states);
      next.set(key, state);
      states = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const deviceRecordings = createDeviceRecordingStore();
