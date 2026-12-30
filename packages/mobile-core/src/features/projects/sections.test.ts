import { describe, expect, it, vi } from "vite-plus/test";

import type { Project } from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { WorktreeId } from "@ryco/contracts/worktree";
import type { WorkspaceLifecycleSummary } from "@ryco/contracts";

import {
  atlassianConnectionLabel,
  projectCheckouts,
  projectSectionLabel,
  projectSettingsGroups,
  projectWorkspacesView,
  runSettingsWrite,
  workspaceReviewConversationCopy,
  workspaceRowDetail,
} from "./sections.ts";

const NODE_A = EnvironmentId.make("node-a");
const NODE_B = EnvironmentId.make("node-b");
const NODE_C = EnvironmentId.make("node-c");

function project(input: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly cwd: string;
  readonly canonicalKey?: string;
}): Project {
  return {
    environmentId: input.environmentId,
    id: ProjectId.make(input.id),
    name: "Ryco",
    cwd: input.cwd,
    defaultModelSelection: null,
    scripts: [],
    ...(input.canonicalKey
      ? {
          repositoryIdentity: {
            canonicalKey: input.canonicalKey,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: `git@github.com:${input.canonicalKey}.git`,
            },
            remotes: [],
          },
        }
      : {}),
  };
}

const machine = (
  environmentId: EnvironmentId,
  label: string,
  connectionState: "connected" | "reconnecting" | "offline" | "read-only" = "connected",
) => ({ environmentId, label, connectionState });

describe("projectSettingsGroups", () => {
  it("orders sections as the web does and leaves out what the phone cannot edit", () => {
    expect(
      projectSettingsGroups({ canManageNode: true }).flatMap((group) => group.sections),
    ).toEqual([
      "devices",
      "location",
      "repository",
      "workspaces",
      "defaults",
      "actions",
      "instructions",
      "integrations",
      "danger",
    ]);
    const visitor = projectSettingsGroups({ canManageNode: false });
    expect(visitor.map((group) => group.label)).toEqual(["Project", "Agents", null]);
    expect(visitor.flatMap((group) => group.sections)).not.toContain("defaults");
    expect(projectSectionLabel("devices")).toBe("Machines");
    expect(projectSectionLabel("instructions")).toBe("Agent instructions");
  });
});

describe("projectCheckouts", () => {
  it("lists every machine with the repository, the one being edited first", () => {
    const here = project({ environmentId: NODE_B, id: "p-b", cwd: "/b/ryco", canonicalKey: "k" });
    const result = projectCheckouts({
      project: here,
      projects: [
        project({ environmentId: NODE_A, id: "p-a", cwd: "/a/ryco", canonicalKey: "k" }),
        here,
        project({ environmentId: NODE_A, id: "other", cwd: "/a/other", canonicalKey: "x" }),
      ],
      environments: [
        machine(NODE_A, "Alpha", "offline"),
        machine(NODE_B, "Beta"),
        machine(NODE_C, "Gamma"),
      ],
    });
    expect(result.checkouts.map((row) => [row.label, row.path, row.status, row.current])).toEqual([
      ["Beta", "/b/ryco", "Online", true],
      ["Alpha", "/a/ryco", "Offline", false],
    ]);
    expect(result.missing).toEqual([{ environmentId: NODE_C, label: "Gamma" }]);
  });

  it("never says an offline or cached machine lacks the project", () => {
    const here = project({ environmentId: NODE_A, id: "p", cwd: "/a/app" });
    const result = projectCheckouts({
      project: here,
      projects: [here, project({ environmentId: NODE_B, id: "q", cwd: "/a/app" })],
      environments: [
        machine(NODE_A, "Alpha"),
        machine(NODE_B, "Beta", "offline"),
        { ...machine(NODE_C, "Gamma"), stale: true },
      ],
    });
    // Without a repository identity, only the project's own machine has it.
    expect(result.checkouts.map((row) => row.environmentId)).toEqual([NODE_A]);
    expect(result.missing).toEqual([]);
  });
});

