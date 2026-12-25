import { EnvironmentId, ProjectId, WorktreeId } from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import { newTaskPlaceOf } from "./newTaskFormModel.ts";

const environmentId = EnvironmentId.make("studio");
const projectId = ProjectId.make("project");
const local = { kind: "local" } as const;

describe("where a task that was sent works", () => {
  it("knows an existing project and worktree", () => {
    const place = newTaskPlaceOf({
      environmentId,
      projectId,
      projectReady: true,
      project: { kind: "existing", projectId, workspaceRoot: "/code/ryco" },
      worktree: {
        kind: "existing",
        worktreeId: WorktreeId.make("wt"),
        branch: "feat/login",
        worktreePath: "/trees/login",
      },
    });
    expect(place).toMatchObject({
      chat: false,
      project: { id: projectId, environmentId, name: "ryco", cwd: "/code/ryco" },
      worktree: { id: "wt", branch: "feat/login", worktreePath: "/trees/login" },
    });
  });

  it("knows a project the task created, and none before it did", () => {
    const task = {
      environmentId,
      projectId,
      project: { kind: "new", workspaceRoot: "/code/shop", title: "Web shop" },
      worktree: local,
    } as const;
    expect(newTaskPlaceOf({ ...task, projectReady: true }).project).toMatchObject({
      id: projectId,
      name: "Web shop",
      cwd: "/code/shop",
    });
    expect(newTaskPlaceOf({ ...task, projectReady: false }).project).toBeNull();
  });

  it("knows a chat without a project", () => {
    const place = newTaskPlaceOf({
      environmentId,
      projectId,
      projectReady: true,
      project: { kind: "chat" },
      worktree: local,
    });
    expect(place).toEqual({ chat: true, project: null, worktree: null });
  });
});
