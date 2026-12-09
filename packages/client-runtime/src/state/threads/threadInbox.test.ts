import { scopedProjectKey, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  WorktreeId,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadInbox,
  createThreadWorktreeResolver,
  deriveThreadSnoozeEligibility,
  isThreadOnHiddenShelf,
  resolveThreadHideAvailability,
  resolveThreadLifecycleAvailability,
  resolveThreadReferenceCopyTarget,
  resolveThreadWorkspacePullRequestLink,
  scopedInboxWorktreeKey,
  threadInboxConnectionBlocker,
  type BuildThreadInboxInput,
  type ThreadInboxDraftSummary,
  type ThreadInboxEnvironment,
} from "./threadInbox.ts";
import type { Project, SidebarThreadSummary, SidebarWorktreeSummary } from "./types.ts";

const environmentA = EnvironmentId.make("environment-a");
const environmentB = EnvironmentId.make("environment-b");
const projectId = ProjectId.make("project-1");
const worktreeId = WorktreeId.make("worktree-1");
const nowMs = Date.parse("2026-07-31T12:00:00.000Z");

function makeEnvironment(
  environmentId: EnvironmentId,
  overrides: Partial<ThreadInboxEnvironment> = {},
): ThreadInboxEnvironment {
  return {
    environmentId,
    label: environmentId === environmentA ? "Local" : "Remote",
    threadSettlementSupported: true,
    connected: true,
    mutationReady: true,
    shellCurrent: true,
    ...overrides,
  };
}

function makeProject(environmentId: EnvironmentId): Project {
  return {
    id: projectId,
    environmentId,
    name: environmentId === environmentA ? "Alpha" : "Beta",
    cwd: `/tmp/${environmentId}`,
    defaultModelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    createdAt: "2026-07-31T00:00:00.000Z",
    updatedAt: "2026-07-31T00:00:00.000Z",
    scripts: [],
  };
}

function makeThread(
  environmentId: EnvironmentId,
  threadId: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.make(threadId),
    environmentId,
    projectId,
    title: threadId,
    interactionMode: "default",
    tokenMode: "balanced",
    session: null,
    createdAt: "2026-07-31T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    updatedAt: "2026-07-31T00:00:00.000Z",
    latestTurn: null,
    branch: null,
    worktreePath: null,
    worktreeId: null,
    manualStatusBucket: null,
    manualPosition: 0,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  };
}

function makeWorktree(
  environmentId: EnvironmentId,
  overrides: Partial<SidebarWorktreeSummary> = {},
): SidebarWorktreeSummary {
  return {
    id: worktreeId,
    environmentId,
    projectId,
    title: "Feature",
    branch: "feature/inbox",
    worktreePath: `/tmp/${environmentId}/worktree`,
    origin: "pr",
    prNumber: 42,
    issueNumber: null,
    prTitle: "Inbox",
    issueTitle: null,
    prState: "open",
    prIsDraft: false,
    issueState: null,
    workItemProvider: null,
    workItemKey: null,
    workItemTitle: null,
    workItemState: null,
    workItemStateName: null,
    workItemUrl: null,
    createdAt: "2026-07-31T00:00:00.000Z",
    updatedAt: "2026-07-31T01:00:00.000Z",
    archivedAt: null,
    manualPosition: 0,
    ...overrides,
  };
}

function baseInput(overrides: Partial<BuildThreadInboxInput> = {}): BuildThreadInboxInput {
  return {
    projects: [makeProject(environmentA), makeProject(environmentB)],
    worktrees: [],
    threads: [],
    environments: [makeEnvironment(environmentA), makeEnvironment(environmentB)],
    nowMs,
    ...overrides,
  };
}

