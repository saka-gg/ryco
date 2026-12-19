import { describe, expect, it } from "vite-plus/test";
import {
  AgentControlProposalId,
  MessageId,
  TurnId,
  AgentControlRequestId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type AgentControlProposal,
  type AgentControlProposalStatus,
  type AgentControlProposalStreamEventView,
  type AgentControlProposalView,
} from "@ryco/contracts";

import {
  AGENT_CONTROL_CLIENT_HISTORY_LIMIT,
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  agentControlReceiptReconcileTarget,
  applyAgentControlStreamEvent,
  findCompletionReturnForChild,
  isWaitingAutomationRun,
  selectActiveAgentControlProposals,
  selectCompletionReturnsByChildThreadId,
  selectAgentControlProposalsForThread,
  selectRecentAgentControlProposals,
  selectAgentControlExternalActivity,
  selectAgentControlThreadActivity,
  waitingAutomationRunCount,
} from "./logic.ts";

const callerThreadId = ThreadId.make("thread-caller");

function makeProposal(
  id: string,
  overrides: Partial<AgentControlProposal> = {},
): AgentControlProposal {
  return {
    proposalId: AgentControlProposalId.make(id),
    requestId: AgentControlRequestId.make(`request-${id}`),
    principal: {
      kind: "provider-session",
      threadId: callerThreadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    planVersion: 1,
    plan: {
      kind: "sendMessage",
      threadId: ThreadId.make("thread-target"),
      text: "Continue with the migration.",
      delivery: "queue",
    },
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: "Send a message to thread-target",
    status: "pending-user-approval",
    createdAt: "2026-08-17T00:00:00.000Z",
    updatedAt: "2026-08-17T00:00:00.000Z",
    expiresAt: "2026-08-17T01:00:00.000Z",
    decidedAt: null,
    result: null,
    ...overrides,
  };
}

/** An accepted action that directs `thread-target` (a message never does). */
const interruptTarget = {
  kind: "interruptThread",
  threadId: ThreadId.make("thread-target"),
} as const;

function snapshotEvent(input: {
  revision: number;
  active?: AgentControlProposalView[];
  recent?: AgentControlProposalView[];
}): AgentControlProposalStreamEventView {
  return {
    version: 1,
    type: "snapshot",
    queue: {
      revision: input.revision,
      active: input.active ?? [],
      recent: input.recent ?? [],
    },
  };
}

function proposalEvent(
  revision: number,
  proposal: AgentControlProposal,
): AgentControlProposalStreamEventView {
  return { version: 1, type: "proposal", revision, proposal };
}

describe("applyAgentControlStreamEvent", () => {
  it("hydrates from a snapshot and applies later events", () => {
    const pending = makeProposal("p1");
    const hydrated = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 5, active: [pending] }),
    );
    expect(hydrated.hydrated).toBe(true);
    expect(hydrated.revision).toBe(5);
    expect(selectActiveAgentControlProposals(hydrated)).toHaveLength(1);

    const approved = makeProposal("p1", {
      status: "approved",
      decidedAt: "2026-08-17T00:05:00.000Z",
      updatedAt: "2026-08-17T00:05:00.000Z",
    });
    const next = applyAgentControlStreamEvent(hydrated, proposalEvent(6, approved));
    expect(next.revision).toBe(6);
    expect(next.proposalsById[approved.proposalId]?.status).toBe("approved");
  });

  it("keeps a plan kind this build cannot read in the queue and its caller thread", () => {
    const unsupported: AgentControlProposalView = {
      ...makeProposal("future"),
      plan: { kind: "unsupported", originalKind: "mirrorRepository" },
    };
    const state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 1, active: [makeProposal("known"), unsupported] }),
    );
    expect(selectActiveAgentControlProposals(state).map((p) => p.proposalId)).toEqual([
      "future",
      "known",
    ]);
    const rejected = applyAgentControlStreamEvent(state, {
      version: 1,
      type: "proposal",
      revision: 2,
      proposal: { ...unsupported, status: "rejected", updatedAt: "2026-08-17T00:01:00.000Z" },
    });
    expect(selectRecentAgentControlProposals(rejected)[0]?.plan).toEqual(unsupported.plan);
    const activity = selectAgentControlThreadActivity(state, callerThreadId);
    expect(activity.pending.map((p) => p.proposalId)).toContain("future");
    // An unreadable plan never names a thread it manages.
    expect(selectAgentControlThreadActivity(state, ThreadId.make("thread-target"))).toMatchObject({
      managerThreadId: null,
    });
  });

  it("ignores change events before hydration", () => {
    const state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      proposalEvent(3, makeProposal("early")),
    );
    expect(state).toBe(EMPTY_AGENT_CONTROL_QUEUE_STATE);
  });

  it("treats replays and backward status documents as no-ops", () => {
    const approved = makeProposal("p1", {
      status: "approved",
      decidedAt: "2026-08-17T00:05:00.000Z",
    });
    const hydrated = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 10, active: [approved] }),
    );

    // A replay of the same document keeps the state identity stable.
    const replayed = applyAgentControlStreamEvent(hydrated, proposalEvent(9, approved));
    expect(replayed).toBe(hydrated);

    // A reordered stale document (earlier status) loses the upsert.
    const backward = applyAgentControlStreamEvent(
      hydrated,
      proposalEvent(11, makeProposal("p1", { status: "pending-user-approval" })),
    );
    expect(backward).toBe(hydrated);
  });

  it("applies an event for another proposal even when delivered out of order", () => {
    const hydrated = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 10, active: [makeProposal("p1")] }),
    );
    // Concurrent publishers can invert revision order across proposals;
    // dedupe is per proposal, so the "older revision" event still lands.
    const withLater = applyAgentControlStreamEvent(
      hydrated,
      proposalEvent(12, makeProposal("p3", { status: "approved" })),
    );
    const withEarlier = applyAgentControlStreamEvent(
      withLater,
      proposalEvent(11, makeProposal("p2")),
    );
    expect(Object.keys(withEarlier.proposalsById).toSorted()).toEqual(["p1", "p2", "p3"]);
  });

  it("never lets a terminal document be overwritten by a stale non-terminal one", () => {
    const hydrated = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 0 }),
    );
    const expired = applyAgentControlStreamEvent(
      hydrated,
      proposalEvent(1, makeProposal("p1", { status: "expired" })),
    );
    // A commit-before-publish inversion can deliver the earlier "approved"
    // document with a HIGHER revision after the terminal one; terminal wins.
    const afterStale = applyAgentControlStreamEvent(
      expired,
      proposalEvent(2, makeProposal("p1", { status: "approved" })),
    );
    expect(afterStale.proposalsById.p1?.status).toBe("expired");
  });

  it("resets the dedupe baseline on a resubscribe snapshot", () => {
    const hydrated = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 100, active: [makeProposal("p1")] }),
    );
    // A server restart resets revisions; the fresh snapshot must win even
    // though its revision is lower.
    const resubscribed = applyAgentControlStreamEvent(
      hydrated,
      snapshotEvent({ revision: 2, active: [makeProposal("p2")] }),
    );
    expect(resubscribed.revision).toBe(2);
    expect(Object.keys(resubscribed.proposalsById)).toEqual(["p2"]);

    const next = applyAgentControlStreamEvent(resubscribed, proposalEvent(3, makeProposal("p3")));
    expect(Object.keys(next.proposalsById).toSorted()).toEqual(["p2", "p3"]);
  });

  it("keeps terminal proposals as bounded history", () => {
    let state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 0 }),
    );
    for (let index = 0; index < AGENT_CONTROL_CLIENT_HISTORY_LIMIT + 5; index += 1) {
      state = applyAgentControlStreamEvent(
        state,
        proposalEvent(
          index + 1,
          makeProposal(`terminal-${String(index).padStart(3, "0")}`, {
            status: "rejected",
            updatedAt: `2026-08-17T00:${String(index % 60).padStart(2, "0")}:00.000Z`,
          }),
        ),
      );
    }
    const recent = selectRecentAgentControlProposals(state);
    expect(recent).toHaveLength(AGENT_CONTROL_CLIENT_HISTORY_LIMIT);
    // Newest history first; the oldest entries were pruned.
    expect(recent[0]!.updatedAt >= recent[recent.length - 1]!.updatedAt).toBe(true);
  });
});