describe("projectWorkspacesView", () => {
  const summary = (overrides: Partial<WorkspaceLifecycleSummary>): WorkspaceLifecycleSummary => ({
    worktreeId: WorktreeId.make("wt-1"),
    projectId: ProjectId.make("p"),
    title: "Feature",
    branch: "feature",
    main: false,
    archivedAt: null,
    checkoutRemovedAt: null,
    checkout: "present",
    unmerged: false,
    changes: {
      modified: 2,
      untracked: 0,
      protectedIgnored: 0,
      protectedIgnoredSample: [],
      regenerableIgnored: 0,
      regenerableIgnoredSample: [],
      truncated: false,
    },
    conversations: { active: 1, archived: 0, trashed: 0 },
    activeWork: [],
    path: "/work/feature",
    gitRegistered: true,
    branchExists: true,
    origin: "branch",
    actions: [],
    inspectedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  });

  it("lists workspaces with their facts and size, the main checkout in the total only", () => {
    const view = projectWorkspacesView({
      summaries: [
        summary({ worktreeId: WorktreeId.make("main"), main: true, title: "", branch: "main" }),
        summary({ title: "  ", archivedAt: "2026-11-01T00:00:00.000Z" }),
      ],
      disk: {
        status: "ready",
        refreshing: false,
        workspaces: [
          {
            worktreeId: WorktreeId.make("main"),
            main: true,
            bytes: 1024 * 1024 * 1024,
            partial: false,
            measuredAt: "2026-11-01T00:00:00.000Z",
          },
          {
            worktreeId: WorktreeId.make("wt-1"),
            main: false,
            bytes: 512 * 1024 * 1024,
            partial: true,
            measuredAt: "2026-11-01T00:00:00.000Z",
          },
        ],
      },
    });
    expect(view.diskTotal).toBe("At least 1.5 GB");
    expect(view.diskPartial).toBe(true);
    expect(view.rows).toHaveLength(1);
    const row = view.rows[0]!;
    expect(row).toMatchObject({
      title: "feature",
      archived: true,
      disk: "≥ 512 MB",
      actions: ["restore", "delete-workspace"],
    });
    expect(workspaceRowDetail(row)).toBe("Archived · 2 modified");
  });

  it("says when sizes are still being measured", () => {
    expect(projectWorkspacesView({ summaries: [], disk: { status: "loading" } }).diskTotal).toBe(
      "Measuring…",
    );
    expect(
      projectWorkspacesView({ summaries: [], disk: { status: "unavailable" } }).diskTotal,
    ).toBe("Unavailable");
  });
});

describe("small copy", () => {
  it("names connections and the conversation switch", () => {
    const connections = [{ connectionId: "atl-1", label: "Acme Jira" }];
    expect(atlassianConnectionLabel("Not configured", connections)).toBe("Not linked");
    expect(atlassianConnectionLabel("atl-1", connections)).toBe("Acme Jira");
    expect(workspaceReviewConversationCopy(1, false)).toEqual({
      label: "Also delete 1 conversation",
      detail: "They stay in the archive.",
    });
    expect(workspaceReviewConversationCopy(3, true).detail).toBe(
      "They are deleted with the workspace.",
    );
  });
});

describe("runSettingsWrite", () => {
  it("returns failures instead of throwing", async () => {
    await expect(
      runSettingsWrite({ canEdit: true, write: async () => undefined, fallback: "x" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      runSettingsWrite({
        canEdit: true,
        write: async () => {
          throw new Error("Node said no.");
        },
        fallback: "x",
      }),
    ).resolves.toEqual({ ok: false, message: "Node said no." });
    const write = vi.fn();
    const refused = await runSettingsWrite({ canEdit: false, write, fallback: "x" });
    expect(refused.ok).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
