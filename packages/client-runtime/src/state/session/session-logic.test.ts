import {
  EventId,
  MessageId,
  ThreadId,
  TurnId,
  type OrchestrationThreadActivity,
} from "@ryco/contracts";
import { FAST_MODE_STATE_ACTIVITY_KIND } from "@ryco/shared/claudeFastMode";
import { describe, expect, it } from "vite-plus/test";

import {
  contextHandoffStatusSuffix,
  CWD_RELOCATION_HANDOFF_COPY,
  isCwdRelocationHandoff,
  isModelChangeHandoff,
  NATIVE_HISTORY_UNAVAILABLE_HANDOFF_COPY,
  resumeFallbackHandoffAccessibleLabel,
  resumeFallbackHandoffCopy,
  resumeFallbackHandoffHeadline,
  resumeFallbackHandoffRetryHint,
} from "./contextHandoff.ts";
import {
  deriveCompletionDividerBeforeEntryId,
  deriveActiveWorkStartedAt,
  deriveActivePlanState,
  deriveContextCompactionTimelineEntries,
  deriveContextHandoffTimelineEntries,
  derivePendingApprovals,
  derivePendingUserInputs,
  deriveThreadActivityViewModel,
  deriveTimelineEntries,
  deriveWorkLogEntries,
  findLatestProposedPlan,
  findSidebarProposedPlan,
  hasActionableProposedPlan,
  hasToolActivityForTurn,
  isLatestTurnSettled,
  deriveActivityPayloadOutput,
  type WorkLogEntry,
} from "./session-logic.ts";
import { isLiveContextCompaction, readContextCompactionDetails } from "./contextCompaction.ts";
import { resolveWorkEntryStatus } from "./liveWorkSteps.ts";

function makeActivity(overrides: {
  id?: string;
  createdAt?: string;
  kind?: string;
  summary?: string;
  tone?: OrchestrationThreadActivity["tone"];
  payload?: Record<string, unknown>;
  turnId?: string;
  sequence?: number;
}): OrchestrationThreadActivity {
  const payload = overrides.payload ?? {};
  return {
    id: EventId.make(overrides.id ?? crypto.randomUUID()),
    createdAt: overrides.createdAt ?? "2026-02-23T00:00:00.000Z",
    kind: overrides.kind ?? "tool.started",
    summary: overrides.summary ?? "Tool call",
    tone: overrides.tone ?? "tool",
    payload,
    turnId: overrides.turnId ? TurnId.make(overrides.turnId) : null,
    ...(overrides.sequence !== undefined ? { sequence: overrides.sequence } : {}),
  };
}

function contextHandoffPayload(
  status: "consumed" | "failed" | "delivery-uncertain",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    handoffId: "handoff-1",
    mode: "full-context-fresh-session",
    targetMessageId: "message-target",
    targetTurnId: "turn-target",
    sourceSelection: { instanceId: "codex_work", model: "gpt-5.6" },
    targetSelection: { instanceId: "claude_work", model: "claude-fable-5" },
    sources: [
      {
        providerInstanceId: "codex_work",
        driverKind: "codex",
        providerDisplayName: "Codex Work",
        modelSlug: "gpt-5.6",
        modelDisplayName: "GPT-5.6",
      },
      {
        providerInstanceId: "grok_work",
        driverKind: "grok",
        providerDisplayName: "Grok Work",
        modelSlug: "grok-4.5",
        modelDisplayName: "Grok 4.5",
      },
    ],
    target: {
      providerInstanceId: "claude_work",
      driverKind: "claudeAgent",
      providerDisplayName: "Claude Work",
      modelSlug: "claude-fable-5",
      modelDisplayName: "Claude Fable 5",
    },
    ...(status === "failed" ? {} : { contextVersion: 1, contextDigest: "a".repeat(64) }),
    status,
    ...(status === "failed" || status === "delivery-uncertain"
      ? { error: "Target delivery failed" }
      : {}),
    ...overrides,
  };
}

describe("derivePendingApprovals", () => {
  it("tracks open approvals and removes resolved ones", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-1",
          requestKind: "command",
          detail: "bun run lint",
        },
      }),
      makeActivity({
        id: "approval-close",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "approval.resolved",
        summary: "Approval resolved",
        tone: "info",
        payload: { requestId: "req-2" },
      }),
      makeActivity({
        id: "approval-closed-request",
        createdAt: "2026-02-23T00:00:01.500Z",
        kind: "approval.requested",
        summary: "File-change approval requested",
        tone: "approval",
        payload: { requestId: "req-2", requestKind: "file-change" },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-1",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "bun run lint",
      },
    ]);
  });

  it("carries the asking turn, the provider's reason, a refused session grant and the asking app", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-reason",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        turnId: "turn-asking",
        payload: {
          requestId: "req-reason",
          requestKind: "command",
          detail: "Bash: git push",
          reason: "Pushing needs your confirmation",
          acceptForSessionOffered: false,
        },
      }),
      makeActivity({
        id: "approval-open-app",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "approval.requested",
        summary: "MCP tool approval requested",
        tone: "approval",
        payload: {
          requestId: "req-app",
          requestKind: "command",
          detail: "refresh",
          acceptForSessionOffered: false,
          originAppServer: "weather",
          originAppTool: "show_weather",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-reason",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:01.000Z",
        turnId: "turn-asking",
        detail: "Bash: git push",
        reason: "Pushing needs your confirmation",
        acceptForSessionOffered: false,
      },
      {
        requestId: "req-app",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:02.000Z",
        detail: "refresh",
        acceptForSessionOffered: false,
        originApp: { server: "weather", tool: "show_weather" },
      },
    ]);
  });

  it("maps canonical requestType payloads into pending approvals", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-request-type",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-request-type",
          requestType: "command_execution_approval",
          detail: "pwd",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([
      {
        requestId: "req-request-type",
        requestKind: "command",
        createdAt: "2026-02-23T00:00:01.000Z",
        detail: "pwd",
      },
    ]);
  });

  it("clears stale pending approvals when provider reports unknown pending request", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-stale-1",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-failed-stale",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        tone: "error",
        payload: {
          requestId: "req-stale-1",
          detail: "Unknown pending permission request: req-stale-1",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([]);
  });

  it("clears stale pending approvals when the backend marks them stale after restart", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "approval-open-stale-restart",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        summary: "Command approval requested",
        tone: "approval",
        payload: {
          requestId: "req-stale-restart-1",
          requestKind: "command",
        },
      }),
      makeActivity({
        id: "approval-failed-stale-restart",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        tone: "error",
        payload: {
          requestId: "req-stale-restart-1",
          detail:
            "Stale pending approval request: req-stale-restart-1. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.",
        },
      }),
    ];

    expect(derivePendingApprovals(activities)).toEqual([]);
  });
});

describe("derivePendingUserInputs", () => {
  it("tracks open structured prompts and removes resolved ones", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-1",
          questions: [
            {
              id: "sandbox_mode",
              header: "Sandbox",
              question: "Which mode should be used?",
              options: [
                {
                  label: "workspace-write",
                  description: "Allow workspace writes only",
                },
              ],
              multiSelect: true,
            },
          ],
        },
      }),
      makeActivity({
        id: "user-input-resolved",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "user-input.resolved",
        summary: "User input submitted",
        tone: "info",
        payload: {
          requestId: "req-user-input-2",
          answers: {
            sandbox_mode: "workspace-write",
          },
        },
      }),
      makeActivity({
        id: "user-input-open-2",
        createdAt: "2026-02-23T00:00:01.500Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-2",
          questions: [
            {
              id: "approval",
              header: "Approval",
              question: "Continue?",
              options: [
                {
                  label: "yes",
                  description: "Continue execution",
                },
              ],
              multiSelect: false,
            },
          ],
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)).toEqual([
      {
        requestId: "req-user-input-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        questions: [
          {
            id: "sandbox_mode",
            header: "Sandbox",
            question: "Which mode should be used?",
            options: [
              {
                label: "workspace-write",
                description: "Allow workspace writes only",
              },
            ],
            multiSelect: true,
          },
        ],
      },
    ]);
  });

  it("clears stale pending user-input prompts when the provider reports an orphaned request", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "user-input-open-stale",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "user-input.requested",
        summary: "User input requested",
        tone: "info",
        payload: {
          requestId: "req-user-input-stale-1",
          questions: [
            {
              id: "sandbox_mode",
              header: "Sandbox",
              question: "Which mode should be used?",
              options: [
                {
                  label: "workspace-write",
                  description: "Allow workspace writes only",
                },
              ],
              multiSelect: false,
            },
          ],
        },
      }),
      makeActivity({
        id: "user-input-failed-stale",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "provider.user-input.respond.failed",
        summary: "Provider user input response failed",
        tone: "error",
        payload: {
          requestId: "req-user-input-stale-1",
          detail:
            "Stale pending user-input request: req-user-input-stale-1. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.",
        },
      }),
    ];

    expect(derivePendingUserInputs(activities)).toEqual([]);
  });
});