describe("thread inbox", () => {
  it("builds one global inbox while keeping identical worktree IDs environment-scoped", () => {
    const threadA = makeThread(environmentA, "thread-a", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
    });
    const threadB = makeThread(environmentB, "thread-b", {
      worktreeId,
      worktreePath: `/tmp/${environmentB}/worktree`,
    });
    const inbox = buildThreadInbox(
      baseInput({
        worktrees: [
          makeWorktree(environmentA, {
            prState: "merged",
            updatedAt: "2026-07-31T10:00:00.000Z",
          }),
          makeWorktree(environmentB, { prState: "open" }),
        ],
        threads: [threadA, threadB],
      }),
    );

    expect(inbox.active.map((entry) => entry.key)).toEqual([
      scopedThreadKey({ environmentId: environmentB, threadId: threadB.id }),
    ]);
    expect(inbox.settled.map((entry) => entry.key)).toEqual([
      scopedThreadKey({ environmentId: environmentA, threadId: threadA.id }),
    ]);
    expect(inbox.settled[0]?.worktree?.environmentId).toBe(environmentA);
  });

  it("keeps unsupported environment rows active and mutation-disabled", () => {
    const thread = makeThread(environmentB, "thread-unsupported", {
      settledOverride: "settled",
      settledAt: "2026-07-31T10:00:00.000Z",
    });
    const inbox = buildThreadInbox(
      baseInput({
        environments: [
          makeEnvironment(environmentB, {
            threadSettlementSupported: false,
          }),
        ],
        threads: [thread],
      }),
    );

    expect(inbox.active[0]?.thread).toBe(thread);
    expect(inbox.active[0]?.lifecycle.settlementBlocker).toBe("unsupported");
    expect(inbox.active[0]?.mutationBlocker).toBe("unsupported");
    expect(inbox.settled).toEqual([]);
  });

  describe("an environment whose capabilities are unknown", () => {
    const settledByHand = makeThread(environmentB, "thread-settled-by-hand", {
      settledOverride: "settled",
      settledAt: "2026-07-31T10:00:00.000Z",
      latestUserMessageAt: "2026-07-31T09:00:00.000Z",
    });
    const idle = makeThread(environmentB, "thread-idle", {
      latestUserMessageAt: "2026-07-20T12:00:00.000Z",
      updatedAt: "2026-07-20T12:00:00.000Z",
    });
    const recent = makeThread(environmentB, "thread-recent", {
      latestUserMessageAt: "2026-07-31T11:00:00.000Z",
      snoozedUntil: "2026-08-01T12:00:00.000Z",
      snoozedAt: "2026-07-31T11:30:00.000Z",
    });
    const unknownInbox = (overrides: Partial<ThreadInboxEnvironment> = {}) =>
      buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          environments: [
            makeEnvironment(environmentB, {
              threadSettlementSupported: "unknown",
              threadSnoozeSupported: "unknown",
              ...overrides,
            }),
          ],
          threads: [settledByHand, idle, recent],
        }),
      );

    it("classifies by what the node recorded", () => {
      const inbox = unknownInbox({ connected: false, mutationReady: false, shellCurrent: false });

      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([settledByHand.id, idle.id]);
      expect(inbox.snoozed.map((entry) => entry.thread?.id)).toEqual([recent.id]);
      expect(inbox.active).toEqual([]);
    });

    it("allows no settlement or snooze change, even while connected", () => {
      for (const inbox of [
        unknownInbox({ connected: false, mutationReady: false, shellCurrent: false }),
        unknownInbox(),
        unknownInbox({ threadSnoozeSupported: true }),
      ]) {
        for (const entry of [...inbox.settled, ...inbox.snoozed]) {
          expect(entry.mutationEnabled).toBe(false);
          expect(entry.canSnooze).toBe(false);
        }
      }
      expect(unknownInbox().settled[0]?.mutationBlocker).toBe("shell-stale");
      expect(
        unknownInbox({ connected: false, mutationReady: false, shellCurrent: false }).settled[0]
          ?.mutationBlocker,
      ).toBe("disconnected");
    });

    it("is how a thread of an environment missing from the list is classified", () => {
      const inbox = buildThreadInbox(
        baseInput({ autoSettleAfterDays: 7, environments: [], threads: [settledByHand] }),
      );

      expect(inbox.settled[0]).toMatchObject({
        environment: { threadSettlementSupported: "unknown" },
        mutationEnabled: false,
        mutationBlocker: "disconnected",
      });
    });
  });

  it("automatically settles merged and closed PRs, then reopens them with the PR", () => {
    const thread = makeThread(environmentA, "thread-pr", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
    });
    const merged = buildThreadInbox(
      baseInput({
        threads: [thread],
        worktrees: [makeWorktree(environmentA, { prState: "merged" })],
      }),
    );
    const closed = buildThreadInbox(
      baseInput({
        threads: [thread],
        worktrees: [makeWorktree(environmentA, { prState: "closed" })],
      }),
    );
    const reopened = buildThreadInbox(
      baseInput({
        threads: [thread],
        worktrees: [makeWorktree(environmentA, { prState: "open" })],
      }),
    );

    expect(merged.settled).toHaveLength(1);
    expect(closed.settled).toHaveLength(1);
    expect(reopened.active).toHaveLength(1);
    expect(reopened.settled).toEqual([]);
  });

  it("judges each thread by its own pull request when the workspace carried several", () => {
    const link = (number: number, state: "open" | "merged", linkedAt: string) => ({
      number,
      title: `PR ${number}`,
      url: null,
      state,
      isDraft: false,
      terminalAt: state === "merged" ? "2026-07-31T06:00:00.000Z" : null,
      headRefName: "feature",
      baseRefName: "main",
      source: "created" as const,
      linkedAt,
      dismissedAt: null,
    });
    const worktree = makeWorktree(environmentA, {
      prNumber: 677,
      prState: "open",
      prTerminalAt: null,
      pullRequests: [
        link(675, "merged", "2026-07-31T02:00:00.000Z"),
        link(677, "open", "2026-07-31T08:00:00.000Z"),
      ],
    });
    const shipped = makeThread(environmentA, "thread-shipped", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
      createdAt: "2026-07-31T01:00:00.000Z",
      latestUserMessageAt: "2026-07-31T01:30:00.000Z",
    });
    const followUp = makeThread(environmentA, "thread-follow-up", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
      createdAt: "2026-07-31T09:00:00.000Z",
      latestUserMessageAt: "2026-07-31T09:30:00.000Z",
    });
    const inbox = buildThreadInbox(
      baseInput({ threads: [shipped, followUp], worktrees: [worktree] }),
    );
    expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([shipped.id]);
    expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([followUp.id]);
    expect(inbox.active[0]?.lifecycle.settlementBlocker ?? null).toBeNull();
  });

  it("auto-settles from activity time, protects open PRs, and exposes one next boundary", () => {
    const inactive = makeThread(environmentA, "thread-inactive", {
      latestUserMessageAt: "2026-07-23T12:00:00.000Z",
      updatedAt: "2026-07-31T11:59:00.000Z",
    });
    const future = makeThread(environmentA, "thread-future", {
      latestUserMessageAt: "2026-07-30T12:00:00.000Z",
    });
    const openPr = makeThread(environmentA, "thread-open-pr", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
      latestUserMessageAt: "2026-07-23T12:00:00.000Z",
    });
    const inbox = buildThreadInbox(
      baseInput({
        autoSettleAfterDays: 7,
        threads: [inactive, future, openPr],
        worktrees: [makeWorktree(environmentA, { prState: "open" })],
      }),
    );

    expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([inactive.id]);
    expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([future.id, openPr.id]);
    expect(inbox.nextSettlementEvaluationAtMs).toBe(Date.parse("2026-08-06T12:00:00.000Z"));
    expect(inbox.settled[0]?.lifecycle.effectiveSettlementTimestamp).toBe(
      "2026-07-30T12:00:00.000Z",
    );
  });

  describe("each node's own auto-settle rule", () => {
    // Both last active eight days before now.
    const eightDaysIdle = { latestUserMessageAt: "2026-07-23T12:00:00.000Z" };

    it("classifies each environment's threads by its own node's rule", () => {
      const onA = makeThread(environmentA, "thread-a", eightDaysIdle);
      const onB = makeThread(environmentB, "thread-b", eightDaysIdle);
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 30,
          environments: [
            makeEnvironment(environmentA, { autoSettleAfterDays: 7 }),
            makeEnvironment(environmentB, { autoSettleAfterDays: 14 }),
          ],
          threads: [onA, onB],
        }),
      );

      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([onA.id]);
      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([onB.id]);
    });

    it("keeps a node's Off rule off, whatever this client's rule is", () => {
      const thread = makeThread(environmentA, "thread-a", eightDaysIdle);
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 1,
          environments: [makeEnvironment(environmentA, { autoSettleAfterDays: null })],
          threads: [thread],
        }),
      );
      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([thread.id]);
      expect(inbox.nextSettlementEvaluationAtMs).toBeNull();
    });

    it("falls back to this client's rule for a node that states none", () => {
      const thread = makeThread(environmentA, "thread-a", eightDaysIdle);
      const settled = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          environments: [makeEnvironment(environmentA)],
          threads: [thread],
        }),
      );
      expect(settled.settled.map((entry) => entry.thread?.id)).toEqual([thread.id]);
      const active = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 14,
          environments: [makeEnvironment(environmentA, { autoSettleAfterDays: undefined })],
          threads: [thread],
        }),
      );
      expect(active.active.map((entry) => entry.thread?.id)).toEqual([thread.id]);
    });

    it("schedules the next evaluation at the earliest boundary across environments", () => {
      const recent = { latestUserMessageAt: "2026-07-30T12:00:00.000Z" };
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 1,
          environments: [
            makeEnvironment(environmentA, { autoSettleAfterDays: 14 }),
            makeEnvironment(environmentB, { autoSettleAfterDays: 3 }),
          ],
          threads: [
            makeThread(environmentA, "thread-a", recent),
            makeThread(environmentB, "thread-b", recent),
          ],
        }),
      );
      expect(inbox.active).toHaveLength(2);
      expect(inbox.nextSettlementEvaluationAtMs).toBe(Date.parse("2026-08-02T12:00:00.000Z"));
    });
  });

  describe("automatic settlement signals", () => {
    const staleActivity = {
      latestUserMessageAt: "2026-07-20T12:00:00.000Z",
      updatedAt: "2026-07-20T12:00:00.000Z",
    };

    it("keeps a pinned thread active past the inactivity boundary", () => {
      const pinned = makeThread(environmentA, "thread-pinned", staleActivity);
      const unpinned = makeThread(environmentA, "thread-unpinned", staleActivity);
      const pinnedKey = scopedThreadKey({ environmentId: environmentA, threadId: pinned.id });
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          threads: [pinned, unpinned],
          pinnedThreadKeys: [pinnedKey],
        }),
      );

      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([pinned.id]);
      expect(inbox.active[0]).toMatchObject({
        pinned: true,
        lifecycle: { autoSettlementBlocker: "pinned", settlementBlocker: null },
      });
      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([unpinned.id]);
      expect(inbox.settled[0]?.lifecycle.autoSettlementBlocker).toBeNull();
    });

    it("keeps live agent work active and lets watch loops settle", () => {
      const working = makeThread(environmentA, "thread-working", {
        ...staleActivity,
        backgroundLiveness: "working",
      });
      const monitoring = makeThread(environmentA, "thread-monitoring", {
        ...staleActivity,
        backgroundLiveness: "monitoring",
      });
      const inbox = buildThreadInbox(
        baseInput({ autoSettleAfterDays: 7, threads: [working, monitoring] }),
      );

      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([working.id]);
      expect(inbox.active[0]?.lifecycle.autoSettlementBlocker).toBe("background-work");
      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([monitoring.id]);
    });

    it("keeps a thread the node watches a pull request for active, even past a merge", () => {
      const watching = {
        active: [
          {
            watchId: "github.com/o/r#42",
            number: 42,
            url: "https://github.com/o/r/pull/42",
            worktreeId,
            startedAt: "2026-07-20T12:00:00.000Z",
            startedBy: "agent" as const,
            news: true,
            autoFix: null,
            headSha: null,
            failingChecks: 0,
            passed: false,
            conflicting: false,
            delivering: false,
            lastChangeAt: null,
          },
        ],
        ended: [],
      };
      const watched = makeThread(environmentA, "thread-watched", {
        ...staleActivity,
        worktreeId,
        pullRequestWatches: watching,
      });
      const ended = makeThread(environmentA, "thread-watch-ended", {
        ...staleActivity,
        pullRequestWatches: {
          active: [],
          ended: [
            {
              watchId: "github.com/o/r#42",
              number: 42,
              reason: "unwatched",
              endedAt: "2026-07-21T12:00:00.000Z",
            },
          ],
        },
      });
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          threads: [watched, ended],
          worktrees: [
            makeWorktree(environmentA, {
              prState: "merged",
              prTerminalAt: "2026-07-21T09:00:00.000Z",
            }),
          ],
        }),
      );

      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([watched.id]);
      expect(inbox.active[0]?.lifecycle).toMatchObject({
        autoSettlementBlocker: "pull-request-watch",
        settlementBlocker: null,
      });
      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([ended.id]);
    });

    it("keeps a thread the node runs a command watch for active", () => {
      const watched = makeThread(environmentA, "thread-command-watched", {
        ...staleActivity,
        commandWatchCount: 2,
      });
      const quiet = makeThread(environmentA, "thread-quiet", staleActivity);
      const inbox = buildThreadInbox(
        baseInput({ autoSettleAfterDays: 7, threads: [watched, quiet] }),
      );

      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([watched.id]);
      expect(inbox.active[0]?.lifecycle.autoSettlementBlocker).toBe("command-watch");
      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([quiet.id]);
    });

    it("keeps a PR worktree whose state is unknown active", () => {
      const thread = makeThread(environmentA, "thread-unknown-pr", {
        ...staleActivity,
        worktreeId,
      });
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          threads: [thread],
          worktrees: [makeWorktree(environmentA, { prNumber: 42, prState: null })],
        }),
      );

      expect(inbox.active[0]?.lifecycle.autoSettlementBlocker).toBe("pull-request-unknown");
      expect(inbox.settled).toEqual([]);
      expect(inbox.nextSettlementEvaluationAtMs).toBeNull();
    });

    it("does not settle a merged PR that closed before later activity, and schedules inactivity", () => {
      const thread = makeThread(environmentA, "thread-merged-earlier", {
        worktreeId,
        latestUserMessageAt: "2026-07-31T10:00:00.000Z",
      });
      const inbox = buildThreadInbox(
        baseInput({
          autoSettleAfterDays: 7,
          threads: [thread],
          worktrees: [
            makeWorktree(environmentA, {
              prState: "merged",
              prTerminalAt: "2026-07-31T09:00:00.000Z",
            }),
          ],
        }),
      );

      expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([thread.id]);
      expect(inbox.active[0]?.lifecycle.autoSettlementBlocker).toBeNull();
      expect(inbox.nextSettlementEvaluationAtMs).toBe(Date.parse("2026-08-07T10:00:00.000Z"));
    });

    it("settles a merged PR that closed after the last activity at its close time", () => {
      const thread = makeThread(environmentA, "thread-merged-later", {
        worktreeId,
        latestUserMessageAt: "2026-07-31T10:00:00.000Z",
      });
      const inbox = buildThreadInbox(
        baseInput({
          threads: [thread],
          worktrees: [
            makeWorktree(environmentA, {
              prState: "merged",
              prTerminalAt: "2026-07-31T11:00:00.000Z",
            }),
          ],
        }),
      );

      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([thread.id]);
      expect(inbox.settled[0]?.lifecycle.effectiveSettlementTimestamp).toBe(
        "2026-07-31T11:00:00.000Z",
      );
    });

    it("keeps the legacy merged rule when the server omits prTerminalAt", () => {
      const thread = makeThread(environmentA, "thread-legacy-merged", {
        worktreeId,
        latestUserMessageAt: "2026-07-31T10:00:00.000Z",
      });
      const inbox = buildThreadInbox(
        baseInput({
          threads: [thread],
          worktrees: [makeWorktree(environmentA, { prState: "merged" })],
        }),
      );

      expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([thread.id]);
    });
  });

  it("excludes archived threads and worktrees before applying filters", () => {
    const archivedThread = makeThread(environmentA, "thread-archived", {
      archivedAt: "2026-07-31T10:00:00.000Z",
    });
    const archivedWorktreeThread = makeThread(environmentA, "thread-worktree-archived", {
      worktreeId,
    });
    const visible = makeThread(environmentB, "thread-visible");
    const inbox = buildThreadInbox(
      baseInput({
        threads: [archivedThread, archivedWorktreeThread, visible],
        worktrees: [
          makeWorktree(environmentA, {
            archivedAt: "2026-07-31T10:00:00.000Z",
          }),
        ],
        filters: { environmentIds: [environmentA] },
      }),
    );

    expect(inbox.active).toEqual([]);
    expect(inbox.settled).toEqual([]);
    expect(inbox.excludedCount).toBe(2);
  });

  it("keeps queue and delivery-unknown rows active", () => {
    const queued = makeThread(environmentA, "thread-queued", {
      settledOverride: "settled",
      settledAt: "2026-07-31T09:00:00.000Z",
    });
    const unknown = makeThread(environmentA, "thread-unknown", {
      settledOverride: "settled",
      settledAt: "2026-07-31T09:00:00.000Z",
    });
    const queuedKey = scopedThreadKey({
      environmentId: environmentA,
      threadId: queued.id,
    });
    const unknownKey = scopedThreadKey({
      environmentId: environmentA,
      threadId: unknown.id,
    });
    const inbox = buildThreadInbox(
      baseInput({
        threads: [queued, unknown],
        localQueuedThreadKeys: new Set([queuedKey]),
        deliveryUnknownThreadKeys: new Set([unknownKey]),
      }),
    );

    expect(inbox.active.map((entry) => entry.lifecycle.settlementBlocker).toSorted()).toEqual([
      "delivery-unknown",
      "local-queue",
    ]);
    expect(inbox.settled).toEqual([]);
  });

  it("treats an actionable proposed plan as pending input", () => {
    const thread = makeThread(environmentA, "thread-plan", {
      hasActionableProposedPlan: true,
      interactionMode: "plan",
      latestTurn: {
        turnId: TurnId.make("plan-turn"),
        state: "completed",
        requestedAt: "2026-07-01T00:00:00.000Z",
        startedAt: "2026-07-01T00:00:00.000Z",
        completedAt: "2026-07-01T00:00:01.000Z",
        assistantMessageId: null,
      },
      latestUserMessageAt: "2026-07-01T00:00:00.000Z",
    });
    const inbox = buildThreadInbox(baseInput({ threads: [thread], autoSettleAfterDays: 7 }));

    expect(inbox.active[0]?.lifecycle.settlementBlocker).toBe("pending-user-input");
    expect(inbox.settled).toEqual([]);
  });

  it("keeps local drafts active and removes them once their promoted thread exists", () => {
    const realThread = makeThread(environmentA, "thread-real");
    const promotedTo = {
      environmentId: environmentA,
      threadId: realThread.id,
    };
    const draft: ThreadInboxDraftSummary = {
      environmentId: environmentA,
      threadId: ThreadId.make("thread-draft"),
      projectId,
      title: "Draft",
      createdAt: "2026-07-31T11:00:00.000Z",
      branch: null,
      worktreePath: null,
      promotedTo,
    };
    const beforePromotion = buildThreadInbox(baseInput({ drafts: [draft] }));
    const afterPromotion = buildThreadInbox(baseInput({ drafts: [draft], threads: [realThread] }));

    expect(beforePromotion.active).toHaveLength(1);
    expect(beforePromotion.active[0]).toMatchObject({
      isDraft: true,
      mutationEnabled: false,
      mutationBlocker: "client-draft",
    });
    expect(afterPromotion.active).toHaveLength(1);
    expect(afterPromotion.active[0]?.thread).toBe(realThread);
  });

  it("uses stable active ordering and settlement-time ordering", () => {
    const oldest = makeThread(environmentA, "thread-old", {
      createdAt: "2026-07-31T01:00:00.000Z",
    });
    const newest = makeThread(environmentA, "thread-new", {
      createdAt: "2026-07-31T03:00:00.000Z",
      updatedAt: "2026-07-31T11:59:00.000Z",
    });
    const pinned = makeThread(environmentB, "thread-pinned", {
      createdAt: "2026-07-31T00:00:00.000Z",
    });
    const settledEarly = makeThread(environmentA, "thread-settled-early", {
      settledOverride: "settled",
      settledAt: "2026-07-31T08:00:00.000Z",
    });
    const settledLate = makeThread(environmentA, "thread-settled-late", {
      settledOverride: "settled",
      settledAt: "2026-07-31T10:00:00.000Z",
    });
    const pinnedKey = scopedThreadKey({
      environmentId: pinned.environmentId,
      threadId: pinned.id,
    });
    const inbox = buildThreadInbox(
      baseInput({
        threads: [oldest, newest, pinned, settledEarly, settledLate],
        pinnedThreadKeys: [pinnedKey],
      }),
    );

    expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([
      pinned.id,
      newest.id,
      oldest.id,
    ]);
    expect(inbox.settled.map((entry) => entry.thread?.id)).toEqual([
      settledLate.id,
      settledEarly.id,
    ]);
  });

  it("composes filters while retaining the currently routed settled row", () => {
    const settled = makeThread(environmentA, "thread-current", {
      title: "Needle",
      settledOverride: "settled",
      settledAt: "2026-07-31T10:00:00.000Z",
      worktreeId,
    });
    const key = scopedThreadKey({
      environmentId: settled.environmentId,
      threadId: settled.id,
    });
    const inbox = buildThreadInbox(
      baseInput({
        threads: [settled],
        worktrees: [makeWorktree(environmentA)],
        currentThreadKey: key,
        filters: {
          environmentIds: [environmentB],
          projectKeys: [
            scopedProjectKey({
              environmentId: environmentB,
              projectId,
            }),
          ],
          worktreeKeys: [scopedInboxWorktreeKey(environmentB, worktreeId)],
          text: "not present",
        },
      }),
    );

    expect(inbox.settled).toHaveLength(1);
    expect(inbox.settled[0]).toMatchObject({ key, current: true });
  });

  it("finds chat threads by the No project label they are listed under", () => {
    const chatProjectId = ProjectId.make("chat-project");
    const chatProject: Project = {
      ...makeProject(environmentA),
      id: chatProjectId,
      kind: "chat",
      name: "Plan a trip",
      cwd: "/home/me/.ryco/chats/plan-a-trip",
    };
    const chat = makeThread(environmentA, "chat-thread", {
      projectId: chatProjectId,
      title: "Plan a trip",
    });
    const regular = makeThread(environmentA, "regular-thread", { title: "Fix the build" });
    const search = (text: string) =>
      buildThreadInbox(
        baseInput({
          projects: [makeProject(environmentA), chatProject],
          threads: [chat, regular],
          filters: { text },
        }),
      ).active.map((entry) => entry.thread?.id);

    expect(search("no project")).toEqual([chat.id]);
    expect(search("  No Proj ")).toEqual([chat.id]);
    // A regular project still matches by its own name, never by the chat label.
    expect(search("alpha")).toEqual([regular.id]);
  });

  it("keeps threads a message search found, within the other filters", () => {
    const found = makeThread(environmentA, "found-thread", { title: "Fix the build" });
    const other = makeThread(environmentA, "other-thread", { title: "Write docs" });
    const elsewhere = makeThread(environmentB, "elsewhere-thread", { title: "Ship it" });
    const keys = new Set(
      [found, elsewhere].map((thread) =>
        scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    const inbox = buildThreadInbox(
      baseInput({
        threads: [found, other, elsewhere],
        filters: { text: "flaky test", textMatchedKeys: keys, environmentIds: [environmentA] },
      }),
    );
    expect(inbox.active.map((entry) => entry.thread?.id)).toEqual([found.id]);
  });

  it("keeps threads carrying every filter tag, and finds tags by text", () => {
    const client = makeThread(environmentA, "client-thread", { tags: ["Client", "demo"] });
    const demo = makeThread(environmentA, "demo-thread", { tags: ["demo"] });
    const untagged = makeThread(environmentA, "untagged-thread");
    const ids = (filters: BuildThreadInboxInput["filters"]) =>
      buildThreadInbox(baseInput({ threads: [client, demo, untagged], filters }))
        .active.map((entry) => entry.thread?.id)
        .toSorted();

    expect(ids({ tags: ["client"] })).toEqual([client.id]);
    expect(ids({ tags: ["DEMO"] })).toEqual([client.id, demo.id].toSorted());
    expect(ids({ tags: ["client", "missing"] })).toEqual([]);
    expect(ids({ text: "clie" })).toEqual([client.id]);
  });
});

