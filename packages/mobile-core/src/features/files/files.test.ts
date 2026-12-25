import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  minutesAgo,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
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
const PROJECT = { environmentId: STUDIO, threadId: null, projectId: "ryco" };

const listEntries = vi.fn();
const searchEntries = vi.fn();
const readFile = vi.fn();
let host: Awaited<ReturnType<typeof start>>;

async function start() {
  const started = await startMachinesHost(filesContract, filesFeature, {
    start: (core) => core.composer.start(),
    api: { projects: { listEntries, searchEntries, readFile } },
  });
  started.addMachine(STUDIO, "Mac Studio");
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
      expect(browser.read().lists.recent.map((recent) => recent.id)).toEqual(["src/app.ts"]),
    );
  });

  it("never reads outside the folder", async () => {
    const file = host.open("file", { ...CHAT, path: "../../secrets.txt", line: null });
    await settle();
    expect(file.read().state.content.kind).toBe("message");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("goes into a new chat's first message from a project", async () => {
    const answer = await run("mention", { ...PROJECT, path: "README.md" });
    expect(answer).toMatchObject({ newChatPrompt: expect.stringContaining("README.md") });
  });

  it("goes into the chat's draft from a chat", async () => {
    expect(await run("mention", { ...CHAT, path: "README.md" })).toEqual({ newChatPrompt: null });
  });
});