describe("deriveActivePlanState", () => {
  it("returns the latest plan update for the active turn", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "plan-old",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.plan.updated",
        summary: "Plan updated",
        tone: "info",
        turnId: "turn-1",
        payload: {
          explanation: "Initial plan",
          plan: [{ step: "Inspect code", status: "pending" }],
        },
      }),
      makeActivity({
        id: "plan-latest",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "turn.plan.updated",
        summary: "Plan updated",
        tone: "info",
        turnId: "turn-1",
        payload: {
          explanation: "Refined plan",
          plan: [{ step: "Implement Codex user input", status: "inProgress" }],
        },
      }),
    ];

    expect(deriveActivePlanState(activities, TurnId.make("turn-1"))).toEqual({
      createdAt: "2026-02-23T00:00:02.000Z",
      turnId: "turn-1",
      explanation: "Refined plan",
      steps: [{ step: "Implement Codex user input", status: "inProgress" }],
    });
  });

  it("falls back to the most recent plan from a previous turn", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "plan-from-turn-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "turn.plan.updated",
        summary: "Plan updated",
        tone: "info",
        turnId: "turn-1",
        payload: {
          plan: [{ step: "Write tests", status: "completed" }],
        },
      }),
    ];

    // Current turn is turn-2, which has no plan activity — should fall back to turn-1's plan
    const result = deriveActivePlanState(activities, TurnId.make("turn-2"));
    expect(result).toEqual({
      createdAt: "2026-02-23T00:00:01.000Z",
      turnId: "turn-1",
      steps: [{ step: "Write tests", status: "completed" }],
    });
  });
});

describe("findLatestProposedPlan", () => {
  it("prefers the latest proposed plan for the active turn", () => {
    expect(
      findLatestProposedPlan(
        [
          {
            id: "plan:thread-1:turn:turn-1",
            turnId: TurnId.make("turn-1"),
            planMarkdown: "# Older",
            implementedAt: null,
            implementationThreadId: null,
            createdAt: "2026-02-23T00:00:01.000Z",
            updatedAt: "2026-02-23T00:00:01.000Z",
          },
          {
            id: "plan:thread-1:turn:turn-1",
            turnId: TurnId.make("turn-1"),
            planMarkdown: "# Latest",
            implementedAt: null,
            implementationThreadId: null,
            createdAt: "2026-02-23T00:00:01.000Z",
            updatedAt: "2026-02-23T00:00:02.000Z",
          },
          {
            id: "plan:thread-1:turn:turn-2",
            turnId: TurnId.make("turn-2"),
            planMarkdown: "# Different turn",
            implementedAt: null,
            implementationThreadId: null,
            createdAt: "2026-02-23T00:00:03.000Z",
            updatedAt: "2026-02-23T00:00:03.000Z",
          },
        ],
        TurnId.make("turn-1"),
      ),
    ).toEqual({
      id: "plan:thread-1:turn:turn-1",
      turnId: "turn-1",
      planMarkdown: "# Latest",
      implementedAt: null,
      implementationThreadId: null,
      createdAt: "2026-02-23T00:00:01.000Z",
      updatedAt: "2026-02-23T00:00:02.000Z",
    });
  });

  it("falls back to the most recently updated proposed plan", () => {
    const latestPlan = findLatestProposedPlan(
      [
        {
          id: "plan:thread-1:turn:turn-1",
          turnId: TurnId.make("turn-1"),
          planMarkdown: "# First",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:01.000Z",
          updatedAt: "2026-02-23T00:00:01.000Z",
        },
        {
          id: "plan:thread-1:turn:turn-2",
          turnId: TurnId.make("turn-2"),
          planMarkdown: "# Latest",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:02.000Z",
          updatedAt: "2026-02-23T00:00:03.000Z",
        },
      ],
      null,
    );

    expect(latestPlan?.planMarkdown).toBe("# Latest");
  });
});

describe("hasActionableProposedPlan", () => {
  it("returns true for an unimplemented proposed plan", () => {
    expect(
      hasActionableProposedPlan({
        id: "plan-1",
        turnId: TurnId.make("turn-1"),
        planMarkdown: "# Plan",
        implementedAt: null,
        implementationThreadId: null,
        createdAt: "2026-02-23T00:00:00.000Z",
        updatedAt: "2026-02-23T00:00:01.000Z",
      }),
    ).toBe(true);
  });

  it("returns false for a proposed plan already implemented elsewhere", () => {
    expect(
      hasActionableProposedPlan({
        id: "plan-1",
        turnId: TurnId.make("turn-1"),
        planMarkdown: "# Plan",
        implementedAt: "2026-02-23T00:00:02.000Z",
        implementationThreadId: ThreadId.make("thread-implement"),
        createdAt: "2026-02-23T00:00:00.000Z",
        updatedAt: "2026-02-23T00:00:02.000Z",
      }),
    ).toBe(false);
  });
});

describe("findSidebarProposedPlan", () => {
  it("prefers the running turn source proposed plan when available on the same thread", () => {
    expect(
      findSidebarProposedPlan({
        threads: [
          {
            id: ThreadId.make("thread-1"),
            proposedPlans: [
              {
                id: "plan-1",
                turnId: TurnId.make("turn-plan"),
                planMarkdown: "# Source plan",
                implementedAt: "2026-02-23T00:00:03.000Z",
                implementationThreadId: ThreadId.make("thread-2"),
                createdAt: "2026-02-23T00:00:01.000Z",
                updatedAt: "2026-02-23T00:00:02.000Z",
              },
            ],
          },
          {
            id: ThreadId.make("thread-2"),
            proposedPlans: [
              {
                id: "plan-2",
                turnId: TurnId.make("turn-other"),
                planMarkdown: "# Latest elsewhere",
                implementedAt: null,
                implementationThreadId: null,
                createdAt: "2026-02-23T00:00:04.000Z",
                updatedAt: "2026-02-23T00:00:05.000Z",
              },
            ],
          },
        ],
        latestTurn: {
          turnId: TurnId.make("turn-implementation"),
          sourceProposedPlan: {
            threadId: ThreadId.make("thread-1"),
            planId: "plan-1",
          },
        },
        latestTurnSettled: false,
        threadId: ThreadId.make("thread-1"),
      }),
    ).toEqual({
      id: "plan-1",
      turnId: "turn-plan",
      planMarkdown: "# Source plan",
      implementedAt: "2026-02-23T00:00:03.000Z",
      implementationThreadId: "thread-2",
      createdAt: "2026-02-23T00:00:01.000Z",
      updatedAt: "2026-02-23T00:00:02.000Z",
    });
  });

  it("falls back to the latest proposed plan once the turn is settled", () => {
    expect(
      findSidebarProposedPlan({
        threads: [
          {
            id: ThreadId.make("thread-1"),
            proposedPlans: [
              {
                id: "plan-1",
                turnId: TurnId.make("turn-plan"),
                planMarkdown: "# Older",
                implementedAt: null,
                implementationThreadId: null,
                createdAt: "2026-02-23T00:00:01.000Z",
                updatedAt: "2026-02-23T00:00:02.000Z",
              },
              {
                id: "plan-2",
                turnId: TurnId.make("turn-latest"),
                planMarkdown: "# Latest",
                implementedAt: null,
                implementationThreadId: null,
                createdAt: "2026-02-23T00:00:03.000Z",
                updatedAt: "2026-02-23T00:00:04.000Z",
              },
            ],
          },
        ],
        latestTurn: {
          turnId: TurnId.make("turn-implementation"),
          sourceProposedPlan: {
            threadId: ThreadId.make("thread-1"),
            planId: "plan-1",
          },
        },
        latestTurnSettled: true,
        threadId: ThreadId.make("thread-1"),
      })?.planMarkdown,
    ).toBe("# Latest");
  });
});