describe("thread inbox connection rule", () => {
  it("blocks a change until the node is connected, current and writable", () => {
    const ready = { connected: true, shellCurrent: true, mutationReady: true };
    expect(threadInboxConnectionBlocker(ready)).toBeNull();
    expect(threadInboxConnectionBlocker({ ...ready, connected: false })).toBe("disconnected");
    expect(threadInboxConnectionBlocker({ ...ready, shellCurrent: false })).toBe("shell-stale");
    expect(threadInboxConnectionBlocker({ ...ready, mutationReady: false })).toBe("read-only");
  });
});

describe("inbox search by pull request", () => {
  it("finds a thread by its workspace's pull request number, repository reference or URL", () => {
    const worktree = makeWorktree(environmentA, {
      pullRequests: [
        {
          number: 675,
          title: "Ship the inbox",
          url: "https://github.com/acme/app/pull/675",
          state: "open",
          isDraft: false,
          terminalAt: null,
          headRefName: "feature",
          baseRefName: "main",
          source: "created",
          linkedAt: "2026-07-31T02:00:00.000Z",
          dismissedAt: null,
        },
      ],
    });
    const linked = makeThread(environmentA, "linked", {
      worktreeId,
      worktreePath: `/tmp/${environmentA}/worktree`,
      title: "Inbox work",
    });
    const other = makeThread(environmentA, "other", { title: "Unrelated" });
    const search = (text: string) =>
      buildThreadInbox(
        baseInput({ threads: [linked, other], worktrees: [worktree], filters: { text } }),
      ).active.map((entry) => entry.thread?.id);

    expect(search("#675")).toEqual([linked.id]);
    expect(search("acme/app#675")).toEqual([linked.id]);
    expect(search("https://github.com/acme/app/pull/675")).toEqual([linked.id]);
    expect(search("ship the inbox")).toEqual([linked.id]);
    expect(search("#676")).toEqual([]);

    // Other lists find the same workspace by id or, without one, by checkout path.
    const worktreeOf = createThreadWorktreeResolver([worktree]);
    expect(worktreeOf(linked)?.id).toBe(worktree.id);
    expect(worktreeOf({ ...linked, worktreeId: null })?.id).toBe(worktree.id);
    expect(worktreeOf(other)).toBeNull();
  });
});

