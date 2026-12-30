import type { NodeBrowserFrameSourceHandlers } from "@ryco/client-runtime/connection/nodeBrowserFrameSource";
import {
  NodeBrowserRpcError,
  type NodeBrowserCommand,
  type NodeBrowserEvent,
  type NodeBrowserInputEvent,
  type NodeBrowserTab,
} from "@ryco/contracts/node-browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { at, HERE, startThreadHost, THREAD } from "../../../test/support/threadHost.ts";
import type { browserContract } from "./contract.ts";
import { browserFeature } from "./feature.ts";

type Topics = (typeof browserContract)["topics"];
const STREAM = { streamId: "stream-1" };
const HANDOFF = `handoff-${"a".repeat(32)}`;

const tabOf = (id: string, fields: Partial<NodeBrowserTab> = {}): NodeBrowserTab => ({
  id,
  scope: "/work/ryco",
  url: "http://localhost:3000/",
  title: "Shop",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  state: "live",
  viewport: { width: 1280, height: 800 },
  dialog: null,
  error: null,
  ...fields,
});

function createBrowser() {
  const sources: Array<{
    readonly tabId: string;
    readonly handlers: NodeBrowserFrameSourceHandlers;
    readonly close: ReturnType<typeof vi.fn>;
  }> = [];
  const open = vi.fn(
    (request: { readonly tabId: string }, handlers: NodeBrowserFrameSourceHandlers) => {
      const source = { tabId: request.tabId, handlers, close: vi.fn() };
      sources.push(source);
      return source;
    },
  );
  let emit: (event: NodeBrowserEvent) => void = () => undefined;
  const calls = {
    subscribe: vi.fn((listener: typeof emit) => {
      emit = listener;
      return () => undefined;
    }),
    command: vi.fn(async (command: NodeBrowserCommand) => ({
      tab: command.type === "open" ? tabOf("opened", { url: command.url }) : null,
    })),
    input: vi.fn(
      async (_input: { readonly tabId: string; readonly events: NodeBrowserInputEvent[] }) => ({}),
    ),
    read: vi.fn(),
    openFrameSource: open,
    openHandoffFrameSource: open,
  };
  return {
    calls,
    sources,
    show: (...tabs: ReadonlyArray<NodeBrowserTab>) => emit({ type: "tabs", tabs }),
    announce: (available: boolean, reason?: string) =>
      emit({ type: "availability", capability: { available, ...(reason ? { reason } : {}) } }),
    commands: (type: NodeBrowserCommand["type"]) =>
      calls.command.mock.calls.map(([sent]) => sent).filter((sent) => sent.type === type),
    typed: () => calls.input.mock.calls.flatMap(([{ events }]) => events),
  };
}

let host: ReturnType<typeof startThreadHost>;
let browser: ReturnType<typeof createBrowser>;
const threads = {
  subscribeLocalServers: vi.fn(),
  stopLocalServer: vi.fn(),
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at(60)) });
  browser = createBrowser();
  host = startThreadHost(undefined, {
    features: (core) => [browserFeature(core)],
    calls: { nodeBrowser: browser.calls, threads },
  });
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = async (command: string, payload: object = {}) => {
  const result = await host.bridge.run(`browser.${command}`, payload);
  await host.settle();
  return result;
};
const openTopic = <Key extends keyof Topics>(topic: Key, params: object = {}) => {
  const id = host.bridge.subscribe(`browser.${topic}`, { ...HERE, ...params });
  return {
    read: () => host.bridge.value<Topics[Key]>(id),
    close: () => host.bridge.post({ type: "unsubscribe", id }),
  };
};
const openPage = async (params: object = {}) => {
  const page = openTopic("page", { ...STREAM, url: null, tabId: null, ...params });
  await run("setViewport", { ...STREAM, width: 400, height: 700 });
  return page;
};
const frame = (index = 0) =>
  browser.sources[index]!.handlers.onFrame(
    { seq: 1, cssWidth: 400, cssHeight: 700, jpeg: new Uint8Array([1]) },
    1,
  );

