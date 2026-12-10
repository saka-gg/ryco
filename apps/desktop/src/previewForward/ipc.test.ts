import { expect, it, vi } from "vitest";

import { DESKTOP_PREVIEW_FORWARD_IPC } from "../desktopIpcChannels.ts";

const { handlers, listeners } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, input?: unknown) => unknown>(),
  listeners: new Map<string, (event: unknown, input?: unknown) => void>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, fn: (event: unknown, input?: unknown) => unknown) =>
      handlers.set(name, fn),
    on: (name: string, fn: (event: unknown, input?: unknown) => void) => listeners.set(name, fn),
  },
}));
import { PreviewForwardError } from "./loopbackForwards.ts";
import {
  type PreviewForwardBrowser,
  type PreviewForwardWindow,
  registerPreviewForwardIpc,
} from "./ipc.ts";

function setup() {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  // Typed fakes: only identity matters for the frame check, and only `send` is called.
  const frame = {} as PreviewForwardWindow["webContents"]["mainFrame"];
  const contents: PreviewForwardWindow["webContents"] = {
    mainFrame: frame,
    send: (channel: string, payload: unknown) => void sent.push({ channel, payload }),
  };
  const window: PreviewForwardWindow = { isDestroyed: () => false, webContents: contents };
  const openTab = vi.fn<PreviewForwardBrowser["open"]>();
  const browser: PreviewForwardBrowser = {
    onState: () => () => true,
    open: openTab,
    command: vi.fn<PreviewForwardBrowser["command"]>(),
  };
  let emitState: (state: { tabs: ReadonlyArray<{ id: string }> }) => void = () => undefined;
  browser.onState = (listener) => {
    emitState = listener as typeof emitState;
    return () => true;
  };
  const forwards = registerPreviewForwardIpc(browser, () => window);
  const open = handlers.get(DESKTOP_PREVIEW_FORWARD_IPC.open)!;
  const reply = listeners.get(DESKTOP_PREVIEW_FORWARD_IPC.resolveReply)!;
  const call = (channel: string, input?: unknown) =>
    handlers.get(channel)!({ sender: contents, senderFrame: frame }, input);
  return {
    frame,
    contents,
    sent,
    openTab,
    open,
    reply,
    forwards,
    call,
    emitState: (tabs: string[]) => emitState({ tabs: tabs.map((id) => ({ id })) }),
  };
}

it("opens forwards only for the Ryco window's main frame", () => {
  const { frame, contents, open } = setup();
  const input = { environmentId: "env", url: "http://localhost:5173/", project: "p" };
  expect(() => open({ sender: {}, senderFrame: frame }, input)).toThrow("only in the Ryco");
  expect(() => open({ sender: contents, senderFrame: {} }, input)).toThrow("only in the Ryco");
});

it("forwards localhost addresses only", async () => {
  const { frame, contents, open, openTab } = setup();
  await expect(
    open(
      { sender: contents, senderFrame: frame },
      { environmentId: "env", url: "https://example.com/", project: "p" },
    ),
  ).rejects.toThrow("Only localhost addresses are forwarded.");
  expect(openTab).not.toHaveBeenCalled();
});

it("never dials a tunnel URL for another port than the one asked about", async () => {
  const { frame, contents, open, sent, reply, openTab } = setup();
  const opening = open(
    { sender: contents, senderFrame: frame },
    { environmentId: "env", url: "http://localhost:5173/", project: "p" },
  );
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  const request = sent[0]!.payload as { requestId: string; environmentId: string; port: number };
  expect(sent[0]!.channel).toBe(DESKTOP_PREVIEW_FORWARD_IPC.resolveRequest);
  expect(request.environmentId).toBe("env");
  // Another sender's reply is ignored; the window's own reply names the wrong port.
  reply(
    { sender: {} },
    { requestId: request.requestId, url: "ws://evil/ws/preview-tunnel?port=1" },
  );
  reply(
    { sender: contents },
    {
      requestId: request.requestId,
      url: `ws://node/ws/preview-tunnel?port=${request.port + 1}&wsToken=t`,
    },
  );

  await expect(opening).rejects.toThrow(
    "The environment cannot be reached for port forwarding right now.",
  );
  expect(openTab).not.toHaveBeenCalled();
});