describe("deriveWorkLogEntries", () => {
  it("shows an MCP app's own call as one row", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "mcp-app-call:thread-1:call-1",
          createdAt: "2026-02-23T00:00:02.000Z",
          summary: "App show_weather (weather) called refresh",
          tone: "tool",
          kind: "mcp-app.call",
          payload: {
            callId: "call-1",
            kind: "tool",
            target: "refresh",
            status: "completed",
          },
        }),
      ],
      undefined,
    );
    expect(entries.map((entry) => [entry.id, entry.label])).toEqual([
      ["mcp-app-call:thread-1:call-1", "App show_weather (weather) called refresh"],
    ]);
  });

  it("hides deferred steer rows and keeps failed ones", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "turn-steer-rejected:cmd-deferred",
        createdAt: "2026-02-23T00:00:02.000Z",
        summary: "Steer deferred",
        tone: "info",
        kind: "provider.turn.steer.failed",
        payload: { messageId: "message-1", error: "The turn finished.", reason: "deferred" },
      }),
      makeActivity({
        id: "turn-steer-rejected:cmd-failed",
        createdAt: "2026-02-23T00:00:03.000Z",
        summary: "Steer failed",
        tone: "error",
        kind: "provider.turn.steer.failed",
        payload: { messageId: "message-2", error: "Provider exploded.", reason: "failed" },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["turn-steer-rejected:cmd-failed"]);
  });

  it("omits tool started entries and keeps completed entries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
      makeActivity({
        id: "tool-start",
        createdAt: "2026-02-23T00:00:02.000Z",
        summary: "Tool call",
        kind: "tool.started",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["tool-complete"]);
  });

  it("carries the tool.started timestamp onto the surviving lifecycle entry", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-start",
        createdAt: "2026-02-23T00:00:02.000Z",
        summary: "Tool call",
        kind: "tool.started",
        payload: { data: { toolCallId: "call-1" } },
      }),
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:05.000Z",
        summary: "Tool call complete",
        kind: "tool.completed",
        payload: { data: { toolCallId: "call-1" } },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.startedAt).toBe("2026-02-23T00:00:02.000Z");
    expect(entries[0]?.lastActivityAt).toBe("2026-02-23T00:00:05.000Z");
  });

  it("spans the folded lifecycle when no tool.started activity exists", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-updated",
        createdAt: "2026-02-23T00:00:02.000Z",
        summary: "Tool call",
        kind: "tool.updated",
        payload: { data: { toolCallId: "call-2" } },
      }),
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:06.000Z",
        summary: "Tool call complete",
        kind: "tool.completed",
        payload: { data: { toolCallId: "call-2" } },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.startedAt).toBe("2026-02-23T00:00:02.000Z");
    expect(entries[0]?.lastActivityAt).toBe("2026-02-23T00:00:06.000Z");
  });

  it("leaves startedAt unset for a lone completion with no correlatable start", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-complete-orphan",
        createdAt: "2026-02-23T00:00:03.000Z",
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries[0]?.startedAt).toBeUndefined();
    expect(entries[0]?.lastActivityAt).toBe("2026-02-23T00:00:03.000Z");
  });

  it("marks approval lifecycle rows so narrative views can leave them out", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "approval-1",
          kind: "approval.requested",
          summary: "Command approval requested",
          tone: "approval",
          payload: { requestId: "req-1", requestKind: "command", detail: "bun lint" },
        }),
        makeActivity({
          id: "tool-1",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.completed",
          summary: "Ran command",
          payload: { itemType: "command_execution", command: "bun lint" },
        }),
      ],
      undefined,
    );
    expect(entries.find((entry) => entry.id === "approval-1")?.approvalLifecycle).toBe(true);
    expect(entries.find((entry) => entry.id === "tool-1")?.approvalLifecycle).toBeUndefined();
  });

  it("projects a reasoning block as a thinking entry with its text and timing", () => {
    const live = deriveWorkLogEntries(
      [
        makeActivity({
          id: "reasoning:thread-1:turn-1:item:rs-1",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "reasoning",
          summary: "Tracing reconnects",
          tone: "info",
          turnId: "turn-1",
          payload: {
            itemType: "reasoning",
            providerItemId: "rs-1",
            text: "…the timer never resets",
            headline: "Tracing reconnects",
            streaming: true,
            startedAt: "2026-02-23T00:00:01.000Z",
            updatedAt: "2026-02-23T00:00:04.000Z",
          },
        }),
      ],
      undefined,
    );
    expect(live).toEqual([
      expect.objectContaining({
        id: "reasoning:thread-1:turn-1:item:rs-1",
        tone: "thinking",
        itemType: "reasoning",
        label: "Tracing reconnects",
        detail: "Tracing reconnects",
        output: "…the timer never resets",
        startedAt: "2026-02-23T00:00:01.000Z",
        lastActivityAt: "2026-02-23T00:00:04.000Z",
      }),
    ]);
    expect(live[0]?.completed).toBeUndefined();

    const settled = deriveWorkLogEntries(
      [
        makeActivity({
          id: "reasoning:thread-1:turn-1:block:1",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "reasoning",
          summary: "Reasoning",
          tone: "info",
          payload: {
            itemType: "reasoning",
            text: "Full thought.",
            streaming: false,
            startedAt: "2026-02-23T00:00:01.000Z",
            updatedAt: "2026-02-23T00:00:06.000Z",
            completedAt: "2026-02-23T00:00:06.000Z",
          },
        }),
      ],
      undefined,
    );
    expect(settled[0]).toMatchObject({
      label: "Reasoning",
      output: "Full thought.",
      completed: true,
      lastActivityAt: "2026-02-23T00:00:06.000Z",
    });
    expect(settled[0]?.detail).toBeUndefined();
  });

  it("omits task.started but shows task.progress and task.completed", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "task-start",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "task.started",
        summary: "default task started",
        tone: "info",
      }),
      makeActivity({
        id: "task-progress",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "task.progress",
        summary: "Updating files",
        tone: "info",
      }),
      makeActivity({
        id: "task-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "task.completed",
        summary: "Task completed",
        tone: "info",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["task-progress", "task-complete"]);
  });

  it("uses payload summary as label for task entries when available", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "task-progress-with-summary",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "task.progress",
        summary: "Reasoning update",
        tone: "info",
        payload: { summary: "Searching for API endpoints" },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries[0]?.label).toBe("Searching for API endpoints");
  });

  it("uses payload detail as label for task.completed and preserves error tone", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "task-completed-failed",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "task.completed",
        summary: "Task failed",
        tone: "error",
        payload: { detail: "Failed to deploy changes" },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries[0]?.label).toBe("Failed to deploy changes");
    expect(entries[0]?.tone).toBe("error");
  });

  it("filters by turn id when provided", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({ id: "turn-1", turnId: "turn-1", summary: "Tool call", kind: "tool.started" }),
      makeActivity({
        id: "turn-2",
        turnId: "turn-2",
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
      makeActivity({ id: "no-turn", summary: "Checkpoint captured", tone: "info" }),
    ];

    const entries = deriveWorkLogEntries(activities, TurnId.make("turn-2"));
    expect(entries.map((entry) => entry.id)).toEqual(["turn-2"]);
  });

  it("omits checkpoint captured info entries", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "checkpoint",
        createdAt: "2026-02-23T00:00:01.000Z",
        summary: "Checkpoint captured",
        tone: "info",
      }),
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        summary: "Ran command",
        tone: "tool",
        kind: "tool.completed",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["tool-complete"]);
  });

  it("omits ExitPlanMode lifecycle entries once the plan card is shown", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "exit-plan-updated",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          detail: 'ExitPlanMode: {"allowedPrompts":[{"tool":"Bash","prompt":"run tests"}]}',
        },
      }),
      makeActivity({
        id: "exit-plan-completed",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          detail: "ExitPlanMode: {}",
        },
      }),
      makeActivity({
        id: "real-work-log",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          detail: "Bash: bun test",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["real-work-log"]);
  });

  it("orders work log by activity sequence when present", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "second",
        createdAt: "2026-02-23T00:00:03.000Z",
        sequence: 2,
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
      makeActivity({
        id: "first",
        createdAt: "2026-02-23T00:00:04.000Z",
        sequence: 1,
        summary: "Tool call complete",
        kind: "tool.completed",
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => entry.id)).toEqual(["first", "second"]);
  });

  it("extracts command text for command tool activities", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              command: ["bun", "run", "lint"],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe("bun run lint");
  });

  it("unwraps PowerShell command wrappers for displayed command text", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-windows-wrapper",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              command: "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -Command 'bun run lint'",
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe("bun run lint");
    expect(entry?.rawCommand).toBe(
      "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -Command 'bun run lint'",
    );
  });

  it("unwraps PowerShell command wrappers from argv-style command payloads", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-windows-wrapper-argv",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              command: ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-Command", "rg -n foo ."],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe("rg -n foo .");
    expect(entry?.rawCommand).toBe(
      '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "rg -n foo ."',
    );
  });

  it("extracts command text from command detail when structured command metadata is missing", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-windows-detail-fallback",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          detail:
            '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -NoProfile -Command \'rg -n -F "new Date()" .\' <exited with exit code 0>',
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe('rg -n -F "new Date()" .');
    expect(entry?.rawCommand).toBe(
      `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -NoProfile -Command 'rg -n -F "new Date()" .'`,
    );
  });

  it("does not unwrap shell commands when no wrapper flag is present", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-tool-shell-script",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              command: "bash script.sh",
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.command).toBe("bash script.sh");
    expect(entry?.rawCommand).toBeUndefined();
  });

  it("keeps compact Codex tool metadata used for icons and labels", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-with-metadata",
        kind: "tool.completed",
        summary: "bash",
        payload: {
          itemType: "command_execution",
          title: "bash",
          status: "completed",
          detail: '{ "dev": "vite dev --port 3000" } <exited with exit code 0>',
          data: {
            item: {
              command: ["bun", "run", "dev"],
              result: {
                content: '{ "dev": "vite dev --port 3000" } <exited with exit code 0>',
                exitCode: 0,
              },
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry).toMatchObject({
      command: "bun run dev",
      detail: '{ "dev": "vite dev --port 3000" }',
      itemType: "command_execution",
      toolTitle: "bash",
    });
  });

  it("extracts changed file paths for file-change tool activities", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "file-tool",
        kind: "tool.completed",
        summary: "File change",
        payload: {
          itemType: "file_change",
          data: {
            item: {
              changes: [
                { path: "apps/web/src/components/ChatView.tsx" },
                { filename: "apps/web/src/session-logic.ts" },
              ],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.changedFiles).toEqual([
      "apps/web/src/components/ChatView.tsx",
      "apps/web/src/session-logic.ts",
    ]);
  });

  it("extracts changed file stats for file-change tool activities", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "file-tool",
        kind: "tool.completed",
        summary: "File change",
        turnId: "turn-1",
        payload: {
          itemType: "file_change",
          data: {
            item: {
              changes: [
                { path: "apps/web/src/components/ChatView.tsx", additions: 255, deletions: 12 },
                { filename: "apps/web/src/session-logic.ts", insertions: 7, deletions: 0 },
              ],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, TurnId.make("turn-1"));
    expect(entry?.turnId).toBe(TurnId.make("turn-1"));
    expect(entry?.completed).toBe(true);
    expect(entry?.changedFileStats).toEqual([
      { path: "apps/web/src/components/ChatView.tsx", additions: 255, deletions: 12 },
      { path: "apps/web/src/session-logic.ts", additions: 7, deletions: 0 },
    ]);
  });

  it("drops duplicated tool detail when it only repeats the title", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "read-file-generic",
        kind: "tool.completed",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          detail: "Read File",
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.toolTitle).toBe("Read File");
    expect(entry?.detail).toBeUndefined();
  });

  it("uses grep raw output summaries instead of repeating the generic tool label", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "grep-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "grep",
        payload: {
          itemType: "web_search",
          title: "grep",
          detail: "grep",
          data: {
            toolCallId: "tool-grep-1",
            kind: "search",
            rawInput: {},
          },
        },
      }),
      makeActivity({
        id: "grep-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "grep",
        payload: {
          itemType: "web_search",
          title: "grep",
          detail: "grep",
          data: {
            toolCallId: "tool-grep-1",
            kind: "search",
            rawOutput: {
              totalFiles: 19,
              truncated: false,
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "grep-update",
      toolTitle: "grep",
      detail: "19 files",
      itemType: "web_search",
    });
  });

  it("settles tool calls a provider ran in parallel into one row each", () => {
    const call = (id: string, kind: string, toolCallId: string, title: string) =>
      makeActivity({
        id,
        createdAt: `2026-02-23T00:00:0${id.slice(-1)}.000Z`,
        kind,
        summary: title,
        payload: {
          itemType: "mcp_tool_call",
          title,
          ...(kind === "tool.completed" ? { status: "completed" } : {}),
          data: { toolCallId },
        },
      });
    const activities: OrchestrationThreadActivity[] = [
      call("e1", "tool.updated", "call-render", "Rendered HTML"),
      call("e2", "tool.updated", "call-preview", "Previewed HTML"),
      call("e3", "tool.updated", "call-render", "Rendered HTML"),
      call("e4", "tool.completed", "call-preview", "Previewed HTML"),
      call("e5", "tool.completed", "call-render", "Rendered HTML"),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries.map((entry) => [entry.id, entry.toolTitle])).toEqual([
      ["e1", "Rendered HTML"],
      ["e2", "Previewed HTML"],
    ]);
    // Once settled, a later event with the same call id starts no new row.
    expect(
      deriveWorkLogEntries(
        [...activities, call("e6", "tool.updated", "call-render", "x")],
        undefined,
      ),
    ).toHaveLength(3);
  });

  it("uses completed read-file output previews and still collapses the same tool call", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "read-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          detail: "Read File",
          data: {
            toolCallId: "tool-read-1",
            kind: "read",
            rawInput: {},
          },
        },
      }),
      makeActivity({
        id: "read-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          detail: "Read File",
          data: {
            toolCallId: "tool-read-1",
            kind: "read",
            rawOutput: {
              content:
                'import * as Effect from "effect/Effect"\nimport * as Layer from "effect/Layer"\n',
            },
          },
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "read-update",
      toolTitle: "Read File",
      detail: 'import * as Effect from "effect/Effect"',
      itemType: "dynamic_tool_call",
    });
  });

  it("does not use command stdout as the detail when Cursor omits the command input", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "cursor-command-complete",
        createdAt: "2026-04-16T22:40:42.221Z",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          title: "Ran command",
          data: {
            toolCallId: "toolu_vrtx_01WypXgRM8PPygBtrVAZwzy5",
            kind: "execute",
            rawInput: {},
            rawOutput: {
              exitCode: 0,
              stdout: "total 960\napps\npackages\n",
              stderr: "",
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry).toMatchObject({
      id: "cursor-command-complete",
      label: "Ran command",
      itemType: "command_execution",
      toolTitle: "Ran command",
    });
    expect(entry?.detail).toBeUndefined();
    expect(entry?.command).toBeUndefined();
  });

  it("collapses legacy completed tool rows that are missing tool metadata", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "legacy-read-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          detail: "Read File",
          data: {
            toolCallId: "tool-read-legacy",
            kind: "read",
            rawInput: {},
          },
        },
      }),
      makeActivity({
        id: "legacy-read-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Read File",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read File",
          detail: "Read File",
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "legacy-read-update",
      toolTitle: "Read File",
      itemType: "dynamic_tool_call",
    });
    expect(entries[0]?.detail).toBeUndefined();
  });

  it("collapses repeated lifecycle updates for the same tool call into one entry", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-update-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-update-2",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
          data: {
            item: {
              command: ["sed", "-n", "1,40p", "/tmp/app.ts"],
            },
          },
        },
      }),
      makeActivity({
        id: "tool-complete",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    // The row keeps its first event's identity and position; the completion
    // supplies the settled label and state.
    expect(entries[0]).toMatchObject({
      id: "tool-update-1",
      createdAt: "2026-02-23T00:00:01.000Z",
      completed: true,
      label: "Tool call completed",
      detail: 'Read: {"file_path":"/tmp/app.ts"}',
      command: "sed -n 1,40p /tmp/app.ts",
      itemType: "dynamic_tool_call",
      toolTitle: "Tool call",
    });
  });

  it("keeps separate tool entries when an identical call starts after the prior one completed", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-1-update",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-1-complete",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-2-update",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "tool-2-complete",
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "tool.completed",
        summary: "Tool call completed",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries.map((entry) => entry.id)).toEqual(["tool-1-update", "tool-2-update"]);
  });

  it("collapses same-timestamp lifecycle rows even when completed sorts before updated by id", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "z-update-earlier",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "a-complete-same-timestamp",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
      makeActivity({
        id: "z-update-same-timestamp",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "tool.updated",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Tool call",
          detail: 'Read: {"file_path":"/tmp/app.ts"}',
        },
      }),
    ];

    const entries = deriveWorkLogEntries(activities, undefined);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: "z-update-earlier", completed: true });
  });

  it("marks output that came from a payload preview, and clears it for a full later output", () => {
    const commandPayload = (aggregatedOutput: string) => ({
      itemType: "command_execution",
      data: { item: { type: "commandExecution", command: "cat log", aggregatedOutput } },
    });
    const updated = {
      ...makeActivity({
        id: "preview-updated",
        kind: "tool.updated",
        payload: commandPayload("head of the log…"),
        sequence: 1,
      }),
      payloadPreview: { fullBytes: 900_000 },
    };
    const [previewed] = deriveWorkLogEntries([updated], undefined);
    expect(previewed?.output).toBe("head of the log…");
    expect(previewed?.outputPreviewActivityId).toBe("preview-updated");

    // The completion arrives live with its whole payload: its output is complete.
    const completed = makeActivity({
      id: "full-completed",
      kind: "tool.completed",
      payload: commandPayload("the whole log"),
      sequence: 2,
    });
    const [merged] = deriveWorkLogEntries([updated, completed], undefined);
    expect(merged?.id).toBe("preview-updated");
    expect(merged?.output).toBe("the whole log");
    expect(merged?.outputPreviewActivityId).toBeUndefined();

    // A completion without output keeps the previewed output and its marker.
    const bare = makeActivity({
      id: "bare-completed",
      kind: "tool.completed",
      payload: { itemType: "command_execution", data: { item: { type: "commandExecution" } } },
      sequence: 2,
    });
    const [kept] = deriveWorkLogEntries([updated, bare], undefined);
    expect(kept?.output).toBe("head of the log…");
    expect(kept?.outputPreviewActivityId).toBe("preview-updated");

    expect(deriveActivityPayloadOutput(commandPayload("full text\n"))).toEqual({
      output: "full text",
      exitCode: null,
      changedFiles: [],
    });
  });

  it("populates output from Codex aggregatedOutput for commandExecution items", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-command",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            item: {
              type: "commandExecution",
              command: "ls",
              aggregatedOutput: "file1.txt\nfile2.txt\n",
              exitCode: 0,
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("file1.txt\nfile2.txt");
    expect(entry?.exitCode).toBe(0);
  });

  it.each([
    ["ACP string", { rawOutput: "Review complete" }, "Review complete"],
    [
      "Claude",
      { result: { type: "tool_result", content: [{ type: "text", text: "Full report" }] } },
      "Full report",
    ],
    ["Copilot", { result: { detailedContent: "Full report", content: "Summary" } }, "Full report"],
    ["OpenCode", { state: { status: "completed", output: "Full report" } }, "Full report"],
    ["OpenCode failure", { state: { status: "error", error: "Command failed" } }, "Command failed"],
    ["ACP structured", { rawOutput: { structuredContent: { ok: true } } }, '{\n  "ok": true\n}'],
  ])("retains %s output after persisted activities are reconstructed", (_name, data, output) => {
    const [entry] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "provider-result",
          kind: "tool.completed",
          summary: "Tool",
          payload: { itemType: "dynamic_tool_call", data },
        }),
      ],
      undefined,
    );
    expect(entry?.output).toBe(output);
  });

  it("populates output from ACP rawOutput.stdout when no Codex item is present", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "acp-command",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: {
            command: "ls",
            rawOutput: {
              stdout: "file1.txt\nfile2.txt\n",
              exitCode: 0,
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("file1.txt\nfile2.txt");
    expect(entry?.exitCode).toBe(0);
  });

  it("falls back to rawOutput.content when stdout is missing", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "acp-tool-content",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          title: "Read",
          data: {
            rawOutput: {
              content: "the full file body\nwith multiple lines",
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("the full file body\nwith multiple lines");
  });

  it("extracts ACP typed text content when rawOutput is unavailable", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "acp-content-text",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          data: {
            content: [
              { type: "content", content: { type: "text", text: "first chunk" } },
              { type: "content", content: { type: "text", text: "second chunk" } },
              { type: "content", content: { type: "image", url: "x" } },
            ],
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("first chunk\nsecond chunk");
  });

  it("populates output and changed files from normalized change payloads", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "acp-file-change",
        kind: "tool.completed",
        summary: "Edited file",
        payload: {
          itemType: "file_change",
          data: {
            path: "src/app.ts",
            changes: [
              {
                path: "src/app.ts",
                additions: 1,
                deletions: 1,
                diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new",
              },
            ],
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new");
    expect(entry?.changedFiles).toEqual(["src/app.ts"]);
    expect(entry?.changedFileStats).toEqual([{ path: "src/app.ts", additions: 1, deletions: 1 }]);
  });

  it("extracts Codex dynamicToolCall contentItems text", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-dynamic-tool",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          data: {
            item: {
              type: "dynamicToolCall",
              tool: "read_file",
              arguments: { path: "/tmp/foo" },
              contentItems: [
                { type: "inputText", text: "first chunk" },
                { type: "inputImage", imageUrl: "ignore-me" },
                { type: "inputText", text: "second chunk" },
              ],
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("first chunk\nsecond chunk");
  });

  it("extracts Codex mcpToolCall result text content", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-mcp-tool",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "mcp_tool_call",
          data: {
            item: {
              type: "mcpToolCall",
              tool: "search",
              server: "context7",
              arguments: { query: "abc" },
              result: {
                content: [
                  { type: "text", text: "result line 1" },
                  { type: "text", text: "result line 2" },
                ],
              },
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("result line 1\nresult line 2");
  });

  it("surfaces Codex mcpToolCall error message when the tool fails", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "codex-mcp-tool-failed",
        kind: "tool.completed",
        summary: "Tool call",
        payload: {
          itemType: "mcp_tool_call",
          data: {
            item: {
              type: "mcpToolCall",
              tool: "search",
              server: "context7",
              arguments: {},
              error: { message: "no results found" },
            },
          },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBe("no results found");
  });

  it("carries a device tool call's name, server and arguments", () => {
    const [codex, claude, opencode, other] = deriveWorkLogEntries(
      [
        makeActivity({
          id: "codex-device",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.completed",
          summary: "Tool call",
          payload: {
            itemType: "mcp_tool_call",
            data: {
              item: {
                type: "mcpToolCall",
                tool: "device",
                server: "ryco_device",
                arguments: { action: "tap", ref: "@e5" },
              },
            },
          },
        }),
        makeActivity({
          id: "claude-device",
          createdAt: "2026-02-23T00:00:02.000Z",
          kind: "tool.completed",
          summary: "MCP tool call",
          payload: {
            itemType: "mcp_tool_call",
            title: "MCP tool call",
            data: {
              toolName: "mcp__ryco_device__device_read",
              input: { action: "screenshot" },
            },
          },
        }),
        makeActivity({
          id: "opencode-device",
          createdAt: "2026-02-23T00:00:03.000Z",
          kind: "tool.completed",
          summary: "ryco_device_s1_device",
          payload: { itemType: "dynamic_tool_call", title: "ryco_device_s1_device", data: {} },
        }),
        makeActivity({
          id: "other-tool",
          createdAt: "2026-02-23T00:00:04.000Z",
          kind: "tool.completed",
          summary: "Tool call",
          payload: {
            itemType: "mcp_tool_call",
            data: { toolName: "mcp__context7__search", input: { query: "abc" } },
          },
        }),
      ],
      undefined,
    );

    expect(codex?.deviceTool).toEqual({
      name: "device",
      server: "ryco_device",
      input: { action: "tap", ref: "@e5" },
    });
    expect(claude?.deviceTool).toEqual({
      name: "mcp__ryco_device__device_read",
      input: { action: "screenshot" },
    });
    expect(opencode?.deviceTool).toEqual({ name: "ryco_device_s1_device" });
    expect(other?.deviceTool).toBeUndefined();
  });

  it("keeps a device call's arguments when its completion names only the tool", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "device-start",
          createdAt: "2026-02-23T00:00:01.000Z",
          kind: "tool.updated",
          summary: "Tool call",
          payload: {
            itemType: "mcp_tool_call",
            data: {
              toolCallId: "device-1",
              toolName: "mcp__ryco_device__device",
              input: { action: "type", text: "hello" },
            },
          },
        }),
        makeActivity({
          id: "device-done",
          createdAt: "2026-02-23T00:00:02.000Z",
          kind: "tool.completed",
          summary: "Tool call",
          payload: {
            itemType: "mcp_tool_call",
            data: { toolCallId: "device-1", toolName: "mcp__ryco_device__device" },
          },
        }),
      ],
      undefined,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.completed).toBe(true);
    expect(entries[0]?.deviceTool).toEqual({
      name: "mcp__ryco_device__device",
      input: { action: "type", text: "hello" },
    });
  });

  it("does not fall back to the truncated detail field for output", () => {
    // detail is a 180-char-truncated heading-equivalent — never use it as output.
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "tool-detail-only",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: { command: "noop" },
          detail: "noop <exited with exit code 0>",
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBeUndefined();
    expect(entry?.exitCode).toBe(0);
  });

  it("leaves output and exitCode undefined when no output is available", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "command-no-output",
        kind: "tool.completed",
        summary: "Ran command",
        payload: {
          itemType: "command_execution",
          data: { item: { type: "commandExecution", command: "noop" } },
        },
      }),
    ];

    const [entry] = deriveWorkLogEntries(activities, undefined);
    expect(entry?.output).toBeUndefined();
    expect(entry?.exitCode).toBeUndefined();
  });
});

