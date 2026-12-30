import {
  createHostedPreviewSampler,
  type HostedPreviewSampler,
  type HostedPreviewStatus,
} from "@ryco/client-runtime/state/device/previewSampler";
import { devicePointSize, type DevicePoint } from "@ryco/client-runtime/state/device/devicePoint";
import { deviceVideoStreamAvailable } from "@ryco/client-runtime/state/device";
import type { DeviceRpcClient } from "@ryco/client-runtime/rpc";
import type { DeviceDescriptor, DeviceOrientation, DeviceUdid } from "@ryco/contracts";
import { DEVICE_LIVE_TOUCH_MESSAGE } from "@ryco/shared/deviceLiveInput";
import { ROTATE_LEFT } from "@ryco/shared/deviceOrientation";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell } from "../../bridge/source.ts";
import { errorMessageOr } from "../../errorMessage.ts";
import { remoteText } from "../../i18n/remoteText.ts";
import type { RemoteFrameKind } from "../../remoteScreens/remoteFrames.ts";
import { createLiveSessions } from "../../remoteScreens/liveSessions.ts";
import { createThreadMachine } from "../../remoteScreens/threadMachine.ts";
import { createTypingQueue, type TypedInput } from "../../remoteScreens/typing.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { devicesContract } from "./contract.ts";
import { createDeviceAccess } from "./deviceAccess.ts";
import { openLiveVideo, type LiveVideo } from "./liveVideo.ts";
import {
  deviceDriveAllowed,
  devicePressInput,
  devicePreviewStatusText,
  threadDevicePreview,
} from "./model/deviceViewerModel.ts";

type ViewerTopic = (typeof devicesContract)["topics"]["viewer"];
type ViewerState = ViewerTopic["state"]["Type"];
type ViewerParams = ViewerTopic["params"]["Type"];
type Button = ViewerState["buttons"][number]["id"];

/** The most `DeviceTypeTextInput` takes in one call. */
const DEVICE_TEXT_MAX_LENGTH = 4_096;

/** USB HID keyboard usages (page 7), which both platforms take. */
const KEY_USAGE = { return: 0x28, backspace: 0x2a, tab: 0x2b } as const;

/**
 * Clockwise degrees the picture turns for each orientation. Only iOS needs it: a rotated
 * simulator's framebuffer stays portrait while Android's frames turn.
 */
const IOS_ORIENTATION_ROTATION: Readonly<Record<DeviceOrientation, number>> = {
  portrait: 0,
  "landscape-left": -90,
  "portrait-upside-down": 180,
  "landscape-right": 90,
};

/** How the device's picture gets here now. */
type Stream =
  | { readonly mode: "video"; readonly client: DeviceRpcClient; readonly video: LiveVideo }
  | {
      readonly mode: "screenshots";
      readonly client: DeviceRpcClient;
      readonly sampler: HostedPreviewSampler;
    };

