import {
  type EnvironmentId,
  type LocalTask,
  type LocalTaskUpdateInput,
  type SourceControlSetPullRequestWatchInput,
  ThreadId,
  WorktreeId,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { carryOverContinueElsewhere, movedTaskLinks } from "./continueElsewhereCarryOver.ts";

const TARGET = "env-mini" as EnvironmentId;
const original = ThreadId.make("thread-on-laptop");
const moved = ThreadId.make("thread-on-mini");
const MOVE = {
  sourceThreadId: original,
  targetEnvironmentId: TARGET,
  targetThreadId: moved,
  machineLabel: "Mac mini",
};
const movedLink = {
  kind: "thread" as const,
  threadId: moved,
  environmentId: TARGET,
  machineLabel: "Mac mini",
};

const task = (overrides: Partial<LocalTask> = {}): LocalTask =>
  ({
    taskId: "task-1",
    revision: 4,
    title: "Login fix",
    notes: "",
    priority: "normal",
    dueAt: null,
    projectId: null,
    links: [],
    files: [],
    state: "todo",
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    status: "todo",
    delegations: [],
    ...overrides,
  }) as LocalTask;

describe("movedTaskLinks", () => {
  it("points a link to the original at the moved thread, in place", () => {
    const links = movedTaskLinks(
      task({
        links: [
          { kind: "pr", number: 7 },
          { kind: "thread", threadId: original },
          { kind: "branch", name: "feature/login" },
        ],
      }),
      MOVE,
    );
    expect(links).toEqual([
      { kind: "pr", number: 7 },
      movedLink,
      { kind: "branch", name: "feature/login" },
    ]);
  });

  it("links the moved thread from a task that started the original", () => {
    const delegation = { threadId: original } as LocalTask["delegations"][number];
    expect(movedTaskLinks(task({ delegations: [delegation] }), MOVE)).toEqual([movedLink]);
    const full = Array.from({ length: 20 }, (_, index) => ({
      kind: "pr" as const,
      number: index + 1,
    }));
    expect(movedTaskLinks(task({ delegations: [delegation], links: full }), MOVE)).toBe("full");
  });

  it("leaves other tasks, and a task already moved, alone", () => {
    expect(movedTaskLinks(task({ links: [{ kind: "pr", number: 7 }] }), MOVE)).toBeNull();
    expect(movedTaskLinks(task({ links: [movedLink] }), MOVE)).toBeNull();
  });
});

describe("carryOverContinueElsewhere", () => {
  const result = {
    threadId: moved,
    checkout: {
      kind: "new-worktree" as const,
      worktreeId: WorktreeId.make("worktree-on-mini"),
      worktreePath: "/w",
      branch: "ryco/fork",
      start: "base-ref" as const,
      baseRef: "feature/login",
    },
  };

  it("links the pull requests, moves the watches and re-points the tasks", async () => {
    const linked: unknown[] = [];
    const targetWatches: SourceControlSetPullRequestWatchInput[] = [];
    const sourceWatches: SourceControlSetPullRequestWatchInput[] = [];
    const updates: LocalTaskUpdateInput[] = [];
    const warnings = await carryOverContinueElsewhere({
      result,
      source: { threadId: original },
      target: { environmentId: TARGET, label: "Mac mini" },
      pullRequests: [
        { number: 7, url: "https://github.com/ada/app/pull/7" },
        { number: 9, url: null },
      ],
      watches: [{ number: 9, url: "https://github.com/ada/app/pull/9", news: true, autoFix: true }],
      sourceMarked: false,
      ports: {
        linkPullRequest: async (input) => linked.push(input),
        setTargetWatch: async (input) => targetWatches.push(input),
        setSourceWatch: async (input) => sourceWatches.push(input),
        listTasks: async (input) =>
          input.afterId === undefined
            ? {
                tasks: [task({ links: [{ kind: "thread", threadId: original }] })],
                nextCursor: "task-1",
              }
            : { tasks: [task({ taskId: "task-2", title: "Other" })], nextCursor: null },
        updateTask: async (input) => updates.push(input),
      },
    });
    expect(warnings).toEqual([]);
    // #9 is linked by its watch; #7 by its URL.
    expect(linked).toEqual([
      { worktreeId: "worktree-on-mini", reference: "https://github.com/ada/app/pull/7" },
    ]);
    expect(targetWatches).toEqual([
      {
        threadId: moved,
        number: 9,
        url: "https://github.com/ada/app/pull/9",
        news: true,
        autoFix: true,
      },
    ]);
    // The original could not be marked, so its watch is stopped here.
    expect(sourceWatches).toEqual([
      {
        threadId: original,
        number: 9,
        url: "https://github.com/ada/app/pull/9",
        news: false,
        autoFix: false,
      },
    ]);
    expect(updates).toEqual([{ taskId: "task-1", expectedRevision: 4, links: [movedLink] }]);
  });

  it("reports what could not move instead of failing", async () => {
    const warnings = await carryOverContinueElsewhere({
      result,
      source: { threadId: original },
      target: { environmentId: TARGET, label: "Mac mini" },
      pullRequests: [{ number: 7, url: null }],
      watches: [],
      sourceMarked: true,
      ports: {
        linkPullRequest: async () => {
          throw new Error("offline");
        },
        listTasks: async () => {
          throw new Error("no tasks here");
        },
        updateTask: async () => undefined,
      },
    });
    expect(warnings).toEqual([
      "Pull request #7 couldn't be linked on Mac mini (offline).",
      "Linked tasks still point at the original (no tasks here).",
    ]);
  });
});