describe("snoozed inbox entries", () => {
  const until = "2026-07-31T13:00:00.000Z";
  const since = "2026-07-31T11:00:00.000Z";
  const build = (overrides: Partial<BuildThreadInboxInput> = {}) =>
    buildThreadInbox({
      projects: [],
      worktrees: [],
      threads: [
        makeThread(environmentA, "snoozed", {
          snoozedAt: since,
          snoozedUntil: until,
          settledOverride: "active",
        }),
      ],
      environments: [makeEnvironment(environmentA, { threadSnoozeSupported: true })],
      nowMs,
      ...overrides,
    });
  it("keeps pins on snoozed rows and schedules the next wake", () => {
    const key = scopedThreadKey({
      environmentId: environmentA,
      threadId: ThreadId.make("snoozed"),
    });
    const inbox = build({ pinnedThreadKeys: [key] });
    expect(inbox.active).toHaveLength(0);
    expect(inbox.snoozed[0]).toMatchObject({ pinned: true, canSnooze: true });
    expect(inbox.nextSettlementEvaluationAtMs).toBe(Date.parse(until));
    const awake = build({ nowMs: Date.parse(until), pinnedThreadKeys: [key] });
    expect(awake.snoozed).toHaveLength(0);
    expect(awake.active[0]?.pinned).toBe(true);
  });
  it.each([
    { threadSnoozeSupported: false },
    { mutationReady: false },
    { shellCurrent: false },
    { connected: false },
  ])("gates mutation for %j", (environment) => {
    expect(
      build({
        environments: [
          makeEnvironment(environmentA, { threadSnoozeSupported: true, ...environment }),
        ],
      }).snoozed[0]?.canSnooze,
    ).toBe(false);
  });
  it("never suppresses pending requests or local undelivered work", () => {
    const thread = makeThread(environmentA, "snoozed", {
      snoozedAt: since,
      snoozedUntil: until,
      hasPendingApprovals: true,
    });
    expect(build({ threads: [thread] }).snoozed).toHaveLength(0);
    const key = scopedThreadKey({ environmentId: environmentA, threadId: thread.id });
    const inbox = build({ localQueuedThreadKeys: [key] });
    expect(inbox.snoozed).toHaveLength(0);
    expect(inbox.active[0]?.canSnooze).toBe(false);
  });
});