describe("a page of the chat", () => {
  it("opens the address it was given, sized for the phone", async () => {
    const page = await openPage({ url: "http://localhost:5173/" });
    expect(page.read().state.cover).toMatchObject({ busy: true });
    browser.announce(true);
    browser.show();
    await host.settle();
    expect(browser.commands("open")).toEqual([
      { type: "open", scope: "/work/ryco", url: "http://localhost:5173/" },
    ]);
    browser.show(tabOf("opened", { url: "http://localhost:5173/", title: "Vite" }));
    await host.settle();
    expect(browser.commands("resize")).toEqual([
      { type: "resize", tabId: "opened", width: 400, height: 700 },
    ]);
    expect(browser.sources.map(({ tabId }) => tabId)).toEqual(["opened"]);
    frame();
    await host.settle();
    expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "image", new Uint8Array([1]));
    expect(page.read().state).toMatchObject({
      title: "Vite",
      address: "http://localhost:5173/",
      cover: null,
      canAct: true,
    });
  });

  it("shows only this checkout's tabs, and gives a tab its size back", async () => {
    const page = await openPage();
    browser.show(tabOf("a"), tabOf("b", { title: "Docs" }), tabOf("c", { scope: "/elsewhere" }));
    await host.settle();
    expect(page.read().state.tabs).toMatchObject([
      { id: "a", selected: false },
      { id: "b", selected: true, label: "Docs" },
    ]);
    await run("selectTab", { ...STREAM, tabId: "a" });
    expect(host.showFrame.mock.calls.filter(([, kind]) => kind === "image")).toEqual([]);
    expect(browser.sources[0]!.close).toHaveBeenCalledOnce();
    page.close();
    expect(browser.commands("resize")).toEqual([
      { type: "resize", tabId: "b", width: 400, height: 700 },
      { type: "resize", tabId: "b", width: 1280, height: 800 },
      { type: "resize", tabId: "a", width: 400, height: 700 },
      { type: "resize", tabId: "a", width: 1280, height: 800 },
    ]);
    expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "clear", null);
  });

  it("neither streams nor listens in the background", async () => {
    await openPage();
    browser.show(tabOf("a"));
    await host.settle();
    host.lifecycle("background");
    expect(browser.sources[0]!.close).toHaveBeenCalledOnce();
    // Its size went back to the desktop; the phone's own is not taken for the tab's on return.
    host.lifecycle("foreground");
    browser.show(tabOf("a", { viewport: { width: 400, height: 700 } }));
    await host.settle();
    expect(browser.sources).toHaveLength(2);
    host.lifecycle("background");
    expect(browser.commands("resize").at(-1)).toMatchObject({ width: 1280, height: 800 });
  });

  it("clicks, scrolls and types where the finger is on the page", async () => {
    await openPage();
    browser.show(tabOf("a"));
    await host.settle();
    await run("tap", { ...STREAM, x: 0.5, y: 0.5 });
    expect(browser.typed()).toEqual([]);
    frame();
    await run("tap", { ...STREAM, x: 0.5, y: 0.5 });
    await run("tap", { ...STREAM, x: 0.5, y: 0.5 });
    const presses = browser
      .typed()
      .filter((event) => event.type === "mouse" && event.action === "down");
    expect(presses).toMatchObject([
      { x: 200, y: 350, clickCount: 1 },
      { x: 200, y: 350, clickCount: 2 },
    ]);
    await run("scroll", { ...STREAM, x: 0.5, y: 0.5, dx: 0, dy: -0.1 });
    await run("scroll", { ...STREAM, x: 0.5, y: 0.5, dx: 0, dy: -0.1 });
    await vi.waitFor(() =>
      expect(browser.typed().at(-1)).toMatchObject({ type: "wheel", deltaY: 140 }),
    );
    await run("type", { ...STREAM, text: "a@b.c" });
    await run("key", { ...STREAM, key: "return" });
    expect(browser.typed().slice(-3)).toMatchObject([
      { type: "text", text: "a@b.c" },
      { type: "key", action: "down", key: "Enter", text: "\r" },
      { type: "key", action: "up", key: "Enter" },
    ]);
  });

  it("goes to an address, and says when it is none", async () => {
    await openPage();
    browser.show(tabOf("a"));
    expect(
      (await run("openAddress", { ...STREAM, tabId: "a", text: "file:///etc/passwd" })).error,
    ).toMatchObject({ code: "invalid" });
    await run("openAddress", { ...STREAM, tabId: "a", text: "localhost:8080" });
    expect(browser.commands("navigate")).toEqual([
      { type: "navigate", tabId: "a", url: "http://localhost:8080/" },
    ]);
    // Typed for a tab that is no longer the one that shows.
    await run("openAddress", { ...STREAM, tabId: "gone", text: "localhost:9090" });
    expect(browser.commands("navigate")).toHaveLength(1);
  });

  it("answers what a page asks", async () => {
    const page = await openPage();
    browser.show(tabOf("a", { dialog: { type: "prompt", message: "Name?", defaultValue: "Ada" } }));
    await host.settle();
    expect(page.read().state.dialog).toMatchObject({
      title: "localhost:3000 says",
      message: "Name?",
      promptText: "Ada",
    });
    const { id } = page.read().state.dialog!;
    await run("answerDialog", { ...STREAM, id: id - 1, accept: true, promptText: "Eve" });
    await run("answerDialog", { ...STREAM, id, accept: true, promptText: "Bob" });
    expect(browser.commands("dialog")).toEqual([
      { type: "dialog", tabId: "a", accept: true, promptText: "Bob" },
    ]);
  });

  it("tells one question of a page from the next, and asks again when the answer got lost", async () => {
    const page = await openPage();
    const asks = tabOf("a", { dialog: { type: "alert", message: "x", defaultValue: "" } });
    browser.show(asks);
    await host.settle();
    const first = page.read().state.dialog!.id;
    browser.show(tabOf("a"));
    browser.show(asks);
    await host.settle();
    expect(page.read().state.dialog!.id).toBe(first + 1);
    browser.calls.command.mockRejectedValueOnce(new Error("lost"));
    await run("answerDialog", { ...STREAM, id: first + 1, accept: true, promptText: null });
    expect(page.read().state).toMatchObject({
      dialog: { id: first + 2 },
      banner: { failed: true },
    });
  });

  it("types into no page the reader does not see", async () => {
    await openPage();
    browser.show(tabOf("a"), tabOf("b"));
    await host.settle();
    await run("type", { ...STREAM, text: "secret" });
    frame();
    await run("type", { ...STREAM, text: "seen" });
    await vi.waitFor(() => expect(browser.typed()).toMatchObject([{ type: "text", text: "seen" }]));
  });

  it("says why there is no page", async () => {
    const page = await openPage();
    browser.announce(false, "installing");
    await host.settle();
    expect(page.read().state).toMatchObject({
      canAct: false,
      cover: { title: "Preview unavailable", detail: expect.stringContaining("installing") },
    });
    browser.announce(true);
    browser.show();
    await host.settle();
    expect(page.read().state.cover).toMatchObject({ title: "No page open" });
    browser.show(tabOf("a", { state: "crashed" }));
    await host.settle();
    expect(page.read().state.cover).toMatchObject({ action: { id: "reload" } });
    expect(browser.sources).toEqual([]);
    host.goOffline();
    await host.settle();
    expect(page.read().state.cover).toMatchObject({ busy: false });
  });

  it("falls back to stills where frames cannot be streamed", async () => {
    browser.calls.read.mockResolvedValue({
      type: "still",
      still: {
        bytesBase64: "AQID",
        width: 800,
        height: 1400,
        cssWidth: 400,
        cssHeight: 700,
        seq: 1,
      },
    });
    const page = await openPage();
    browser.show(tabOf("a"));
    await host.settle();
    browser.sources[0]!.handlers.onStop({ reason: "refused" });
    await host.settle();
    expect(host.showFrame).toHaveBeenLastCalledWith("stream-1", "image", "AQID");
    expect(page.read().state.cover).toBeNull();
    page.close();
  });
});

