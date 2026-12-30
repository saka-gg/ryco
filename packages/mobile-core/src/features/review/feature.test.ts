import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { TopicDefinition } from "../../bridge/define.ts";
import { at, HERE, message, startThreadHost, turn } from "../../../test/support/threadHost.ts";
import type { reviewContract } from "./contract.ts";

type Review = (typeof reviewContract)["topics"];

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,3 +3,4 @@ function a() {
 three
-four
+4
+four and a half
 five
`;
const FILE = ["one", "two", "three", "4", "four and a half", "five", "six"].join("\n");
const CHAT = { ...HERE, projectId: null, worktreeId: null, scope: "all" };
const PLACE = { environmentId: HERE.environmentId, projectId: "project-1", worktreeId: null };
const WORK = { ...PLACE, threadId: null, scope: "unstaged" };
const STATUS = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: true,
  refName: "main",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [{ path: "src/a.ts", insertions: 2, deletions: 1 }],
    insertions: 2,
    deletions: 1,
  },
  hasUpstream: true,
  aheadCount: 1,
  behindCount: 0,
  pr: null,
};

let host: ReturnType<typeof startThreadHost>;
const vcs = {
  refreshStatus: vi.fn(async () => structuredClone(STATUS)),
  onStatus: vi.fn(() => () => undefined),
  readLocalChanges: vi.fn(async () => ({
    worktreePath: "/work/ryco",
    headOid: null,
    branch: "main",
    indexIdentity: "index",
    revision: "a".repeat(64),
    staged: { patch: "", files: [] },
    unstaged: { patch: PATCH, files: [] },
  })),
};

beforeEach(() => {
  host = startThreadHost();
  Object.assign(host.machine, { vcs });
  Object.assign(host.machine.projects, { readFile: vi.fn(async () => ({ contents: FILE })) });
  Object.assign(host.machine.orchestration, {
    getFullThreadDiff: vi.fn(async () => ({
      threadId: HERE.threadId,
      fromTurnCount: 0,
      toTurnCount: 1,
      diff: PATCH,
    })),
  });
  host.sync({
    latestTurn: turn("completed"),
    messages: [message("reply-1", "assistant", "Done")],
    checkpoints: [
      {
        turnId: "turn-1",
        checkpointTurnCount: 1,
        checkpointRef: "refs/ryco/1",
        status: "ready",
        files: [{ path: "src/a.ts", kind: "modified", additions: 2, deletions: 1 }],
        assistantMessageId: "reply-1",
        completedAt: at(4),
      },
    ],
  });
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.restoreAllMocks();
});

const changes = (params: object) => {
  const id = host.bridge.subscribe("review.changes", { ...params });
  return () => host.bridge.value<Review["changes"] & TopicDefinition>(id);
};
const file = (params: object) => {
  const id = host.bridge.subscribe("review.file", { ...params, file: "src/a.ts" });
  return () => host.bridge.value<Review["file"] & TopicDefinition>(id);
};

describe("a chat's changes", () => {
  it("lists the files, by turn as well, and leads there from the reply", async () => {
    const read = changes(CHAT);
    await vi.waitFor(() => expect(read().lists.files).toMatchObject([{ additions: 2 }]));
    expect(read().state).toMatchObject({ additions: 2, deletions: 1, empty: null });
    expect(read().lists.scopes.map(({ id }) => id)).toEqual(["all", "1"]);
    expect(host.open("timeline").read().lists.rows[0]?.message?.changes).toEqual({
      scope: "1",
      label: "1 file changed",
    });
  });

  it("keeps the saved list while the machine is away", () => {
    host.goOffline();
    expect(changes(CHAT)().lists.files).toMatchObject([{ name: "a.ts", folder: "src/" }]);
  });

  it("opens a file's diff", async () => {
    const read = file(CHAT);
    await vi.waitFor(() => expect(read().lists.diff).toHaveLength(1));
    expect(read().lists.diff[0]?.value.kinds).toContain(" -++ ");
  });
});

describe("a workspace", () => {
  it("shows uncommitted work and the lines around it", async () => {
    const read = file(WORK);
    await vi.waitFor(() => expect(read().lists.diff).toHaveLength(1));
    const before = read().lists.diff[0]!.value;
    const gap = before.sections.find((section) => section.gap !== null)!.gap;
    expect(await host.bridge.run("review.expand", { ...WORK, file: "src/a.ts", gap })).toEqual({
      value: {},
    });
    await vi.waitFor(() => expect(read().lists.diff[0]?.value.text).toMatch(/^one\ntwo\nthree/));
  });

  it("keeps the diffs that were read while the machine is away, and says how old they are", async () => {
    const [list, read] = [changes(WORK), file(WORK)];
    await vi.waitFor(() => expect(read().lists.diff).toHaveLength(1));
    host.goOffline();
    await vi.waitFor(() => expect(list().state.notice).toMatch(/offline\. Last checked now/));
    expect(list().lists.files).toHaveLength(1);
    expect(read().lists.diff).toHaveLength(1);
    expect(read().state.detail).toMatch(/Last checked now/);
  });

  it("reads the patch again when the status moves while one is on its way", async () => {
    let push: (status: object) => void = () => undefined;
    vcs.onStatus.mockImplementationOnce((...args: ReadonlyArray<unknown>) => {
      push = args[1] as typeof push;
      return () => undefined;
    });
    const read = changes(WORK);
    await vi.waitFor(() => expect(read().lists.files).toHaveLength(1));
    await host.settle();
    const before = vcs.readLocalChanges.mock.calls.length;
    push(structuredClone(STATUS));
    push(structuredClone(STATUS));
    await vi.waitFor(() => expect(vcs.readLocalChanges.mock.calls.length).toBe(before + 2));
  });

  it("says that a checkout which was clean was so a while ago", async () => {
    vcs.readLocalChanges.mockImplementationOnce(async () => ({
      worktreePath: "/work/ryco",
      headOid: null,
      branch: "main",
      indexIdentity: "index",
      revision: "b".repeat(64),
      staged: { patch: "", files: [] },
      unstaged: { patch: "", files: [] },
    }));
    const read = changes(WORK);
    await vi.waitFor(() => expect(read().state).toMatchObject({ empty: {}, loading: false }));
    expect(read().state.notice).toBeNull();
    host.goOffline();
    await vi.waitFor(() => expect(read().state.notice).toMatch(/offline\. Last checked/));
  });

  it("reads the changes again once the connection is back, over the same api", async () => {
    const connection = (connectionState: "connecting" | "connected") =>
      host.core.registry.catalog.runtimeStore
        .getState()
        .patch(HERE.environmentId, { connectionState });
    let resubscribed: () => void = () => undefined;
    vcs.onStatus.mockImplementationOnce((...args: ReadonlyArray<unknown>) => {
      resubscribed = (args[2] as { readonly onResubscribe: () => void }).onResubscribe;
      return () => undefined;
    });
    const read = changes(WORK);
    await vi.waitFor(() => expect(read().lists.files).toHaveLength(1));
    await host.settle();
    connection("connecting");
    await vi.waitFor(() => expect(read().state.notice).toMatch(/Last checked/));
    const before = vcs.readLocalChanges.mock.calls.length;
    connection("connected");
    resubscribed();
    await vi.waitFor(() => expect(vcs.readLocalChanges.mock.calls.length).toBeGreaterThan(before));
    await vi.waitFor(() => expect(read().state.notice).toBeNull());
  });
});

describe("comments on local changes", () => {
  const LINES = {
    file: "src/a.ts",
    from: { line: 4, side: "left" },
    to: { line: 5, side: "right" },
  };
  const PICKED = { kinds: "-++", text: "four\n4\nfour and a half" };
  const QUOTE = "`src/a.ts` · Old line 4 – Line 5\n\n```diff\n-four\n+4\n+four and a half\n```";

  it("gather in the chat's message behind what is there", async () => {
    const read = file(CHAT);
    await vi.waitFor(() => expect(read().state.commenting).not.toBeNull());
    const { drafts } = host.core.composer.services;
    const key = `${HERE.environmentId}:${HERE.threadId}`;
    drafts.replaceText(key, () => "First");
    const comment = { ...CHAT, ...LINES };
    expect(await host.bridge.run("review.quote", comment)).toEqual({
      value: { label: "a.ts · Old line 4 – Line 5", ...PICKED },
    });
    // Also when the machine has other lines there by now.
    const written = { ...comment, ...PICKED, file: "src/gone.ts", body: "Why?" };
    expect(await host.bridge.run("review.comment", written)).toEqual({
      value: { newChatFormId: null },
    });
    expect(drafts.read(key).text).toBe(
      `First\n\n${QUOTE.replace("src/a.ts", "src/gone.ts")}\n\nWhy?`,
    );
    const gone = { ...comment, to: { line: 90, side: "right" } };
    expect(await host.bridge.run("review.quote", gone)).toMatchObject({
      error: { code: "unavailable" },
    });
  });

  it("gather in one new chat for a workspace, until that is sent", async () => {
    const read = file(WORK);
    await vi.waitFor(() => expect(read().state.commenting).not.toBeNull());
    const { drafts } = host.core.composer.services;
    const run = async (body: string) => {
      const answer = await host.bridge.run("review.comment", {
        ...WORK,
        ...LINES,
        ...PICKED,
        body,
      });
      return (answer as { value: { newChatFormId: string } }).value.newChatFormId;
    };
    const form = await run("One");
    expect(await run("Two")).toBe(form);
    const key = `new-task:${form}`;
    expect(drafts.read(key).text).toBe(`${QUOTE}\n\nOne\n\n${QUOTE}\n\nTwo`);
    drafts.replaceText(key, () => "");
    expect(await run("Three")).not.toBe(form);
  });
});

it("hides whitespace changes once chosen, and says so where nothing else changed", async () => {
  const patch = PATCH.replace(/\+4\n\+four and a half/u, "+  four");
  const changed = await vcs.readLocalChanges();
  const readLocalChanges = async () => ({ ...changed, unstaged: { patch, files: [] } });
  Object.assign(host.machine, { vcs: { ...vcs, readLocalChanges } });
  const read = file(WORK);
  await vi.waitFor(() => expect(read().lists.diff).toHaveLength(1));
  await host.bridge.run("review.setHidesWhitespace", { hides: true });
  await vi.waitFor(() => expect(read().state.message?.title).toBe("Only whitespace changed"));
  await host.bridge.run("review.setHidesWhitespace", { hides: false });
  await vi.waitFor(() => expect(read().lists.diff).toHaveLength(1));
});