describe("deriveThreadSnoozeEligibility", () => {
  it("is blocked by a locally queued message, like the inbox", () => {
    const thread = makeThread(environmentA, "thread-snooze", {
      latestUserMessageAt: "2026-07-31T10:00:00.000Z",
    });
    const environment = makeEnvironment(environmentA);
    expect(
      deriveThreadSnoozeEligibility({ thread, environment, hasLocalQueuedMessage: false, nowMs })
        .canSnooze,
    ).toBe(true);
    expect(
      deriveThreadSnoozeEligibility({ thread, environment, hasLocalQueuedMessage: true, nowMs }),
    ).toEqual({ canSnooze: false, blocker: "local-queue" });
  });

  it("allows snoozing only on a node that stated settlement support", () => {
    const thread = makeThread(environmentA, "thread-snooze", {
      latestUserMessageAt: "2026-07-31T10:00:00.000Z",
    });
    expect(
      deriveThreadSnoozeEligibility({
        thread,
        environment: { threadSettlementSupported: "unknown" },
        hasLocalQueuedMessage: false,
        nowMs,
      }),
    ).toEqual({ canSnooze: false, blocker: "unsupported" });
  });
});

describe("thread lifecycle availability", () => {
  const completedTurn = {
    turnId: TurnId.make("turn-1"),
    state: "completed" as const,
    requestedAt: "2026-07-31T10:00:00.000Z",
    startedAt: "2026-07-31T10:00:00.000Z",
    completedAt: "2026-07-31T10:05:00.000Z",
    assistantMessageId: null,
  };
  const idle = (overrides: Partial<SidebarThreadSummary> = {}) =>
    makeThread(environmentA, "thread-idle", {
      latestUserMessageAt: "2026-07-31T10:00:00.000Z",
      latestTurn: completedTurn,
      ...overrides,
    });
  const running = idle({
    session: {
      provider: ProviderDriverKind.make("codex"),
      status: "running",
      orchestrationStatus: "running",
      activeTurnId: TurnId.make("turn-2"),
      createdAt: "2026-07-31T11:00:00.000Z",
      updatedAt: "2026-07-31T11:00:00.000Z",
    },
    latestTurn: {
      ...completedTurn,
      turnId: TurnId.make("turn-2"),
      state: "running",
      completedAt: null,
    },
  });
  const snoozed = idle({
    snoozedAt: "2026-07-31T11:00:00.000Z",
    snoozedUntil: "2026-07-31T13:00:00.000Z",
  });
  const key = scopedThreadKey({
    environmentId: environmentA,
    threadId: ThreadId.make("thread-idle"),
  });
  const availabilityOf = (
    thread: SidebarThreadSummary,
    environment: Partial<ThreadInboxEnvironment> = {},
    overrides: Partial<BuildThreadInboxInput> = {},
  ) => {
    const inbox = buildThreadInbox(
      baseInput({
        threads: [thread],
        environments: [
          makeEnvironment(environmentA, { threadSnoozeSupported: true, ...environment }),
        ],
        ...overrides,
      }),
    );
    const [entry] = [...inbox.active, ...inbox.settled, ...inbox.snoozed];
    return resolveThreadLifecycleAvailability(entry!);
  };

  it("allows every action on an idle thread of a ready node", () => {
    expect(availabilityOf(idle())).toEqual({
      settle: { enabled: true, blocker: null, settled: false },
      snooze: { enabled: true, blocker: null, snoozedUntil: null },
      archive: { enabled: true, blocker: null },
      markUnread: { enabled: true, blocker: null },
    });
  });

  it("describes the toggle: Move to Active once settled, Unsnooze once snoozed", () => {
    expect(
      availabilityOf(idle({ settledOverride: "settled", settledAt: "2026-07-31T11:00:00.000Z" }))
        .settle,
    ).toEqual({ enabled: true, blocker: null, settled: true });
    expect(availabilityOf(snoozed).snooze).toEqual({
      enabled: true,
      blocker: null,
      snoozedUntil: "2026-07-31T13:00:00.000Z",
    });
    // Waking needs only Snooze on the node; snoozing needs settlement too.
    expect(availabilityOf(snoozed, { threadSettlementSupported: "unknown" }).snooze.enabled).toBe(
      true,
    );
    expect(availabilityOf(idle(), { threadSettlementSupported: "unknown" }).snooze.blocker).toBe(
      "shell-stale",
    );
    expect(availabilityOf(snoozed, { threadSnoozeSupported: false }).snooze.blocker).toBe(
      "unsupported",
    );
  });

  it("holds settle, snooze and archive while a turn runs", () => {
    expect(availabilityOf(running)).toMatchObject({
      settle: { enabled: false, blocker: "session-running" },
      snooze: { enabled: false, blocker: "session-running" },
      archive: { enabled: false, blocker: "turn-running" },
    });
  });

  it.each([
    [{ hasPendingApprovals: true }, "pending-approval"],
    [{ hasPendingUserInput: true }, "pending-user-input"],
  ] as const)("holds settle and snooze for %j", (overrides, blocker) => {
    expect(availabilityOf(idle(overrides))).toMatchObject({
      settle: { enabled: false, blocker },
      snooze: { enabled: false, blocker },
      archive: { enabled: true },
    });
  });

  it.each([
    ["localQueuedThreadKeys", "local-queue"],
    ["deliveryUnknownThreadKeys", "delivery-unknown"],
  ] as const)("holds settle and snooze for %s", (input, blocker) => {
    expect(availabilityOf(idle(), {}, { [input]: [key] })).toMatchObject({
      settle: { enabled: false, blocker },
      snooze: { enabled: false, blocker },
      archive: { enabled: true },
    });
  });

  it.each([
    [{ connected: false }, "disconnected"],
    [{ shellCurrent: false }, "shell-stale"],
    [{ mutationReady: false }, "read-only"],
  ] as const)("blocks every change through the node for %j", (environment, blocker) => {
    expect(availabilityOf(idle(), environment)).toEqual({
      settle: { enabled: false, blocker, settled: false },
      snooze: { enabled: false, blocker, snoozedUntil: null },
      archive: { enabled: false, blocker },
      // Mark unread is this client's own state.
      markUnread: { enabled: true, blocker: null },
    });
  });

  it("files a working thread on a node that supports it, instead of holding settle", () => {
    expect(availabilityOf(running, { threadTriageSupported: true }).settle).toEqual({
      enabled: true,
      blocker: null,
      settled: false,
    });
    // An older node rejects a settle while a turn runs.
    expect(availabilityOf(running, { threadTriageSupported: false }).settle.blocker).toBe(
      "session-running",
    );
    // Requests waiting on the person still hold it.
    expect(
      availabilityOf({ ...running, hasPendingApprovals: true }, { threadTriageSupported: true })
        .settle.blocker,
    ).toBe("pending-approval");
  });

  it("archives on a node without settlement or snooze", () => {
    expect(
      availabilityOf(idle(), { threadSettlementSupported: false, threadSnoozeSupported: false }),
    ).toMatchObject({
      settle: { enabled: false, blocker: "unsupported" },
      snooze: { enabled: false, blocker: "unsupported" },
      archive: { enabled: true, blocker: null },
    });
    expect(availabilityOf(idle(), { threadSnoozeSupported: false }).snooze.blocker).toBe(
      "unsupported",
    );
  });

  it("needs a conversation to archive and a completed turn to mark unread", () => {
    expect(availabilityOf(idle({ latestUserMessageAt: null, latestTurn: null }))).toMatchObject({
      archive: { enabled: false, blocker: "no-conversation" },
      markUnread: { enabled: false, blocker: "no-completed-turn" },
    });
  });

  it("allows no action on a local draft", () => {
    const draft: ThreadInboxDraftSummary = {
      environmentId: environmentA,
      threadId: ThreadId.make("thread-draft"),
      projectId,
      title: "Draft",
      createdAt: "2026-07-31T11:00:00.000Z",
      branch: null,
      worktreePath: null,
    };
    const entry = buildThreadInbox(baseInput({ drafts: [draft] })).active[0]!;
    expect(resolveThreadLifecycleAvailability(entry)).toEqual({
      settle: { enabled: false, blocker: "client-draft", settled: false },
      snooze: { enabled: false, blocker: "client-draft", snoozedUntil: null },
      archive: { enabled: false, blocker: "no-conversation" },
      markUnread: { enabled: false, blocker: "no-completed-turn" },
    });
  });

  it("matches the entry's own snooze eligibility", () => {
    for (const thread of [idle(), running, idle({ hasPendingApprovals: true })]) {
      for (const environment of [
        {},
        { threadSnoozeSupported: "unknown" as const },
        { connected: false },
      ]) {
        const inbox = buildThreadInbox(
          baseInput({
            threads: [thread],
            environments: [
              makeEnvironment(environmentA, { threadSnoozeSupported: true, ...environment }),
            ],
          }),
        );
        const entry = inbox.active[0]!;
        expect(resolveThreadLifecycleAvailability(entry).snooze.enabled).toBe(entry.canSnooze);
      }
    }
  });
});