describe("a tab the agent handed over", () => {
  it("shows that tab alone, and lets it be used", async () => {
    const page = await openPage({ tabId: HANDOFF });
    expect(browser.calls.subscribe).not.toHaveBeenCalled();
    frame();
    await run("tap", { ...STREAM, x: 0, y: 0 });
    await run("type", { ...STREAM, text: "secret" });
    expect(browser.sources[0]!.tabId).toBe(HANDOFF);
    expect(browser.calls.input.mock.calls.every(([{ tabId }]) => tabId === HANDOFF)).toBe(true);
    // The tab stays the desktop's: its size too.
    expect(browser.calls.command).not.toHaveBeenCalled();
    expect(page.read().state).toMatchObject({ isHandoff: true, tabs: [], address: "" });
  });

  it("ends when the hand-off does", async () => {
    const page = await openPage({ tabId: HANDOFF });
    frame();
    browser.sources[0]!.handlers.onStop({ reason: "gone" });
    await host.settle();
    expect(page.read().state).toMatchObject({
      canAct: false,
      cover: { title: "This tab is no longer handed to you", action: { id: "leave" } },
    });
    await run("type", { ...STREAM, text: "x" });
    expect(browser.calls.input).not.toHaveBeenCalled();
  });

  it("ends over stills too", async () => {
    browser.calls.read.mockRejectedValue(
      new NodeBrowserRpcError({ code: "not-found", message: "Gone.", retryable: false }),
    );
    const page = await openPage({ tabId: HANDOFF });
    browser.sources[0]!.handlers.onStop({ reason: "refused" });
    await host.settle();
    expect(page.read().state.cover).toMatchObject({ action: { id: "leave" } });
  });

  it("shows the chat's own tabs for any other tab id", async () => {
    const page = await openPage({ tabId: "not-a-handoff" });
    expect(page.read().state.isHandoff).toBe(false);
  });
});