function createViewer(core: PhoneCore, params: ViewerParams, asked: AskedDevices) {
  const machine = createThreadMachine(core, params);
  const access = createDeviceAccess(machine);
  const changes = createCell(0);
  const changed = () => changes.write(changes.read() + 1);
  const show = (kind: RemoteFrameKind, data: Uint8Array | string | null) =>
    core.platform.remoteFrames.show(params.streamId, kind, data);

  let running = false;
  /** Counts only while that device runs. */
  let chosen: string | null = null;
  let stream: Stream | null = null;
  let streamed: DeviceUdid | null = null;
  /** The device whose video this phone or connection cannot show. */
  let withoutVideo: DeviceUdid | null = null;
  let sampling: { readonly status: HostedPreviewStatus; readonly error: string | null } = {
    status: "connecting",
    error: null,
  };
  let picture: { readonly width: number; readonly height: number } | null = null;
  let failure: string | null = null;
  let press: { readonly point: DevicePoint; readonly at: number } | null = null;

  const fail = (cause: unknown, fallback: "failure.input" | "failure.rotate" = "failure.input") => {
    failure = errorMessageOr(cause, remoteText()(fallback));
    changed();
  };

  const watched = () => {
    const threadState = access.threadState();
    const booted = (threadState?.devices ?? []).filter((device) => device.state === "booted");
    const preview = threadDevicePreview(threadState, remoteText());
    const device = booted.find((entry) => entry.udid === chosen) ?? preview?.device ?? null;
    return {
      threadState,
      booted,
      preview,
      device,
      udid: device?.udid ?? preview?.udid ?? null,
    };
  };
  const mayDrive = () => deviceDriveAllowed(machine.environment());

  const closeStream = () => {
    if (stream?.mode === "video") stream.video.close();
    else stream?.sampler.dispose();
    stream = null;
    press = null;
  };

  const openScreenshots = (client: DeviceRpcClient, udid: DeviceUdid): Stream => {
    sampling = { status: "connecting", error: null };
    const sampler = createHostedPreviewSampler({
      ownerId: params.streamId,
      hosted: true,
      screenshot: () => client.screenshot({ udid, format: "jpeg" }),
      paint: async (shot, isCurrent) => {
        if (!isCurrent()) return false;
        picture = { width: shot.width, height: shot.height };
        show("image", shot.bytesBase64);
        return true;
      },
      onStatus: (status) => {
        sampling = { ...sampling, status };
        changed();
      },
      onError: (error) => {
        if (error === sampling.error) return;
        sampling = { ...sampling, error };
        changed();
      },
      pageVisible: true,
      panelVisible: true,
    });
    return { mode: "screenshots", client, sampler };
  };

  const openVideo = (
    client: DeviceRpcClient,
    open: NonNullable<DeviceRpcClient["openFrameSource"]>,
    udid: DeviceUdid,
  ): Stream => ({
    mode: "video",
    client,
    video: openLiveVideo({
      open,
      udid,
      show,
      onChange: changed,
      onInputError: (message) => fail({ message }),
      onUnsupported: () => {
        withoutVideo = udid;
        stream = null;
        reconcile();
        changed();
      },
    }),
  });

  /** Streams what the screen shows, and nothing when it shows nothing. */
  const reconcile = () => {
    const { device, threadState, udid } = watched();
    const client = access.api();
    const wanted =
      running && machine.inFront() && client !== null && device?.state === "booted" ? udid : null;
    if (udid !== streamed && streamed !== null) {
      // Another device's picture must not stay under this one's name.
      closeStream();
      show("clear", null);
      picture = null;
      failure = null;
    }
    if (udid !== null) streamed = udid;
    if (wanted === null || client === null) {
      closeStream();
      return;
    }
    const open = client.openFrameSource;
    const mode =
      open !== undefined &&
      withoutVideo !== wanted &&
      deviceVideoStreamAvailable(client, threadState, device)
        ? "video"
        : "screenshots";
    if (stream !== null && stream.client === client && stream.mode === mode) return;
    closeStream();
    stream =
      mode === "video" && open !== undefined
        ? openVideo(client, open, wanted)
        : openScreenshots(client, wanted);
  };

  /** Typed for one device only: what still waits when another is watched goes nowhere. */
  const createTyping = (udid: DeviceUdid) =>
    createTypingQueue<keyof typeof KEY_USAGE>({
      send: async (input) => {
        const reachable = () =>
          running && watched().udid === udid && mayDrive() ? access.api() : null;
        const client = reachable();
        if (client === null) return;
        if ("text" in input) {
          for (let start = 0; start < input.text.length; start += DEVICE_TEXT_MAX_LENGTH) {
            if (reachable() !== client) return;
            await client.typeText({
              udid,
              text: input.text.slice(start, start + DEVICE_TEXT_MAX_LENGTH),
            });
          }
          return;
        }
        const key = { udid, keyCode: KEY_USAGE[input.key], modifiers: [] };
        await client.keyEvent({ ...key, direction: "down" });
        await client.keyEvent({ ...key, direction: "up" });
      },
      onError: (cause) => fail(cause),
    });
  let typing: {
    readonly udid: DeviceUdid;
    readonly queue: ReturnType<typeof createTyping>;
  } | null = null;
  const stopTyping = () => {
    typing?.queue.stop();
    typing = null;
  };
  const typeInto = (input: TypedInput<keyof typeof KEY_USAGE>) => {
    const { udid } = watched();
    if (typing !== null && typing.udid !== udid) stopTyping();
    // Not into a device whose screen the reader does not see yet.
    if (udid === null || picture === null || !running) return;
    typing ??= { udid, queue: createTyping(udid) };
    typing.queue.push(input);
  };

  /** Any use of the screen: an earlier failure is old news, and a paused preview goes on. */
  const interacted = () => {
    if (stream?.mode === "screenshots") stream.sampler.noteInteraction();
    if (failure === null) return;
    failure = null;
    changed();
  };

  const cover = (view: ReturnType<typeof watched>): ViewerState["cover"] => {
    const t = remoteText();
    const chooseLabel = t("viewer.choose");
    const plain = { busy: false, detail: null, chooseLabel: null };
    if (access.api() === null) {
      return { ...plain, title: t("viewer.offlineTitle"), detail: t("viewer.offlineDetail") };
    }
    if (view.udid === null) {
      return view.threadState === null && access.environmentState()?.status !== "error"
        ? { ...plain, busy: true, title: t("viewer.connecting") }
        : { ...plain, title: t("viewer.noneTitle"), detail: t("viewer.noneDetail"), chooseLabel };
    }
    if (view.device?.state !== "booted") {
      const starting = view.preview?.attaching === true || view.device?.state === "booting";
      return starting
        ? { ...plain, busy: true, title: t("device.booting") }
        : {
            ...plain,
            title: t("viewer.stoppedTitle", { name: view.device?.name ?? view.preview!.name }),
            detail: t("viewer.stoppedDetail"),
            chooseLabel,
          };
    }
    if (stream === null) return null;
    if (stream.mode === "video") {
      const status = stream.video.status();
      return status === "streaming"
        ? null
        : {
            ...plain,
            busy: true,
            title: t(status === "connecting" ? "viewer.connecting" : "viewer.reconnecting"),
          };
    }
    const title = devicePreviewStatusText(sampling.status, sampling.error, t);
    if (title === null) return null;
    return { ...plain, busy: !sampling.status.startsWith("paused"), title };
  };

  const buttons = (device: DeviceDescriptor | null): ViewerState["buttons"] => {
    const t = remoteText();
    const button = (id: Exclude<Button, "rotate">) => {
      const label = t(`viewer.${id}`);
      return { id, label, accessibilityLabel: t("viewer.press", { button: label }) };
    };
    return device?.platform === "android-emulator"
      ? [button("back"), button("home"), button("recents")]
      : [
          button("home"),
          {
            id: "rotate",
            label: t("viewer.rotate"),
            accessibilityLabel: t("viewer.rotateHint"),
          },
        ];
  };

  const read = (): TopicValue<ViewerTopic> => {
    const t = remoteText();
    const view = watched();
    const { booted, device, preview, udid } = view;
    const canDrive = mayDrive() && access.api() !== null && device?.state === "booted";
    const name = device?.name ?? preview?.name ?? t("device.device");
    const geometry = device?.geometry;
    const covered = cover(view);
    return {
      state: {
        name,
        status:
          failure ??
          (preview?.agentActive === true && udid === preview.udid
            ? t("viewer.agentUsing")
            : device?.state === "booted" && access.api() !== null && !canDrive
              ? t("viewer.watchingOnly")
              : null),
        statusFailed: failure !== null,
        screenLabel: t("viewer.screen", { name }),
        cover: covered,
        rotation:
          device?.platform === "ios-simulator"
            ? IOS_ORIENTATION_ROTATION[device.orientation ?? "portrait"]
            : 0,
        aspect: geometry ? geometry.pointWidth / geometry.pointHeight : null,
        udid,
        canDrive,
        buttons: canDrive ? buttons(device) : [],
        choices:
          booted.length < 2
            ? []
            : booted.map((entry) => ({
                udid: entry.udid,
                label:
                  entry.udid === preview?.udid
                    ? t("viewer.agentChip", { name: entry.name })
                    : entry.name,
                accessibilityLabel: t("viewer.watch", { name: entry.name }),
                selected: entry.udid === udid,
              })),
        labels: {
          done: t("viewer.done"),
          keyboard: t("viewer.keyboard"),
          typing: t("viewer.typing", { name }),
          tab: t("viewer.tab"),
          fit: t("viewer.fit"),
        },
      },
      lists: {},
    };
  };

  return {
    read,
    subscribe: changes.subscribe,
    start: () => {
      running = true;
      chosen = asked.take(params) ?? chosen;
      const stops = [
        machine.retain(),
        access.subscribe(() => {
          reconcile();
          changed();
        }),
      ];
      reconcile();
      return () => {
        running = false;
        for (const stop of stops) stop();
        stopTyping();
        closeStream();
        show("clear", null);
      };
    },
    watch: (udid: string) => {
      const next = watched().booted.find((device) => device.udid === udid);
      if (next === undefined) return;
      chosen = next.udid;
      reconcile();
      changed();
    },
    /** `cancel` lifts a finger that turned out to be the first of two. */
    touch: (phase: "down" | "move" | "up" | "cancel", x: number, y: number) => {
      const { device, udid } = watched();
      if (phase === "down") interacted();
      if (stream === null || picture === null || udid === null || !mayDrive()) return;
      const size = devicePointSize(device, picture.width, picture.height);
      const within = (value: number) => Math.min(1, Math.max(0, value));
      const point = {
        x: Math.round(within(x) * size.pointWidth),
        y: Math.round(within(y) * size.pointHeight),
      };
      if (
        press === null &&
        stream.mode === "video" &&
        stream.video.sendInput({
          type: DEVICE_LIVE_TOUCH_MESSAGE,
          phase: phase === "cancel" ? "up" : phase,
          ...point,
        })
      ) {
        return;
      }
      // No live input here (an older machine, a reconnect, screenshots): a tap or a swipe once
      // the finger lifts.
      if (phase === "down") press = { point, at: Date.now() };
      if (phase === "cancel") press = null;
      if (phase !== "up" || press === null) return;
      const { at, point: from } = press;
      press = null;
      const sent = devicePressInput({ udid, from, to: point, durationMs: Date.now() - at });
      if (sent === null) return;
      const { client } = stream;
      (sent.kind === "tap" ? client.tap(sent.input) : client.swipe(sent.input)).catch(
        (cause: unknown) => fail(cause),
      );
    },
    press: (button: Button) => {
      const { device, udid } = watched();
      const client = access.api();
      interacted();
      if (client === null || udid === null || picture === null || !mayDrive()) return;
      if (button === "rotate") {
        client
          .setOrientation({ udid, orientation: ROTATE_LEFT[device?.orientation ?? "portrait"] })
          .catch((cause: unknown) => fail(cause, "failure.rotate"));
        return;
      }
      client.pressButton({ udid, button }).catch((cause: unknown) => fail(cause));
    },
    type: (text: string) => {
      interacted();
      if (text.length > 0) typeInto({ text });
    },
    key: (key: keyof typeof KEY_USAGE) => {
      interacted();
      typeInto({ key });
    },
    drawn: (event: "picture" | "failed", width: number, height: number) => {
      if (event === "failed") {
        if (stream?.mode === "video") stream.video.decoderFailed();
        return;
      }
      if (width > 0 && height > 0) picture = { width, height };
      if (stream?.mode === "video") stream.video.drawn();
    },
  };
}

export type DeviceViewer = ReturnType<typeof createViewer>;

/** The device the reader opened from a chat's sheet, until that chat's viewer shows it. */
function createAskedDevices() {
  const asked = new Map<string, string>();
  const keyOf = (chat: { readonly environmentId: string; readonly threadId: string }) =>
    JSON.stringify([chat.environmentId, chat.threadId]);
  return {
    ask: (chat: Parameters<typeof keyOf>[0], udid: string) => void asked.set(keyOf(chat), udid),
    take: (chat: Parameters<typeof keyOf>[0]): string | null => {
      const udid = asked.get(keyOf(chat)) ?? null;
      asked.delete(keyOf(chat));
      return udid;
    },
  };
}

type AskedDevices = ReturnType<typeof createAskedDevices>;

/** The open viewers, by the id of the stream each one draws. */
export function createDeviceViewers(core: PhoneCore) {
  const asked = createAskedDevices();
  const sessions = createLiveSessions<ViewerTopic, DeviceViewer>();
  return {
    find: sessions.find,
    ask: asked.ask,
    topic: (params: ViewerParams): TopicSource<ViewerTopic> =>
      sessions.topic(params.streamId, () => createViewer(core, params, asked)),
  };
}
