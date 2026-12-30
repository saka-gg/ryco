import {
  FORK_ORIGIN_COPY,
  forkOriginAccessibleLabel,
  type ForkOriginTimelineEntry,
} from "@ryco/client-runtime/state/session";
import { EnvironmentId, MessageId, ThreadId, TurnId, WorktreeId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildForkOriginRowModel } from "./forkOriginRowModel.ts";

function marker(overrides: Partial<ForkOriginTimelineEntry> = {}): ForkOriginTimelineEntry {
  return {
    id: "fork-origin:fork-1:forked",
    activityId: "fork-1:forked",
    createdAt: "2026-10-11T10:00:00.000Z",
    sourceThreadId: ThreadId.make("source-thread"),
    sourceMessageId: MessageId.make("reply-1"),
    sourceTurnId: TurnId.make("turn-1"),
    sourceTitle: "Refactor the parser",
    inheritedMessageCount: 4,
    providerContext: "native",
    checkout: { kind: "current-checkout", worktreePath: null, branch: "main" },
    notices: [],
    ...overrides,
  };
}

describe("buildForkOriginRowModel", () => {
  it("links to the source's reply while the source is on the node, with the shared copy", () => {
    const model = buildForkOriginRowModel({ marker: marker(), source: "available" });
    expect(model).toEqual({
      headline: "Forked from “Refactor the parser”",
      sourceThreadId: "source-thread",
      sourceMessageId: "reply-1",
      sourceUnavailable: null,
      providerLine: FORK_ORIGIN_COPY.native,
      checkoutLine: `Shares the original's checkout on main. ${FORK_ORIGIN_COPY.unchangedFiles}`,
      notices: [],
      tasks: [],
      accessibilityLabel: forkOriginAccessibleLabel(marker()),
    });
  });

  it("keeps the recorded title but drops the link once the source is known to be gone", () => {
    const model = buildForkOriginRowModel({ marker: marker(), source: "missing" });
    expect(model.headline).toBe("Forked from “Refactor the parser”");
    expect(model.sourceThreadId).toBeNull();
    expect(model.sourceMessageId).toBeNull();
    expect(model.sourceUnavailable).toBe(FORK_ORIGIN_COPY.sourceUnavailable);
    expect(model.accessibilityLabel).toBe(
      `${forkOriginAccessibleLabel(marker())}. The original thread is no longer available`,
    );
  });

  it("names both machines for a moved thread, without linking or calling the original gone", () => {
    const moved = marker({
      origin: {
        kind: "other-machine",
        machineLabel: "Laptop",
        sourceEnvironmentId: EnvironmentId.make("env-laptop"),
        sourceThreadId: ThreadId.make("original-thread"),
        sourceThreadTitle: "Refactor the parser",
        targetMachineLabel: "Mac mini",
      },
    });
    const model = buildForkOriginRowModel({ marker: moved, source: "missing" });
    expect(model.headline).toBe("Moved from Laptop to Mac mini: “Refactor the parser”");
    expect(model.sourceThreadId).toBeNull();
    expect(model.sourceUnavailable).toBeNull();
  });

  it("names the source machine's Tasks of a moved thread, opening them only while connected", () => {
    const laptop = EnvironmentId.make("env-laptop");
    const moved = marker({
      origin: {
        kind: "other-machine",
        machineLabel: "Laptop",
        sourceEnvironmentId: laptop,
        sourceThreadId: ThreadId.make("original-thread"),
        sourceThreadTitle: "Refactor the parser",
        targetMachineLabel: "Mac mini",
        tasks: [
          { taskId: "task-1", title: "Ship the parser" },
          { taskId: "task-2", title: "Release notes" },
        ],
      },
    });
    const connected = buildForkOriginRowModel({
      marker: moved,
      source: "unknown",
      originConnected: true,
    });
    expect(connected.tasks).toEqual([
      {
        taskId: "task-1",
        text: FORK_ORIGIN_COPY.task("Ship the parser", "Laptop"),
        open: { environmentId: laptop, taskId: "task-1" },
        offline: null,
      },
      {
        taskId: "task-2",
        text: FORK_ORIGIN_COPY.task("Release notes", "Laptop"),
        open: { environmentId: laptop, taskId: "task-2" },
        offline: null,
      },
    ]);
    const offline = buildForkOriginRowModel({ marker: moved, source: "unknown" });
    expect(offline.tasks.map((task) => [task.open, task.offline])).toEqual([
      [null, FORK_ORIGIN_COPY.taskOffline("Laptop")],
      [null, FORK_ORIGIN_COPY.taskOffline("Laptop")],
    ]);
  });

  it("neither names nor links a source that sharing mode hides", () => {
    const model = buildForkOriginRowModel({
      marker: marker(),
      source: "available",
      privateSource: FORK_ORIGIN_COPY.privateSource,
    });
    expect(model.headline).toBe("Forked from a private chat");
    expect(model.accessibilityLabel).toContain("Forked from a private chat. ");
    expect(JSON.stringify(model)).not.toContain(marker().sourceTitle);
    expect(model).toMatchObject({ sourceThreadId: null, sourceMessageId: null });
  });

  it("claims nothing about the source before the shell snapshot arrived", () => {
    const model = buildForkOriginRowModel({ marker: marker(), source: "unknown" });
    expect(model.sourceThreadId).toBeNull();
    expect(model.sourceUnavailable).toBeNull();
    expect(model.accessibilityLabel).toBe(forkOriginAccessibleLabel(marker()));
  });

  it("explains a handoff fork's provider and a worktree's start", () => {
    const model = buildForkOriginRowModel({
      marker: marker({
        providerContext: "handoff",
        handoffReason: "provider-unsupported",
        checkout: {
          kind: "new-worktree",
          worktreeId: WorktreeId.make("worktree-fork-1"),
          worktreePath: "/repo/.worktrees/fork-1",
          branch: "ryco/fork-1a2b3c4d",
          start: "base-ref",
          baseRef: "main",
        },
        notices: ["Only the newest 2000 tool rows were copied."],
      }),
      source: "available",
    });
    expect(model.providerLine).toBe(
      `${FORK_ORIGIN_COPY.handoffReasons["provider-unsupported"]} ${FORK_ORIGIN_COPY.handoff}`,
    );
    expect(model.checkoutLine).toBe(
      "New worktree on ryco/fork-1a2b3c4d, from main. Files may differ from this point in the conversation.",
    );
    expect(model.notices).toEqual(["Only the newest 2000 tool rows were copied."]);
  });
});
