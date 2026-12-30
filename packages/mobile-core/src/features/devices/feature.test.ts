import type { DeviceFrameSourceHandlers } from "@ryco/client-runtime/connection";
import type { DeviceRpcClient } from "@ryco/client-runtime/rpc";
import {
  registerDeviceConnection,
  resetDeviceRuntimeForTests,
} from "@ryco/client-runtime/state/device";
import {
  DeviceUdid,
  ThreadId,
  type DeviceDescriptor,
  type ThreadDeviceState,
} from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  at,
  ENVIRONMENT,
  HERE,
  startThreadHost,
  THREAD,
} from "../../../test/support/threadHost.ts";
import type { devicesContract } from "./contract.ts";
import { devicesFeature } from "./feature.ts";
import { deviceRecordings } from "./model/devicePickerModel.ts";

type Topics = (typeof devicesContract)["topics"];
const PHONE = DeviceUdid.make("PHONE-1");
const PAD = DeviceUdid.make("PAD-1");
const STREAM = { streamId: "stream-1" };

const phone: DeviceDescriptor = {
  platform: "ios-simulator",
  udid: PHONE,
  name: "iPhone 17 Pro",
  runtime: "iOS 26.0",
  state: "booted",
  bootSource: "user",
  geometry: { pointWidth: 400, pointHeight: 800, scale: 3 },
};
const pad: DeviceDescriptor = {
  ...phone,
  udid: PAD,
  name: "iPad Air",
  family: "tablet",
  state: "shutdown",
};

let version = 0;
const stateOf = (fields: Partial<ThreadDeviceState> = {}): ThreadDeviceState => ({
  threadId: ThreadId.make(THREAD),
  version: ++version,
  attachedDeviceUdid: PHONE,
  devices: [phone],
  agentActive: false,
  availability: { kind: "available" },
  lastError: null,
  ...fields,
});

/** A machine with a phone that runs and a tablet that does not. */
function createDeviceClient(first: ThreadDeviceState) {
  const sources: Array<{
    readonly handlers: DeviceFrameSourceHandlers;
    readonly sendText: ReturnType<typeof vi.fn>;
    readonly requestResync: ReturnType<typeof vi.fn>;
    readonly close: ReturnType<typeof vi.fn>;
  }> = [];
  let emit: Parameters<DeviceRpcClient["onEvent"]>[0] = () => undefined;
  const client = {
    onEvent: vi.fn((listener: typeof emit) => {
      emit = listener;
      return () => undefined;
    }),
    openFrameSource: vi.fn((_udid: string, handlers: DeviceFrameSourceHandlers) => {
      const source = {
        handlers,
        sendText: vi.fn(() => true),
        requestResync: vi.fn(() => true),
        close: vi.fn(),
      };
      sources.push(source);
      return source;
    }),
    getThreadState: vi.fn(async () => first),
    list: vi.fn(async () => ({ devices: [phone, pad], availability: first.availability })),
    screenshot: vi.fn(async () => ({
      udid: PHONE,
      format: "jpeg",
      bytesBase64: "AQID",
      width: 1200,
      height: 2400,
      capturedAt: at(0),
    })),
    boot: vi.fn(async (): Promise<unknown> => ({ kind: "booted", device: pad })),
    attach: vi.fn(async () => stateOf({ attachedDeviceUdid: PAD, devices: [phone, pad] })),
    detach: vi.fn(async () => stateOf({ attachedDeviceUdid: null })),
    shutdown: vi.fn(async () => undefined),
    tap: vi.fn(async () => undefined),
    swipe: vi.fn(async () => undefined),
    typeText: vi.fn(async (_input: { readonly text: string }) => undefined),
    keyEvent: vi.fn(async () => undefined),
    pressButton: vi.fn(async () => undefined),
    setOrientation: vi.fn(async () => undefined),
    installApp: vi.fn(async () => ({ bundleId: "com.example.app" })),
    launchApp: vi.fn(async () => ({})),
    startRecording: vi.fn(async () => ({ path: "/tmp/a.mp4", startedAt: at(0) })),
    stopRecording: vi.fn(async () => ({ path: "/tmp/a.mp4", durationMs: 5_000 })),
  };
  return {
    client,
    sources,
    announce: (state: ThreadDeviceState) => emit({ type: "device.thread-state", state }),
  };
}

let host: ReturnType<typeof startThreadHost>;
let device: ReturnType<typeof createDeviceClient>;

