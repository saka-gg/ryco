import type { mobileRemoteMessages } from "@ryco/client-runtime/i18n/messages/mobileRemote";
import {
  DEVICE_SETUP_POLL_MS,
  devicesNeedSetupPoll,
  nodeDeviceSettingsGate,
} from "@ryco/client-runtime/state/device/picker";
import type { DeviceRpcClient } from "@ryco/client-runtime/rpc";
import type { DevicePlatformAvailability, DeviceUdid, ServerSettingsPatch } from "@ryco/contracts";
import { DEVICE_WS_METHODS } from "@ryco/contracts/device";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, every } from "../../bridge/source.ts";
import { errorMessageOr } from "../../errorMessage.ts";
import { remoteText, type RemoteText } from "../../i18n/remoteText.ts";
import { createLiveSessions } from "../../remoteScreens/liveSessions.ts";
import { createThreadMachine } from "../../remoteScreens/threadMachine.ts";
import type { PhoneCore } from "../../runtime.ts";
import { canChangeNodeSettings } from "../settings/model/nodeSettingsTargets.ts";
import type { devicesContract } from "./contract.ts";
import { createDeviceAccess } from "./deviceAccess.ts";
import {
  attachedDeviceCards,
  bootAndAttachDevice,
  bootLimitText,
  deviceListSections,
  devicePlatformLines,
  deviceRecordings,
  deviceToolsTarget,
  freeSlotThenAttach,
  installAppRequest,
  launchAppRequest,
  recordingStarted,
  recordingStatusText,
  recordingStopping,
  rememberBundleId,
  threadDevicesNotice,
  type AttachedDeviceCard,
  type BootAttachOutcome,
} from "./model/devicePickerModel.ts";
import { deviceMethodAllowed } from "./model/deviceViewerModel.ts";

type SheetTopic = (typeof devicesContract)["topics"]["sheet"];
type SheetState = SheetTopic["state"]["Type"];
type SheetParams = SheetTopic["params"]["Type"];
export type SheetAction = Exclude<
  (typeof devicesContract)["commands"]["act"]["payload"]["Type"]["action"],
  "open"
>;

type FailureKey = Extract<keyof typeof mobileRemoteMessages.source, `failure.${string}`>;

const RECORDING_CLOCK_MS = 1_000;

const symbolOf = (device: { readonly family?: string | undefined; readonly name: string }) =>
  device.family === "tablet" || /ipad/i.test(device.name) ? "ipad" : "iphone";

/** What Install and Launch came to on one device. */
interface AppWork {
  readonly working: "install" | "launch" | null;
  readonly recent: ReadonlyArray<string>;
  readonly message: string | null;
  readonly failed: boolean;
}

