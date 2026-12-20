import { describe, it, expect } from "vite-plus/test";
import { ProjectId } from "@ryco/contracts";
import { buildTaskBoard } from "../../tasks/taskBoard.logic";
import { PROJECT, THREAD, source, task } from "../../tasks/taskBoard.testUtils";
import { layoutOf, linkImported, projectBoards, saveInput } from "./taskLayouts";
import { putCard, newBoard } from "./kanbanModel";

function fixture() {
  const owner = source("Laptop", [
    task("Release", {
      notes: "Keep notes",
      priority: "urgent",
      dueAt: new Date(2026, 1, 1).toISOString(),
      assignee: "Ada",
      links: [
        { kind: "pr", number: 3, url: "https://github.com/org/repo/pull/3", title: "The PR" },
        { kind: "thread", threadId: THREAD },
        { kind: "url", url: "https://example.com/private" },
      ],
    }),
    task("Unassigned", { projectId: null }),
    task("Another", { projectId: ProjectId.make("other") }),
    task("Complete", { state: "done", status: "done" }),
  ]);
  const cards = buildTaskBoard([owner, source("Other", [task("Same project ID")])], undefined, {
    environmentId: owner.machine.environmentId,
    projectId: PROJECT,
  });
  return projectBoards([], cards)[0]!;
}

describe("task-backed Kanban", () => {
  it("uses scoped task IDs and keeps the original task across views", () => {
    const board = fixture();
    const card = board.columns[0]!.cards[0]!;
    expect(board.columns.flatMap((c) => c.cards.map((t) => t.id))).toEqual(["Release", "Complete"]);
    expect(card).toMatchObject({
      due: "2026-02-01",
      priority: "urgent",
      assignees: ["Ada"],
      links: ["https://github.com/org/repo/pull/3"],
    });
    const second = newBoard("Release planning");
    const next = putCard(second, card, second.columns[0]!.id);
    const input = saveInput(PROJECT, 3, [layoutOf(board)], second, next);
    expect(input.create).toEqual([]);
    expect(input.update).toEqual([]);
    expect(input.boards[1]!.columns[0]!.taskIds).toEqual(["Release"]);
    expect(JSON.stringify(input.boards)).not.toContain("Keep notes");
  });
  it("updates completion with revision protection and preserves links outside the editor", () => {
    const board = fixture();
    const item = board.columns[0]!.cards[0]!;
    const changed = {
      ...item,
      title: "Ship",
      tags: ["docs"],
      links: [...(item.links ?? []), "https://github.com/org/repo/issues/1"],
    };
    const next = putCard(board, changed, "done");
    const input = saveInput(PROJECT, 2, [], board, next);
    expect(input.create).toEqual([]);
    expect(input.update).toMatchObject([
      {
        taskId: "Release",
        expectedRevision: 1,
        title: "Ship",
        state: "done",
        kanban: { tags: ["docs"] },
        links: [
          { kind: "pr", title: "The PR" },
          { kind: "thread", threadId: THREAD },
          { kind: "url" },
          { kind: "issue", number: 1 },
        ],
      },
    ]);
    const reopened = putCard(board, board.columns[2]!.cards[0]!, "todo");
    expect(saveInput(PROJECT, 1, [], board, reopened).update).toEqual([
      { taskId: "Complete", expectedRevision: 1, state: "todo" },
    ]);
  });
  it("matches Jira issue keys across board and browse URLs without merging sites or issues", () => {
    const project = fixture();
    const card = project.columns[0]!.cards[0]!;
    const site = "https://team.atlassian.net";
    const original = putCard(
      project,
      { ...card, links: [site + "/board?selectedIssue=UI-1"] },
      "todo",
    );
    const incoming = [
      site + "/board?selectedIssue=UI-2",
      site + "/browse/UI-1",
      "https://other.atlassian.net/browse/UI-1",
    ].reduce(
      (board, url, i) =>
        putCard(
          board,
          {
            id: "copy-" + i,
            title: "Issue",
            notes: "",
            priority: "",
            due: "",
            links: [url],
          },
          "todo",
        ),
      newBoard("Jira"),
    );
    const imported = linkImported(incoming, original);
    expect(imported.columns[0]!.cards.map((item) => item.id)).toEqual([
      "copy-0",
      "Release",
      "copy-2",
    ]);
  });
  it("matches external tasks by repository URL and preserves custom priority labels on creation", () => {
    const project = fixture();
    const view = newBoard("GitHub");
    const card = {
      id: "fresh",
      title: "New",
      notes: "",
      priority: "P1",
      due: "",
      links: ["https://github.com/org/repo/pull/3"],
    };
    const imported = putCard(
      putCard(view, card, view.columns[0]!.id),
      { ...card, id: "separate", links: ["https://github.com/other/repo/pull/3"] },
      view.columns[0]!.id,
    );
    const plan = saveInput(PROJECT, 0, [], undefined, linkImported(imported, project));
    expect(plan.create).toMatchObject([
      { taskId: "separate", priority: "high", kanban: { priorityLabel: "P1" } },
    ]);
    expect(plan.boards[0]!.columns[0]!.taskIds).toEqual(["Release", "separate"]);
  });
});
