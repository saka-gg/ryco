import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { WorkspaceLifecycleRequest } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { minutesAgo, startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { projectWorkspacesContract } from "./contract.ts";
import { projectWorkspacesFeature } from "./feature.ts";

const project = { environmentId: STUDIO, projectId: "ryco" };
const target = { ...project, worktreeId: "tree" };
const row = {
  worktreeId: "tree",
  projectId: "ryco",
  main: false,
  title: "Build",
  branch: "feature",
  archivedAt: null,
  checkout: "present",
  unmerged: true,
  activeWork: [],
  changes: {
    modified: 2,
    untracked: 0,
    protectedIgnored: 1,
    truncated: false,
    protectedIgnoredSample: ["local"],
  },
  conversations: { active: 1, archived: 2, trashed: 0 },
};
const listWorkspaces = vi.fn();
const diskUsage = vi.fn();
const previewWorkspace = vi.fn();
const applyWorkspace = vi.fn();
const summarizeChanges = vi.fn();
const preview = (request: WorkspaceLifecycleRequest) => ({
  request,
  workspace: row,
  effects: {
    discard: request.discard,
    removeCheckout: true,
    deleteBranch: true,
    branch: "feature",
  },
  blockers: [],
  fingerprint: request.deleteConversations ? "trash" : "keep",
});

let host: Awaited<ReturnType<typeof startMachinesHost<typeof projectWorkspacesContract>>>;
beforeEach(async () => {
  listWorkspaces
    .mockReset()
    .mockResolvedValue([
      { ...row, main: true, worktreeId: "main" },
      row,
      { ...row, projectId: "other", worktreeId: "other" },
    ]);
  diskUsage.mockReset().mockResolvedValue({
    workspaces: [
      { worktreeId: "main", bytes: 1024, partial: false },
      { worktreeId: "tree", bytes: 1024, partial: true },
    ],
  });
  previewWorkspace
    .mockReset()
    .mockImplementation(async (request: WorkspaceLifecycleRequest) => preview(request));
  applyWorkspace.mockReset().mockResolvedValue({ outcome: "completed", message: "", steps: [] });
  summarizeChanges.mockReset().mockResolvedValue({ summary: "Changes the build." });
  host = await startMachinesHost(projectWorkspacesContract, projectWorkspacesFeature, {
    api: {
      lifecycle: { listWorkspaces, diskUsage, previewWorkspace, applyWorkspace, summarizeChanges },
    },
  });
  host.addMachine(STUDIO, "Studio");
  host.sync([]);
});
afterEach(() => {
  host.dispose();
  expect(host.logged).toEqual([]);
});

async function open() {
  const page = host.open("section", project);
  await eventually(() => expect(page.read().lists.workspaces).toHaveLength(1));
  return page;
}

describe("project workspaces", () => {
  it("counts main, hides it and other projects, and translates without rerunning Git", async () => {
    const page = await open();
    expect(page.read().state.total).toBe("At least 2.0 KB");
    expect(page.read().lists.workspaces[0]).toMatchObject({
      id: "tree",
      title: "Build",
      value: "≥ 1.0 KB",
      archive: "Archive",
      restore: null,
    });
    await host.run("archive", { ...target, worktreeId: "main" });
    await host.run("reviewDelete", { ...target, worktreeId: "other" });
    expect(previewWorkspace).not.toHaveBeenCalled();
    host.sync([thread("chat")]);
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      await eventually(() => expect(page.read().state.total).toBe("Mindestens 2.0 KB"));
      expect(page.read().lists.workspaces[0]?.detail).toContain("1 ignorierte Datei");
      expect(listWorkspaces).toHaveBeenCalledTimes(1);
      expect(diskUsage).toHaveBeenCalledTimes(1);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("retries an inspection and only asks for fresh measurements on demand", async () => {
    listWorkspaces.mockRejectedValueOnce(new Error("Git failed."));
    diskUsage.mockRejectedValueOnce(new Error("Disk unavailable."));
    const page = host.open("section", project);
    await eventually(() => expect(page.read().state.error).toContain("Git failed."));
    expect(page.read().state.diskError).not.toBeNull();
    await host.run("measure", project);
    expect(diskUsage).toHaveBeenLastCalledWith({
      projectId: "ryco",
      allowStale: true,
      refresh: true,
    });
    expect(listWorkspaces).toHaveBeenCalledTimes(1);
    await host.run("refresh", project);
    await eventually(() => expect(page.read().lists.workspaces).toHaveLength(1));
    expect(diskUsage).toHaveBeenLastCalledWith({ projectId: "ryco", allowStale: true });
    expect(page.read().state.error).toBeNull();
  });

  it("archives and restores only offered actions with their exact preview", async () => {
    const page = await open();
    await host.run("restore", target);
    expect(previewWorkspace).not.toHaveBeenCalled();
    listWorkspaces.mockResolvedValueOnce([{ ...row, archivedAt: minutesAgo(1) }]);
    await host.run("archive", target);
    await eventually(() => expect(page.read().lists.workspaces[0]?.restore).toBe("Restore"));
    expect(applyWorkspace).toHaveBeenCalledWith({
      worktreeId: "tree",
      action: "archive",
      expectedFingerprint: "keep",
    });
    await host.run("restore", target);
    expect(applyWorkspace).toHaveBeenLastCalledWith({
      worktreeId: "tree",
      action: "restore",
      expectedFingerprint: "keep",
    });
  });

  it.each([
    { request: { action: "remove-checkout", discard: true } },
    { request: { worktreeId: "another" } },
    { workspace: { projectId: "another" } },
    { workspace: { worktreeId: "another" } },
  ])("rejects a different workspace or action in an archive preview %j", async (changes) => {
    const page = await open();
    previewWorkspace.mockImplementationOnce(async (request: WorkspaceLifecycleRequest) => ({
      ...preview(request),
      request: { ...request, ...changes.request },
      workspace: { ...row, ...changes.workspace },
    }));
    await host.run("archive", target);
    expect(previewWorkspace).toHaveBeenCalledOnce();
    expect(applyWorkspace).not.toHaveBeenCalled();
    await eventually(() => expect(page.read().state.error).toBeTruthy());
  });

  it("respects blockers and cannot apply after the connection changes", async () => {
    const page = await open();
    previewWorkspace.mockResolvedValueOnce({ blockers: ["Still running."] });
    await host.run("archive", target);
    await eventually(() => expect(page.read().state.error).toContain("Still running."));
    expect(applyWorkspace).not.toHaveBeenCalled();
    previewWorkspace.mockImplementationOnce(async (request: WorkspaceLifecycleRequest) => {
      host.setConnected(STUDIO, true);
      return preview(request);
    });
    await host.run("archive", target);
    expect(applyWorkspace).not.toHaveBeenCalled();
  });

  it("requires the latest options and explicit loss confirmation before deleting", async () => {
    const page = await open();
    await host.run("reviewDelete", target);
    await eventually(() => expect(page.read().state.review?.summary).toBe("Changes the build."));
    const first = page.read().state.review;
    expect(first).toMatchObject({
      confirmation: { label: "Delete anyway" },
      conversations: { deleting: false },
    });
    expect(first?.facts).toContain("Unmerged commits");
    expect(first?.effect).toContain("feature");
    await host.run("deleteConversations", { ...project, deleting: true });
    await eventually(() => expect(page.read().state.review?.conversations?.deleting).toBe(true));
    const token = page.read().state.review?.confirmation?.token;
    expect(token).toBeTruthy();
    await host.run("confirmDelete", {
      ...project,
      token: first?.confirmation?.token,
      confirmedLoss: true,
    });
    await host.run("confirmDelete", { ...project, token, confirmedLoss: false });
    expect(applyWorkspace).not.toHaveBeenCalled();
    await host.run("confirmDelete", { ...project, token, confirmedLoss: true });
    expect(applyWorkspace).toHaveBeenCalledExactlyOnceWith({
      worktreeId: "tree",
      action: "remove-checkout",
      discard: true,
      deleteBranch: true,
      deleteConversations: true,
      expectedFingerprint: "trash",
    });
    await eventually(() => expect(page.read().state.review).toBeNull());
  });

  it("keeps partial failures visible and retries with a new preview", async () => {
    const page = await open();
    applyWorkspace.mockResolvedValueOnce({
      outcome: "partial",
      message: "Checkout removed.",
      steps: [{ status: "failed", detail: "Branch in use." }],
    });
    await host.run("reviewDelete", target);
    const token = page.read().state.review?.confirmation?.token;
    await host.run("confirmDelete", { ...project, token, confirmedLoss: true });
    await eventually(() =>
      expect(page.read().state.review?.failure).toMatchObject({
        partial: true,
        detail: "Checkout removed.\nBranch in use.",
      }),
    );
    expect(page.read().state.review?.confirmation).toBeNull();
    await host.run("retryReview", project);
    expect(previewWorkspace).toHaveBeenCalledTimes(2);
    expect(page.read().state.review?.confirmation?.token).not.toBe(token);
    await host.run("confirmDelete", { ...project, token, confirmedLoss: true });
    expect(applyWorkspace).toHaveBeenCalledTimes(1);
  });

  it("refuses outdated, blocked and detached reviews", async () => {
    const page = await open();
    previewWorkspace.mockImplementationOnce(async (request: WorkspaceLifecycleRequest) => ({
      ...preview(request),
      effects: {},
    }));
    await host.run("reviewDelete", target);
    expect(page.read().state.review?.failure?.title).toContain("Update Ryco");
    previewWorkspace.mockImplementationOnce(async (request: WorkspaceLifecycleRequest) => ({
      ...preview(request),
      blockers: ["Busy."],
    }));
    await host.run("retryReview", project);
    expect(page.read().state.review?.blockers).toContain("Busy.");
    expect(page.read().state.review?.confirmation).toBeNull();
    await host.run("retryReview", project);
    const token = page.read().state.review?.confirmation?.token;
    expect(token).toBeTruthy();
    page.close();
    await host.run("confirmDelete", { ...project, token, confirmedLoss: true });
    expect(applyWorkspace).not.toHaveBeenCalled();
  });
});