describe("resolveThreadReferenceCopyTarget", () => {
  const threadId = ThreadId.make("thread-reference");
  const url = "https://github.com/acme/app/pull/42";

  it("copies the pull request link when it is known, else the thread ID", () => {
    expect(resolveThreadReferenceCopyTarget({ threadId, pullRequestUrl: url })).toEqual({
      kind: "pull-request",
      value: url,
    });
    for (const pullRequestUrl of [null, undefined, ""]) {
      expect(resolveThreadReferenceCopyTarget({ threadId, pullRequestUrl })).toEqual({
        kind: "thread",
        value: threadId,
      });
    }
  });

  it("falls back to the thread ID when the thread's pull request was dismissed", () => {
    const link = (dismissedAt: string | null) => ({
      number: 42,
      title: "Inbox",
      url,
      state: "open" as const,
      isDraft: false,
      terminalAt: null,
      headRefName: "feature",
      baseRefName: "main",
      source: "created" as const,
      linkedAt: "2026-07-31T01:00:00.000Z",
      dismissedAt,
    });
    const thread = makeThread(environmentA, threadId, { worktreeId });
    const copyTarget = (dismissedAt: string | null) =>
      resolveThreadReferenceCopyTarget({
        threadId,
        pullRequestUrl: resolveThreadWorkspacePullRequestLink(
          thread,
          makeWorktree(environmentA, { pullRequests: [link(dismissedAt)] }),
        )?.url,
      });
    expect(copyTarget(null)).toEqual({ kind: "pull-request", value: url });
    expect(copyTarget("2026-07-31T02:00:00.000Z")).toEqual({ kind: "thread", value: threadId });
  });
});