function createSheet(core: PhoneCore, params: SheetParams) {
  const machine = createThreadMachine(core, params);
  const access = createDeviceAccess(machine);
  const changes = createCell(0);
  const changed = () => changes.write(changes.read() + 1);
  const { environmentId, threadId } = machine;

  let running = false;
  let busy = false;
  let pending: string | null = null;
  let failure: string | null = null;
  let loadFailure: string | null = null;
  let platforms: ReadonlyArray<DevicePlatformAvailability> | undefined;
  let bootLimit: Extract<BootAttachOutcome, { kind: "boot-limit" }> | null = null;
  let chosen: DeviceUdid | null = null;
  let setupDismissed = false;
  const apps = new Map<DeviceUdid, AppWork>();
  let recordingError: { readonly udid: DeviceUdid; readonly text: string } | null = null;

  const allowed = (method: "lifecycle" | "app" | "recording") =>
    deviceMethodAllowed(machine.environment(), DEVICE_WS_METHODS[method]);
  const threadState = () => access.threadState();
  const devices = () => access.environmentState()?.devices ?? threadState()?.devices ?? [];
  const availability = () =>
    access.environmentState()?.availability ?? threadState()?.availability ?? null;
  const cards = () => attachedDeviceCards(threadState(), devices(), remoteText());
  const target = () => deviceToolsTarget(cards(), chosen);
  const appsOf = (udid: DeviceUdid) =>
    apps.get(udid) ?? { working: null, recent: [], message: null, failed: false };

  /** The connection the list was read over, and when the last read began. */
  let readOver: DeviceRpcClient | null = null;
  const refresh = async () => {
    try {
      platforms = (await access.refresh()) ?? platforms;
      loadFailure = null;
    } catch (cause) {
      loadFailure = errorMessageOr(cause, remoteText()("failure.list"));
    }
    changed();
  };

  /** Reads the list on open, over each new connection and on coming back to the app. */
  let wasInFront = false;
  let stopPoll: (() => void) | null = null;
  let stopClock: (() => void) | null = null;
  const reconcile = () => {
    const inFront = running && machine.inFront();
    const device = access.environmentState() === undefined ? null : access.api();
    if (inFront && device !== null && (device !== readOver || !wasInFront)) {
      readOver = device;
      void refresh();
    }
    wasInFront = inFront;
    const polls = inFront && device !== null && devicesNeedSetupPoll(availability());
    if (polls && stopPoll === null) {
      stopPoll = every(DEVICE_SETUP_POLL_MS)(() => void refresh());
    } else if (!polls) {
      stopPoll?.();
      stopPoll = null;
    }
    const recordingUdid = target()?.udid;
    const counts =
      inFront &&
      recordingUdid !== undefined &&
      deviceRecordings.get(deviceRecordings.key(environmentId, recordingUdid)).kind === "recording";
    if (counts && stopClock === null) stopClock = every(RECORDING_CLOCK_MS)(changed);
    else if (!counts) {
      stopClock?.();
      stopClock = null;
    }
  };

  /** One action at a time; its failure stands above the list. */
  const run = async (action: () => Promise<void>, fallback: FailureKey, udid: string | null) => {
    if (busy) return;
    busy = true;
    pending = udid;
    failure = null;
    changed();
    try {
      await action();
    } catch (cause) {
      failure = errorMessageOr(cause, remoteText()(fallback));
    }
    busy = false;
    pending = null;
    changed();
  };

  const settle = (outcome: BootAttachOutcome) => {
    if (outcome.kind === "boot-limit") {
      bootLimit = outcome;
      return;
    }
    bootLimit = null;
    access.apply(outcome.state);
  };

  const writeSettings = (patch: ServerSettingsPatch, dismissSetup: boolean) => {
    const environment = machine.environment();
    if (environment === undefined || !canChangeNodeSettings(environment)) return;
    return run(
      async () => {
        await core.settings.writeMachine(environmentId, patch);
        if (dismissSetup) setupDismissed = true;
      },
      "failure.settings",
      null,
    );
  };

  const toggleRecording = async (device: DeviceRpcClient) => {
    const udid = target()?.udid;
    if (udid === undefined || !allowed("recording")) return;
    const key = deviceRecordings.key(environmentId, udid);
    const state = deviceRecordings.get(key);
    recordingError = null;
    const failed = (cause: unknown, fallback: FailureKey) => {
      deviceRecordings.set(key, { kind: "idle", saved: null });
      recordingError = { udid, text: errorMessageOr(cause, remoteText()(fallback)) };
      changed();
    };
    if (state.kind === "idle") {
      deviceRecordings.set(key, { kind: "starting" });
      try {
        deviceRecordings.set(key, recordingStarted(await device.startRecording({ udid })));
      } catch (cause) {
        failed(cause, "failure.record");
      }
    } else if (state.kind === "recording") {
      deviceRecordings.set(key, recordingStopping(state));
      try {
        deviceRecordings.set(key, { kind: "idle", saved: await device.stopRecording({ udid }) });
      } catch (cause) {
        failed(cause, "failure.saveRecording");
      }
    }
  };

  const act = async (action: SheetAction, udid: string | null): Promise<void> => {
    if (action === "refresh") {
      failure = null;
      return refresh();
    }
    if (action === "cancel-boot-limit") {
      bootLimit = null;
      return changed();
    }
    if (action === "choose") {
      chosen = cards().find((card) => card.udid === udid)?.udid ?? chosen;
      return changed();
    }
    if (action === "finish-setup") return writeSettings({ deviceOnboardingCompleted: true }, true);
    if (action === "turn-on") return writeSettings({ devicesEnabled: true }, false);

    const device = access.api();
    if (device === null) return;
    if (action === "toggle-recording") return toggleRecording(device);
    if (!allowed("lifecycle")) return;
    if (action === "free-slot") {
      const limit = bootLimit;
      const candidate = limit?.candidates.find((entry) => entry.udid === udid);
      if (limit === null || candidate === undefined) return;
      bootLimit = null;
      return run(
        async () => settle(await freeSlotThenAttach(device, threadId, candidate, limit.requested)),
        "failure.freeSlot",
        limit.requested.udid,
      );
    }
    if (action === "pick") {
      const picked = devices().find((entry) => entry.udid === udid);
      if (picked === undefined) return;
      return run(
        async () => settle(await bootAndAttachDevice(device, threadId, picked)),
        "failure.open",
        picked.udid,
      );
    }
    const card = cards().find((entry) => entry.udid === udid);
    if (card === undefined) return;
    if (action === "detach") {
      return run(
        async () => access.apply(await device.detach({ threadId, udid: card.udid })),
        "failure.detach",
        card.udid,
      );
    }
    return run(() => device.shutdown({ udid: card.udid }), "failure.shutDown", card.udid);
  };

  /** Installs or launches on the chosen device; says in the sheet what came of it. */
  const withApp = async <Result>(
    working: "install" | "launch",
    request: (
      card: AttachedDeviceCard,
    ) =>
      | { readonly ok: true; readonly call: (device: DeviceRpcClient) => Promise<Result> }
      | { readonly ok: false; readonly reason: string | null },
    done: (result: Result) => { readonly message: string; readonly bundleId: string | null },
  ): Promise<Result | null> => {
    const device = access.api();
    const card = target();
    if (device === null || card === null || !allowed("app")) return null;
    const before = appsOf(card.udid);
    if (before.working !== null) return null;
    const show = (next: Partial<typeof before>) => {
      apps.set(card.udid, { ...appsOf(card.udid), ...next });
      changed();
    };
    const asked = request(card);
    if (!asked.ok) {
      show({ message: asked.reason, failed: asked.reason !== null });
      return null;
    }
    show({ working, message: null, failed: false });
    try {
      const result = await asked.call(device);
      const { bundleId, message } = done(result);
      const { recent } = appsOf(card.udid);
      show({
        working: null,
        message,
        recent: bundleId === null ? recent : rememberBundleId(recent, bundleId),
      });
      return result;
    } catch (cause) {
      const fallback = working === "install" ? "failure.install" : "failure.launch";
      show({
        working: null,
        message: errorMessageOr(cause, remoteText()(fallback)),
        failed: true,
      });
      return null;
    }
  };

  const readNotice = (
    t: RemoteText,
    attached: ReadonlyArray<AttachedDeviceCard>,
  ): SheetState["notice"] => {
    const environment = machine.environment();
    const canManage = environment !== undefined && canChangeNodeSettings(environment);
    const notice = threadDevicesNotice({
      connected: access.api() !== null,
      availability: availability(),
      platforms: devicePlatformLines(platforms, t),
      gate: nodeDeviceSettingsGate(machine.config(), setupDismissed),
      hasAttachment: attached.length > 0,
      attachedRunning: attached.some((card) => card.booted),
      canManage,
      text: t,
    });
    if (notice === null) return null;
    const { action } = notice;
    return {
      loading: notice.kind === "loading",
      title: notice.title,
      detail: notice.detail,
      steps: [...notice.steps],
      platforms: notice.platforms.map(({ label, summary, tone }) => ({ label, summary, tone })),
      action: action && { id: action.kind, label: action.label, enabled: !busy },
      footnote:
        action === null && (notice.kind === "setup-due" || notice.kind === "off")
          ? t("notice.ownerOnly")
          : null,
    };
  };

  const readApps = (t: RemoteText, card: AttachedDeviceCard | null): SheetState["apps"] => {
    if (card === null || access.api() === null || !allowed("app")) return null;
    const { failed, message, recent, working } = appsOf(card.udid);
    const android = card.platform === "android-emulator";
    return {
      title: t("app.title", { name: card.name }),
      pathLabel: t("app.path"),
      // oxlint-disable-next-line ryco/no-untranslated-text -- an example, not prose
      pathPlaceholder: android ? "/path/to/app.apk" : "/path/to/App.app",
      bundleLabel: t("app.bundleId"),
      // oxlint-disable-next-line ryco/no-untranslated-text -- an example, not prose
      bundlePlaceholder: android ? "com.example.app" : "com.example.App",
      installLabel: t("app.install"),
      launchLabel: t("app.launch"),
      working,
      enabled: !busy && working === null,
      recent: [...recent],
      message,
      failed,
    };
  };

  const readRecording = (
    t: RemoteText,
    card: AttachedDeviceCard | null,
  ): SheetState["recording"] => {
    if (card === null || access.api() === null || !allowed("recording")) return null;
    const state = deviceRecordings.get(deviceRecordings.key(environmentId, card.udid));
    return {
      title: t("recording.title"),
      name: card.name,
      text: recordingStatusText(state, Date.now(), t),
      recording: state.kind === "recording",
      actionLabel: t(state.kind === "idle" ? "recording.record" : "recording.stop"),
      enabled: state.kind === "idle" || state.kind === "recording",
      error: recordingError?.udid === card.udid ? recordingError.text : null,
    };
  };

  const readStarting = (t: RemoteText): string | null => {
    const starting = threadState()?.startingDeviceUdids ?? [];
    if (starting.length === 0) return null;
    if (starting.length > 1) return t("devices.startingMany", { count: starting.length });
    const name = devices().find((device) => device.udid === starting[0])?.name;
    return t("devices.startingOne", { name: name ?? t("devices.theDevice") });
  };

  const read = (): TopicValue<SheetTopic> => {
    const t = remoteText();
    const state = threadState();
    const attached = cards();
    const card = target();
    const notice = readNotice(t, attached);
    const sections =
      notice === null
        ? deviceListSections({
            devices: devices(),
            hosts: state?.hosts,
            threadState: state,
            text: t,
          })
        : [];
    const canLifecycle = allowed("lifecycle");
    return {
      state: {
        title: t("devices.title"),
        starting: readStarting(t),
        agentLine: state?.agentActive === true ? t("devices.agentActive") : null,
        failure: failure ?? loadFailure,
        notice,
        attachedTitle: t("devices.thisThread"),
        openLabel: t("devices.open"),
        detachLabel: t("devices.detach"),
        shutDownLabel: t("devices.shutDown"),
        refreshLabel: t("devices.refresh"),
        busy,
        bootLimit:
          bootLimit === null || notice !== null
            ? null
            : {
                title: t("bootLimit.title"),
                text: bootLimitText(bootLimit.limit, bootLimit.requested.name, t),
                candidates: bootLimit.candidates.map(({ name, udid }) => ({
                  udid,
                  label: t("bootLimit.shutDown", { name }),
                })),
                cancelLabel: t("devices.cancel"),
              },
        apps: notice === null ? readApps(t, card) : null,
        recording: notice === null ? readRecording(t, card) : null,
        sections: sections.map(({ key, label }) => ({ id: key, title: label })),
        empty:
          notice === null && sections.length === 0
            ? {
                title: t("devices.emptyTitle"),
                detail: t("devices.emptyDetail"),
                actionLabel: t("devices.refreshAction"),
              }
            : null,
        footnote: notice === null && !canLifecycle ? t("devices.ownerOnly") : null,
      },
      lists: {
        attached:
          notice !== null
            ? []
            : attached.map((entry) => ({
                id: entry.udid,
                name: entry.name,
                detail: [entry.runtime, entry.source === "agent" ? t("device.agents") : null]
                  .filter((part) => part !== null)
                  .join(" · "),
                symbol: symbolOf(
                  devices().find((device) => device.udid === entry.udid) ?? { name: entry.name },
                ),
                statusLabel: entry.statusLabel,
                tone: entry.tone,
                accessibilityLabel: t("device.accessibility", {
                  name: entry.name,
                  status: entry.statusLabel,
                }),
                error: entry.error,
                pending: pending === entry.udid,
                chosen: attached.length > 1 && card?.udid === entry.udid,
                canOpen: entry.booted,
                canDetach: !busy && canLifecycle,
                canShutDown: !busy && canLifecycle && entry.booted,
              })),
        devices: sections.flatMap((section) =>
          section.rows.map((row) => {
            const { device } = row;
            const waits = pending === device.udid;
            const opens = row.action === null && row.attached && row.status === "running";
            return {
              id: device.udid,
              sectionId: section.key,
              name: device.name,
              detail: waits
                ? t(row.action === "start" ? "devices.startingRow" : "devices.attachingRow")
                : row.detail,
              symbol: symbolOf(device),
              attached: row.attached,
              pending: waits,
              action: row.action === null ? ("open" as const) : ("pick" as const),
              enabled: !busy && (row.action === null ? opens : canLifecycle),
            };
          }),
        ),
      },
    };
  };

  return {
    read,
    subscribe: changes.subscribe,
    act,
    install: async (path: string) => {
      const installed = await withApp(
        "install",
        (card) => {
          const asked = installAppRequest(card.udid, card.platform, path, remoteText());
          return asked.ok ? { ok: true, call: (device) => device.installApp(asked.input) } : asked;
        },
        ({ bundleId }) => ({ message: remoteText()("app.installed", { bundleId }), bundleId }),
      );
      return { bundleId: installed?.bundleId ?? null };
    },
    launch: async (typed: string) => {
      const bundleId = typed.trim();
      await withApp(
        "launch",
        (card) => {
          const asked = launchAppRequest(card.udid, bundleId, remoteText());
          return asked.ok ? { ok: true, call: (device) => device.launchApp(asked.input) } : asked;
        },
        () => ({ message: remoteText()("app.launched", { bundleId }), bundleId: null }),
      );
    },
    start: () => {
      running = true;
      const update = () => {
        reconcile();
        changed();
      };
      const stops = [
        machine.retain(),
        access.subscribe(update),
        deviceRecordings.subscribe(update),
        changes.subscribe(reconcile),
      ];
      reconcile();
      return () => {
        running = false;
        for (const stop of stops) stop();
        reconcile();
        readOver = null;
      };
    },
  };
}

export type DevicesSheet = ReturnType<typeof createSheet>;

/** The open sheets, by chat. */
export function createDevicesSheets(core: PhoneCore) {
  const sessions = createLiveSessions<SheetTopic, DevicesSheet>();
  const keyOf = (params: SheetParams) => JSON.stringify([params.environmentId, params.threadId]);
  return {
    find: (params: SheetParams) => sessions.find(keyOf(params)),
    topic: (params: SheetParams): TopicSource<SheetTopic> =>
      sessions.topic(keyOf(params), () => createSheet(core, params)),
  };
}