function start(first = stateOf()) {
  device = createDeviceClient(first);
  host = startThreadHost(undefined, {
    features: (core) => [devicesFeature(core)],
    calls: { device: device.client },
  });
  registerDeviceConnection(ENVIRONMENT, device.client as unknown as DeviceRpcClient);
}
const open = <Key extends keyof Topics>(topic: Key, params: object = {}) => {
  const id = host.bridge.subscribe(`devices.${topic}`, { ...HERE, ...params });
  return {
    read: () => host.bridge.value<Topics[Key]>(id),
    close: () => host.bridge.post({ type: "unsubscribe", id }),
  };
};
const run = async (command: string, payload: object = {}) => {
  const result = await host.bridge.run(`devices.${command}`, payload);
  await host.settle();
  return result;
};
const act = (action: string, udid: string | null = null) => run("act", { ...HERE, action, udid });

const frame = (sequence: number, kind: "config" | "key" | "delta") => ({
  header: {
    deviceId: PHONE,
    sequence,
    timestampMs: sequence,
    keyframe: kind === "key",
    codecConfig: kind === "config",
  },
  payload: new Uint8Array([sequence]),
});
const receive = (index: number, ...frames: ReadonlyArray<ReturnType<typeof frame>>) => {
  for (const each of frames) device.sources[index]!.handlers.onFrame(each, 1);
};
const drawn = () => run("drawn", { ...STREAM, event: "picture", width: 1200, height: 2400 });

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at(60)) }));
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  resetDeviceRuntimeForTests();
  deviceRecordings.set(deviceRecordings.key(ENVIRONMENT, PHONE), { kind: "idle", saved: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the live device", () => {
  const watch = async (first?: ThreadDeviceState) => {
    start(first);
    const viewer = open("viewer", STREAM);
    await host.settle();
    await host.settle();
    return viewer;
  };

  it("hands the view a decodable stream, and says when a picture shows", async () => {
    const viewer = await watch();
    expect(viewer.read().state).toMatchObject({
      name: "iPhone 17 Pro",
      cover: { busy: true, title: "Connecting…" },
      aspect: 0.5,
      canDrive: true,
    });
    // Nothing before the parameter sets can be decoded.
    receive(0, frame(1, "delta"), frame(2, "config"), frame(3, "key"), frame(4, "delta"));
    expect(host.showFrame.mock.calls.map(([, kind]) => kind)).toEqual([
      "video-config",
      "video-key",
      "video-delta",
    ]);
    await drawn();
    expect(viewer.read().state.cover).toBeNull();
  });

  it("streams only while the screen is open and the app in front", async () => {
    const viewer = await watch();
    host.lifecycle("background");
    expect(device.sources[0]!.close).toHaveBeenCalledOnce();
    host.lifecycle("foreground");
    expect(device.sources).toHaveLength(2);
    viewer.close();
    expect(device.sources[1]!.close).toHaveBeenCalledOnce();
    expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "clear", null);
    // A command that was on its way does nothing any more.
    await run("touch", { ...STREAM, phase: "down", x: 0.5, y: 0.5 });
    expect(device.sources[1]!.sendText).not.toHaveBeenCalled();
  });

  it("sends a finger as it moves where the machine takes live input", async () => {
    await watch();
    await drawn();
    device.sources[0]!.handlers.onText?.(
      JSON.stringify({ type: "device.input.ready", input: true }),
      1,
    );
    await run("touch", { ...STREAM, phase: "down", x: 0.5, y: 0.25 });
    await run("touch", { ...STREAM, phase: "move", x: 0.5, y: 2 });
    const sent = device.sources[0]!.sendText.mock.calls.map(([text]) => JSON.parse(text));
    expect(sent).toMatchObject([
      { phase: "down", x: 200, y: 200 },
      { phase: "move", x: 200, y: 800 },
    ]);
    expect(device.client.tap).not.toHaveBeenCalled();
  });

  it("taps and swipes on release where it does not", async () => {
    await watch();
    await drawn();
    await run("touch", { ...STREAM, phase: "down", x: 0.5, y: 0.5 });
    await run("touch", { ...STREAM, phase: "up", x: 0.5, y: 0.5 });
    expect(device.client.tap).toHaveBeenCalledWith({ udid: PHONE, x: 200, y: 400 });
    await run("touch", { ...STREAM, phase: "down", x: 0.5, y: 0.75 });
    await run("touch", { ...STREAM, phase: "up", x: 0.5, y: 0.25 });
    expect(device.client.swipe).toHaveBeenCalledWith(
      expect.objectContaining({ fromY: 600, toY: 200 }),
    );
  });

  it("types in order, letters together and keys on their own", async () => {
    await watch();
    await drawn();
    let free = () => undefined as void;
    device.client.typeText.mockImplementationOnce(
      () => new Promise((resolve) => (free = () => resolve(undefined))),
    );
    await run("type", { ...STREAM, text: "h" });
    await run("type", { ...STREAM, text: "e" });
    await run("type", { ...STREAM, text: "y" });
    await run("key", { ...STREAM, key: "return" });
    free();
    await host.settle();
    expect(device.client.typeText.mock.calls.map(([{ text }]) => text)).toEqual(["h", "ey"]);
    expect(device.client.keyEvent.mock.calls).toMatchObject([
      [{ keyCode: 0x28, direction: "down" }],
      [{ keyCode: 0x28, direction: "up" }],
    ]);
  });

  it("types nothing into a device the reader did not type for", async () => {
    await watch(stateOf({ devices: [phone, { ...pad, state: "booted" }] }));
    await drawn();
    let free = () => undefined as void;
    device.client.typeText.mockImplementationOnce(
      () => new Promise((resolve) => (free = () => resolve(undefined))),
    );
    await run("type", { ...STREAM, text: "h" });
    await run("type", { ...STREAM, text: "ey" });
    await run("watch", { ...STREAM, udid: PAD });
    free();
    await host.settle();
    // Its screen does not show yet.
    await run("type", { ...STREAM, text: "un" });
    await run("press", { ...STREAM, button: "home" });
    expect(device.client.pressButton).not.toHaveBeenCalled();
    await drawn();
    await run("type", { ...STREAM, text: "you" });
    expect(device.client.typeText.mock.calls.map(([input]) => input)).toEqual([
      { udid: PHONE, text: "h" },
      { udid: PAD, text: "you" },
    ]);
  });

  it("lets everybody watch and only the owner touch", async () => {
    start();
    host.setConnected(true, "client");
    const viewer = open("viewer", STREAM);
    await host.settle();
    await host.settle();
    expect(viewer.read().state).toMatchObject({
      canDrive: false,
      buttons: [],
      status: "Watching only",
    });
    await drawn();
    await run("touch", { ...STREAM, phase: "down", x: 0.5, y: 0.5 });
    await run("touch", { ...STREAM, phase: "up", x: 0.5, y: 0.5 });
    await run("press", { ...STREAM, button: "home" });
    await run("type", { ...STREAM, text: "x" });
    expect(device.client.tap).not.toHaveBeenCalled();
    expect(device.client.pressButton).not.toHaveBeenCalled();
    expect(device.client.typeText).not.toHaveBeenCalled();
  });

  it("turns to screenshots when the video cannot be shown", async () => {
    const viewer = await watch();
    device.sources[0]!.handlers.onReset?.("unavailable", { generation: 1, retryInMs: null });
    expect(viewer.read().state.cover).toMatchObject({ busy: true });
    await vi.waitFor(() =>
      expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "image", "AQID"),
    );
    await host.settle();
    expect(viewer.read().state.cover).toBeNull();
    expect(device.sources).toHaveLength(1);
  });

  it("asks for a new picture when the decoder gives up, and stops asking in the end", async () => {
    const viewer = await watch();
    await drawn();
    const failed = () => run("drawn", { ...STREAM, event: "failed", width: 0, height: 0 });
    await failed();
    expect(viewer.read().state.cover).toMatchObject({ title: "Reconnecting…" });
    expect(device.sources[0]!.requestResync).toHaveBeenCalledOnce();
    await failed();
    await failed();
    expect(device.sources[0]!.close).toHaveBeenCalled();
    expect(device.client.screenshot).toHaveBeenCalled();
  });

  it("says why there is no picture", async () => {
    const viewer = await watch(stateOf({ attachedDeviceUdid: null }));
    expect(viewer.read().state.cover).toMatchObject({
      title: "No device attached to this thread",
      chooseLabel: "Choose a device",
    });
    device.announce(stateOf({ devices: [{ ...phone, state: "shutdown" }] }));
    await host.settle();
    expect(viewer.read().state.cover).toMatchObject({ title: "iPhone 17 Pro is not running" });
    host.goOffline();
    await host.settle();
    expect(viewer.read().state.cover).toMatchObject({ title: "This machine is offline" });
  });

  it("clears the picture when the reader watches another device", async () => {
    const running = { ...pad, state: "booted" as const };
    const viewer = await watch(stateOf({ devices: [phone, running] }));
    expect(viewer.read().state.choices.map(({ label }) => label)).toEqual([
      "iPhone 17 Pro · agent",
      "iPad Air",
    ]);
    await run("watch", { ...STREAM, udid: PAD });
    expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "clear", null);
    expect(device.client.openFrameSource).toHaveBeenLastCalledWith(PAD, expect.anything());
    expect(viewer.read().state.name).toBe("iPad Air");
  });
});

