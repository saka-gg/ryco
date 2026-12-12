import { EnvironmentId, ProjectId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { parseTasksSearch } from "./components/tasks/tasksSearch";
import { buildTaskCardLocation, buildTasksPageLocation, TASKS_ROUTE_PATH } from "./tasksRoute";

it("keeps the task owner on links from an issue or thread group through route validation", () => {
  const taskId = "shared-id";
  for (const owner of ["notebook", "studio"]) {
    const location = buildTaskCardLocation(EnvironmentId.make(owner), taskId);
    expect(location.to).toBe(TASKS_ROUTE_PATH);
    expect(parseTasksSearch(location.search)).toEqual({ view: "board", env: owner, task: taskId });
  }
});

describe("buildTasksPageLocation", () => {
  it("opens every task without a project", () => {
    expect(buildTasksPageLocation()).toEqual({ to: TASKS_ROUTE_PATH, search: {} });
    expect(buildTasksPageLocation({ projectId: null })).toEqual({
      to: TASKS_ROUTE_PATH,
      search: {},
    });
  });

  it("filters to one project", () => {
    expect(buildTasksPageLocation({ projectId: ProjectId.make("p-ryco") })).toEqual({
      to: TASKS_ROUTE_PATH,
      search: { project: "p-ryco" },
    });
  });
});

describe("parseTasksSearch", () => {
  it("recognizes the board and groups, without carrying list ids across machines", () => {
    expect(parseTasksSearch({ view: "board", project: "a", task: "b" })).toEqual({ view: "board" });
    expect(parseTasksSearch({ view: "board", env: "owner", task: " b " })).toEqual({
      view: "board",
      env: "owner",
      task: "b",
    });
    expect(parseTasksSearch({ view: "board", env: "", task: "b" })).toEqual({ view: "board" });
    expect(parseTasksSearch({ view: "groups" })).toEqual({ view: "groups" });
    expect(parseTasksSearch({ view: "unknown", project: "a" })).toEqual({ project: "a" });
  });

  it("keeps a project id and drops everything else", () => {
    expect(parseTasksSearch({ project: " p-ryco ", tab: "x" })).toEqual({ project: "p-ryco" });
  });

  it("keeps a task to open, trimmed, beside the project", () => {
    expect(parseTasksSearch({ task: " task-login ", project: "p-ryco" })).toEqual({
      project: "p-ryco",
      task: "task-login",
    });
    expect(parseTasksSearch({ task: "" })).toEqual({});
    expect(parseTasksSearch({ task: 7 })).toEqual({});
  });

  it("ignores empty, oversized and non-string projects", () => {
    expect(parseTasksSearch({})).toEqual({});
    expect(parseTasksSearch({ project: "  " })).toEqual({});
    expect(parseTasksSearch({ project: 42 })).toEqual({});
    expect(parseTasksSearch({ project: "p".repeat(257) })).toEqual({});
  });
});
