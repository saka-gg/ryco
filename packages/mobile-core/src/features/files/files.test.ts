import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  minutesAgo,
  project,
  rowId,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { unstartedChatRef } from "../composer/unstartedChats.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { filesContract } from "./contract.ts";
import { filesFeature } from "./feature.ts";

const entry = (path: string, kind: "file" | "directory" = "file") => ({ path, kind });
const listing = {
  entries: [
    entry("src", "directory"),
    entry("src/app.ts"),
    entry("src/lib", "directory"),
    entry("src/lib/util.ts"),
    entry("README.md"),
  ],
  truncated: false,
};
const CHAT = { environmentId: STUDIO, threadId: "chat", projectId: null };
const CHAT_KEY = rowId("chat");
const PROJECT = { environmentId: STUDIO, threadId: null, projectId: "ryco" };

const listEntries = vi.fn();
const searchEntries = vi.fn();
const readFile = vi.fn();
let host: Awaited<ReturnType<typeof start>>;

async function start({ synced = true, watch = undefined as unknown } = {}) {
  const started = await startMachinesHost(filesContract, filesFeature, {
    start: (core) => core.composer.start(),
    api: { projects: { listEntries, searchEntries, readFile, subscribeFileChanges: watch } },
  });
  started.addMachine(STUDIO, "Mac Studio", undefined, (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, projectFileWatch: watch !== undefined },
    },
  }));
  if (!synced) return started;
  started.sync([thread("chat", { worktreePath: "/work/trees/login" })], {
    projects: [project("ryco", "ryco")],
    worktrees: [],
  });
  return started;
}

beforeEach(async () => {
  listEntries.mockReset().mockResolvedValue(listing);
  searchEntries.mockReset().mockResolvedValue({ entries: [], truncated: false });
  readFile.mockReset().mockImplementation(async ({ relativePath }: { relativePath: string }) => ({
    relativePath,
    contents: "one\ntwo\n",
    mtime: minutesAgo(5),
  }));
  host = await start();
});
afterEach(() => host.dispose());

const names = (topic: { read: () => { lists: { rows: ReadonlyArray<{ id: string }> } } }) =>
  topic.read().lists.rows.map((row) => row.id);
const run = async (name: string, payload: Record<string, unknown>) => {
  const answer = await host.runCommand(`files.${name}`, payload);
  expect(answer.error).toBeUndefined();
  return answer.value;
};