it("holds a forward for the window apart from tabs, until released", async () => {
  const { forwards, call, emitState } = setup();
  const acquire = vi
    .spyOn(forwards, "acquire")
    .mockResolvedValue({ environmentId: "env", remotePort: 5173, localPort: 5173 });
  const release = vi.spyOn(forwards, "release");
  const retain = vi.spyOn(forwards, "retainOwners");

  await expect(
    call(DESKTOP_PREVIEW_FORWARD_IPC.hold, { environmentId: "env", port: 5173, holder: "srv" }),
  ).resolves.toEqual({ environmentId: "env", remotePort: 5173, localPort: 5173 });
  expect(acquire).toHaveBeenCalledWith("env", 5173, "hold:srv");

  // Tab changes keep the window's hold.
  emitState(["tab-1"]);
  expect(retain.mock.calls.at(-1)?.[0]).toEqual(new Set(["hold:srv", "tab-1"]));

  await call(DESKTOP_PREVIEW_FORWARD_IPC.release, "srv");
  expect(release).toHaveBeenCalledWith("hold:srv");
  emitState(["tab-1"]);
  expect(retain.mock.calls.at(-1)?.[0]).toEqual(new Set(["tab-1"]));
});

it("rejects holds for anything but a loopback port number", async () => {
  const { forwards, call } = setup();
  const acquire = vi.spyOn(forwards, "acquire");
  for (const port of [0, 65_536, 1.5, "5173"]) {
    await expect(
      call(DESKTOP_PREVIEW_FORWARD_IPC.hold, { environmentId: "env", port, holder: "srv" }),
    ).rejects.toThrow("Only a loopback port is forwarded.");
  }
  expect(acquire).not.toHaveBeenCalled();
});

it("drops a hold whose forward could not start, with the forwarder's reason", async () => {
  const { forwards, call, emitState } = setup();
  vi.spyOn(forwards, "acquire").mockRejectedValue(
    new PreviewForwardError("not-listening", "Nothing listens on port 5173 on the environment."),
  );
  const retain = vi.spyOn(forwards, "retainOwners");
  await expect(
    call(DESKTOP_PREVIEW_FORWARD_IPC.hold, { environmentId: "env", port: 5173, holder: "srv" }),
  ).rejects.toThrow(/^Nothing listens on port 5173 on the environment\.$/);
  emitState([]);
  expect(retain.mock.calls.at(-1)?.[0]).toEqual(new Set());
});

it("releases every hold for a document that starts over, and an environment's on stop", async () => {
  const { forwards, call, emitState } = setup();
  vi.spyOn(forwards, "acquire").mockImplementation(async (environmentId, remotePort) => ({
    environmentId,
    remotePort,
    localPort: remotePort,
  }));
  const stopEnvironment = vi.spyOn(forwards, "stopEnvironment");
  const retain = vi.spyOn(forwards, "retainOwners");
  await call(DESKTOP_PREVIEW_FORWARD_IPC.hold, { environmentId: "a", port: 1, holder: "x" });
  await call(DESKTOP_PREVIEW_FORWARD_IPC.hold, { environmentId: "b", port: 2, holder: "y" });

  await call(DESKTOP_PREVIEW_FORWARD_IPC.stopEnvironment, "a");
  expect(stopEnvironment).toHaveBeenCalledWith("a");
  emitState([]);
  expect(retain.mock.calls.at(-1)?.[0]).toEqual(new Set(["hold:y"]));

  await call(DESKTOP_PREVIEW_FORWARD_IPC.releaseHolds);
  emitState([]);
  expect(retain.mock.calls.at(-1)?.[0]).toEqual(new Set());
});
