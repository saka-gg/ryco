import "../../index.css";
import { useRef } from "react";
import WorkspaceMiniPlayer from "../../deviceWorkspace/WorkspaceMiniPlayer";
import {
  deviceWorkspaceThreadKey,
  floatWorkspaceDevice,
  forgetReleasedDevice,
} from "../../deviceWorkspace/deviceWorkspaceActions";
import { useWorkspaceMiniPlayerStore } from "../../deviceWorkspace/workspaceMiniPlayerStore";
import { page } from "vite-plus/test/browser";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import {
  EnvironmentId,
  ThreadId,
  type DeviceDescriptor,
  type ThreadDeviceState,
} from "@ryco/contracts";
import { useDeviceStateStore } from "@ryco/client-runtime/state/device";
import { useDeviceTabsStore } from "../../deviceWorkspace/deviceTabsStore";
import { screenGeometry } from "./DeviceFrame";
import SimulatorPanel from "./SimulatorPanel";

vi.mock("../../composerDraftStore", () => ({ DraftId: { make: (value: string) => value } }));
vi.mock("../../env", () => ({ isHostedHubMode: () => false }));
vi.mock("../../hostedHub/state", () => ({
  useHostedHubStore: (selector: (state: { effectiveRole: string; nodes: [] }) => unknown) =>
    selector({ effectiveRole: "owner", nodes: [] }),
  hostedHubController: {
    acknowledgeDeliveryUnknown: vi.fn(),
    markEnvironmentDeliveryUnknown: vi.fn(),
  },
  getHostedEnvironmentSessions: () => ({
    read: () => undefined,
    getSnapshot: () => ({ records: new Map() }),
    subscribe: () => () => undefined,
  }),
}));
vi.mock("../../hostedHub/hostedConnectionCoordinator", () => ({
  useHostedWorkspaceState: () => ({ machines: [] }),
}));

