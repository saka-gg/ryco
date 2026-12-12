import { taskSummaryReaders } from "@ryco/client-runtime/state/tasks";
import { ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { ALL_BOARD_FILTERS, boardColumns, boardCoverage, buildTaskBoard } from "./taskBoard.logic";
import { asSaved, source, start, task, withChat, THREAD } from "./taskBoard.testUtils";

describe("Tasks across machines", () => {
  it("observes only referenced shell rows and keeps the selected records stable through unrelated activity", () => {
    const remote = withChat(source("Studio"), "Remote");
    const local = withChat(
      source("Laptop", [
        task("moved", {
          links: [
            { kind: "thread", threadId: THREAD, environmentId: remote.machine.environmentId },
          ],
        }),
      ]),
      "Local",
    );
    const [readLocal, readRemote] = taskSummaryReaders(
      [local.machine, remote.machine],
      [local.tasks, remote.tasks],
    );
    const first = readRemote!(remote.sidebarThreadSummaryById);
    expect(first[THREAD]).toBe(remote.sidebarThreadSummaryById[THREAD]);
    expect(readLocal!(local.sidebarThreadSummaryById)).toEqual({});
    expect(
      readRemote!({
        ...remote.sidebarThreadSummaryById,
        [ThreadId.make("unrelated")]: local.sidebarThreadSummaryById[THREAD]!,
      }),
    ).toBe(first);
    expect(readRemote!({})).toEqual({});
  });

  it("shows a partially refreshed row with its original save time", () => {
    const owner = source("Desk", [task("new"), task("cached")]);
    const mixed = {
      ...owner,
      tasks: { ...owner.tasks, truncated: true, saved: { ids: new Set(["cached"]), readAt: 123 } },
    };
    const cards = buildTaskBoard([mixed]);
    expect(boardCoverage(mixed)).toBe("partial");
    expect(cards.find(({ task }) => task.taskId === "new")).toMatchObject({
      coverage: "partial",
      readAt: owner.tasks.readAt,
    });
    expect(cards.find(({ task }) => task.taskId === "cached")).toMatchObject({
      coverage: "saved",
      readAt: 123,
    });
  });

  it("uses the shared status rules and never completes a task from a chat or a merged PR", () => {
    const laptop = source("Laptop", [
      task("backlog"),
      task("starting", { delegations: [start("starting")] }),
      task("running", { delegations: [start("running")] }),
      task("error", { delegations: [start("failed")] }),
      task("blocked", { delegations: [start("needs-you")] }),
      task("review", { delegations: [start("review")] }),
      task("removed", { delegations: [start("unavailable")] }),
      task("done", { state: "done", delegations: [start("running")] }),
    ]);
    const desktop = withChat(
      source("Desktop", [task("merged", { links: [{ kind: "pr", number: 7 }] })]),
      "Merged",
    );
    const cards = buildTaskBoard([laptop, desktop]);
    expect(Object.fromEntries(cards.map((card) => [card.task.title, card.column]))).toEqual({
      backlog: "todo",
      starting: "running",
      running: "running",
      error: "attention",
      blocked: "attention",
      review: "review",
      removed: "todo",
      done: "done",
      merged: "todo",
    });
    expect(
      boardColumns(cards, { ...ALL_BOARD_FILTERS, review: "merged" }).todo[0]?.task.title,
    ).toBe("merged");
  });

  it("keeps projects, chats, worktrees, review states and tasks scoped when ids collide", () => {
    const remote = withChat(source("Desktop", [task("same-id")]), "Review client", {
      approval: true,
      watch: true,
    });
    const owner = withChat(
      source("Laptop", [
        task("same-id", {
          links: [
            { kind: "pr", number: 7 },
            { kind: "thread", threadId: THREAD, environmentId: remote.machine.environmentId },
          ],
        }),
      ]),
      "Review server",
    );
    const cards = buildTaskBoard([owner, remote]);
    expect(cards).toHaveLength(2);
    const [local, other] = cards;
    expect(local?.key).not.toBe(other?.key);
    expect(local?.projectKey).not.toBe(other?.projectKey);
    expect(local?.column).toBe("attention");
    expect(local?.source).toMatchObject({
      machineLabel: "Desktop",
      title: "Review client",
      status: "needs-you",
      worktreePath: "/trees/feature",
    });
    expect(local?.reviews).toMatchObject([
      { title: "Update on Laptop", state: "merged", watch: null },
      { title: "Update on Desktop", state: "open", watch: { failingChecks: 3 } },
    ]);
    for (const patch of [
      { project: local!.projectKey! },
      { machine: "Laptop" },
      { query: "  CLIENT  " },
      { query: "feature" },
      { query: "#7" },
      { review: "failing" },
      { review: "open" },
      { column: "attention" },
    ] as const) {
      const matches = boardColumns(cards, { ...ALL_BOARD_FILTERS, ...patch });
      expect(Object.values(matches).flat()).toEqual([local]);
    }
    expect(
      boardColumns(cards, { ...ALL_BOARD_FILTERS, machine: "Desktop", project: local!.projectKey! })
        .todo,
    ).toEqual([]);
  });

  it("cannot use an unrelated repository's PR number to open local checks", () => {
    const remote = "https://github.com/acme/other/pull/7";
    const owner = withChat(
      source("Notebook", [task("task", { links: [{ kind: "pr", number: 7, url: remote }] })]),
      "Review",
    );
    const [card] = buildTaskBoard([owner]);
    expect(card?.reviews).toMatchObject([
      { projectId: null, title: null, url: remote, state: null, watch: null },
    ]);
  });

  it("does not use a local title, hidden chat, stale label or remembered row as a moved chat", () => {
    const remote = withChat(source("Desk", [task("Private")]), "Secret", {
      approval: true,
      watch: true,
    });
    const owner = withChat(
      source("Air", [
        task("Visible", {
          links: [
            {
              kind: "thread",
              threadId: THREAD,
              environmentId: remote.machine.environmentId,
              machineLabel: "Old label",
            },
          ],
        }),
      ]),
      "Wrong",
    );
    const denied = {
      ...remote,
      tasks: { ...remote.tasks, error: { kind: "forbidden", message: "Denied" } as const },
    };
    expect(buildTaskBoard([owner, denied])).toHaveLength(1);
    for (const machines of [
      [owner],
      [owner, denied],
      [owner, asSaved(remote)],
      [owner, withChat(remote, "Hidden", { hidden: true })],
      [owner, { ...remote, sidebarThreadSummaryById: owner.sidebarThreadSummaryById }],
    ]) {
      const [card] = buildTaskBoard(machines);
      expect(card?.chats).toMatchObject([{ title: null, status: "unavailable", canOpen: false }]);
      expect(card?.chats[0]?.machineLabel).not.toBe("Old label");
      expect(card?.column).toBe("todo");
      expect(card?.reviews).toEqual([]);
    }
  });

  it("keeps a private delegation's branch, failure and activity out of board details and search", () => {
    const owner = withChat(
      source("Studio", [
        task("Release", {
          delegations: [
            { ...start("failed"), branch: "confidential-branch", error: "Private dispatch error" },
          ],
        }),
      ]),
      "Private build",
      { watch: true },
    );
    const tagged = {
      ...owner,
      sidebarThreadSummaryById: {
        [THREAD]: { ...owner.sidebarThreadSummaryById[THREAD]!, tags: ["Private"] },
      },
    };
    const privacy = { active: true, privateTagKeys: new Set(["private"]) };
    for (const machine of [tagged, asSaved(tagged)]) {
      const cards = buildTaskBoard([machine], privacy);
      expect(cards[0]).toMatchObject({ column: "todo", source: null, chats: [], reviews: [] });
      const filtered = boardColumns(cards, { ...ALL_BOARD_FILTERS, query: "confidential" });
      expect(Object.values(filtered).flat()).toEqual([]);
      expect(buildTaskBoard([machine])[0]?.chats).toMatchObject([
        { branch: "confidential-branch", error: "Private dispatch error" },
      ]);
    }
    expect(buildTaskBoard([owner], privacy)[0]?.chats[0]?.title).toBe("Private build");
  });

  it("drops private moved chats, activity and reviews when screen sharing starts", () => {
    const remote = withChat(source("Studio"), "Private build", { approval: true, watch: true });
    const owner = source("Laptop", [
      task("Release", {
        links: [
          {
            kind: "thread",
            threadId: THREAD,
            environmentId: remote.machine.environmentId,
          },
        ],
      }),
    ]);
    const tagged = {
      ...remote,
      sidebarThreadSummaryById: {
        [THREAD]: { ...remote.sidebarThreadSummaryById[THREAD]!, tags: ["Private"] },
      },
    };
    expect(buildTaskBoard([owner, tagged])[0]?.chats[0]?.title).toBe("Private build");
    const [card] = buildTaskBoard([owner, tagged], {
      active: true,
      privateTagKeys: new Set(["private"]),
    });
    expect(card?.chats).toMatchObject([
      { title: null, branch: null, worktreePath: null, status: "unavailable", canOpen: false },
    ]);
    expect(card?.column).toBe("todo");
    expect(card?.reviews).toEqual([]);
  });

  it("keeps partial, waiting, saved and failed snapshots visible and distinct from live results", () => {
    const owner = source("Desk", [task("A")]);
    const partial = { ...owner, tasks: { ...owner.tasks, truncated: true } };
    const failed = { ...owner, tasks: { ...owner.tasks, status: "error" as const } };
    const waiting = { ...owner, machine: { ...owner.machine, connected: false } };
    const offline = { ...waiting, machine: { ...waiting.machine, offline: true } };
    const loading = { ...owner, tasks: { ...owner.tasks, readAt: null } };
    const sources = [owner, asSaved(owner), partial, failed, waiting, offline, loading];
    expect(sources.map(boardCoverage)).toEqual([
      "live",
      "saved",
      "partial",
      "failed",
      "waiting",
      "offline",
      "loading",
    ]);
    for (const src of sources) {
      expect(buildTaskBoard([src])[0]).toMatchObject({
        coverage: boardCoverage(src),
        readAt: src.tasks.readAt,
      });
    }
  });
});