describe("a device opened from the list", () => {
  it("is the one the live screen starts with, once", async () => {
    const running = { ...pad, state: "booted" as const };
    start(stateOf({ devices: [phone, running] }));
    await run("act", { ...HERE, action: "open", udid: PAD });
    const viewer = open("viewer", STREAM);
    await host.settle();
    await host.settle();
    expect(viewer.read().state.name).toBe("iPad Air");
    const next = open("viewer", { ...STREAM, streamId: "stream-2" });
    await host.settle();
    expect(next.read().state.name).toBe("iPhone 17 Pro");
  });
});

describe("the list of devices", () => {
  const list = async (first?: ThreadDeviceState) => {
    start(first);
    const sheet = open("sheet");
    await host.settle();
    await host.settle();
    return sheet;
  };

  it("starts a device and attaches it to the chat", async () => {
    const sheet = await list();
    expect(sheet.read().lists.devices).toMatchObject([
      { id: PHONE, action: "open", symbol: "iphone" },
      { id: PAD, action: "pick", symbol: "ipad", detail: "iOS 26.0 · Stopped" },
    ]);
    await act("pick", PAD);
    expect(device.client.boot).toHaveBeenCalledWith({ udid: PAD, threadId: THREAD });
    expect(sheet.read().lists.attached).toMatchObject([{ id: PAD }]);
    expect(open("pill").read().state.pill).toMatchObject({ name: "iPad Air" });
  });

  it("offers to shut one down when the machine runs as many as it may", async () => {
    const sheet = await list();
    device.client.boot.mockResolvedValueOnce({
      kind: "boot-limit-reached",
      limit: 1,
      rycoBooted: [phone],
    });
    await act("pick", PAD);
    expect(sheet.read().state.bootLimit).toMatchObject({
      candidates: [{ udid: PHONE, label: "Shut down iPhone 17 Pro" }],
    });
    await act("free-slot", PHONE);
    expect(device.client.shutdown).toHaveBeenCalledWith({ udid: PHONE });
    expect(device.client.attach).toHaveBeenCalledWith({ threadId: THREAD, udid: PAD });
    expect(sheet.read().state.bootLimit).toBeNull();
  });

  it("says what failed, and takes no owner's action from anybody else", async () => {
    const sheet = await list();
    device.client.detach.mockRejectedValueOnce(new Error("The device is busy."));
    await act("detach", PHONE);
    expect(sheet.read().state.failure).toBe("The device is busy.");
    host.setConnected(true, "client");
    await act("detach", PHONE);
    await act("shut-down", PHONE);
    expect(device.client.detach).toHaveBeenCalledOnce();
    expect(device.client.shutdown).not.toHaveBeenCalled();
    expect(sheet.read().state).toMatchObject({
      apps: null,
      recording: null,
      footnote: "Only the node's owner can start, attach or shut down devices.",
    });
  });

  it("installs and launches an app, and says what is wrong with a path", async () => {
    const sheet = await list();
    await run("install", { ...HERE, path: "App.app" });
    expect(sheet.read().state.apps).toMatchObject({
      failed: true,
      message: "Use the full path on the node, starting with /.",
    });
    expect((await run("install", { ...HERE, path: "/tmp/App.app" })).value).toEqual({
      bundleId: "com.example.app",
    });
    await run("launch", { ...HERE, bundleId: "com.example.app" });
    expect(device.client.launchApp).toHaveBeenCalledWith({
      udid: PHONE,
      bundleId: "com.example.app",
    });
    expect(sheet.read().state.apps).toMatchObject({
      failed: false,
      recent: ["com.example.app"],
      message: "Launched com.example.app.",
    });
  });

  it("records, and says where the recording is", async () => {
    const sheet = await list();
    await act("toggle-recording");
    expect(sheet.read().state.recording).toMatchObject({ recording: true, actionLabel: "Stop" });
    await act("toggle-recording");
    expect(sheet.read().state.recording?.text).toBe("Saved 0:05 to /tmp/a.mp4");
  });
});