describe("the Hidden shelf and filed threads", () => {
  const hiddenAt = "2026-07-31T11:00:00.000Z";
  const completedTurn = {
    turnId: TurnId.make("turn-1"),
    state: "completed" as const,
    requestedAt: "2026-07-31T10:00:00.000Z",
    startedAt: "2026-07-31T10:00:00.000Z",
    completedAt: "2026-07-31T10:05:00.000Z",
    assistantMessageId: null,
  };
  const failedAt = (completedAt: string) =>
    ({
      latestTurn: { ...completedTurn, state: "error" as const, completedAt },
      session: {
        provider: ProviderDriverKind.make("codex"),
        status: "error",
        orchestrationStatus: "error",
        createdAt: "2026-07-31T10:00:00.000Z",
        updatedAt: completedAt,
        lastError: "boom",
      },
    }) satisfies Partial<SidebarThreadSummary>;
  const runningTurn = {
    session: {
      provider: ProviderDriverKind.make("codex"),
      status: "running",
      orchestrationStatus: "running",
      activeTurnId: TurnId.make("turn-2"),
      createdAt: "2026-07-31T11:30:00.000Z",
      updatedAt: "2026-07-31T11:30:00.000Z",
    },
    latestTurn: {
      ...completedTurn,
      turnId: TurnId.make("turn-2"),
      state: "running" as const,
      completedAt: null,
    },
  } satisfies Partial<SidebarThreadSummary>;
  const hidden = (overrides: Partial<SidebarThreadSummary> = {}) =>
    makeThread(environmentA, "thread-hidden", {
      hiddenAt,
      latestUserMessageAt: "2026-07-31T10:00:00.000Z",
      latestTurn: completedTurn,
      ...overrides,
    });

  it("keeps a hidden thread on the shelf while it works and after it finishes", () => {
    expect(isThreadOnHiddenShelf(hidden())).toBe(true);
    expect(isThreadOnHiddenShelf(hidden(runningTurn))).toBe(true);
    expect(isThreadOnHiddenShelf(hidden({ hiddenAt: null }))).toBe(false);
    const inbox = buildThreadInbox(baseInput({ threads: [hidden(), hidden(runningTurn)] }));
    expect(inbox.active).toEqual([]);
    expect(inbox.hidden.map((entry) => entry.lifecycle.classification)).toEqual([
      "hidden",
      "hidden",
    ]);
  });

  it("brings a hidden thread back while it needs the person", () => {
    expect(isThreadOnHiddenShelf(hidden({ hasPendingApprovals: true }))).toBe(false);
    expect(isThreadOnHiddenShelf(hidden({ hasPendingUserInput: true }))).toBe(false);
    expect(
      isThreadOnHiddenShelf(hidden({ interactionMode: "plan", hasActionableProposedPlan: true })),
    ).toBe(false);
    const inbox = buildThreadInbox(baseInput({ threads: [hidden({ hasPendingApprovals: true })] }));
    expect(inbox.hidden).toEqual([]);
    expect(inbox.active).toHaveLength(1);
  });

  it("shows a failure since it was hidden, until it is hidden again", () => {
    expect(isThreadOnHiddenShelf(hidden(failedAt("2026-07-31T11:30:00.000Z")))).toBe(false);
    // Hidden again after the failure: back on the shelf.
    expect(
      isThreadOnHiddenShelf(
        hidden({ ...failedAt("2026-07-31T11:30:00.000Z"), hiddenAt: "2026-07-31T11:45:00.000Z" }),
      ),
    ).toBe(true);
  });

  it("offers Hide on a node with triage, and Unhide for a thread the person hid", () => {
    const entryOf = (
      thread: SidebarThreadSummary,
      environment: Partial<ThreadInboxEnvironment>,
    ) => {
      const inbox = buildThreadInbox(
        baseInput({
          threads: [thread],
          environments: [makeEnvironment(environmentA, environment)],
        }),
      );
      return [...inbox.active, ...inbox.hidden][0]!;
    };
    const visible = makeThread(environmentA, "thread-visible");
    expect(
      resolveThreadHideAvailability(entryOf(visible, { threadTriageSupported: true })),
    ).toEqual({ enabled: true, blocker: null, hidden: false });
    expect(
      resolveThreadHideAvailability(entryOf(hidden(), { threadTriageSupported: true })).hidden,
    ).toBe(true);
    expect(
      resolveThreadHideAvailability(entryOf(visible, { threadTriageSupported: false })).blocker,
    ).toBe("unsupported");
  });

  it("lists a filed thread as settled while it works, at its filing time", () => {
    const filed = makeThread(environmentA, "thread-filed", {
      ...runningTurn,
      latestUserMessageAt: "2026-07-31T11:29:00.000Z",
      settleWhenIdleAt: "2026-07-31T11:40:00.000Z",
    });
    const inbox = buildThreadInbox(baseInput({ threads: [filed] }));
    expect(inbox.active).toEqual([]);
    expect(inbox.settled).toHaveLength(1);
    expect(inbox.settled[0]!.lifecycle).toMatchObject({
      classification: "settled",
      filed: true,
      effectiveSettlementTimestamp: "2026-07-31T11:40:00.000Z",
    });
    // A request for the person brings it back to Active.
    const asking = buildThreadInbox(
      baseInput({ threads: [{ ...filed, hasPendingApprovals: true }] }),
    );
    expect(asking.settled).toEqual([]);
    expect(asking.active).toHaveLength(1);
  });
});