describe("deriveWorkLogEntries agent spawn batches", () => {
  const agentRow = (
    id: string,
    kind: "task.started" | "task.progress" | "task.completed",
    taskId: string,
    createdAt: string,
    turnId?: string,
  ) =>
    makeActivity({
      id,
      kind,
      createdAt,
      summary: kind,
      tone: "info",
      payload: { taskId, taskType: "local_agent", agentKind: "agent" },
      ...(turnId ? { turnId } : {}),
    });
  const spawnRows = (entries: ReadonlyArray<WorkLogEntry>) =>
    entries.filter((entry) => entry.agentSpawn !== undefined);

  it("batches turn-less spawns into the fleet still in flight", () => {
    const entries = deriveWorkLogEntries(
      [
        agentRow("a-start", "task.started", "a", "2026-02-23T00:00:01.000Z"),
        agentRow("b-start", "task.started", "b", "2026-02-23T00:00:02.000Z"),
        agentRow("a-done", "task.completed", "a", "2026-02-23T00:00:03.000Z", "wake-1"),
        agentRow("c-start", "task.started", "c", "2026-02-23T00:00:04.000Z"),
      ],
      undefined,
    );

    expect(spawnRows(entries).map((entry) => entry.agentSpawn?.agentTaskIds)).toEqual([
      ["a", "b", "c"],
    ]);
  });

  it("starts a new batch once the previous turn-less fleet settled", () => {
    const entries = deriveWorkLogEntries(
      [
        agentRow("a-start", "task.started", "a", "2026-02-23T00:00:01.000Z"),
        agentRow("a-done", "task.completed", "a", "2026-02-23T00:00:02.000Z"),
        agentRow("b-start", "task.started", "b", "2026-02-23T00:00:03.000Z"),
      ],
      undefined,
    );

    expect(spawnRows(entries).map((entry) => entry.agentSpawn?.agentTaskIds)).toEqual([
      ["a"],
      ["b"],
    ]);
  });

  it("keeps a turn's spawns in that turn's batch", () => {
    const entries = deriveWorkLogEntries(
      [
        agentRow("a-start", "task.started", "a", "2026-02-23T00:00:01.000Z", "turn-1"),
        agentRow("b-start", "task.started", "b", "2026-02-23T00:00:02.000Z", "turn-2"),
        agentRow("c-start", "task.started", "c", "2026-02-23T00:00:03.000Z", "turn-1"),
      ],
      undefined,
    );

    expect(spawnRows(entries).map((entry) => entry.agentSpawn?.agentTaskIds)).toEqual([
      ["a", "c"],
      ["b"],
    ]);
  });
});

