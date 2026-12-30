import { describe, expect, it } from "vite-plus/test";

import { checkProjectRoot, instructionsDraftView, projectSettingsAccess } from "./settingsModel.ts";

describe("projectSettingsAccess", () => {
  it("lets an owner on a live machine change everything", () => {
    expect(
      projectSettingsAccess({
        label: "Mac mini",
        connectionState: "connected",
        role: "owner",
        mutationReady: true,
      }),
    ).toEqual({
      canEdit: true,
      reason: null,
      canManageNode: true,
      nodeReason: null,
      canInspectWorkspaces: true,
      canChangeWorkspaces: true,
    });
  });

  it("keeps the machine's own settings for its owner", () => {
    const operator = projectSettingsAccess({
      label: "Mac mini",
      connectionState: "connected",
      role: "operator",
      mutationReady: true,
    });
    expect(operator.canEdit).toBe(true);
    expect(operator.canManageNode).toBe(false);
    expect(operator.nodeReason).toContain("Only the owner of Mac mini");
    expect(operator.canChangeWorkspaces).toBe(true);
  });

  it("says once why nothing can change", () => {
    expect(projectSettingsAccess(null).reason).toBe("This machine is not connected to this phone.");
    expect(
      projectSettingsAccess({ label: "Mac mini", connectionState: "read-only", role: "viewer" }),
    ).toMatchObject({ canEdit: false, reason: "Your access to Mac mini is view-only." });
    expect(
      projectSettingsAccess({ label: "Mac mini", connectionState: "connected", role: "client" })
        .reason,
    ).toBe("Your access to Mac mini is view-only.");
    expect(
      projectSettingsAccess({ label: "Mac mini", connectionState: "reconnecting", role: "owner" })
        .reason,
    ).toBe("Connecting to Mac mini…");
    expect(
      projectSettingsAccess({
        label: "Mac mini",
        connectionState: "offline",
        role: "owner",
        stale: true,
      }).reason,
    ).toContain("cached copy");
    expect(
      projectSettingsAccess({
        label: "Mac mini",
        connectionState: "connected",
        role: "owner",
        mutationReady: false,
      }),
    ).toMatchObject({ canEdit: false, reason: "Connecting to Mac mini…" });
  });
});

describe("checkProjectRoot", () => {
  it("moves only to a different absolute folder", () => {
    expect(checkProjectRoot("/srv/app", "  ")).toEqual({ kind: "unchanged" });
    expect(checkProjectRoot("/srv/app", " /srv/app ")).toEqual({ kind: "unchanged" });
    expect(checkProjectRoot("/srv/app", "~/code/app")).toEqual({
      kind: "move",
      next: "~/code/app",
    });
    expect(checkProjectRoot("/srv/app", "code/app").kind).toBe("invalid");
  });
});

describe("instructionsDraftView", () => {
  it("shows Save only while the draft differs from the saved text", () => {
    expect(instructionsDraftView("Run tests.", null)).toMatchObject({
      value: "Run tests.",
      dirty: false,
      counterTone: "muted",
    });
    expect(instructionsDraftView("Run tests.", "Run tests.  ").dirty).toBe(false);
    const edited = instructionsDraftView(null, "  Prefer Effect.  ");
    expect(edited).toMatchObject({ dirty: true, next: "Prefer Effect." });
    expect(edited.counter).toBe(`18 / ${edited.max.toLocaleString("en-US")}`);
    expect(instructionsDraftView("Old", "   ").next).toBeNull();
    expect(instructionsDraftView(null, "x".repeat(edited.max)).counterTone).toBe("danger");
    expect(instructionsDraftView(null, "x".repeat(Math.floor(edited.max * 0.95))).counterTone).toBe(
      "warning",
    );
  });
});
