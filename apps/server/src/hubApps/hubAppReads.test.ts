import { randomUUID } from "node:crypto";

import { CheckpointRef, CommandId, ThreadId, TurnId } from "@ryco/contracts";
import type {
  HubAppModelsListResult,
  HubAppProjectsListResult,
  HubAppThreadsChangesResult,
  HubAppThreadsListResult,
  HubAppThreadsReadResult,
  HubAppThreadsSearchResult,
  HubAppThreadsWaitResult,
} from "@ryco/contracts/hub-app-calls";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { cutAtLine } from "./hubAppReads.ts";
import { createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

const SECRET = `sk-ant-api03-${"A1b2C3d4".repeat(8)}`;

let node: HubAppsHarness;
const patches = new Map<string, ReadonlyArray<{ readonly path: string; readonly patch: string }>>();

beforeAll(async () => {
  node = await createHubAppsHarness({
    diffs: {
      getFullThreadDiff: ({ threadId, toTurnCount, fileView }) =>
        Effect.sync(() => {
          const files = patches.get(threadId) ?? [];
          const range = { threadId, fromTurnCount: 0, toTurnCount, diff: "" };
          const commits = { fromCommitOid: "a", toCommitOid: "b" };
          if (fileView?.kind !== "files") {
            return {
              ...range,
              fileView: {
                ...commits,
                fileCount: files.length,
                files: files.map(({ path, patch }, index) => ({
                  index,
                  path,
                  status: "modified" as const,
                  additions: 1,
                  deletions: 0,
                  patchChars: patch.length,
                })),
              },
            };
          }
          return {
            ...range,
            fileView: {
              ...commits,
              patches: fileView.indices.map((index) => ({ index, patch: files[index]!.patch })),
            },
          };
        }),
    },
  });
  await node.addProject("ryco", "Ryco");
  await node.addProject("hub", "Ryco Hub", { folder: "ryco-hub", repository: false });
  await node.addProject("chat-1", "A chat", { kind: "chat", repository: false });
});
afterAll(() => node.dispose());

describe("projects and models", () => {
  it("lists the projects threads can start in", async () => {
    const { projects, nextCursor } = await node.ok<HubAppProjectsListResult>("projects.list", {});
    expect(projects).toEqual([
      expect.objectContaining({
        projectId: "hub",
        title: "Ryco Hub",
        folder: "ryco-hub",
        isRepository: false,
      }),
      expect.objectContaining({
        projectId: "ryco",
        isRepository: true,
        defaultModel: "Claude Fable 5.2",
      }),
    ]);
    expect(nextCursor).toBeNull();
    expect(JSON.stringify(projects)).not.toContain(node.root);
  });

  it("pages and narrows them", async () => {
    const first = await node.ok<HubAppProjectsListResult>("projects.list", { limit: 1 });
    const second = await node.ok<HubAppProjectsListResult>("projects.list", {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect([...first.projects, ...second.projects].map(({ projectId }) => projectId)).toEqual([
      "hub",
      "ryco",
    ]);
    expect(second.nextCursor).toBeNull();
    const found = async (query: string) =>
      (await node.ok<HubAppProjectsListResult>("projects.list", { query })).projects.map(
        ({ projectId }) => projectId,
      );
    expect(await found("hub")).toEqual(["hub"]);
    expect(await found("nothing")).toEqual([]);
    expect(await node.refused("projects.list", { cursor: "nope" })).toEqual([
      "invalid",
      expect.stringContaining("cursor"),
    ]);
  });

  it("lists agents and models", async () => {
    const { agents } = await node.ok<HubAppModelsListResult>("models.list", { query: "fable 5.2" });
    expect(agents).toEqual([
      {
        agent: "Claude",
        instanceId: "claude",
        available: true,
        models: [
          {
            model: "claude-fable-5-2",
            name: "Claude Fable 5.2",
            speeds: ["fast"],
            efforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "medium",
          },
        ],
      },
    ]);
  });
});

describe("threads", () => {
  const first = ThreadId.make("first");
  const second = ThreadId.make("second");
  const chat = ThreadId.make("in-chat");
  beforeAll(async () => {
    await node.addThread("first", "ryco", { title: "First", message: "Find the zebra" });
    await node.addThread("in-chat", "chat-1", { title: "A question" });
    await node.addThread("second", "hub", { title: "Second", message: "A zebra here" });
    // A thread is idle once its turn ended, not when its session first says it is ready.
    await node.setSession(chat, "running", "turn-c");
    await node.setSession(chat, "ready");
    await node.setSession(first, "running", "turn-0");
    await node.setSession(second, "running", "turn-1");
    await node.say(first, "first-reply", `Here is the key ${SECRET} you asked for`, "turn-0");
    await node.setSession(first, "ready");
  });

  const titles = async (input: object, access = {}) =>
    (await node.ok<HubAppThreadsListResult>("threads.list", input, { access })).threads.map(
      ({ title }) => title,
    );

  it("lists them newest first with where each stands", async () => {
    const { threads } = await node.ok<HubAppThreadsListResult>("threads.list", {});
    expect(threads.map(({ title }) => title)).toEqual(["First", "Second", "A question"]);
    expect(threads[1]).toMatchObject({ status: "working", waitingFor: null, model: "GPT-5.6" });
    expect(threads[2]?.project).toEqual({ projectId: "chat-1", title: "No project" });
    expect(await titles({ filter: "working" })).toEqual(["Second"]);
    expect(await titles({ project: "ryco hub" })).toEqual(["Second"]);
    expect(await titles({}, { projectIds: ["ryco"] })).toEqual(["First"]);
    expect(await titles({}, { projectIds: [] })).toEqual([]);

    const page = await node.ok<HubAppThreadsListResult>("threads.list", { limit: 2 });
    expect(await titles({ limit: 2, cursor: page.nextCursor })).toEqual(["A question"]);
  });

  it("lists archived threads only when asked", async () => {
    await node.addThread("old", "ryco", { title: "Old" });
    await node.run(
      node.engine.dispatch({
        type: "thread.archive",
        commandId: CommandId.make(randomUUID()),
        threadId: ThreadId.make("old"),
      }),
    );
    expect(await titles({})).not.toContain("Old");
    for (const access of [{}, { projectIds: ["ryco"] }]) {
      expect(await titles({ filter: "archived" }, access)).toEqual(["Old"]);
    }
    expect(await titles({ filter: "archived" }, { projectIds: ["hub"] })).toEqual([]);
  });

  it("reads messages oldest first, without secrets", async () => {
    const read = await node.ok<HubAppThreadsReadResult>("threads.read", { threadId: first });
    expect(read.thread).toMatchObject({ threadId: "first", status: "idle" });
    expect(read.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(read.messages[0]).toMatchObject({ text: "Find the zebra", truncated: false });
    expect(read.messages[1]?.text).toContain("Here is the key");
    expect(JSON.stringify(read)).not.toContain(SECRET);

    const newest = await node.ok<HubAppThreadsReadResult>("threads.read", {
      threadId: first,
      messageLimit: 1,
    });
    expect(newest.messages.map(({ messageId }) => messageId)).toEqual(["first-reply"]);
    const older = await node.ok<HubAppThreadsReadResult>("threads.read", {
      threadId: first,
      messageLimit: 1,
      cursor: newest.nextCursor,
    });
    expect(older.messages.map(({ messageId }) => messageId)).toEqual(["first-first"]);
    expect(await node.refused("threads.read", { threadId: first, cursor: "made-up" })).toEqual([
      "invalid",
      expect.stringContaining("cursor"),
    ]);
  });

  it("keeps a page of long messages under its budget, the newest whole", async () => {
    const long = await node.addThread("long", "ryco", { message: "x".repeat(50_000) });
    await node.setSession(long, "ready");
    for (const id of ["a", "b"]) {
      await node.say(long, `long-${id}`, "y".repeat(39_000), "turn-1");
    }
    const { messages } = await node.ok<HubAppThreadsReadResult>("threads.read", { threadId: long });
    expect(messages.map(({ text, truncated }) => [text.length, truncated])).toEqual([
      [12_000, true],
      [39_000, false],
      [39_000, false],
    ]);
    const short = await node.ok<HubAppThreadsReadResult>("threads.read", {
      threadId: long,
      maxCharsPerMessage: 500,
    });
    expect(short.messages.map(({ text, truncated }) => [text.length, truncated])).toEqual([
      [500, true],
      [500, true],
      [500, true],
    ]);
  });

  it("searches what was said, in the app's projects only", async () => {
    const search = async (input: object, access = {}) =>
      (
        await node.ok<HubAppThreadsSearchResult>(
          "threads.search",
          { query: "zebra", ...input },
          { access },
        )
      ).matches.map(({ title }) => title);
    expect((await search({})).toSorted()).toEqual(["First", "Second"]);
    expect(await search({ project: "ryco" })).toEqual(["First"]);
    expect(await search({}, { projectIds: ["hub"] })).toEqual(["Second"]);
  });

  it("shows no temporary chat, by its list, its text or its id", async () => {
    const threadId = await node.addThread("secret-chat", "ryco", {
      title: "Gift ideas",
      message: "A quokka for the zebra",
      temporary: { afterMinutes: 60, onClose: false, onSettle: false },
    });
    await node.setSession(threadId, "ready");
    expect(await titles({})).not.toContain("Gift ideas");
    const { matches } = await node.ok<HubAppThreadsSearchResult>("threads.search", {
      query: "quokka",
    });
    expect(matches).toEqual([]);
    for (const operation of ["threads.read", "threads.changes"] as const) {
      expect(await node.refused(operation, { threadId })).toEqual([
        "not-found",
        expect.any(String),
      ]);
    }
  });

  it("answers a wait at once when a thread is not working, with what it said last", async () => {
    const { threads, timedOut } = await node.ok<HubAppThreadsWaitResult>("threads.wait", {
      threadIds: [first, second],
    });
    expect(timedOut).toBe(false);
    expect(threads.map(({ thread }) => thread.status)).toEqual(["idle", "working"]);
    expect(threads[0]?.lastReply?.text).toContain("Here is the key");
    expect(JSON.stringify(threads)).not.toContain(SECRET);
    expect(threads[1]?.lastReply).toBeNull();
  });

  it("tells a reply once to a caller that waits again", async () => {
    const wait = (since?: string) =>
      node.ok<HubAppThreadsWaitResult>("threads.wait", {
        threadIds: [first],
        timeoutSeconds: 0,
        ...(since === undefined ? {} : { since }),
      });
    const { asOf } = await wait();
    expect(Date.parse(asOf!)).toBeLessThanOrEqual(Date.now());
    // Just written: at worst told twice, never lost.
    expect((await wait(asOf)).threads[0]?.lastReply?.text).toContain("Here is the key");
    const later = new Date(Date.now() + 60_000).toISOString();
    expect((await wait(later)).threads[0]).toMatchObject({
      thread: { threadId: "first" },
      lastReply: null,
    });
    expect((await wait("not a time")).threads[0]?.lastReply).not.toBeNull();

    await node.say(first, "first-more", "And one more thing.", "turn-0");
    const after = await wait(asOf);
    expect(after.threads[0]?.lastReply?.text).toBe("And one more thing.");
  });

  it("wakes a wait when the thread stops, and ends it in time otherwise", async () => {
    const waiting = node.ok<HubAppThreadsWaitResult>("threads.wait", {
      threadIds: [second],
      timeoutSeconds: 20,
    });
    await node.admitted("threads.wait");
    await node.setSession(second, "ready");
    const started = Date.now();
    expect(await waiting).toMatchObject({ timedOut: false });
    expect(Date.now() - started).toBeLessThan(2_000);

    await node.setSession(second, "running", "turn-2");
    expect(
      await node.ok<HubAppThreadsWaitResult>("threads.wait", {
        threadIds: [second],
        timeoutSeconds: 0,
      }),
    ).toMatchObject({ timedOut: true, threads: [{ thread: { status: "working" } }] });
    // The Hub gives up on the call in 3.2 s: the answer is on its way before that.
    const before = Date.now();
    expect(
      await node.ok<HubAppThreadsWaitResult>(
        "threads.wait",
        { threadIds: [second] },
        { expiresAt: before + 3_200 },
      ),
    ).toMatchObject({ timedOut: true });
    expect(Date.now() - before).toBeLessThan(2_000);
  });

  it("ends a wait when the owner blocks the app", async () => {
    const connectionId = `hac_${"w".repeat(22)}`;
    const waiting = node.refused(
      "threads.wait",
      { threadIds: [second], timeoutSeconds: 20 },
      { connectionId },
    );
    const app = await vi.waitFor(async () => {
      const { integrations } = await node.run(node.integrations.list());
      const found = integrations.find(
        ({ integration }) => integration.hubConnectionId === connectionId,
      );
      if (found === undefined) throw new Error("not admitted yet");
      return found;
    });
    await node.run(node.integrations.revoke(app.integration.integrationId));
    expect(await waiting).toEqual(["off", expect.stringContaining("blocked this app")]);
  });

  it("shows the code a thread changed, cut at a line", async () => {
    expect(
      await node.ok<HubAppThreadsChangesResult>("threads.changes", { threadId: first }),
    ).toMatchObject({ files: [], patch: "", truncated: false });

    await node.run(
      node.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make(randomUUID()),
        threadId: first,
        turnId: TurnId.make("turn-0"),
        completedAt: new Date().toISOString(),
        checkpointRef: CheckpointRef.make("refs/ryco/checkpoints/first/1"),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt: new Date().toISOString(),
      }),
    );
    patches.set(first, [
      { path: "a.ts", patch: `diff --git a/a.ts b/a.ts\n+const key = "${SECRET}";\n` },
      { path: "b.ts", patch: `diff --git a/b.ts b/b.ts\n${"+long line\n".repeat(20_000)}` },
      { path: "c.ts", patch: "diff --git a/c.ts b/c.ts\n+never shown\n" },
    ]);
    const changes = await node.ok<HubAppThreadsChangesResult>("threads.changes", {
      threadId: first,
    });
    expect(changes.files.map(({ path }) => path)).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(changes.patch.length).toBeLessThanOrEqual(90_000);
    expect(changes.patch.endsWith("+long line\n")).toBe(true);
    expect(changes.patch).not.toContain(SECRET);
    expect(changes.patch).not.toContain("never shown");
    expect(changes.truncated).toBe(true);

    // The list alone, then the one file the whole patch had no room for.
    expect(
      await node.ok<HubAppThreadsChangesResult>("threads.changes", {
        threadId: first,
        summary: true,
      }),
    ).toMatchObject({
      files: [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }],
      patch: "",
      truncated: false,
    });
    const one = await node.ok<HubAppThreadsChangesResult>("threads.changes", {
      threadId: first,
      paths: ["./c.ts"],
    });
    expect(one).toMatchObject({ files: [{ path: "c.ts" }], truncated: false });
    expect(one.patch).toBe("diff --git a/c.ts b/c.ts\n+never shown\n");
    expect(
      await node.ok<HubAppThreadsChangesResult>("threads.changes", {
        threadId: first,
        paths: ["src/"],
      }),
    ).toMatchObject({ files: [], patch: "", truncated: false });
  });
});

describe("cutAtLine", () => {
  it("keeps whole lines only", () => {
    expect(cutAtLine("one\ntwo\n", 100)).toBe("one\ntwo\n");
    expect(cutAtLine("one\ntwo\n", 7)).toBe("one\n");
    expect(cutAtLine("one\ntwo\n", 4)).toBe("one\n");
    expect(cutAtLine("one\ntwo\n", 3)).toBe("");
  });
});