describe("deriveTimelineEntries", () => {
  it("includes proposed plans, compaction markers, and work entries in chronological order", () => {
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.make("message-1"),
          role: "assistant",
          text: "hello",
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [
        {
          id: "plan:thread-1:turn:turn-1",
          turnId: TurnId.make("turn-1"),
          planMarkdown: "# Ship it",
          implementedAt: null,
          implementationThreadId: null,
          createdAt: "2026-02-23T00:00:02.000Z",
          updatedAt: "2026-02-23T00:00:02.000Z",
        },
      ],
      [
        {
          id: "work-1",
          createdAt: "2026-02-23T00:00:03.000Z",
          label: "Ran tests",
          tone: "tool",
        },
      ],
      [
        {
          id: "context-compaction:activity-1",
          activityId: "activity-1",
          createdAt: "2026-02-23T00:00:02.500Z",
          label: "Context compacted",
          turnId: TurnId.make("turn-1"),
          state: "compacted",
          compaction: null,
        },
      ],
    );

    expect(entries.map((entry) => entry.kind)).toEqual([
      "message",
      "proposed-plan",
      "context-compaction",
      "work",
    ]);
    expect(entries[1]).toMatchObject({
      kind: "proposed-plan",
      proposedPlan: {
        planMarkdown: "# Ship it",
        implementedAt: null,
        implementationThreadId: null,
      },
    });
    expect(entries[2]).toMatchObject({
      kind: "context-compaction",
      marker: {
        label: "Context compacted",
      },
    });
  });

  it("anchors the completion divider to latestTurn.assistantMessageId before timestamp fallback", () => {
    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.make("assistant-earlier"),
          role: "assistant",
          text: "progress update",
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
        {
          id: MessageId.make("assistant-final"),
          role: "assistant",
          text: "final answer",
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
      ],
      [],
      [],
    );

    expect(
      deriveCompletionDividerBeforeEntryId(entries, {
        assistantMessageId: MessageId.make("assistant-final"),
        startedAt: "2026-02-23T00:00:00.000Z",
        completedAt: "2026-02-23T00:00:02.000Z",
      }),
    ).toBe("assistant-final");
  });

  it("anchors repeated handoffs immediately before their target message even when timestamps tie", () => {
    const targetMessage = {
      id: MessageId.make("message-target"),
      role: "user" as const,
      text: "Continue here",
      createdAt: "2026-02-23T00:00:02.000Z",
      streaming: false,
    };
    const handoffs = deriveContextHandoffTimelineEntries([
      makeActivity({
        id: "handoff-activity-1",
        createdAt: targetMessage.createdAt,
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed"),
      }),
      makeActivity({
        id: "handoff-activity-2",
        createdAt: targetMessage.createdAt,
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "error",
        payload: contextHandoffPayload("failed", { handoffId: "handoff-2" }),
      }),
    ]);

    const entries = deriveTimelineEntries([targetMessage], [], [], [], handoffs);

    expect(entries.map((entry) => entry.id)).toEqual([
      "context-handoff:handoff-activity-1",
      "context-handoff:handoff-activity-2",
      "message-target",
    ]);
  });

  it("uses chronological fallback only when the target message is absent", () => {
    const handoffs = deriveContextHandoffTimelineEntries([
      makeActivity({
        id: "handoff-pruned-anchor",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed", {
          targetMessageId: "message-pruned",
        }),
      }),
    ]);

    const entries = deriveTimelineEntries(
      [
        {
          id: MessageId.make("message-before"),
          role: "assistant",
          text: "Before",
          createdAt: "2026-02-23T00:00:01.000Z",
          streaming: false,
        },
        {
          id: MessageId.make("message-after"),
          role: "user",
          text: "After",
          createdAt: "2026-02-23T00:00:03.000Z",
          streaming: false,
        },
      ],
      [],
      [],
      [],
      handoffs,
    );

    expect(entries.map((entry) => entry.id)).toEqual([
      "message-before",
      "context-handoff:handoff-pruned-anchor",
      "message-after",
    ]);
  });
});

