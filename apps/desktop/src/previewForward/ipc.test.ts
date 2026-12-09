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
  registerPreviewForwardIpc(browser, () => window);
  const open = handlers.get(DESKTOP_PREVIEW_FORWARD_IPC.open)!;
  const reply = listeners.get(DESKTOP_PREVIEW_FORWARD_IPC.resolveReply)!;
  return { frame, contents, sent, openTab, open, reply };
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
