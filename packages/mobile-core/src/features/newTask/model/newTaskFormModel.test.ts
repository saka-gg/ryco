import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  WorktreeId,
  type ServerConfig,
} from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import { testNodeConfig } from "../../settings/model/newTaskDefaults.testSupport.ts";
import { newTaskDefaultModel, newTaskPlaceOf, newTaskReadiness } from "./newTaskFormModel.ts";

const environmentId = EnvironmentId.make("studio");
const projectId = ProjectId.make("project");
const local = { kind: "local" } as const;

/** A machine that has these agents, each on or off. */
const machineWith = (agents: Record<string, boolean>): ServerConfig => {
  const config = testNodeConfig();
  const [agent] = config.providers;
  if (agent === undefined) throw new Error("The node has no agent.");
  return {
    ...config,
    providers: Object.entries(agents).map(([id, enabled]) => ({
      ...agent,
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id),
      enabled,
      status: enabled ? ("ready" as const) : ("disabled" as const),
    })),
  };
};

describe("the model a task opens on", () => {
  const model = (id: string) => ({
    instanceId: ProviderInstanceId.make(id),
    model: `${id}-model`,
  });
  const opensOn = (agents: Record<string, boolean>, own?: string) =>
    newTaskDefaultModel({
      environmentId,
      config: machineWith(agents),
      effective: own ? { initialModelSelection: { value: model(own), source: "project" } } : null,
      fallback: model("codex"),
      favorites: [],
      runtimeMode: "full-access",
      interactionMode: "default",
      nowMs: 0,
    }).selection.instanceId;

  it("is the project's own, else the machine's", () => {
    expect(opensOn({ codex: true, claudeAgent: true }, "claudeAgent")).toBe("claudeAgent");
    expect(opensOn({ codex: true, claudeAgent: true })).toBe("codex");
  });

  it("is never one whose agent is turned off while another can run", () => {
    expect(opensOn({ codex: true, claudeAgent: false }, "claudeAgent")).toBe("codex");
    expect(opensOn({ codex: false, claudeAgent: true })).toBe("claudeAgent");
    expect(opensOn({ codex: false, claudeAgent: true }, "gone")).toBe("claudeAgent");
  });

  it("does not start a task whose agent is turned off", () => {
    const environment = { environmentId, label: "Studio", connectionState: "connected" as const };
    const blocked = (enabled: boolean) =>
      newTaskReadiness({
        environment,
        environments: [environment],
        settingsReady: true,
        provider: { enabled },
      }).blockedReason;
    expect(blocked(true)).toBeNull();
    expect(blocked(false)).toContain("turned off");
  });
});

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