describe("deriveWorkLogEntries context window handling", () => {
  it("excludes context window updates from the work log", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "context-1",
          turnId: "turn-1",
          kind: "context-window.updated",
          summary: "Context window updated",
          tone: "info",
        }),
        makeActivity({
          id: "tool-1",
          turnId: "turn-1",
          kind: "tool.completed",
          summary: "Ran command",
          tone: "tool",
        }),
      ],
      TurnId.make("turn-1"),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe("Ran command");
  });

  it("never turns a Fast mode state into a work log row", () => {
    const fastModeState = makeActivity({
      id: "claude-fast-mode:thread-1:state",
      kind: FAST_MODE_STATE_ACTIVITY_KIND,
      summary: "Fast mode state",
      tone: "info",
      payload: { state: "off", disabledReason: "not_first_party" },
    });
    // A fresh thread: no turn yet, so turn-less activities are not filtered by turn.
    expect(deriveWorkLogEntries([fastModeState], undefined)).toEqual([]);
    expect(
      deriveWorkLogEntries([fastModeState], undefined, { agentTimeline: true }).map(
        (entry) => entry.id,
      ),
    ).toEqual([]);
  });

  it("excludes context compaction activities from the work log", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "compaction-1",
          turnId: "turn-1",
          kind: "context-compaction",
          summary: "Context compacted",
          tone: "info",
        }),
        makeActivity({
          id: "tool-1",
          turnId: "turn-1",
          kind: "tool.completed",
          summary: "Ran command",
          tone: "tool",
        }),
      ],
      TurnId.make("turn-1"),
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe("Ran command");
  });

  it("derives context compaction entries for the full timeline", () => {
    const entries = deriveContextCompactionTimelineEntries([
      makeActivity({
        id: "tool-1",
        createdAt: "2026-02-23T00:00:01.000Z",
        turnId: "turn-1",
        kind: "tool.completed",
        summary: "Ran command",
        tone: "tool",
      }),
      makeActivity({
        id: "compaction-1",
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-1",
        kind: "context-compaction",
        summary: "Context compacted",
        tone: "info",
      }),
    ]);

    expect(entries).toEqual([
      {
        id: "context-compaction:compaction-1",
        activityId: "compaction-1",
        createdAt: "2026-02-23T00:00:02.000Z",
        label: "Context compacted",
        turnId: TurnId.make("turn-1"),
        state: "compacted",
        compaction: null,
      },
    ]);
  });

  it("calls a compaction live only while its turn works", () => {
    const marker = { state: "compacting", turnId: TurnId.make("turn-1") } as const;
    expect(isLiveContextCompaction(marker, "turn-1")).toBe(true);
    expect(isLiveContextCompaction(marker, "turn-2")).toBe(false);
    expect(isLiveContextCompaction(marker, null)).toBe(false);
    expect(isLiveContextCompaction({ ...marker, state: "failed" }, "turn-1")).toBe(false);
  });

  it("reads an image that could not be made as failed, and which call an approval is about", () => {
    const entries = deriveWorkLogEntries(
      [
        makeActivity({
          id: "image-1",
          turnId: "turn-1",
          kind: "tool.completed",
          summary: "Image generation",
          tone: "tool",
          payload: { itemType: "image_view", status: "failed", providerItemId: "ig-1" },
        }),
        makeActivity({
          id: "approval-1",
          turnId: "turn-1",
          kind: "approval.requested",
          summary: "Command approval requested",
          tone: "approval",
          payload: { requestId: "r1", requestKind: "command", toolCallId: "call-1" },
        }),
      ],
      TurnId.make("turn-1"),
    );
    const image = entries.find((entry) => entry.id === "image-1");
    const approval = entries.find((entry) => entry.id === "approval-1");
    expect(image && resolveWorkEntryStatus(image)).toBe("failed");
    expect(approval?.approval).toEqual({ requestId: "r1", toolCallId: "call-1" });
    // Its own row, never merged into the call's.
    expect(approval?.toolCallId).toBeUndefined();
  });

  it("exposes a compaction's state and what its provider said about it", () => {
    const compaction = (id: string, payload: Record<string, unknown>) =>
      makeActivity({
        id,
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-1",
        kind:
          payload.state === "compacted" ? "context-compaction" : "context-compaction.unfinished",
        summary: "Context compacted",
        tone: "info",
        payload,
      });
    const unknown = {
      trigger: null,
      tokensBefore: null,
      tokensAfter: null,
      durationMs: null,
      keptMessages: null,
      summary: null,
    };
    expect(
      deriveContextCompactionTimelineEntries([
        compaction("c1", { state: "compacting", compaction: { id: "c1", tokensBefore: 9 } }),
        compaction("c2", {
          state: "compacted",
          compaction: { id: "c2", trigger: "auto", tokensAfter: 3, summary: "Goal" },
        }),
        compaction("c3", { state: "failed", compaction: { id: "c3" } }),
      ]).map((entry) => [entry.state, readContextCompactionDetails(entry.compaction)]),
    ).toEqual([
      ["compacting", { ...unknown, tokensBefore: 9 }],
      ["compacted", { ...unknown, trigger: "auto", tokensAfter: 3, summary: "Goal" }],
      ["failed", unknown],
    ]);
  });

  it("validates terminal handoff payloads, hides pending states, and skips malformed payloads", () => {
    const entries = deriveContextHandoffTimelineEntries([
      makeActivity({
        id: "handoff-consumed",
        createdAt: "2026-02-23T00:00:03.000Z",
        turnId: "turn-target",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed"),
      }),
      makeActivity({
        id: "handoff-uncertain",
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "context-handoff",
        summary: "Context handoff delivery uncertain",
        tone: "error",
        payload: contextHandoffPayload("delivery-uncertain", {
          handoffId: "handoff-uncertain",
        }),
      }),
      makeActivity({
        id: "handoff-pending",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "context-handoff",
        summary: "Preparing context handoff",
        tone: "info",
        payload: {
          schemaVersion: 1,
          handoffId: "handoff-pending",
          mode: "full-context-fresh-session",
          targetMessageId: "message-target",
          sourceSelection: { instanceId: "codex_work", model: "gpt-5.6" },
          targetSelection: { instanceId: "claude_work", model: "claude-fable-5" },
          status: "preparing",
        },
      }),
      makeActivity({
        id: "handoff-requested",
        createdAt: "2026-02-23T00:00:01.100Z",
        kind: "context-handoff",
        summary: "Context handoff requested",
        tone: "info",
        payload: {
          schemaVersion: 1,
          handoffId: "handoff-requested",
          mode: "full-context-fresh-session",
          targetMessageId: "message-target",
          sourceSelection: { instanceId: "codex_work", model: "gpt-5.6" },
          targetSelection: { instanceId: "claude_work", model: "claude-fable-5" },
          status: "requested",
        },
      }),
      makeActivity({
        id: "handoff-dispatching",
        createdAt: "2026-02-23T00:00:01.200Z",
        kind: "context-handoff",
        summary: "Dispatching context handoff",
        tone: "info",
        payload: {
          ...contextHandoffPayload("consumed"),
          status: "dispatching",
        },
      }),
      makeActivity({
        id: "handoff-malformed",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "context-handoff",
        summary: "Malformed context handoff",
        tone: "error",
        payload: { status: "consumed", contextBody: "must never be copied" },
      }),
    ]);

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: "context-handoff:handoff-consumed",
      activityId: "handoff-consumed",
      handoffId: "handoff-1",
      status: "consumed",
      targetMessageId: "message-target",
      targetTurnId: TurnId.make("turn-target"),
      turnId: TurnId.make("turn-target"),
      sources: [{ modelDisplayName: "GPT-5.6" }, { modelDisplayName: "Grok 4.5" }],
      target: { modelDisplayName: "Claude Fable 5" },
    });
    expect(entries[1]).toMatchObject({
      status: "delivery-uncertain",
      error: "Target delivery failed",
    });
  });

  it("carries the handoff reason, absent on historical records", () => {
    const entries = deriveContextHandoffTimelineEntries([
      makeActivity({
        id: "handoff-historical",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed"),
      }),
      makeActivity({
        id: "handoff-relocated",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed", {
          handoffId: "handoff-relocated",
          reason: "cwd-relocation",
        }),
      }),
      makeActivity({
        id: "handoff-history-gone",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed", {
          handoffId: "handoff-history-gone",
          reason: "native-history-unavailable",
        }),
      }),
    ]);

    expect(entries).toHaveLength(3);
    expect(entries[0]).not.toHaveProperty("reason");
    expect(entries[1]?.reason).toBe("cwd-relocation");
    expect(entries[2]?.reason).toBe("native-history-unavailable");
    expect(entries.map(isCwdRelocationHandoff)).toEqual([false, true, false]);
    expect(entries.map(resumeFallbackHandoffCopy)).toEqual([
      null,
      CWD_RELOCATION_HANDOFF_COPY,
      NATIVE_HISTORY_UNAVAILABLE_HANDOFF_COPY,
    ]);
    // A fresh session on the same model is not a model change.
    expect(entries.map(isModelChangeHandoff)).toEqual([true, false, false]);
    expect(isCwdRelocationHandoff({ reason: "model-change" })).toBe(false);
    expect(resumeFallbackHandoffCopy({ reason: "model-change" })).toBeNull();
    expect(resumeFallbackHandoffCopy({ reason: "fork" })).toBeNull();
  });

  it("names a resume fallback by its outcome, not by a model transition", () => {
    expect(resumeFallbackHandoffHeadline(CWD_RELOCATION_HANDOFF_COPY, "consumed")).toBe(
      "Continued in a fresh session in the new folder",
    );
    expect(resumeFallbackHandoffHeadline(CWD_RELOCATION_HANDOFF_COPY, "failed")).toBe(
      CWD_RELOCATION_HANDOFF_COPY.attempted,
    );
    expect(resumeFallbackHandoffHeadline(CWD_RELOCATION_HANDOFF_COPY, "delivery-uncertain")).toBe(
      CWD_RELOCATION_HANDOFF_COPY.attempted,
    );
    expect(resumeFallbackHandoffHeadline(NATIVE_HISTORY_UNAVAILABLE_HANDOFF_COPY, "consumed")).toBe(
      "Continued in a fresh session",
    );
    expect(resumeFallbackHandoffHeadline(NATIVE_HISTORY_UNAVAILABLE_HANDOFF_COPY, "failed")).toBe(
      "Fresh session",
    );
  });

  it("describes a resume-fallback divider for screen readers, with a retry hint only on failure", () => {
    const relocation = { reason: "cwd-relocation" as const };
    const copy = CWD_RELOCATION_HANDOFF_COPY;
    expect(resumeFallbackHandoffAccessibleLabel(copy, { ...relocation, status: "consumed" })).toBe(
      "Continued in a fresh session in the new folder",
    );
    expect(
      resumeFallbackHandoffAccessibleLabel(copy, {
        ...relocation,
        status: "failed",
        error: "Provider exited",
      }),
    ).toBe(
      "Fresh session in the new folder. Failed: Provider exited. Send your message again to retry",
    );
    expect(
      resumeFallbackHandoffAccessibleLabel(copy, { ...relocation, status: "delivery-uncertain" }),
    ).toBe("Fresh session in the new folder. Delivery uncertain");
    expect(
      resumeFallbackHandoffAccessibleLabel(NATIVE_HISTORY_UNAVAILABLE_HANDOFF_COPY, {
        reason: "native-history-unavailable",
        status: "delivery-uncertain",
      }),
    ).toBe("Fresh session. Delivery uncertain");

    expect(resumeFallbackHandoffRetryHint(copy, { ...relocation, status: "failed" })).toBe(
      CWD_RELOCATION_HANDOFF_COPY.retryHint,
    );
    expect(resumeFallbackHandoffRetryHint(copy, { ...relocation, status: "consumed" })).toBeNull();
    // An unconfirmed delivery is never sent again, so it offers no retry.
    expect(
      resumeFallbackHandoffRetryHint(copy, { ...relocation, status: "delivery-uncertain" }),
    ).toBeNull();
  });

  it("names how an unfinished handoff ended", () => {
    expect(contextHandoffStatusSuffix({ status: "consumed" })).toBeNull();
    expect(contextHandoffStatusSuffix({ status: "failed" })).toBe("Failed");
    expect(contextHandoffStatusSuffix({ status: "failed", error: "Timed out" })).toBe(
      "Failed: Timed out",
    );
    expect(contextHandoffStatusSuffix({ status: "delivery-uncertain", error: "Closed" })).toBe(
      "Delivery uncertain: Closed",
    );
  });

  it("keeps all handoff states out of the work log", () => {
    const activities = [
      makeActivity({
        id: "handoff-consumed",
        turnId: "turn-target",
        kind: "context-handoff",
        summary: "Context handoff",
        tone: "info",
        payload: contextHandoffPayload("consumed"),
      }),
      makeActivity({
        id: "tool-1",
        turnId: "turn-target",
        kind: "tool.completed",
        summary: "Ran command",
        tone: "tool",
      }),
    ];

    expect(deriveWorkLogEntries(activities, TurnId.make("turn-target"))).toHaveLength(1);
  });
});