const mocks = vi.hoisted(() => ({
  api: {
    list: vi.fn(),
    getThreadState: vi.fn(),
    screenshot: vi.fn(),
    typeText: vi.fn(),
    keyEvent: vi.fn(),
    tap: vi.fn(),
    swipe: vi.fn(),
    pressButton: vi.fn(),
    attach: vi.fn(),
    detach: vi.fn(),
    setOrientation: vi.fn(),
  },
  nativeVideo: vi.fn(),
  openFrameSource: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../../environmentApi", () => ({ readEnvironmentApi: () => ({ device: mocks.api }) }));
vi.mock("../../environments/runtime", () => ({
  readEnvironmentConnection: () => ({
    client: { device: { openFrameSource: mocks.openFrameSource } },
  }),
}));
vi.mock("./useDeviceVideoStream", () => ({
  deviceVideoDecodingSupported: () => true,
  useDeviceVideoStream: mocks.nativeVideo,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("./NodeDeviceSetup", () => ({
  useNodeDeviceSettings: () => ({
    target: null,
    canManage: true,
    showSetup: false,
    devicesOff: false,
    dismiss: () => {},
  }),
  NodeDeviceSetup: () => null,
  TurnOnDevicesButton: () => null,
}));

const environmentId = EnvironmentId.make("android-browser-test");
const threadId = ThreadId.make("android-thread");
const android: DeviceDescriptor = {
  platform: "android-emulator",
  udid: "android:Pixel",
  name: "Pixel",
  runtime: "Android",
  state: "booted",
  bootSource: "user",
  geometry: { pointWidth: 200, pointHeight: 400, scale: 1 },
};
let snapshot: ThreadDeviceState;
let generation = 0;
function updateAttachment(udid: string | null) {
  snapshot = { ...snapshot, version: snapshot.version + 1, attachedDeviceUdid: udid };
  useDeviceStateStore.getState().applyThreadSnapshot(environmentId, generation, snapshot);
}
async function mount() {
  return render(
    <div style={{ width: "min(600px, 100vw)", height: 700, display: "flex" }}>
      <SimulatorPanel environmentId={environmentId} threadId={threadId} />
    </div>,
  );
}
const thread = { environmentId, threadId };
const threadKey = deviceWorkspaceThreadKey(thread);
const openPanel = vi.fn();
function FloatingChat() {
  const containerRef = useRef<HTMLDivElement>(null);
  const state = useWorkspaceMiniPlayerStore((store) => store.byThreadKey[threadKey]);
  return (
    <div
      ref={containerRef}
      data-testid="chat"
      className="relative"
      style={{ width: 700, height: 680 }}
    >
      {state ? (
        <WorkspaceMiniPlayer
          {...thread}
          containerRef={containerRef}
          state={state}
          onOpenDevicePanel={openPanel}
        />
      ) : null}
    </div>
  );
}
function drag(element: Element, dx: number, dy: number) {
  for (const [type, clientX, clientY] of [
    ["pointerdown", 0, 0],
    ["pointermove", dx, dy],
    ["pointerup", dx, dy],
  ] as const) {
    element.dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerId: 77, clientX, clientY }),
    );
  }
}
function sendKey(key: string) {
  const canvas = document.querySelector("canvas")!;
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  canvas.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
}
beforeEach(() => {
  vi.clearAllMocks();
  forgetReleasedDevice(threadKey, android.udid);
  useWorkspaceMiniPlayerStore.setState({ byThreadKey: {} });
  useDeviceStateStore.setState({ environmentById: {}, threadByKey: {} });
  useDeviceTabsStore.setState({ byThreadKey: {} });
  generation = useDeviceStateStore.getState().beginConnection(environmentId);
  snapshot = {
    threadId,
    version: 1,
    attachedDeviceUdid: android.udid,
    attachPhase: null,
    devices: [android],
    agentActive: false,
    availability: { kind: "available" },
    lastError: null,
  };
  useDeviceStateStore
    .getState()
    .applyInventory(environmentId, generation, snapshot.devices, snapshot.availability);
  useDeviceStateStore.getState().applyThreadSnapshot(environmentId, generation, snapshot);
  mocks.api.list.mockImplementation(async () => ({
    devices: snapshot.devices,
    availability: snapshot.availability,
  }));
  mocks.api.getThreadState.mockImplementation(async () => snapshot);
  mocks.api.attach.mockImplementation(async ({ udid }) => ({
    ...snapshot,
    version: snapshot.version + 1,
    attachedDeviceUdid: udid,
  }));
  for (const method of [
    mocks.api.typeText,
    mocks.api.keyEvent,
    mocks.api.tap,
    mocks.api.swipe,
    mocks.api.pressButton,
    mocks.api.detach,
    mocks.api.setOrientation,
  ])
    method.mockResolvedValue(undefined);
  mocks.nativeVideo.mockReturnValue({
    status: "idle",
    error: null,
    dimensions: null,
    input: { ready: false, send: () => false },
  });
  mockAndroidScreen(200, 400);
});

function mockAndroidScreen(width: number, height: number) {
  const image = document.createElement("canvas");
  image.width = width;
  image.height = height;
  image.getContext("2d")!.fillRect(0, 0, width, height);
  mocks.api.screenshot.mockResolvedValue({
    udid: android.udid,
    name: "screen.png",
    mimeType: "image/png",
    width,
    height,
    bytesBase64: image.toDataURL().split(",")[1],
    capturedAt: new Date().toISOString(),
    sizeBytes: 100,
  });
}

describe("Android simulator pane", () => {
  it("floats a full-screen interactive preview, resizes and restores it without detaching", async () => {
    await page.viewport(840, 760);
    floatWorkspaceDevice(thread, android.udid);
    await render(<FloatingChat />);
    const screen = page.getByLabelText("Pixel screen");
    await expect.poll(() => document.querySelector("canvas")?.width).toBe(200);
    const box = () =>
      page
        .getByRole("dialog", { name: "Pixel, floating over the chat" })
        .element()
        .getBoundingClientRect();
    const chat = page.getByTestId("chat").element();
    const offset = () => box().left - chat.getBoundingClientRect().left;
    await expect
      .poll(() => screen.element().getBoundingClientRect().toJSON())
      .toEqual(box().toJSON());
    const controls = page.getByRole("toolbar", { name: "Pixel controls" }).element();
    await screen.hover();
    await expect.poll(() => getComputedStyle(controls).opacity).toBe("1");
    await page.getByTestId("chat").hover({ position: { x: 12, y: 12 } });
    await expect
      .poll(() => getComputedStyle(controls).opacity)
      .toBe(window.matchMedia("(hover: hover)").matches ? "0" : "1");
    const start = offset();
    const width = box().width;
    drag(page.getByRole("button", { name: "Move device" }).element(), -80, 20);
    await expect.poll(offset).toBe(start - 80);
    drag(page.getByRole("separator", { name: "Resize from the right edge" }).element(), -60, 0);
    await expect.poll(() => box().width).toBe(width - 60);
    expect(box().height).toBe(2 * box().width);
    expect(mocks.api.tap).not.toHaveBeenCalled();
    expect(mocks.api.swipe).not.toHaveBeenCalled();
    await screen.click();
    expect(mocks.api.tap).toHaveBeenCalledWith(
      expect.objectContaining({ udid: android.udid, x: 100, y: 200 }),
    );
    await page.getByRole("button", { name: "Back", exact: true }).click();
    expect(mocks.api.pressButton).toHaveBeenCalledWith({ udid: android.udid, button: "back" });
    await page.getByRole("button", { name: "Hide device" }).click();
    await expect.element(screen).not.toBeInTheDocument();
    expect(mocks.api.detach).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Show Pixel" }).click();
    await expect.element(screen).toBeVisible();
    expect(offset()).toBe(start - 80);
    expect(box().width).toBe(width - 60);
    await page.getByRole("button", { name: "Open in right panel" }).click();
    expect(openPanel).toHaveBeenCalledOnce();
    await expect.element(screen).not.toBeInTheDocument();
    expect(mocks.api.detach).not.toHaveBeenCalled();
  });
  it("moves an interactive device beneath the sidebar and keeps it there after hiding", async () => {
    await page.viewport(840, 760);
    floatWorkspaceDevice(thread, android.udid);
    await render(
      <div className="flex">
        <FloatingChat />
        <div data-slot="crown-rail-slot" className="relative w-[72px]">
          <div
            data-slot="crown-overview"
            data-state="open"
            className="absolute right-3 top-3 h-[420px] w-12"
          />
        </div>
      </div>,
    );
    const box = () =>
      page
        .getByRole("dialog", { name: "Pixel, floating over the chat" })
        .element()
        .getBoundingClientRect();
    const rail = () =>
      document.querySelector('[data-slot="crown-overview"]')!.getBoundingClientRect();
    await expect.poll(() => document.querySelector("canvas")?.width).toBe(200);
    const width = box().width;
    await page.getByRole("button", { name: "Place below sidebar" }).click();
    await expect.poll(() => box().right).toBe(rail().right);
    expect(box().top).toBe(rail().bottom + 12);
    expect(box().width).toBeLessThan(width);
    const move = page
      .getByRole("button", { name: "Move device" })
      .element()
      .getBoundingClientRect();
    const close = page
      .getByRole("button", { name: "Close floating device" })
      .element()
      .getBoundingClientRect();
    expect(close.top).toBeGreaterThan(move.bottom);
    expect(close.right).toBeLessThan(box().right);
    await page.getByRole("button", { name: "Hide device" }).click();
    await page.getByRole("button", { name: "Show Pixel" }).click();
    await expect.poll(() => box().right).toBe(rail().right);
    await expect.poll(() => document.querySelector("canvas")?.width).toBe(200);
    await page.getByLabelText("Pixel screen").click();
    expect(mocks.api.tap).toHaveBeenCalledWith(expect.objectContaining({ x: 100, y: 200 }));
    await page.getByRole("button", { name: "Return to chat" }).click();
    await expect.poll(() => box().width).toBe(width);
    expect(box().right).toBeLessThan(rail().left);
    expect(openPanel).not.toHaveBeenCalled();
  });

  it("fits a rotated Android stream even before discovery reports the new geometry", async () => {
    mockAndroidScreen(400, 200);
    await page.viewport(840, 760);
    floatWorkspaceDevice(thread, android.udid);
    await render(<FloatingChat />);
    const screen = page.getByLabelText("Pixel screen");
    await expect.poll(() => document.querySelector("canvas")?.width).toBe(400);
    await expect
      .poll(
        () =>
          screen.element().getBoundingClientRect().width /
          screen.element().getBoundingClientRect().height,
      )
      .toBe(2);
    await screen.click();
    expect(mocks.api.tap).toHaveBeenCalledWith(expect.objectContaining({ x: 200, y: 100 }));
    await page.getByRole("button", { name: "Close floating device" }).click();
    await expect.element(screen).not.toBeInTheDocument();
  });
  it("renders the PNG preview, maps pixel input, and exposes Android buttons", async () => {
    await mount();
    await expect.poll(() => document.querySelector("canvas")?.width).toBe(200);
    expect(document.querySelector('[data-device-kind="androidPhone"] canvas')).not.toBeNull();
    expect(screenGeometry("androidPhone", 200, 400).insetXPct).toBeLessThan(10);
    expect(mocks.nativeVideo.mock.calls.at(-1)?.[0].udid).toBeNull();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    expect(mocks.api.pressButton).toHaveBeenCalledWith({ udid: android.udid, button: "back" });
    await page.getByRole("button", { name: "Recents", exact: true }).click();
    expect(mocks.api.pressButton).toHaveBeenCalledWith({ udid: android.udid, button: "recents" });
    // The emulator turns itself; iOS's left/right pair is not offered.
    await page.getByRole("button", { name: "Rotate", exact: true }).click();
    expect(mocks.api.pressButton).toHaveBeenCalledWith({ udid: android.udid, button: "rotate" });
    await expect
      .element(page.getByRole("button", { name: "Rotate left", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Record screen", exact: true }))
      .toBeEnabled();
    await page.getByLabelText("Pixel screen").click();
    const point = mocks.api.tap.mock.calls.at(-1)?.[0];
    expect(point.udid).toBe(android.udid);
    expect(point.x).toBeCloseTo(100, 0);
    expect(point.y).toBeCloseTo(200, 0);
  });
  it("preserves a,b,Backspace,Enter while the first RPC is delayed", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.api.typeText.mockImplementationOnce(() => pending);
    await mount();
    sendKey("a");
    sendKey("b");
    sendKey("Backspace");
    sendKey("Enter");
    await expect.poll(() => mocks.api.typeText.mock.calls.length).toBe(1);
    expect(mocks.api.keyEvent).not.toHaveBeenCalled();
    release();
    await expect.poll(() => mocks.api.keyEvent.mock.calls.length).toBe(2);
    expect(mocks.api.typeText.mock.calls.map(([input]) => input.text)).toEqual(["a", "b"]);
    expect(mocks.api.keyEvent.mock.calls.map(([input]) => input.keyCode)).toEqual([42, 40]);
    expect(mocks.api.keyEvent.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.api.typeText.mock.invocationCallOrder[1]!,
    );
  });
  it.each(["detach", "reconnect"])("drops pending keyboard input after %s", async (change) => {
    let release!: () => void;
    mocks.api.typeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await mount();
    sendKey("a");
    sendKey("b");
    sendKey("Backspace");
    await expect.poll(() => mocks.api.typeText.mock.calls.length).toBe(1);
    if (change === "detach") updateAttachment(null);
    else useDeviceStateStore.getState().beginConnection(environmentId);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.api.typeText).toHaveBeenCalledTimes(1);
    expect(mocks.api.keyEvent).not.toHaveBeenCalled();
  });
  it("cancels the queued suffix on a targeting failure until reattachment", async () => {
    let fail!: (error: Error) => void;
    mocks.api.typeText.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    await mount();
    sendKey("a");
    sendKey("b");
    sendKey("Backspace");
    sendKey("Enter");
    await expect.poll(() => mocks.api.typeText.mock.calls.length).toBe(1);
    fail(new Error("Android keyboard transport changed; queued input cancelled."));
    await expect.poll(() => mocks.toast.mock.calls.length).toBe(1);
    sendKey("c");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.api.typeText).toHaveBeenCalledTimes(1);
    expect(mocks.api.keyEvent).not.toHaveBeenCalled();
    // The tab stays; it attaches its device again while it is in view.
    const attaches = mocks.api.attach.mock.calls.length;
    updateAttachment(null);
    await expect.poll(() => mocks.api.attach.mock.calls.length).toBe(attaches + 1);
    updateAttachment(android.udid);
    await expect.element(page.getByLabelText("Pixel screen")).toBeVisible();
    sendKey("d");
    await expect.poll(() => mocks.api.typeText.mock.calls.length).toBe(2);
    expect(mocks.api.typeText.mock.calls[1]?.[0].text).toBe("d");
  });
  it("keeps the iOS picker accessible when only its helper build remains", async () => {
    snapshot = {
      ...snapshot,
      attachedDeviceUdid: null,
      devices: [{ ...android, platform: "ios-simulator", udid: "IOS-1", name: "iPhone" }],
      availability: {
        kind: "setup-required",
        steps: [{ id: "build-device-helper", label: "Build helper", done: false }],
      },
    };
    useDeviceStateStore
      .getState()
      .applyInventory(environmentId, generation, snapshot.devices, snapshot.availability);
    updateAttachment(null);
    await mount();
    await expect.element(page.getByText("Choose a device")).toBeVisible();
    await expect.element(page.getByRole("region", { name: "iOS Simulators" })).toBeVisible();
    expect(screenGeometry("iPhone", 200, 400).insetXPct).toBeLessThan(10);
    await page.getByRole("button", { name: "Open iPhone" }).click();
    await expect.poll(() => mocks.api.attach.mock.calls.length).toBe(1);
    expect(mocks.api.attach).toHaveBeenCalledWith({ threadId, udid: "IOS-1" });
    // The picker tab became the device's tab.
    await expect.element(page.getByLabelText("iPhone screen")).toBeVisible();
    expect(document.querySelector('[data-device-kind="iPhone"] svg')).not.toBeNull();
  });
});

describe("iOS simulator pane live input", () => {
  const ios: DeviceDescriptor = {
    platform: "ios-simulator",
    udid: "IOS-LIVE",
    name: "iPhone",
    runtime: "iOS",
    state: "booted",
    bootSource: "user",
    geometry: { pointWidth: 402, pointHeight: 874, scale: 3 },
  };
  let sent: unknown[] = [];

  beforeEach(() => {
    sent = [];
    snapshot = { ...snapshot, devices: [ios], attachedDeviceUdid: ios.udid };
    useDeviceStateStore
      .getState()
      .applyInventory(environmentId, generation, snapshot.devices, snapshot.availability);
    updateAttachment(ios.udid);
    mocks.nativeVideo.mockReturnValue({
      status: "streaming",
      error: null,
      dimensions: { width: 1206, height: 2622 },
      input: {
        ready: true,
        send: (message: unknown) => {
          sent.push(message);
          return true;
        },
      },
    });
  });

  function pointer(type: string, canvas: HTMLCanvasElement, fx: number, fy: number) {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        pointerId: 7,
        button: 0,
        clientX: rect.left + rect.width * fx,
        clientY: rect.top + rect.height * fy,
      }),
    );
  }

  it("keeps live iOS swipes on the device and maps touch coordinates after rotation", async () => {
    await page.viewport(840, 760);
    floatWorkspaceDevice(thread, ios.udid);
    await render(<FloatingChat />);
    const screen = page.getByLabelText("iPhone screen");
    await expect.element(screen).toBeVisible();
    const canvas = document.querySelector("canvas")!;
    const box = () =>
      page
        .getByRole("dialog", { name: "iPhone, floating over the chat" })
        .element()
        .getBoundingClientRect();
    const start = box().toJSON();
    pointer("pointerdown", canvas, 0.5, 0.7);
    pointer("pointermove", canvas, 0.5, 0.4);
    pointer("pointerup", canvas, 0.5, 0.4);
    expect(sent[0]).toMatchObject({ type: "device.touch", phase: "down" });
    expect(sent.at(-1)).toMatchObject({ type: "device.touch", phase: "up" });
    expect(box().toJSON()).toEqual(start);
    await page.getByRole("button", { name: "Rotate right" }).click();
    expect(mocks.api.setOrientation).toHaveBeenCalledWith({
      udid: ios.udid,
      orientation: "landscape-right",
    });
    useDeviceStateStore
      .getState()
      .applyInventory(
        environmentId,
        generation,
        [{ ...ios, orientation: "landscape-right" }],
        snapshot.availability,
      );
    await expect.poll(() => box().width / box().height).toBeCloseTo(874 / 402, 1);
    expect(canvas.getBoundingClientRect().toJSON()).toEqual(box().toJSON());
    sent = [];
    pointer("pointerdown", canvas, 0.25, 0.5);
    pointer("pointerup", canvas, 0.25, 0.5);
    expect(sent[0]).toMatchObject({ type: "device.touch", phase: "down", x: 201, y: 656 });
    await page.getByRole("button", { name: "Expand device" }).click();
    await expect.poll(() => box().width).toBe(640);
    await page.getByRole("button", { name: "Compact device" }).click();
    await expect.poll(() => box().width).toBe(300);
  });
  it("streams a touch while the pointer moves instead of on release", async () => {
    await mount();
    const canvas = await vi.waitFor(() => {
      const element = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="iPhone screen"]',
      );
      if (!element) throw new Error("no canvas yet");
      return element;
    });
    pointer("pointerdown", canvas, 0.5, 0.8);
    pointer("pointermove", canvas, 0.5, 0.6);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(sent).toMatchObject([
      { type: "device.touch", phase: "down" },
      { type: "device.touch", phase: "move" },
    ]);
    const down = sent[0] as { x: number; y: number };
    expect(down.x).toBeCloseTo(201, -1);
    expect(down.y).toBeCloseTo(699, -1);
    // Off the screen the finger lifts where it last was.
    pointer("pointermove", canvas, 0.5, 1.5);
    expect(sent.at(-1)).toMatchObject({ type: "device.touch", phase: "up" });
    pointer("pointerup", canvas, 0.5, 1.5);
    expect(sent).toHaveLength(3);
    expect(mocks.api.tap).not.toHaveBeenCalled();
    expect(mocks.api.swipe).not.toHaveBeenCalled();
  });

  it("sends keys by physical position and pastes through the device", async () => {
    await mount();
    const canvas = await vi.waitFor(() => {
      const element = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="iPhone screen"]',
      );
      if (!element) throw new Error("no canvas yet");
      return element;
    });
    // A German keyboard's Z key reports code KeyY: the device gets that position.
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyY", bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keyup", { key: "z", code: "KeyY", bubbles: true }));
    expect(sent).toEqual([
      { type: "device.key", usage: 0x1c, phase: "down" },
      { type: "device.key", usage: 0x1c, phase: "up" },
    ]);
    const data = new DataTransfer();
    data.setData("text/plain", "Grüße ✓");
    canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    expect(sent.at(-1)).toEqual({ type: "device.paste", text: "Grüße ✓", group: 1, final: true });
    expect(mocks.api.keyEvent).not.toHaveBeenCalled();
  });

  it("turns the chassis with the device's orientation", async () => {
    snapshot = { ...snapshot, devices: [{ ...ios, orientation: "landscape-left" }] };
    useDeviceStateStore
      .getState()
      .applyInventory(environmentId, generation, snapshot.devices, snapshot.availability);
    updateAttachment(ios.udid);
    await mount();
    await expect
      .poll(() =>
        document.querySelector("[data-device-rotation]")?.getAttribute("data-device-rotation"),
      )
      .toBe("-90");
  });
});
