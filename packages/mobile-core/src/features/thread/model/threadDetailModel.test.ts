import { EnvironmentId, ProjectId, ThreadId, TurnId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import type { InboxEnvironment } from "../../chats/model/inboxModel.ts";
import {
  buildThreadSettlementModel,
  firstThreadSettlementEntry,
  floatingThreadAttention,
  threadErrorBannerMessage,
  threadHeaderSettlement,
  threadWorkspaceTools,
  visibleFailedTurnNotice,
} from "./threadDetailModel.ts";

const FAILED = { turnId: "turn-1", title: "The last turn failed", detail: "Rate limited" };

describe("thread header settlement", () => {
  function runningTask(overrides: Partial<InboxEnvironment> = {}) {
    const environmentId = EnvironmentId.make("remote");
    const at = "2026-11-14T10:00:00.000Z";
    const model = buildThreadSettlementModel(
      {
        projects: [],
        worktrees: [],
        environment: {
          environmentId,
          label: "Remote",
          connectionState: "connected",
          threadSettlementSupported: true,
          threadTriageSupported: true,
          mutationReady: true,
          shellCurrent: true,
          ...overrides,
        },
        threads: [
          {
            environmentId,
            id: ThreadId.make("task"),
            projectId: ProjectId.make("project"),
            title: "Working",
            interactionMode: "default",
            session: null,
            createdAt: at,
            archivedAt: null,
            latestTurn: {
              turnId: TurnId.make("turn"),
              state: "running",
              requestedAt: at,
              startedAt: at,
              completedAt: null,
              assistantMessageId: null,
            },
            branch: null,
            worktreePath: null,
            latestUserMessageAt: at,
            hasPendingApprovals: false,
            hasPendingUserInput: false,
            hasActionableProposedPlan: false,
          },
        ],
      },
      0,
    );
    const entry = firstThreadSettlementEntry(model);
    if (!entry) throw new Error("Missing running task");
    return threadHeaderSettlement(entry);
  }

  it("offers Settle while working only when this machine reports thread triage", () => {
    expect(runningTask()).toMatchObject({ canSettle: true, mutationEnabled: true });
    expect(runningTask({ threadTriageSupported: false }).canSettle).toBe(false);
    expect(runningTask({ threadTriageSupported: "unknown" }).canSettle).toBe(false);
  });

  it("keeps a live viewer and a cached shell blocked for their respective reasons", () => {
    expect(runningTask({ connectionState: "read-only", mutationReady: false })).toMatchObject({
      mutationEnabled: false,
      mutationBlocker: "read-only",
    });
    expect(runningTask({ stale: true })).toMatchObject({
      mutationEnabled: false,
      mutationBlocker: "shell-stale",
    });
  });
});

describe("failed turn notice and error banner", () => {
  it("hides a notice dismissed for its turn only", () => {
    expect(visibleFailedTurnNotice(FAILED, null)).toBe(FAILED);
    expect(visibleFailedTurnNotice(FAILED, "turn-0")).toBe(FAILED);
    expect(visibleFailedTurnNotice(FAILED, "turn-1")).toBeNull();
    expect(visibleFailedTurnNotice(null, null)).toBeNull();
  });

  it("leaves out of the error banner what the notice already says", () => {
    expect(threadErrorBannerMessage("Rate limited", FAILED)).toBeNull();
    expect(threadErrorBannerMessage("Other", FAILED)).toBe("Other");
    expect(threadErrorBannerMessage("Rate limited", null)).toBe("Rate limited");
    expect(threadErrorBannerMessage(null, null)).toBeNull();
  });
});

describe("floatingThreadAttention", () => {
  const none = {
    approvals: 0,
    agentControlProposals: 0,
    userInputs: 0,
    secretRequests: 0,
    userActionRequests: 0,
  };

  it("puts approvals and proposals before questions, secret and user action requests", () => {
    expect(floatingThreadAttention(none)).toBeNull();
    expect(floatingThreadAttention({ ...none, secretRequests: 1 })).toBe("question");
    expect(floatingThreadAttention({ ...none, userActionRequests: 1 })).toBe("question");
    expect(floatingThreadAttention({ ...none, userActionRequests: 1, approvals: 1 })).toBe(
      "approval",
    );
    expect(floatingThreadAttention({ ...none, userInputs: 1 })).toBe("question");
    expect(floatingThreadAttention({ ...none, userInputs: 1, agentControlProposals: 1 })).toBe(
      "approval",
    );
    expect(floatingThreadAttention({ ...none, approvals: 2 })).toBe("approval");
  });
});

describe("threadWorkspaceTools", () => {
  it("offers each tool only where the node and the thread have it", () => {
    expect(
      threadWorkspaceTools({
        headerModel: { filesVisible: true, terminalVisible: false },
        capabilities: { projectContentSearch: true, worktreeNotes: true },
        nodeBrowserAvailable: false,
        hasProject: true,
        hasCheckout: false,
        deviceAvailability: { kind: "unsupported-platform" },
      }),
    ).toEqual({
      findInFiles: true,
      scripts: false,
      servers: false,
      notes: false,
      devices: false,
    });
    expect(
      threadWorkspaceTools({
        headerModel: null,
        capabilities: undefined,
        nodeBrowserAvailable: true,
        hasProject: true,
        hasCheckout: true,
        deviceAvailability: { kind: "available" },
      }),
    ).toEqual({
      findInFiles: false,
      scripts: false,
      servers: true,
      notes: false,
      devices: true,
    });
  });
});