describe("hasToolActivityForTurn", () => {
  it("returns false when turn id is missing", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({ id: "tool-1", turnId: "turn-1", kind: "tool.completed", tone: "tool" }),
    ];

    expect(hasToolActivityForTurn(activities, undefined)).toBe(false);
    expect(hasToolActivityForTurn(activities, null)).toBe(false);
  });

  it("returns true only for matching tool activity in the target turn", () => {
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({ id: "tool-1", turnId: "turn-1", kind: "tool.completed", tone: "tool" }),
      makeActivity({ id: "info-1", turnId: "turn-2", kind: "turn.completed", tone: "info" }),
    ];

    expect(hasToolActivityForTurn(activities, TurnId.make("turn-1"))).toBe(true);
    expect(hasToolActivityForTurn(activities, TurnId.make("turn-2"))).toBe(false);
  });
});

describe("deriveThreadActivityViewModel", () => {
  it("keeps an unchanged activity's entry across events and derivations", () => {
    const call = (id: string, sequence: number) =>
      makeActivity({
        id,
        createdAt: `2026-02-23T00:00:0${sequence}.000Z`,
        kind: "tool.completed",
        sequence,
        turnId: "turn-1",
        payload: {
          itemType: "command_execution",
          title: "Ran",
          data: { toolCallId: `call-${id}` },
        },
      });
    const first = call("first", 2);
    const second = call("second", 3);
    const entriesOf = (activities: OrchestrationThreadActivity[]) =>
      deriveThreadActivityViewModel(activities, TurnId.make("turn-1")).workLogEntries;

    const [before] = entriesOf([first]);
    const after = entriesOf([first, second]);
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(before);

    // A replaced activity is a new object and gets its own entry.
    expect(entriesOf([{ ...first, summary: "Renamed" }, second])[0]).not.toBe(before);

    // The agent timeline numbers its entries; the shared ones stay as they were.
    const agentEntries = deriveWorkLogEntries([first, second], undefined, { agentTimeline: true });
    expect(agentEntries.map((entry) => entry.sequence)).toEqual([2, 3]);
    expect(entriesOf([first, second])[0]).toBe(before);
    expect(before?.sequence).toBeUndefined();
  });

  it("dates an entry again once its call's start is known", () => {
    const completed = makeActivity({
      id: "completed",
      createdAt: "2026-02-23T00:00:09.000Z",
      kind: "tool.completed",
      payload: { itemType: "command_execution", data: { toolCallId: "call-1" } },
    });
    const started = makeActivity({
      id: "started",
      createdAt: "2026-02-23T00:00:01.000Z",
      kind: "tool.started",
      payload: { itemType: "command_execution", data: { toolCallId: "call-1" } },
    });
    const startOf = (activities: OrchestrationThreadActivity[]) =>
      deriveThreadActivityViewModel(activities, undefined).workLogEntries[0]?.startedAt;
    expect(startOf([completed])).toBeUndefined();
    expect(startOf([started, completed])).toBe(started.createdAt);
    expect(startOf([completed])).toBeUndefined();
  });

  it("matches the focused activity derivations from a mixed source list", () => {
    const latestTurnId = TurnId.make("turn-1");
    const activities: OrchestrationThreadActivity[] = [
      makeActivity({
        id: "later-plan",
        createdAt: "2026-02-23T00:00:05.000Z",
        kind: "turn.plan.updated",
        tone: "info",
        turnId: "turn-2",
        payload: {
          plan: [{ step: "Follow-up task", status: "pending" }],
        },
      }),
      makeActivity({
        id: "approval-open",
        createdAt: "2026-02-23T00:00:01.000Z",
        kind: "approval.requested",
        tone: "approval",
        payload: {
          requestId: "approval-1",
          requestKind: "command",
          detail: "bun run lint",
        },
      }),
      makeActivity({
        id: "input-open",
        createdAt: "2026-02-23T00:00:02.000Z",
        kind: "user-input.requested",
        tone: "info",
        payload: {
          requestId: "input-1",
          questions: [
            {
              id: "scope",
              header: "Scope",
              question: "Which scope?",
              options: [{ label: "Focused", description: "Use the focused path." }],
            },
          ],
        },
      }),
      makeActivity({
        id: "current-plan",
        createdAt: "2026-02-23T00:00:03.000Z",
        kind: "turn.plan.updated",
        tone: "info",
        turnId: "turn-1",
        payload: {
          plan: [{ step: "Current task", status: "inProgress" }],
        },
      }),
      makeActivity({
        id: "context-compact",
        createdAt: "2026-02-23T00:00:04.000Z",
        kind: "context-compaction",
        summary: "Context compacted",
        tone: "info",
        turnId: "turn-1",
      }),
      makeActivity({
        id: "tool-current",
        createdAt: "2026-02-23T00:00:06.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        tone: "tool",
        turnId: "turn-1",
      }),
      makeActivity({
        id: "tool-other",
        createdAt: "2026-02-23T00:00:07.000Z",
        kind: "tool.completed",
        summary: "Ran command",
        tone: "tool",
        turnId: "turn-2",
      }),
    ];

    const viewModel = deriveThreadActivityViewModel(activities, latestTurnId);

    expect(viewModel.pendingApprovals).toEqual(derivePendingApprovals(activities));
    expect(viewModel.pendingUserInputs).toEqual(derivePendingUserInputs(activities));
    expect(viewModel.activePlan).toEqual(deriveActivePlanState(activities, latestTurnId));
    expect(viewModel.workLogEntries).toEqual(deriveWorkLogEntries(activities, latestTurnId));
    expect(viewModel.contextCompactionEntries).toEqual(
      deriveContextCompactionTimelineEntries(activities),
    );
    expect(viewModel.contextHandoffEntries).toEqual(
      deriveContextHandoffTimelineEntries(activities),
    );
    expect(viewModel.latestTurnHasToolActivity).toBe(
      hasToolActivityForTurn(activities, latestTurnId),
    );
    expect(viewModel.activePlan?.turnId).toBe(latestTurnId);
    expect(viewModel.workLogEntries.map((entry) => entry.id)).toEqual([
      "current-plan",
      "tool-current",
    ]);
  });
});