describe("the file browser", () => {
  it("shows the chat's own folder and opens its folders one by one", async () => {
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toEqual(["src", "README.md"]));
    expect(listEntries.mock.calls[0]?.[0]).toMatchObject({ cwd: "/work/trees/login" });

    await run("toggleFolder", { ...CHAT, path: "src" });
    await eventually(() =>
      expect(names(browser)).toEqual(["src", "src/lib", "src/app.ts", "README.md"]),
    );
    await run("collapseAll", CHAT);
    await eventually(() => expect(names(browser)).toEqual(["src", "README.md"]));
  });

  it("reads the list on screen again when a turn changed files in the folder", async () => {
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toHaveLength(2));
    host.core.checkoutChanges.notify(STUDIO, "/work/trees/other");
    await settle();
    expect(listEntries).toHaveBeenCalledTimes(1);
    listEntries.mockResolvedValue({ entries: [entry("NEW.md")], truncated: false });
    host.core.checkoutChanges.notify(STUDIO, "/work/trees/login");
    await eventually(() => expect(names(browser)).toEqual(["NEW.md"]));
    // One that names no folder means all of the machine's.
    host.core.checkoutChanges.notify(STUDIO, null);
    await eventually(() => expect(listEntries).toHaveBeenCalledTimes(3));
  });

  it("shows a project's folder", async () => {
    const browser = host.open("browser", PROJECT);
    await eventually(() => expect(names(browser)).toEqual(["src", "README.md"]));
    expect(listEntries.mock.calls[0]?.[0]).toMatchObject({ cwd: "/work/ryco" });
  });

  it("ignores the answer to a search that is no longer the last one", async () => {
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toHaveLength(2));
    const answers = new Map<string, (value: unknown) => void>();
    searchEntries.mockImplementation(
      ({ query }: { query: string }) =>
        new Promise((resolve) => {
          answers.set(query, resolve);
        }),
    );
    await run("search", { ...CHAT, query: "ut" });
    await eventually(() => expect(answers.has("ut")).toBe(true));
    await run("search", { ...CHAT, query: "util" });
    await eventually(() => expect(answers.has("util")).toBe(true));
    answers.get("util")?.({ entries: [entry("src/lib/util.ts")], truncated: false });
    await eventually(() => expect(names(browser)).toEqual(["src/lib/util.ts"]));
    answers.get("ut")?.({ entries: [entry("README.md")], truncated: false });
    await settle();
    expect(names(browser)).toEqual(["src/lib/util.ts"]);
    expect(browser.read().lists.rows[0]?.matches).toEqual([{ start: 0, length: 4 }]);
  });

  it("withdraws a search that the next one replaces", async () => {
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toHaveLength(2));
    searchEntries.mockReturnValue(new Promise(() => {}));
    await run("search", { ...CHAT, query: "ut" });
    await eventually(() => expect(searchEntries).toHaveBeenCalledTimes(1));
    const { signal } = searchEntries.mock.calls[0]![1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    await run("search", { ...CHAT, query: "util" });
    expect(signal.aborted).toBe(true);

    // The replacement is debounced. Finish this test's requests before the next host
    // starts counting calls to the shared search mock.
    await eventually(() => expect(searchEntries).toHaveBeenCalledTimes(2));
    expect(searchEntries.mock.calls[1]?.[0]).toMatchObject({ query: "util" });
    await run("search", { ...CHAT, query: "" });
  });

  it.each([
    ["its connection is gone", (on: typeof host, isOn: boolean) => on.setConnected(STUDIO, isOn)],
    ["only its socket is", (on: typeof host, isOn: boolean) => on.setSocketOpen(STUDIO, isOn)],
  ])("says that the machine is away in a search when %s, and asks again", async (_, setOnline) => {
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toHaveLength(2));
    searchEntries.mockReturnValue(new Promise(() => {}));
    await run("search", { ...CHAT, query: "util" });
    await eventually(() => expect(browser.read().state.searchBusy).toBe(true));
    await eventually(() => expect(searchEntries).toHaveBeenCalledTimes(1));

    setOnline(host, false);
    await eventually(() =>
      expect(browser.read().state).toMatchObject({
        searchBusy: false,
        loading: false,
        message: { title: "Machine not connected" },
      }),
    );
    searchEntries.mockResolvedValue({ entries: [entry("src/lib/util.ts")], truncated: false });
    setOnline(host, true);
    await eventually(() => expect(names(browser)).toEqual(["src/lib/util.ts"]));
  });

  it("forgets a machine's lists and texts with the machine, whatever is on its way", async () => {
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
    await eventually(() => expect(names(browser)).toHaveLength(2));
    // Gone from the phone, and the machine does not answer either.
    listEntries.mockReturnValue(new Promise(() => {}));
    let answer = (_: unknown) => {};
    readFile.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    void host.runCommand("files.refresh", { ...CHAT, path: "src/app.ts" });
    await eventually(() => expect(readFile).toHaveBeenCalledTimes(2));
    host.setConnected(STUDIO, false);
    await purgeEnvironmentDeviceData(STUDIO);
    answer({ relativePath: "src/app.ts", contents: "late", version: "v2" });
    await settle();
    await eventually(() => expect(file.read().lists.pages).toEqual([]));
    expect(names(browser)).toEqual([]);
    expect(browser.read().lists.recent).toEqual([]);
  });

  it("reads again what was cleared while it is on screen", async () => {
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(names(browser)).toHaveLength(2));
    await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
    await purgeEnvironmentDeviceData(STUDIO);
    await eventually(() => expect(listEntries).toHaveBeenCalledTimes(2));
    await eventually(() => expect(names(browser)).toHaveLength(2));
    await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
  });

  it("reads again what was cleared while its text was on the way", async () => {
    let answer = (_: unknown) => {};
    const good = await readFile({ relativePath: "src/app.ts" });
    readFile.mockClear();
    readFile.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    await eventually(() => expect(readFile).toHaveBeenCalledTimes(1));
    await purgeEnvironmentDeviceData(STUDIO);
    await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
    answer({ ...(good as object), contents: "late", version: "v0" });
    await settle();
    expect(file.read().lists.pages.map((page) => page.text)).toEqual(["one\ntwo"]);
  });

  it("does not load forever when the machine is away and nothing was saved", async () => {
    host.dispose();
    host = await start({ synced: false });
    host.setSocketOpen(STUDIO, false);
    for (const topic of [
      host.open("browser", CHAT).read().state.message,
      host.open("file", { ...CHAT, path: "a.ts", line: null }).read().state.content,
    ]) {
      expect(JSON.stringify(topic)).toContain("Machine not connected");
    }
  });

  it("offers another try when the list does not arrive", async () => {
    listEntries.mockRejectedValue(new Error("No."));
    const browser = host.open("browser", CHAT);
    await eventually(() => expect(browser.read().state.message?.retry).toBeTypeOf("string"));
    listEntries.mockResolvedValue(listing);
    await run("refresh", { ...CHAT, path: null });
    await eventually(() => expect(names(browser)).toEqual(["src", "README.md"]));
  });
});

