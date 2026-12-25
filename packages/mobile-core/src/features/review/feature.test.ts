import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { TopicDefinition } from "../../bridge/define.ts";
import { at, HERE, message, startThreadHost, turn } from "../../../test/support/threadHost.ts";
import type { sourceControlContract } from "../sourceControl/contract.ts";
import type { reviewContract } from "./contract.ts";

type Review = (typeof reviewContract)["topics"];
type Git = (typeof sourceControlContract)["topics"];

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
  refreshStatus: vi.fn(async () => STATUS),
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
const runStackedAction = vi.fn(async (_input: object) => ({ toast: { title: "Pushed" } }));

beforeEach(() => {
  host = startThreadHost();
  Object.assign(host.machine, { vcs, git: { runStackedAction } });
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

  it("asks before the default branch takes a push", async () => {
    const id = host.bridge.subscribe("sourceControl.status", PLACE);
    const read = () => host.bridge.value<Git["status"] & TopicDefinition>(id);
    await vi.waitFor(() => expect(read().state).toMatchObject({ branch: "main" }));
    expect(read().state).toMatchObject({ hasChanges: true, push: { enabled: true } });
    const push = { ...PLACE, action: "push", message: "" };
    const asked = await host.bridge.run("sourceControl.run", { ...push, choice: null });
    expect(asked.value).toMatchObject({ done: null, confirmation: { title: expect.any(String) } });
    expect(runStackedAction).not.toHaveBeenCalled();
    const done = await host.bridge.run("sourceControl.run", { ...push, choice: "continue" });
    expect(done.value).toMatchObject({ confirmation: null, done: { title: "Pushed" } });
    expect(runStackedAction.mock.calls[0]?.[0]).toMatchObject({
      cwd: "/work/ryco",
      action: "push",
    });
  });
});