describe("isLatestTurnSettled", () => {
  const latestTurn = {
    turnId: TurnId.make("turn-1"),
    startedAt: "2026-02-27T21:10:00.000Z",
    completedAt: "2026-02-27T21:10:06.000Z",
  } as const;

  it("returns false while the same turn is still active in a running session", () => {
    expect(
      isLatestTurnSettled(latestTurn, {
        orchestrationStatus: "running",
        activeTurnId: TurnId.make("turn-1"),
      }),
    ).toBe(false);
  });

  it("returns false while any turn is running to avoid stale latest-turn banners", () => {
    expect(
      isLatestTurnSettled(latestTurn, {
        orchestrationStatus: "running",
        activeTurnId: TurnId.make("turn-2"),
      }),
    ).toBe(false);
  });

  it("returns true once the session is no longer running that turn", () => {
    expect(
      isLatestTurnSettled(latestTurn, {
        orchestrationStatus: "ready",
        activeTurnId: undefined,
      }),
    ).toBe(true);
  });

  it("returns false when turn timestamps are incomplete", () => {
    expect(
      isLatestTurnSettled(
        {
          turnId: TurnId.make("turn-1"),
          startedAt: null,
          completedAt: "2026-02-27T21:10:06.000Z",
        },
        null,
      ),
    ).toBe(false);
  });
});

describe("deriveActiveWorkStartedAt", () => {
  const latestTurn = {
    turnId: TurnId.make("turn-1"),
    startedAt: "2026-02-27T21:10:00.000Z",
    completedAt: "2026-02-27T21:10:06.000Z",
  } as const;

  it("prefers the in-flight turn start when the latest turn is not settled", () => {
    expect(
      deriveActiveWorkStartedAt(
        latestTurn,
        {
          orchestrationStatus: "running",
          activeTurnId: TurnId.make("turn-1"),
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:10:00.000Z");
  });

  it("uses the new send start while the session is running a different turn", () => {
    expect(
      deriveActiveWorkStartedAt(
        latestTurn,
        {
          orchestrationStatus: "running",
          activeTurnId: TurnId.make("turn-2"),
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:11:00.000Z");
  });

  it("falls back to sendStartedAt once the latest turn is settled", () => {
    expect(
      deriveActiveWorkStartedAt(
        latestTurn,
        {
          orchestrationStatus: "ready",
          activeTurnId: undefined,
        },
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:11:00.000Z");
  });

  it("uses sendStartedAt for a fresh send after the prior turn completed", () => {
    expect(
      deriveActiveWorkStartedAt(
        {
          turnId: TurnId.make("turn-1"),
          startedAt: "2026-02-27T21:10:00.000Z",
          completedAt: "2026-02-27T21:10:06.000Z",
        },
        null,
        "2026-02-27T21:11:00.000Z",
      ),
    ).toBe("2026-02-27T21:11:00.000Z");
  });
});

describe("user input exchanges", () => {
  const askActivity = (id: string, requestId: string, turnId: string, second: number) =>
    makeActivity({
      id,
      createdAt: `2026-02-23T00:00:${String(second).padStart(2, "0")}.000Z`,
      kind: "user-input.requested",
      summary: "User input requested",
      tone: "info",
      turnId,
      payload: {
        requestId,
        userInputIdentity: { requestEventId: id },
        questions: [
          {
            id: "Which library?",
            header: "Library",
            question: "Which library?",
            options: [
              { label: "React", description: "React." },
              { label: "Vue", description: "Vue." },
            ],
          },
        ],
      },
    });
  const answerActivity = (
    id: string,
    requestId: string,
    turnId: string,
    second: number,
    payload: Record<string, unknown> = { answers: { "Which library?": "React" } },
  ) =>
    makeActivity({
      id,
      createdAt: `2026-02-23T00:00:${String(second).padStart(2, "0")}.000Z`,
      kind: "user-input.resolved",
      summary: "User input submitted",
      tone: "info",
      turnId,
      payload: { requestId, ...payload },
    });

  it("keeps every turn's answered questions and replaces their bare rows in the timeline", () => {
    const activities = [
      askActivity("ask-1", "req-1", "turn-1", 1),
      answerActivity("answer-1", "req-1", "turn-1", 2),
      askActivity("ask-2", "req-2", "turn-2", 3),
      answerActivity("answer-2", "req-2", "turn-2", 4, { answers: {}, cancelled: true }),
      askActivity("ask-3", "req-3", "turn-2", 5),
    ];
    const viewModel = deriveThreadActivityViewModel(activities, TurnId.make("turn-2"));

    expect(viewModel.userInputExchangeEntries).toEqual([
      {
        id: "user-input:answer-1",
        activityId: "answer-1",
        requestActivityId: "ask-1",
        createdAt: "2026-02-23T00:00:02.000Z",
        turnId: "turn-1",
        cancelled: false,
        questions: [
          {
            id: "Which library?",
            header: "Library",
            question: "Which library?",
            options: ["React", "Vue"],
            answer: "React",
          },
        ],
      },
      expect.objectContaining({ id: "user-input:answer-2", cancelled: true }),
    ]);
    // The work log keeps the latest turn's rows; the timeline drops the ones an exchange stands
    // in for, and the open question keeps its row.
    expect(viewModel.workLogEntries.map((entry) => entry.id)).toEqual([
      "ask-2",
      "answer-2",
      "ask-3",
    ]);
    expect(viewModel.workLogEntries).toEqual(
      deriveWorkLogEntries(activities, TurnId.make("turn-2")),
    );
    const entries = deriveTimelineEntries(
      [],
      [],
      viewModel.workLogEntries,
      [],
      [],
      [],
      viewModel.userInputExchangeEntries,
    );
    expect(entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "user-input-exchange:user-input:answer-1",
      "user-input-exchange:user-input:answer-2",
      "work:ask-3",
    ]);
    expect(viewModel.pendingUserInputs.map((input) => input.requestId)).toEqual(["req-3"]);
  });

  it("carries an exchange's bare rows for a surface that shows no exchanges", () => {
    const viewModel = deriveThreadActivityViewModel(
      [
        askActivity("ask-1", "req-1", "turn-1", 1),
        answerActivity("answer-1", "req-1", "turn-1", 2),
      ],
      TurnId.make("turn-1"),
    );
    const entries = deriveTimelineEntries(
      [],
      [],
      viewModel.workLogEntries,
      [],
      [],
      [],
      viewModel.userInputExchangeEntries,
    );
    expect(entries.map((entry) => entry.kind)).toEqual(["user-input-exchange"]);
    // The frozen web phone tier renders these in the exchange's place, as before.
    const [entry] = entries;
    expect(
      entry?.kind === "user-input-exchange" && entry.workEntries.map((row) => row.label),
    ).toEqual(["User input requested", "User input submitted"]);
  });

  it("keeps an exchange's identity while other activities change", () => {
    const ask = askActivity("ask-1", "req-1", "turn-1", 1);
    const answer = answerActivity("answer-1", "req-1", "turn-1", 2);
    const first = deriveThreadActivityViewModel([ask, answer], TurnId.make("turn-1"));
    const later = deriveThreadActivityViewModel(
      [
        ask,
        answer,
        makeActivity({ id: "tool", createdAt: "2026-02-23T00:00:03.000Z", turnId: "turn-1" }),
      ],
      TurnId.make("turn-1"),
    );
    expect(later.userInputExchangeEntries[0]).toBe(first.userInputExchangeEntries[0]);
  });

  it("leaves an answer without its question as a plain row", () => {
    const viewModel = deriveThreadActivityViewModel(
      [answerActivity("answer-1", "req-1", "turn-1", 2)],
      TurnId.make("turn-1"),
    );
    expect(viewModel.userInputExchangeEntries).toEqual([]);
    expect(viewModel.workLogEntries.map((entry) => entry.label)).toEqual(["User input submitted"]);
  });

  it("orders exchanges with the messages around them", () => {
    const viewModel = deriveThreadActivityViewModel(
      [
        askActivity("ask-1", "req-1", "turn-1", 1),
        answerActivity("answer-1", "req-1", "turn-1", 2),
      ],
      TurnId.make("turn-1"),
    );
    const message = (id: string, second: number) => ({
      id: MessageId.make(id),
      role: "assistant" as const,
      text: id,
      streaming: false,
      turnId: TurnId.make("turn-1"),
      createdAt: `2026-02-23T00:00:${String(second).padStart(2, "0")}.000Z`,
    });
    const entries = deriveTimelineEntries(
      [message("before", 0), message("after", 3)],
      [],
      viewModel.workLogEntries,
      [],
      [],
      [],
      viewModel.userInputExchangeEntries,
    );
    expect(entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "message:before",
      "user-input-exchange:user-input:answer-1",
      "message:after",
    ]);
  });
});