describe("a file", () => {
  it("shows its text at the line a link named, and is a recent file from then on", async () => {
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: "2" });
    await eventually(() =>
      expect(file.read().state.content).toMatchObject({ kind: "text", lineCount: 2, line: 2 }),
    );
    expect(file.read().lists.pages.map((page) => page.text)).toEqual(["one\ntwo"]);
    const browser = host.open("browser", CHAT);
    await eventually(() =>
      expect(browser.read().lists.recent).toMatchObject([
        { id: "/src/app.ts", path: "src/app.ts" },
      ]),
    );
  });

  it("is read again when a turn changed files and the machine watches none", async () => {
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
    readFile.mockResolvedValue({ relativePath: "src/app.ts", contents: "new", version: "v2" });
    host.core.checkoutChanges.notify(STUDIO, "/work/trees/login");
    await eventually(() => expect(file.read().lists.pages[0]?.text).toBe("new"));
  });

  it("never reads outside the folder", async () => {
    const file = host.open("file", { ...CHAT, path: "../../secrets.txt", line: null });
    await settle();
    expect(file.read().state.content.kind).toBe("message");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("stays there however many files were opened from it", async () => {
    const first = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    await eventually(() => expect(first.read().lists.pages).toHaveLength(1));
    for (let index = 0; index < 12; index += 1) {
      const next = host.open("file", { ...CHAT, path: `src/file-${index}.ts`, line: null });
      await eventually(() => expect(next.read().state.content.kind).toBe("text"));
    }
    expect(first.read().lists.pages.map((page) => page.text)).toEqual(["one\ntwo"]);
  });

  it.each([
    ["File is too large to preview (5000000 bytes). Limit is 524288 bytes.", "Too large to show"],
    ["Binary files cannot be previewed.", "No preview for this file"],
    ["Not a supported preview file.", "No preview for this file"],
    ["ENOENT: no such file or directory", "File not found"],
    ["ELOOP: too many symbolic links encountered, realpath '/x'", "This link leads nowhere"],
    ["EACCES: permission denied, open '/x'", "No access to this file"],
    ["Workspace file path must be relative to the project root: odd/up", "Outside this folder"],
    ["Workspace file path must stay within the project root.", "Outside this folder"],
    ["Something new in /Users/me/secret", "This file could not be loaded"],
  ])("says in its own words what went wrong: %s", async (answer, title) => {
    readFile.mockRejectedValue(new Error(answer));
    const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
    await eventually(() =>
      expect(file.read().state.content).toMatchObject({ kind: "message", message: { title } }),
    );
    expect(JSON.stringify(file.read().state.content)).not.toContain("/x");
    expect(JSON.stringify(file.read().state.content)).not.toContain("/Users");
  });

  describe("on a machine that watches files", () => {
    let tell = (_: unknown) => {};
    let watched: string[] = [];
    let stopped: string[] = [];
    beforeEach(async () => {
      watched = [];
      stopped = [];
      host.dispose();
      host = await start({
        watch: ({ cwd }: { cwd: string }, listener: typeof tell) => {
          tell = listener;
          watched.push(cwd);
          return () => void stopped.push(cwd);
        },
      });
    });
    const versionOf = (file: { read: () => { state: { content: object } } }) =>
      (file.read().state.content as { version: string }).version;

    it("reads a text again that changed while it was being read", async () => {
      let answer = (_: unknown) => {};
      readFile.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
      await eventually(() => expect(readFile).toHaveBeenCalledTimes(1));
      tell({ type: "changed", version: "v2" });
      readFile.mockResolvedValue({ relativePath: "src/app.ts", contents: "new", version: "v2" });
      answer({ relativePath: "src/app.ts", contents: "old", version: "v1" });
      await eventually(() => expect(file.read().lists.pages[0]?.text).toBe("new"));
      expect(readFile).toHaveBeenCalledTimes(2);
    });

    it("has an image read once, and again only when it changed", async () => {
      const image = host.open("file", { ...CHAT, path: "a.png", line: null });
      const first = versionOf(image);
      tell({ type: "current", version: "v1" });
      await settle();
      expect(versionOf(image)).toBe(first);
      tell({ type: "changed", version: "v2" });
      await eventually(() => expect(versionOf(image)).not.toBe(first));
      const second = versionOf(image);
      // Too large for a version.
      tell({ type: "changed", version: null });
      await eventually(() => expect(versionOf(image)).not.toBe(second));
    });

    it.each([
      ["was created after it was opened", { type: "deleted" }],
      ["was too large for a version", { type: "current", version: null }],
    ])("has an image read again that %s", async (_, first) => {
      const image = host.open("file", { ...CHAT, path: "a.png", line: null });
      const before = versionOf(image);
      tell(first);
      await settle();
      expect(versionOf(image)).toBe(before);
      tell({ type: "changed", version: "v2" });
      await eventually(() => expect(versionOf(image)).not.toBe(before));
    });

    it("goes with a chat that moves to another folder", async () => {
      const file = host.open("file", { ...CHAT, path: "src/app.ts", line: null });
      await eventually(() => expect(file.read().lists.pages).toHaveLength(1));
      readFile.mockResolvedValue({ relativePath: "src/app.ts", contents: "moved", version: "v9" });
      host.sync([thread("chat", { worktreePath: "/work/trees/other" })]);
      await eventually(() => expect(file.read().lists.pages[0]?.text).toBe("moved"));
      expect(readFile.mock.lastCall?.[0]).toMatchObject({ cwd: "/work/trees/other" });
      expect(watched).toEqual(["/work/trees/login", "/work/trees/other"]);
      expect(stopped).toEqual(["/work/trees/login"]);
    });

    it("tries an image again over the next connection", async () => {
      const image = host.open("file", { ...CHAT, path: "a.png", line: null });
      const first = versionOf(image);
      host.setSocketOpen(STUDIO, false);
      const answer = await host.runCommand("files.bytes", { ...CHAT, path: "a.png" });
      expect(answer.error).toBeDefined();
      expect(versionOf(image)).toBe(first);
      host.setSocketOpen(STUDIO, true);
      await eventually(() => expect(versionOf(image)).not.toBe(first));
    });
  });

  it("is shared as it is on the machine", async () => {
    readFile.mockResolvedValue({
      relativePath: "a.txt",
      contents: "one\ntwo ü\n",
      version: "v1",
      encoding: "utf8-bom",
      lineEnding: "crlf",
    });
    const { base64 } = (await run("bytes", { ...CHAT, path: "a.txt" })) as { base64: string };
    expect(Buffer.from(base64, "base64").toString("utf8")).toBe("\uFEFFone\r\ntwo ü\r\n");
  });

  it("goes into a new chat's first message from a project", async () => {
    const { newChatFormId } = (await run("mention", { ...PROJECT, path: "README.md" })) as {
      newChatFormId: string;
    };
    const key = scopedThreadKey(unstartedChatRef(newChatFormId));
    expect(host.core.composer.services.drafts.read(key).text).toBe("@README.md ");
  });

  it("goes into the chat's draft as the composer writes its own mentions", async () => {
    const draft = () => host.core.composer.services.drafts.read(CHAT_KEY).text;
    expect(await run("mention", { ...CHAT, path: "README.md" })).toEqual({ newChatFormId: null });
    expect(draft()).toBe("@README.md ");
    await run("mention", { ...CHAT, path: 'odd/with "quotes".txt' });
    expect(draft()).toBe('@README.md @"odd/with \\"quotes\\".txt" ');
  });
});