describe("selectors", () => {
  const terminalStatuses: AgentControlProposalStatus[] = [
    "rejected",
    "expired",
    "completed",
    "failed",
    "cancelled",
  ];

  it("partitions active and recent proposals", () => {
    let state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 0 }),
    );
    state = applyAgentControlStreamEvent(
      state,
      proposalEvent(1, makeProposal("pending", { createdAt: "2026-08-17T00:00:01.000Z" })),
    );
    state = applyAgentControlStreamEvent(
      state,
      proposalEvent(
        2,
        makeProposal("approved", { status: "approved", createdAt: "2026-08-17T00:00:02.000Z" }),
      ),
    );
    state = applyAgentControlStreamEvent(
      state,
      proposalEvent(
        3,
        makeProposal("executing", { status: "executing", createdAt: "2026-08-17T00:00:03.000Z" }),
      ),
    );
    for (const [index, status] of terminalStatuses.entries()) {
      state = applyAgentControlStreamEvent(
        state,
        proposalEvent(4 + index, makeProposal(`terminal-${status}`, { status })),
      );
    }

    expect(selectActiveAgentControlProposals(state).map((entry) => entry.proposalId)).toEqual([
      "pending",
      "approved",
      "executing",
    ]);
    expect(selectRecentAgentControlProposals(state)).toHaveLength(terminalStatuses.length);
  });

  it("scopes thread-local proposals to the caller thread principal", () => {
    let state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 0 }),
    );
    state = applyAgentControlStreamEvent(state, proposalEvent(1, makeProposal("mine")));
    state = applyAgentControlStreamEvent(
      state,
      proposalEvent(
        2,
        makeProposal("other-thread", {
          principal: {
            kind: "provider-session",
            threadId: ThreadId.make("thread-other"),
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
      ),
    );
    state = applyAgentControlStreamEvent(
      state,
      proposalEvent(
        3,
        makeProposal("external", {
          principal: {
            kind: "external-integration",
            integrationId: "integration-1" as never,
          },
        }),
      ),
    );

    expect(
      selectAgentControlProposalsForThread(state, callerThreadId).map((entry) => entry.proposalId),
    ).toEqual(["mine"]);
  });
});

