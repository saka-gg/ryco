import { CommandId, EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import type { InboxThreadRow } from "./inboxModel.ts";
import { inboxRowSwipes } from "./inboxRowActions.ts";
import { inboxRowRequest, snoozeRowCommand } from "./inboxRowCommand.ts";
import { inboxRowText } from "./inboxRowText.ts";

// Wednesday 2026-10-28 10:00 local.
const now = new Date(2026, 9, 28, 10);
const newCommandId = () => CommandId.make("command");
const run = (row: InboxThreadRow, action: string) =>
  inboxRowRequest(row, action, { now, newCommandId });

function row(overrides: Partial<InboxThreadRow> = {}): InboxThreadRow {
  return {
    key: "env:thread",
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    title: "Fix the build",
    nodeLabel: "Studio",
    projectLabel: "ryco",
    project: null,
    isChat: false,
    isWorktree: true,
    worktreeLabel: "fix/build",
    contextLabel: "Studio · ryco · fix/build",
    state: "idle",
    statusLabel: "Idle",
    updatedAt: "2026-10-28T08:00:00.000Z",
    changeRequest: null,
    roleLabel: null,
    followUpQueue: null,
    providerDriver: "codex",
    providerLabel: "Codex",
    attentionState: "active",
    hideActionEnabled: true,
    canSnooze: true,
    canUnsnooze: true,
    canSettle: true,
    canArchive: true,
    pinned: false,
    settlementBlocker: null,
    mutationEnabled: true,
    mutationBlocker: null,
    ...overrides,
  };
}

describe("inbox row actions", () => {
  it("sends the command each action stands for, and says which leave the list", () => {
    const summary = (action: string) => {
      const request = run(row(), action);
      return request?.kind === "send" ? [request.command.type, request.dismiss] : request;
    };
    expect(summary("archive")).toEqual(["thread.archive", true]);
    expect(summary("settle")).toEqual(["thread.settle", true]);
    expect(summary("unsettle")).toEqual(["thread.unsettle", false]);
    expect(summary("hide")).toEqual(["thread.hide", true]);
    expect(summary("unhide")).toEqual(["thread.unhide", false]);
    expect(summary("unsnooze")).toEqual(["thread.unsnooze", false]);
    expect(summary("pin")).toEqual({ kind: "pin", pinned: true });
    expect(summary("unpin")).toEqual({ kind: "pin", pinned: false });
    expect(summary("copy-id")).toEqual({ kind: "copy-id" });
    expect(summary("snooze-custom")).toEqual({ kind: "custom-snooze" });
  });

  it("resolves a snooze preset when it is pressed", () => {
    const request = run(row(), "tomorrow");
    expect(request).toMatchObject({
      kind: "send",
      dismiss: true,
      command: { type: "thread.snooze", snoozedUntil: expect.any(String) },
    });
    expect(run(row(), "no-such-preset")).toBeNull();
  });

  it("refuses what the row no longer allows, and keeps the device-only actions", () => {
    const readOnly = row({
      canArchive: false,
      canSettle: false,
      canSnooze: false,
      canUnsnooze: false,
      hideActionEnabled: false,
      mutationEnabled: false,
    });
    for (const action of ["archive", "settle", "unsettle", "hide", "unhide", "tomorrow"]) {
      expect(run(readOnly, action)).toBeNull();
    }
    expect(run(readOnly, "snooze-custom")).toBeNull();
    expect(snoozeRowCommand(readOnly, null, newCommandId)).toBeNull();
    expect(run(readOnly, "pin")).toEqual({ kind: "pin", pinned: true });
    expect(run(readOnly, "copy-id")).toEqual({ kind: "copy-id" });
  });

  it("offers no snooze swipe on a snoozed row", () => {
    expect(inboxRowSwipes(row())).toEqual({ archive: true, snooze: true });
    expect(inboxRowSwipes(row({ snoozedUntil: "2026-10-29T07:00:00.000Z" }))).toEqual({
      archive: true,
      snooze: false,
    });
    expect(inboxRowSwipes(row({ canArchive: false, canSnooze: false }))).toEqual({
      archive: false,
      snooze: false,
    });
  });
});

describe("inbox row text", () => {
  it("names the parent only where the child is listed on its own", () => {
    const child = row({ parentTitle: "Release" });
    expect(inboxRowText(child, { showParent: true }).parentTitle).toBe("Release");
    const nested = inboxRowText(child, { showParent: false });
    expect(nested.parentTitle).toBeNull();
    expect(nested.accessibilityLabel).not.toContain("Release");
  });

  it("speaks the row's context, state and provider", () => {
    expect(inboxRowText(row(), { showParent: true })).toEqual({
      parentTitle: null,
      status: null,
      snoozed: null,
      accessibilityLabel:
        "Fix the build, Studio · ryco · fix/build, Worktree, Idle, Provider: Codex",
    });
    const woken = inboxRowText(row({ woke: true, isChat: true }), { showParent: true });
    expect(woken.accessibilityLabel).toContain("Woke from snooze");
    expect(woken.accessibilityLabel).not.toContain("Worktree");
    expect(
      inboxRowText(row({ state: "working", statusLabel: "Working" }), { showParent: true }).status,
    ).toBe("Working");
  });

  it("says until when a row sleeps", () => {
    const until = new Date(2026, 9, 29, 9).toISOString();
    expect(inboxRowText(row({ snoozedUntil: until }), { showParent: true }).snoozed).toMatch(
      /^Until Thu/u,
    );
  });
});