describe("the servers of a chat", () => {
  const server = {
    pid: 42,
    startTimeMs: 7,
    port: 5173,
    url: "http://localhost:5173",
    processName: "vite",
    pageTitle: "Shop",
  };
  let list: (value: object) => void = () => undefined;
  const openServers = async (capabilities: object) => {
    threads.subscribeLocalServers.mockImplementation((_input, listener) => {
      list = listener;
      return () => undefined;
    });
    host.setConfig((config) => ({
      ...config,
      nodeBrowser: { available: true },
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, ...capabilities },
      },
    }));
    const servers = openTopic("servers");
    await host.settle();
    return servers;
  };

  it("lists them, stops one and says why it would not stop", async () => {
    const servers = await openServers({ threadLocalServers: true, threadLocalServerStop: true });
    expect(servers.read().state.empty).toMatchObject({ loading: true });
    list({ servers: [server] });
    await host.settle();
    expect(servers.read().lists.servers).toMatchObject([
      { title: "Shop", url: "http://localhost:5173/", canPreview: true, canStop: true },
    ]);
    threads.stopLocalServer.mockRejectedValue({
      _tag: "ThreadStopLocalServerError",
      reason: "not-attributed",
    });
    await run("stopServer", { ...HERE, id: "42:7:5173" });
    expect(threads.stopLocalServer).toHaveBeenCalledWith({
      threadId: THREAD,
      pid: 42,
      startTimeMs: 7,
      port: 5173,
    });
    expect(servers.read().state.failure).toBe("It does not belong to this thread.");
  });

  it("asks an older machine for nothing", async () => {
    threads.subscribeLocalServers.mockClear();
    const servers = await openServers({ threadLocalServers: false });
    expect(threads.subscribeLocalServers).not.toHaveBeenCalled();
    expect(servers.read().state).toMatchObject({
      empty: { title: expect.stringContaining("Update Ryco") },
      preview: { placeholder: "localhost:3000" },
    });
  });

  it("checks a typed address", async () => {
    expect((await run("checkAddress", { text: "localhost:3000" })).value).toEqual({
      url: "http://localhost:3000/",
    });
    expect((await run("checkAddress", { text: "" })).error).toMatchObject({
      code: "invalid",
      message: "Enter an address.",
    });
  });
});