describe("thread activity", () => {
  const target = ThreadId.make("thread-target");
  const queue = (...proposals: AgentControlProposal[]) =>
    applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({ revision: 0, active: proposals }),
    );

  it("keeps external requests reachable without mixing in provider or automation approvals", () => {
    const external = makeProposal("external", {
      principal: { kind: "external-integration", integrationId: "integration" as never },
    });
    const running = {
      ...external,
      proposalId: AgentControlProposalId.make("running"),
      status: "executing" as const,
    };
    const state = queue(
      makeProposal("thread-request"),
      external,
      running,
      { ...external, proposalId: AgentControlProposalId.make("completed"), status: "completed" },
      makeProposal("automation", {
        principal: {
          kind: "automation-owner",
          projectId: ProjectId.make("project"),
          runtimeMode: "approval-required",
          envMode: "local",
        },
      }),
    );
    const selection = selectAgentControlExternalActivity(state);
    expect(selection.pending.map((proposal) => proposal.proposalId)).toEqual(["external"]);
    expect(selection.activity.map((proposal) => proposal.proposalId)).toEqual(["running"]);
    expect(selection.managerThreadId).toBeNull();
    expect(selectAgentControlThreadActivity(state, null).pending).toEqual([]);
    const reconnected = applyAgentControlStreamEvent(
      state,
      snapshotEvent({ revision: 0, active: Object.values(state.proposalsById) }),
    );
    expect(selectAgentControlExternalActivity(reconnected)).toEqual(selection);
  });

  it("only shows the originating thread's approvals and latest activity", () => {
    const state = queue(
      makeProposal("pending"),
      makeProposal("completed", { status: "completed" }),
      makeProposal("latest", { status: "executing", updatedAt: "2026-09-30T00:00:00.000Z" }),
      makeProposal("other", {
        principal: {
          kind: "provider-session",
          threadId: target,
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
      }),
      makeProposal("external", {
        principal: { kind: "external-integration", integrationId: "external" as never },
      }),
    );
    const selection = selectAgentControlThreadActivity(state, callerThreadId);
    expect(selection.pending.map((proposal) => proposal.proposalId)).toEqual(["pending"]);
    expect(selection.activity.map((proposal) => proposal.proposalId)).toEqual([
      "latest",
      "completed",
    ]);
    expect(selection.managerThreadId).toBeNull();
    expect(selectAgentControlThreadActivity(state, ThreadId.make("unrelated"))).toEqual({
      pending: [],
      activity: [],
      managerThreadId: null,
      delegatedFromThreadId: null,
    });
    expect(selectAgentControlThreadActivity(state, null)).toEqual({
      pending: [],
      activity: [],
      managerThreadId: null,
      delegatedFromThreadId: null,
    });
  });

  it("shows only a manager notice in the target and preserves it across a snapshot", () => {
    const state = queue(makeProposal("accepted", { status: "completed", plan: interruptTarget }));
    const expected = {
      pending: [],
      activity: [],
      managerThreadId: callerThreadId,
      delegatedFromThreadId: null,
    };
    expect(selectAgentControlThreadActivity(state, target)).toEqual(expected);
    const reconnected = applyAgentControlStreamEvent(
      state,
      snapshotEvent({ revision: 0, recent: Object.values(state.proposalsById) }),
    );
    expect(selectAgentControlThreadActivity(reconnected, target)).toEqual(expected);
  });

  it("does not infer management from unaccepted, failed, or self-directed work", () => {
    for (const status of [
      "pending-user-approval",
      "rejected",
      "expired",
      "failed",
      "cancelled",
    ] as const) {
      expect(
        selectAgentControlThreadActivity(
          queue(makeProposal("request", { status, plan: interruptTarget })),
          target,
        ).managerThreadId,
      ).toBeNull();
    }
    const self = makeProposal("self", {
      status: "completed",
      plan: { kind: "sendMessage", threadId: callerThreadId, text: "self", delivery: "queue" },
    });
    expect(
      selectAgentControlThreadActivity(queue(self), callerThreadId).managerThreadId,
    ).toBeNull();
  });

  it("uses creation receipts for delegated children and selects the latest manager", () => {
    const created = makeProposal("created", {
      status: "completed",
      plan: {
        kind: "createThreads",
        entries: [
          {
            projectId: ProjectId.make("project"),
            title: "Child task",
            prompt: "Work on the task",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture" },
            runtimeMode: "approval-required",
            envMode: "local",
          },
        ],
      },
      result: {
        outcome: "completed",
        createdThreadIds: [target],
        completedAt: "2026-08-17T00:00:00.000Z",
      },
    });
    expect(selectAgentControlThreadActivity(queue(created), target)).toMatchObject({
      delegatedFromThreadId: callerThreadId,
      managerThreadId: null,
    });
    const withReturn = {
      ...created,
      result: null,
      completionReturns: [
        {
          revision: 1,
          childThreadId: target,
          initialMessageId: MessageId.make("initial"),
          parentThreadId: callerThreadId,
          parentTurnId: TurnId.make("turn"),
          childTurnId: null,
          status: "waiting" as const,
          detail: "Waiting",
          updatedAt: created.updatedAt,
        },
      ],
    };
    expect(selectAgentControlThreadActivity(queue(withReturn), target)).toMatchObject({
      delegatedFromThreadId: callerThreadId,
      managerThreadId: null,
    });
    const newManager = ThreadId.make("new-manager");
    const newer = makeProposal("newer", {
      status: "executing",
      plan: interruptTarget,
      decidedAt: "2026-09-30T00:00:00.000Z",
      updatedAt: "2026-09-30T00:00:00.000Z",
      principal: {
        kind: "provider-session",
        threadId: newManager,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    expect(selectAgentControlThreadActivity(queue(created, newer), target)).toMatchObject({
      delegatedFromThreadId: callerThreadId,
      managerThreadId: newManager,
    });
  });

  it("does not replace a newer manager when an older action receives a delayed child return", () => {
    const older = makeProposal("older", {
      status: "completed",
      decidedAt: "2026-08-17T00:01:00.000Z",
      updatedAt: "2026-08-17T00:02:00.000Z",
      plan: {
        kind: "createThreads",
        entries: [
          {
            projectId: ProjectId.make("project"),
            title: "Child task",
            prompt: "Work on the task",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture" },
            runtimeMode: "approval-required",
            envMode: "local",
            returnToOrigin: true,
          },
        ],
      },
      result: {
        outcome: "completed",
        createdThreadIds: [target],
        completedAt: "2026-08-17T00:02:00.000Z",
      },
      completionReturns: [
        {
          revision: 1,
          childThreadId: target,
          initialMessageId: MessageId.make("initial"),
          parentThreadId: callerThreadId,
          parentTurnId: TurnId.make("origin"),
          childTurnId: null,
          status: "waiting",
          detail: "Waiting",
          updatedAt: "2026-08-17T00:02:00.000Z",
        },
      ],
    });
    const newManager = ThreadId.make("new-manager");
    const newer = makeProposal("newer", {
      status: "completed",
      plan: interruptTarget,
      createdAt: "2026-08-17T00:03:00.000Z",
      decidedAt: "2026-08-17T00:04:00.000Z",
      updatedAt: "2026-08-17T00:05:00.000Z",
      result: { outcome: "completed", completedAt: "2026-08-17T00:05:00.000Z" },
      principal: {
        kind: "provider-session",
        threadId: newManager,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    const state = applyAgentControlStreamEvent(
      queue(older, newer),
      proposalEvent(2, {
        ...older,
        updatedAt: "2026-09-30T00:00:00.000Z",
        completionReturns: [
          {
            ...older.completionReturns![0]!,
            revision: 2,
            status: "delivered",
            updatedAt: "2026-09-30T00:00:00.000Z",
          },
        ],
      }),
    );
    expect(selectAgentControlThreadActivity(state, callerThreadId).activity[0]?.proposalId).toBe(
      "older",
    );
    expect(selectAgentControlThreadActivity(state, target)).toMatchObject({
      managerThreadId: newManager,
      delegatedFromThreadId: callerThreadId,
    });
    const reconnected = applyAgentControlStreamEvent(
      state,
      snapshotEvent({ revision: 0, recent: Object.values(state.proposalsById) }),
    );
    expect(selectAgentControlThreadActivity(reconnected, target).managerThreadId).toBe(newManager);
  });

  it("prefers server lineage for the creator and hides a manager that is the same thread", () => {
    const lineageParent = ThreadId.make("lineage-parent");
    const lineage = {
      parentThreadId: lineageParent,
      rootThreadId: lineageParent,
      relationship: "delegated",
    };
    const created = makeProposal("created", {
      status: "completed",
      plan: {
        kind: "createThreads",
        entries: [
          {
            projectId: ProjectId.make("project"),
            title: "Child task",
            prompt: "Work on the task",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture" },
            runtimeMode: "approval-required",
            envMode: "local",
          },
        ],
      },
      result: {
        outcome: "completed",
        createdThreadIds: [target],
        completedAt: "2026-08-17T00:00:00.000Z",
      },
    });
    // Server lineage wins over a different inferred creator.
    expect(selectAgentControlThreadActivity(queue(created), target, lineage)).toMatchObject({
      delegatedFromThreadId: lineageParent,
      managerThreadId: callerThreadId,
    });
    // Only lineage (no proposal history): the creator is still known.
    expect(
      selectAgentControlThreadActivity(EMPTY_AGENT_CONTROL_QUEUE_STATE, target, lineage),
    ).toEqual({
      pending: [],
      activity: [],
      managerThreadId: null,
      delegatedFromThreadId: lineageParent,
    });
    // A manager equal to the lineage parent is suppressed.
    const parentManaged = makeProposal("parent-managed", {
      status: "completed",
      plan: interruptTarget,
      principal: {
        kind: "provider-session",
        threadId: lineageParent,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    });
    expect(selectAgentControlThreadActivity(queue(parentManaged), target, lineage)).toMatchObject({
      delegatedFromThreadId: lineageParent,
      managerThreadId: null,
    });
    // An unknown relationship falls back to receipt inference.
    expect(
      selectAgentControlThreadActivity(queue(created), target, {
        ...lineage,
        relationship: "future-kind",
      }),
    ).toMatchObject({ delegatedFromThreadId: callerThreadId, managerThreadId: null });
  });

  it("does not make the sender of a message the target's manager", () => {
    // A delegated child reporting back to its parent, or any chat writing to another.
    const reportBack = makeProposal("report-back", {
      status: "completed",
      decidedAt: "2026-09-30T00:00:00.000Z",
    });
    expect(selectAgentControlThreadActivity(queue(reportBack), target)).toEqual({
      pending: [],
      activity: [],
      managerThreadId: null,
      delegatedFromThreadId: null,
    });
    const directed = makeProposal("directed", { status: "completed", plan: interruptTarget });
    expect(
      selectAgentControlThreadActivity(queue(directed, reportBack), target).managerThreadId,
    ).toBe(callerThreadId);
  });

  it("does not treat affected threads of a project operation as managed children", () => {
    const projectOperation = makeProposal("project-operation", {
      status: "completed",
      plan: {
        kind: "removeProject",
        projectId: ProjectId.make("project"),
        expected: {
          title: "Project",
          workspaceRoot: "/workspace/project",
          repositoryIdentityKey: null,
          updatedAt: "2026-08-17T00:00:00.000Z",
        },
        expectedThreadIds: [target],
        force: false,
      },
    });
    expect(
      selectAgentControlThreadActivity(queue(projectOperation), target).managerThreadId,
    ).toBeNull();
  });
});

it("updates child completion after dispatch completes, keeps waiting returns visible, and rejects stale return revisions", () => {
  const waiting = {
    revision: 1,
    childThreadId: ThreadId.make("child"),
    initialMessageId: MessageId.make("initial"),
    parentThreadId: callerThreadId,
    parentTurnId: TurnId.make("origin"),
    childTurnId: null,
    status: "waiting" as const,
    detail: "Waiting",
    updatedAt: "2026-09-27T00:00:00.000Z",
  };
  const proposal = makeProposal("delegated", { status: "completed", completionReturns: [waiting] });
  let state = applyAgentControlStreamEvent(
    EMPTY_AGENT_CONTROL_QUEUE_STATE,
    snapshotEvent({ revision: 8, active: [proposal] }),
  );
  expect(selectActiveAgentControlProposals(state)).toHaveLength(1);
  expect(selectRecentAgentControlProposals(state)).toHaveLength(0);
  state = applyAgentControlStreamEvent(
    state,
    proposalEvent(9, {
      ...proposal,
      completionReturns: [
        {
          ...waiting,
          revision: 3,
          status: "uncertain",
          detail: "Check parent before manual retry",
        },
      ],
    }),
  );
  expect(state.proposalsById[proposal.proposalId]?.status).toBe("completed");
  expect(state.proposalsById[proposal.proposalId]?.completionReturns?.[0]?.status).toBe(
    "uncertain",
  );
  expect(selectActiveAgentControlProposals(state)).toHaveLength(0);
  expect(selectAgentControlProposalsForThread(state, callerThreadId)).toHaveLength(1);
  expect(applyAgentControlStreamEvent(state, proposalEvent(10, proposal))).toBe(state);
  expect(
    applyAgentControlStreamEvent(
      state,
      proposalEvent(11, {
        ...proposal,
        completionReturns: [
          { ...waiting, revision: 99, parentTurnId: TurnId.make("wrong-origin") },
        ],
      }),
    ),
  ).toBe(state);
  const restarted = applyAgentControlStreamEvent(
    state,
    snapshotEvent({ revision: 0, recent: Object.values(state.proposalsById) }),
  );
  expect(restarted.proposalsById[proposal.proposalId]?.completionReturns?.[0]?.revision).toBe(3);
});

describe("delegated child returns", () => {
  const childReturn = (child: string, revision: number, status: "waiting" | "delivered") => ({
    revision,
    childThreadId: ThreadId.make(child),
    initialMessageId: MessageId.make(`initial-${child}`),
    parentThreadId: callerThreadId,
    parentTurnId: TurnId.make("origin"),
    childTurnId: null,
    status,
    detail: status,
    updatedAt: "2026-09-27T00:00:00.000Z",
  });

  it("keys a parent's returns by child and keeps the newest revision", () => {
    const first = makeProposal("first", {
      status: "completed",
      completionReturns: [childReturn("a", 1, "waiting"), childReturn("b", 2, "delivered")],
    });
    const later = makeProposal("later", {
      status: "completed",
      completionReturns: [
        childReturn("a", 4, "delivered"),
        { ...childReturn("c", 1, "waiting"), parentThreadId: ThreadId.make("someone-else") },
      ],
    });
    const byChild = selectCompletionReturnsByChildThreadId([first, later], callerThreadId);
    expect([...byChild.keys()].toSorted()).toEqual(["a", "b"]);
    expect(byChild.get(ThreadId.make("a"))).toMatchObject({ revision: 4, status: "delivered" });
  });

  it("finds the return reporting a child to its parent", () => {
    const state = applyAgentControlStreamEvent(
      EMPTY_AGENT_CONTROL_QUEUE_STATE,
      snapshotEvent({
        revision: 1,
        active: [
          makeProposal("delegated", {
            status: "completed",
            completionReturns: [childReturn("a", 2, "waiting")],
          }),
        ],
      }),
    );
    expect(findCompletionReturnForChild(state, ThreadId.make("a"))).toMatchObject({
      status: "waiting",
      parentThreadId: callerThreadId,
    });
    expect(findCompletionReturnForChild(state, ThreadId.make("unreturned"))).toBeNull();
  });
});

describe("receipt-only return updates", () => {
  const childReturn = (child: string, revision: number, status: "waiting" | "delivered") => ({
    revision,
    childThreadId: ThreadId.make(child),
    initialMessageId: MessageId.make(`initial-${child}`),
    parentThreadId: callerThreadId,
    parentTurnId: TurnId.make("origin"),
    childTurnId: null,
    status,
    detail: status,
    updatedAt: `2026-09-27T00:00:0${revision}.000Z`,
  });
  const receipts = (
    proposalId: string,
    revision: number,
    completionReturns: ReturnType<typeof childReturn>[],
  ): AgentControlProposalStreamEventView => ({
    version: 1,
    type: "completionReturns",
    revision,
    proposalId: AgentControlProposalId.make(proposalId),
    updatedAt: completionReturns.reduce(
      (latest, result) => (result.updatedAt > latest ? result.updatedAt : latest),
      "2026-09-27T00:00:00.000Z",
    ),
    completionReturns,
  });
  const delegated = makeProposal("delegated", {
    status: "completed",
    updatedAt: "2026-09-27T00:00:00.000Z",
    completionReturns: [childReturn("a", 0, "waiting"), childReturn("b", 0, "waiting")],
  });
  const hydrated = applyAgentControlStreamEvent(
    EMPTY_AGENT_CONTROL_QUEUE_STATE,
    snapshotEvent({ revision: 1, active: [delegated] }),
  );

  it("applies a receipt exactly like the same return inside a whole proposal", () => {
    const delivered = childReturn("a", 2, "delivered");
    const viaReceipt = applyAgentControlStreamEvent(
      hydrated,
      receipts("delegated", 2, [delivered]),
    );
    const viaWhole = applyAgentControlStreamEvent(
      hydrated,
      proposalEvent(2, {
        ...delegated,
        updatedAt: delivered.updatedAt,
        completionReturns: [delivered, childReturn("b", 0, "waiting")],
      }),
    );
    expect(viaReceipt).toEqual(viaWhole);
    expect(viaReceipt.proposalsById.delegated?.plan).toBe(delegated.plan);
    expect(viaReceipt.proposalsById.delegated?.planDigest).toBe(delegated.planDigest);
  });

  it("ignores stale, duplicated and pre-hydration receipts", () => {
    const newer = applyAgentControlStreamEvent(
      hydrated,
      receipts("delegated", 3, [childReturn("a", 2, "delivered")]),
    );
    expect(
      applyAgentControlStreamEvent(
        newer,
        receipts("delegated", 4, [childReturn("a", 1, "waiting")]),
      ),
    ).toBe(newer);
    expect(
      applyAgentControlStreamEvent(
        newer,
        receipts("delegated", 3, [childReturn("a", 2, "delivered")]),
      ),
    ).toBe(newer);
    expect(
      applyAgentControlStreamEvent(
        EMPTY_AGENT_CONTROL_QUEUE_STATE,
        receipts("delegated", 3, [childReturn("a", 2, "delivered")]),
      ),
    ).toBe(EMPTY_AGENT_CONTROL_QUEUE_STATE);
  });

  it("names an unheld proposal for an authoritative read instead of guessing it", () => {
    const unheld = receipts("elsewhere", 5, [childReturn("z", 1, "delivered")]);
    expect(applyAgentControlStreamEvent(hydrated, unheld)).toBe(hydrated);
    expect(agentControlReceiptReconcileTarget(hydrated, unheld)).toBe("elsewhere");
    expect(
      agentControlReceiptReconcileTarget(
        hydrated,
        receipts("delegated", 5, [childReturn("a", 1, "waiting")]),
      ),
    ).toBeNull();
    // Before the first snapshot the snapshot covers it.
    expect(agentControlReceiptReconcileTarget(EMPTY_AGENT_CONTROL_QUEUE_STATE, unheld)).toBeNull();
  });
});

const queued = (id: string, kind: string, status = "pending-user-approval") =>
  ({ proposalId: id, status, plan: { kind } }) as unknown as AgentControlProposal;

describe("runs waiting for approval", () => {
  it("counts automation runs still pending, on the given devices only", () => {
    const queues = {
      "env-local": {
        proposalsById: {
          a: queued("a", "automationRun"),
          b: queued("b", "automationRun", "expired"),
          c: queued("c", "createAutomation"),
        },
      },
      "env-studio": { proposalsById: { d: queued("d", "automationRun") } },
      "env-gone": { proposalsById: { e: queued("e", "automationRun") } },
    };
    expect(waitingAutomationRunCount(queues, ["env-local", "env-studio"])).toBe(2);
    expect(waitingAutomationRunCount(queues, [])).toBe(0);
  });

  it("leaves schedule changes to the dialog: they are proposed, not runs", () => {
    expect(isWaitingAutomationRun(queued("x", "updateAutomation"))).toBe(false);
    expect(isWaitingAutomationRun(queued("y", "automationRun", "approved"))).toBe(false);
  });
});
