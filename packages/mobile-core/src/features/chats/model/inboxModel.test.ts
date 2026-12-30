import { describe, expect, it } from "vite-plus/test";

import type {
  Project,
  SidebarThreadSummary,
  SidebarWorktreeSummary,
} from "@ryco/client-runtime/state/threads";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { EnvironmentId } from "@ryco/contracts";
import { ORPHANED_PROVIDER_SESSION_ERROR } from "@ryco/shared/restartContinuation";

import {
  canChangeThreadsOn,
  buildInboxSections,
  resolveInboxEmptyState,
  type InboxEnvironment,
} from "./inboxModel.ts";

const NODE_A = "node-a" as EnvironmentId;
const NODE_B = "node-b" as EnvironmentId;

function project(environmentId: EnvironmentId, id: string, name: string): Project {
  return {
    environmentId,
    id: id as never,
    name,
    cwd: `/${name.toLocaleLowerCase()}`,
    defaultModelSelection: null,
    scripts: [],
  };
}

function worktree(
  environmentId: EnvironmentId,
  id: string,
  projectId: string,
  branch: string,
): SidebarWorktreeSummary {
  return {
    environmentId,
    id: id as never,
    projectId: projectId as never,
    branch,
    title: null,
    worktreePath: null,
    origin: "main",
    prNumber: null,
    issueNumber: null,
    prTitle: null,
    issueTitle: null,
    prState: null,
    prIsDraft: null,
    issueState: null,
    workItemProvider: null,
    workItemKey: null,
    workItemTitle: null,
    workItemState: null,
    workItemStateName: null,
    workItemUrl: null,
    createdAt: "2026-07-26T08:00:00.000Z",
    updatedAt: "2026-07-26T08:00:00.000Z",
    archivedAt: null,
    manualPosition: 0,
  };
}

function thread(
  environmentId: EnvironmentId,
  id: string,
  projectId: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    environmentId,
    id: id as never,
    projectId: projectId as never,
    title: id,
    interactionMode: "default",
    session: null,
    createdAt: "2026-07-26T08:00:00.000Z",
    archivedAt: null,
    updatedAt: "2026-07-26T08:00:00.000Z",
    latestTurn: null,
    branch: null,
    worktreePath: null,
    worktreeId: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  };
}

describe("Inbox model", () => {
  it("keeps idle work and attention blockers together in the Active queue", () => {
    const projects = [project(NODE_A, "project-a", "Ryco"), project(NODE_B, "project-b", "Hub")];
    const sections = buildInboxSections({
      projects,
      worktrees: [],
      environments: [
        { environmentId: NODE_A, label: "Mac Studio", connectionState: "connected" },
        { environmentId: NODE_B, label: "Build node", connectionState: "connected" },
      ],
      threads: [
        thread(NODE_A, "idle", "project-a", {
          updatedAt: "2026-07-26T09:00:00.000Z",
        }),
        thread(NODE_A, "working", "project-a", {
          latestTurn: { state: "running" } as never,
        }),
        thread(NODE_B, "approval", "project-b", {
          hasPendingApprovals: true,
        }),
        thread(NODE_B, "uncertain", "project-b"),
      ],
      deliveryUnknownThreadIds: new Set(["node-b:uncertain"]),
    });

    expect(sections.map((section) => section.title)).toEqual(["Active"]);
    expect(sections[0]?.rows.map((row) => row.threadId)).toEqual([
      "idle",
      "working",
      "approval",
      "uncertain",
    ]);
  });

  it("surfaces delivery unknown only on rows from the affected environment", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco"), project(NODE_B, "project-b", "Hub")],
      worktrees: [],
      environments: [
        {
          environmentId: NODE_A,
          label: "Mac Studio",
          connectionState: "offline",
          deliveryUnknown: true,
        },
        { environmentId: NODE_B, label: "Build node", connectionState: "connected" },
      ],
      threads: [thread(NODE_A, "uncertain", "project-a"), thread(NODE_B, "safe", "project-b")],
    });

    const rows = sections.flatMap((section) => section.rows);
    expect(rows.find((row) => row.threadId === "uncertain")?.state).toBe("delivery-unknown");
    expect(rows.find((row) => row.threadId === "uncertain")?.statusLabel).toBe("Check delivery");
    expect(rows.find((row) => row.threadId === "safe")?.state).toBe("idle");
  });

  it("builds the complete node, project, and worktree context and filters it", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [worktree(NODE_A, "tree-a", "project-a", "feat/mobile")],
      environments: [{ environmentId: NODE_A, label: "Mac Studio", connectionState: "connected" }],
      threads: [
        thread(NODE_A, "thread-a", "project-a", {
          title: "Polish inbox",
          worktreeId: "tree-a",
        } as never),
      ],
      query: "feat/mobile",
    });

    expect(sections[0]?.rows[0]?.contextLabel).toBe("Mac Studio · Ryco · feat/mobile");
  });

  it("carries the current provider brand onto every thread row", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "Mac Studio", connectionState: "connected" }],
      threads: [
        thread(NODE_A, "thread-a", "project-a", {
          session: { provider: "claudeAgent" } as SidebarThreadSummary["session"],
        }),
      ],
    });

    expect(sections[0]?.rows[0]).toMatchObject({
      providerDriver: "claudeAgent",
      providerLabel: "Claude",
    });
  });

  it("retains provider identity for cached rows whose live session was stripped", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [],
      environments: [
        { environmentId: NODE_A, label: "Mac Studio", connectionState: "offline", stale: true },
      ],
      threads: [
        thread(NODE_A, "thread-a", "project-a", {
          session: null,
          modelSelection: { instanceId: "cursor", model: "cursor-agent" } as never,
          providerDriver: "cursor" as never,
        }),
      ],
    });

    expect(sections[0]?.rows[0]).toMatchObject({
      providerDriver: "cursor",
      providerLabel: "Grok Build",
    });
  });

  it("lists this device's pinned threads first, in their own section", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "a", "A")],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "A", connectionState: "connected" }],
      threads: [thread(NODE_A, "plain", "a"), thread(NODE_A, "pinned", "a")],
      pinnedThreadKeys: ["node-a:pinned"],
    });
    expect(sections.map((section) => section.key)).toEqual(["pinned", "active"]);
    expect(sections[0]?.rows.map((row) => [row.threadId, row.pinned])).toEqual([["pinned", true]]);
    expect(sections[1]?.rows.map((row) => [row.threadId, row.pinned])).toEqual([["plain", false]]);
  });

  it("allows Archive only for a connected node's thread with a conversation and no turn running", () => {
    const rows = buildInboxSections({
      projects: [project(NODE_A, "a", "A"), project(NODE_B, "b", "B")],
      worktrees: [],
      environments: [
        {
          environmentId: NODE_A,
          label: "A",
          connectionState: "connected",
          mutationReady: true,
          shellCurrent: true,
        },
        { environmentId: NODE_B, label: "B", connectionState: "offline" },
      ],
      threads: [
        thread(NODE_A, "done", "a", {
          latestUserMessageAt: "2026-07-26T08:30:00.000Z",
          latestTurn: { state: "completed", completedAt: "2026-07-26T08:40:00.000Z" } as never,
        }),
        thread(NODE_A, "running", "a", {
          latestUserMessageAt: "2026-07-26T08:30:00.000Z",
          latestTurn: { state: "running" } as never,
          session: { status: "running", activeTurnId: "turn" } as never,
        }),
        thread(NODE_B, "offline", "b", { latestUserMessageAt: "2026-07-26T08:30:00.000Z" }),
      ],
    }).flatMap((section) => section.rows);
    expect(Object.fromEntries(rows.map((row) => [row.threadId, row.canArchive]))).toEqual({
      done: true,
      running: false,
      offline: false,
    });
  });

  it("allows changes only on a connected, current, writable machine that is not stale", () => {
    const ready = {
      environmentId: NODE_A,
      label: "A",
      connectionState: "connected" as const,
      mutationReady: true,
      shellCurrent: true,
    };
    expect(canChangeThreadsOn(ready)).toBe(true);
    expect(canChangeThreadsOn({ ...ready, mutationReady: false })).toBe(false);
    expect(canChangeThreadsOn({ ...ready, shellCurrent: false })).toBe(false);
    expect(canChangeThreadsOn({ ...ready, connectionState: "offline" })).toBe(false);
    expect(canChangeThreadsOn({ ...ready, stale: true })).toBe(false);
  });

  it("scopes by node and excludes archived tasks", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "a", "A"), project(NODE_B, "b", "B")],
      worktrees: [],
      environments: [
        { environmentId: NODE_A, label: "A", connectionState: "connected" },
        { environmentId: NODE_B, label: "B", connectionState: "connected" },
      ],
      threads: [
        thread(NODE_A, "visible", "a"),
        thread(NODE_B, "other", "b"),
        thread(NODE_A, "archived", "a", { archivedAt: "2026-07-26T09:00:00.000Z" }),
      ],
      nodeScope: NODE_A,
    });

    expect(sections.flatMap((section) => section.rows).map((row) => row.threadId)).toEqual([
      "visible",
    ]);
  });

  it("partitions manual and merged-PR work into Settled", () => {
    const merged = {
      ...worktree(NODE_A, "tree-a", "project-a", "feat/mobile"),
      prNumber: 42,
      prState: "merged" as const,
      updatedAt: "2026-07-26T10:00:00.000Z",
    };
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [merged],
      threads: [
        thread(NODE_A, "manual", "project-a", {
          settledOverride: "settled",
          settledAt: "2026-07-26T11:00:00.000Z",
        }),
        thread(NODE_A, "merged", "project-a", { worktreeId: "tree-a" }),
        thread(NODE_A, "kept-active", "project-a", {
          worktreeId: "tree-a",
          settledOverride: "active",
        }),
      ],
      environments: [
        {
          environmentId: NODE_A,
          label: "Studio",
          connectionState: "connected",
          threadSettlementSupported: true,
          mutationReady: true,
          shellCurrent: true,
        },
      ],
      nowMs: Date.parse("2026-07-26T12:00:00.000Z"),
    });

    expect(sections.map((section) => section.title)).toEqual(["Active", "Settled"]);
    expect(sections[0]?.rows.map((row) => row.threadId)).toEqual(["kept-active"]);
    expect(sections[1]?.rows.map((row) => row.threadId)).toEqual(["manual", "merged"]);
  });

  it("labels chat threads No project in a chat folder and keeps them openable", () => {
    const chat: Project = {
      ...project(NODE_A, "chat-a", "Fix the login bug"),
      cwd: "/Users/me/.ryco/chats/2026-10-07-fix-the-login-bug-1a2b3c4d",
      kind: "chat",
    };
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco"), chat],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "Studio", connectionState: "connected" }],
      threads: [
        thread(NODE_A, "chat-thread", "chat-a", { updatedAt: "2026-07-26T09:00:00.000Z" }),
        thread(NODE_A, "project-thread", "project-a"),
      ],
    });
    const rows = sections.flatMap((section) => section.rows);

    expect(rows.find((row) => row.threadId === "chat-thread")).toMatchObject({
      environmentId: NODE_A,
      projectLabel: "No project",
      isChat: true,
      isWorktree: false,
      worktreeLabel: "Chat folder",
      contextLabel: "Studio · No project · Chat folder",
      state: "idle",
      changeRequest: null,
    });
    expect(rows.find((row) => row.threadId === "project-thread")).toMatchObject({
      projectLabel: "Ryco",
      isChat: false,
      worktreeLabel: "Local workspace",
    });
  });

  it("finds chat threads when searching for No project", () => {
    const chat: Project = { ...project(NODE_A, "chat-a", "Fix the login bug"), kind: "chat" };
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco"), chat],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "Studio", connectionState: "connected" }],
      threads: [
        thread(NODE_A, "chat-thread", "chat-a"),
        thread(NODE_A, "project-thread", "project-a"),
      ],
      query: "No project",
    });
    expect(sections.flatMap((section) => section.rows.map((row) => row.threadId))).toEqual([
      "chat-thread",
    ]);
  });

  it("routes every empty state to its missing prerequisite", () => {
    expect(
      resolveInboxEmptyState({
        environmentCount: 0,
        projectCount: 0,
        threadCount: 0,
        hasFilter: false,
      }),
    ).toBe("connect-node");
    expect(
      resolveInboxEmptyState({
        environmentCount: 1,
        projectCount: 0,
        threadCount: 0,
        hasFilter: false,
      }),
    ).toBe("add-project");
    expect(
      resolveInboxEmptyState({
        environmentCount: 1,
        projectCount: 1,
        threadCount: 0,
        hasFilter: false,
      }),
    ).toBe("new-task");
    expect(
      resolveInboxEmptyState({
        environmentCount: 1,
        projectCount: 1,
        threadCount: 2,
        hasFilter: true,
      }),
    ).toBe("clear-filter");
  });

  it("points filtered-away chat threads at the filter, not at a missing project", () => {
    // projectCount excludes "No project" chats, so chat threads can exist with no project.
    expect(
      resolveInboxEmptyState({
        environmentCount: 1,
        projectCount: 0,
        threadCount: 2,
        hasFilter: true,
      }),
    ).toBe("clear-filter");
    expect(
      resolveInboxEmptyState({
        environmentCount: 1,
        projectCount: 0,
        threadCount: 0,
        hasFilter: true,
      }),
    ).toBe("add-project");
  });
});

describe("inbox change-request badge", () => {
  it("carries the worktree's pull request onto the row", () => {
    // The fields were already reaching this module and being discarded at the
    // output boundary — that is the regression this pins.
    const tree = {
      ...worktree(NODE_A, "tree-a", "project-a", "feat/mobile"),
      prNumber: 42,
      prState: "open" as const,
    };
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [tree],
      threads: [thread(NODE_A, "thread-a", "project-a", { worktreeId: "tree-a" })],
      environments: [{ environmentId: NODE_A, label: "Studio", connectionState: "connected" }],
    });
    const row = sections.flatMap((section) => section.rows)[0];
    expect(row?.changeRequest?.label).toBe("#42");
    expect(row?.changeRequest?.tone).toBe("open");
  });

  it("leaves the badge null when the worktree has no linked work", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [worktree(NODE_A, "tree-a", "project-a", "feat/mobile")],
      threads: [thread(NODE_A, "thread-a", "project-a", { worktreeId: "tree-a" })],
      environments: [{ environmentId: NODE_A, label: "Studio", connectionState: "connected" }],
    });
    expect(sections.flatMap((section) => section.rows)[0]?.changeRequest).toBeNull();
  });

  it("presents a stale environment's rows as offline, never as live or actionable", () => {
    const sections = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco"), project(NODE_B, "project-b", "Hub")],
      worktrees: [],
      environments: [
        {
          environmentId: NODE_A,
          label: "Work Mac",
          connectionState: "offline",
          stale: true,
          staleDetail: "Offline · last seen 2h ago",
        },
        { environmentId: NODE_B, label: "Build node", connectionState: "connected" },
      ],
      threads: [
        // Cached fields that would otherwise read as live or actionable.
        thread(NODE_A, "cached-running", "project-a", {
          latestTurn: { state: "running" } as never,
        }),
        thread(NODE_A, "cached-approval", "project-a", { hasPendingApprovals: true }),
        thread(NODE_B, "live-working", "project-b", {
          latestTurn: { state: "running" } as never,
        }),
      ],
    });

    const active = sections.find((section) => section.key === "active");
    expect(active?.rows.map((row) => row.state)).toEqual(["offline", "offline", "working"]);
    expect(active?.rows[0]?.statusLabel).toBe("Offline · last seen 2h ago");
  });
});

describe("inbox row provenance", () => {
  function rowsFor(environment: InboxEnvironment) {
    return buildInboxSections({
      projects: [project(environment.environmentId, "project-a", "Ryco")],
      worktrees: [],
      threads: [thread(environment.environmentId, "thread-a", "project-a")],
      environments: [environment],
    }).flatMap((section) => section.rows);
  }

  it.each(["unverified", "account-trusted", "verified"] as const)(
    "keeps %s trust metadata out of task rows",
    (trust) => {
      const row = rowsFor({
        environmentId: NODE_A,
        label: "Work Mac",
        connectionState: "connected",
        trust,
      })[0];
      expect(row).not.toHaveProperty("trustLabel");
    },
  );

  it("surfaces the role only when it changes what the user may do", () => {
    for (const role of ["viewer", "client"] as const) {
      expect(
        rowsFor({
          environmentId: NODE_A,
          label: "Work Mac",
          connectionState: "read-only",
          role,
        })[0]?.roleLabel,
      ).toBe("Viewer");
    }
    for (const role of ["operator", "owner"] as const) {
      expect(
        rowsFor({
          environmentId: NODE_A,
          label: "Work Mac",
          connectionState: "connected",
          role,
        })[0]?.roleLabel,
      ).toBeNull();
    }
    expect(
      rowsFor({ environmentId: NODE_A, label: "Work Mac", connectionState: "connected" })[0]
        ?.roleLabel,
    ).toBeNull();
  });

  it("preserves offline and viewer information without trust metadata", () => {
    const row = rowsFor({
      environmentId: NODE_A,
      label: "Work Mac",
      connectionState: "offline",
      stale: true,
      staleDetail: "Offline · last seen 2h ago",
      role: "viewer",
      trust: "unverified",
    })[0];

    expect(row?.state).toBe("offline");
    expect(row?.statusLabel).toBe("Offline · last seen 2h ago");
    expect(row?.roleLabel).toBe("Viewer");
    expect(row).not.toHaveProperty("trustLabel");
  });
});

describe("mobile settlement and attention policy", () => {
  const nowMs = Date.parse("2026-09-12T12:00:00Z");
  const activityAt = "2026-09-05T12:00:00.000Z";
  const environment: InboxEnvironment = {
    environmentId: NODE_A,
    label: "Mac",
    connectionState: "connected",
    threadSettlementSupported: true,
    mutationReady: true,
    shellCurrent: true,
  };
  function build(overrides: Partial<Parameters<typeof buildInboxSections>[0]> = {}) {
    return buildInboxSections({
      projects: [project(NODE_A, "p", "Ryco")],
      worktrees: [],
      environments: [environment],
      threads: [thread(NODE_A, "old", "p", { latestUserMessageAt: activityAt })],
      nowMs,
      ...overrides,
    });
  }
  it("settles at exactly seven days, leaves Off disabled, and honors custom intervals", () => {
    expect(build({ nowMs: nowMs - 1 })[0]?.key).toBe("active");
    expect(build()[0]?.key).toBe("settled");
    expect(build()[0]?.rows[0]?.updatedAt).toBe("2026-09-12T12:00:00.000Z");
    expect(build({ autoSettleAfterDays: null })[0]?.key).toBe("active");
    expect(build({ autoSettleAfterDays: 14 })[0]?.key).toBe("active");
  });
  it("settles each node's threads by that node's own rule", () => {
    const otherNode: InboxEnvironment = { ...environment, environmentId: NODE_B, label: "Mini" };
    const sections = build({
      projects: [project(NODE_A, "p", "Ryco"), project(NODE_B, "p", "Ryco")],
      environments: [
        { ...environment, autoSettleAfterDays: 3 },
        { ...otherNode, autoSettleAfterDays: 14 },
      ],
      threads: [
        thread(NODE_A, "old", "p", { latestUserMessageAt: activityAt }),
        thread(NODE_B, "old", "p", { latestUserMessageAt: activityAt }),
      ],
      // This device's own rule decides only for nodes that keep none.
      autoSettleAfterDays: null,
    });
    expect(
      sections.find((section) => section.key === "settled")?.rows.map((row) => row.key),
    ).toEqual(["node-a:old"]);
    expect(
      sections.find((section) => section.key === "active")?.rows.map((row) => row.key),
    ).toEqual(["node-b:old"]);
  });
  it("protects queued messages and environment-level unknown delivery", () => {
    expect(build({ localQueuedThreadIds: new Set(["node-a:old"]) })[0]?.rows[0]).toMatchObject({
      attentionState: "active",
      canSettle: false,
    });
    expect(
      build({ environments: [{ ...environment, deliveryUnknown: true }] })[0]?.rows[0],
    ).toMatchObject({ attentionState: "active", state: "delivery-unknown", canSettle: false });
  });
  it("keeps running, pending input, open PRs, and manual Active overrides out of Settled", () => {
    const open = {
      ...worktree(NODE_A, "tree", "p", "feat/inbox"),
      prNumber: 42,
      prState: "open" as const,
    };
    const sections = build({
      worktrees: [open],
      threads: [
        thread(NODE_A, "running", "p", {
          latestUserMessageAt: activityAt,
          latestTurn: { state: "running", requestedAt: activityAt } as never,
        }),
        thread(NODE_A, "input", "p", {
          latestUserMessageAt: activityAt,
          hasPendingUserInput: true,
        }),
        thread(NODE_A, "open", "p", { latestUserMessageAt: activityAt, worktreeId: "tree" }),
        thread(NODE_A, "kept", "p", { latestUserMessageAt: activityAt, settledOverride: "active" }),
      ],
    });
    expect(sections.map((section) => section.key)).toEqual(["active"]);
    expect(sections[0]?.rows).toHaveLength(4);
  });
  it("keeps pending input Active while idle work settles", () => {
    const sections = build({
      threads: [
        thread(NODE_A, "input", "p", {
          latestUserMessageAt: activityAt,
          hasPendingUserInput: true,
        }),
        thread(NODE_A, "old", "p", { latestUserMessageAt: activityAt }),
      ],
    });
    expect(sections.map((section) => section.key)).toEqual(["active", "settled"]);
    expect(sections[0]?.rows[0]).toMatchObject({ state: "needs-input", canSettle: false });
    expect(new Set(sections.flatMap((section) => section.rows.map((row) => row.key))).size).toBe(2);
  });
  it("keeps cached rows offline and read-only even when their known lifecycle is settled", () => {
    expect(
      build({
        environments: [
          {
            ...environment,
            connectionState: "offline",
            stale: true,
            mutationReady: false,
            shellCurrent: false,
          },
        ],
      })[0]?.rows[0],
    ).toMatchObject({ attentionState: "settled", state: "offline", mutationEnabled: false });
  });
  it("carries project artwork and distinguishes a worktree from the original checkout", () => {
    const p = { ...project(NODE_A, "p", "Ryco"), customAvatarContentHash: "avatar" };
    const wt = { ...worktree(NODE_A, "tree", "p", "feat/inbox"), worktreePath: "/worktrees/inbox" };
    const sections = build({
      projects: [p],
      worktrees: [wt],
      threads: [
        thread(NODE_A, "main", "p", { branch: "main" }),
        thread(NODE_A, "worktree", "p", { worktreeId: "tree" }),
      ],
    });
    const rows = sections.flatMap((section) => section.rows);
    expect(rows.find((row) => row.threadId === "main")).toMatchObject({
      project: p,
      isWorktree: false,
      worktreeLabel: "main",
    });
    expect(rows.find((row) => row.threadId === "worktree")).toMatchObject({
      project: p,
      isWorktree: true,
      worktreeLabel: "feat/inbox",
    });
  });
});

describe("inbox follow-up queue mark", () => {
  const stopped = {
    reason: "interrupted" as const,
    detail: null,
    causeKeys: ["interrupt:turn-1"],
    heldAt: "2026-07-26T08:00:00.000Z",
  };

  it("marks queued and held follow-ups as web's sidebar does, and nothing without a queue", () => {
    const rows = buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [],
      threads: [
        thread(NODE_A, "queued", "project-a", {
          followUpQueueSummary: { count: 2, hold: null, headStatus: "queued", headPreview: "a" },
        }),
        thread(NODE_A, "held", "project-a", {
          followUpQueueSummary: { count: 1, hold: stopped, headStatus: "queued", headPreview: "b" },
        }),
        thread(NODE_A, "retry", "project-a", {
          followUpQueueSummary: { count: 3, hold: null, headStatus: "failed", headPreview: "c" },
        }),
        thread(NODE_A, "plain", "project-a"),
      ],
      environments: [{ environmentId: NODE_A, label: "Studio", connectionState: "connected" }],
    }).flatMap((section) => section.rows);
    const [queued, held, retry, plain] = ["queued", "held", "retry", "plain"].map((id) =>
      rows.find((row) => row.threadId === id),
    );
    expect(plain?.followUpQueue).toBeNull();
    expect(queued?.followUpQueue).toEqual({
      label: "2 queued",
      title: "2 queued follow-ups",
      held: false,
    });
    // Held reads as words, not only as a color.
    expect(held?.followUpQueue).toEqual({
      label: "1 held",
      title: "1 queued follow-up: Paused after Stop",
      held: true,
    });
    expect(retry?.followUpQueue).toEqual({
      label: "3 held",
      title: "3 queued follow-ups: The next one waits for Retry",
      held: true,
    });
  });
});

describe("inbox usage limits", () => {
  const limitedThread = (instanceId: string) =>
    thread(NODE_A, "limited", "project-a", {
      modelSelection: { instanceId: instanceId as never, model: "sonnet" },
      session: {
        provider: "claudeAgent" as never,
        status: "error",
        orchestrationStatus: "error",
        createdAt: "2026-07-26T08:00:00.000Z",
        updatedAt: "2026-07-26T08:00:00.000Z",
        lastError: "Claude usage limit reached.",
      },
      latestTurn: { state: "error" } as never,
      usageLimit: {
        limitId: "usage-limit:limited:turn-1",
        provider: "claudeAgent" as never,
        providerInstanceId: "claudeAgent" as never,
        turnId: "turn-1" as never,
        message: "Claude usage limit reached.",
        limitedAt: "2026-07-26T08:00:00.000Z",
        resetAt: "2026-07-26T13:00:00.000Z",
        autoResume: null,
        updatedAt: "2026-07-26T08:00:00.000Z",
      },
    });
  const rowFor = (instanceId: string, nowIso: string) =>
    buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "Mac Studio", connectionState: "connected" }],
      threads: [limitedThread(instanceId)],
      nowMs: Date.parse(nowIso),
    })[0]?.rows[0];

  it("labels a usage-limited thread Limited before Error", () => {
    expect(rowFor("claudeAgent", "2026-07-26T09:00:00.000Z")).toMatchObject({
      state: "limited",
      statusLabel: "Limited",
    });
    expect(rowFor("claudeAgent", "2026-07-26T14:00:00.000Z")?.statusLabel).toBe("Limit reset");
  });

  it("falls back to Error when the thread targets another instance", () => {
    expect(rowFor("codex", "2026-07-26T09:00:00.000Z")).toMatchObject({
      state: "error",
      statusLabel: "Error",
    });
  });
});

describe("inbox errors", () => {
  const session = (lastError: string) => ({
    provider: "codex" as never,
    status: "error" as const,
    orchestrationStatus: "error" as const,
    createdAt: "2026-07-26T08:00:00.000Z",
    updatedAt: "2026-07-26T08:05:00.000Z",
    lastError,
  });
  const interrupted = {
    turnId: "turn-1" as never,
    state: "interrupted" as const,
    requestedAt: "2026-07-26T08:00:00.000Z",
    startedAt: "2026-07-26T08:00:01.000Z",
    completedAt: "2026-07-26T08:05:00.000Z",
    assistantMessageId: null,
  };
  const rowFor = (lastError: string) =>
    buildInboxSections({
      projects: [project(NODE_A, "project-a", "Ryco")],
      worktrees: [],
      environments: [{ environmentId: NODE_A, label: "Mac Studio", connectionState: "connected" }],
      threads: [
        thread(NODE_A, "thread", "project-a", {
          session: session(lastError),
          latestTurn: interrupted,
        }),
      ],
      nowMs: Date.parse("2026-07-26T09:00:00.000Z"),
    })[0]?.rows[0];

  it("labels a thread a server restart interrupted Idle, not Error", () => {
    expect(rowFor(ORPHANED_PROVIDER_SESSION_ERROR)).toMatchObject({
      state: "idle",
      statusLabel: "Idle",
    });
  });

  it("keeps a genuine provider error an Error", () => {
    expect(rowFor("Provider exited (code 1)")).toMatchObject({
      state: "error",
      statusLabel: "Error",
    });
  });
});

describe("inbox Woke mark", () => {
  const snoozedAt = "2026-09-12T08:00:00.000Z";
  const snoozedUntil = "2026-09-12T11:00:00.000Z";
  const nowMs = Date.parse("2026-09-12T12:00:00.000Z");
  const environment: InboxEnvironment = {
    environmentId: NODE_A,
    label: "Mac",
    connectionState: "connected",
    threadSettlementSupported: true,
    threadSnoozeSupported: true,
    mutationReady: true,
    shellCurrent: true,
  };
  function row(
    overrides: Partial<SidebarThreadSummary> = {},
    input: Partial<Parameters<typeof buildInboxSections>[0]> = {},
  ) {
    return buildInboxSections({
      projects: [project(NODE_A, "p", "Ryco")],
      worktrees: [],
      environments: [environment],
      threads: [
        thread(NODE_A, "t", "p", {
          updatedAt: "2026-09-12T08:00:00.000Z",
          snoozedAt,
          snoozedUntil,
          ...overrides,
        }),
      ],
      nowMs,
      ...input,
    }).flatMap((section) => section.rows)[0];
  }

  it("marks an idle thread whose snooze ran out until this device sees it", () => {
    expect(row()).toMatchObject({ attentionState: "active", wokeAt: snoozedUntil, woke: true });
    expect(
      row(
        {},
        {
          wokeSeenAtByThreadKey: {
            [scopedThreadKey(scopeThreadRef(NODE_A, "t" as never))]: snoozedUntil,
          },
        },
      ),
    ).toMatchObject({ wokeAt: snoozedUntil, woke: false });
  });

  it("does not mark a thread still snoozed, one that needs the user, or one never snoozed", () => {
    expect(row({}, { nowMs: Date.parse(snoozedUntil) - 1 })).toMatchObject({
      attentionState: "snoozed",
      wokeAt: null,
      woke: false,
    });
    expect(row({ hasPendingApprovals: true })).toMatchObject({ state: "needs-input", woke: false });
    expect(row({ snoozedAt: null, snoozedUntil: null })).toMatchObject({
      wokeAt: null,
      woke: false,
    });
  });
});

describe("inbox Hidden shelf and settling a working task", () => {
  const environment: InboxEnvironment = {
    environmentId: NODE_A,
    label: "Mac",
    connectionState: "connected",
    threadSettlementSupported: true,
    threadSnoozeSupported: true,
    threadTriageSupported: true,
    mutationReady: true,
    shellCurrent: true,
  };
  const running = {
    session: {
      provider: "codex",
      status: "running",
      orchestrationStatus: "running",
      activeTurnId: "turn-1",
      createdAt: "2026-07-26T08:00:00.000Z",
      updatedAt: "2026-07-26T08:00:00.000Z",
    },
    latestTurn: {
      turnId: "turn-1",
      state: "running",
      requestedAt: "2026-07-26T08:00:00.000Z",
      startedAt: "2026-07-26T08:00:00.000Z",
      completedAt: null,
      assistantMessageId: null,
    },
  } as unknown as Partial<SidebarThreadSummary>;
  const build = (threads: ReadonlyArray<SidebarThreadSummary>) =>
    buildInboxSections({
      projects: [project(NODE_A, "p", "Ryco")],
      worktrees: [],
      environments: [environment],
      threads,
      nowMs: Date.parse("2026-07-26T12:00:00.000Z"),
    });

  it("lists hidden tasks last in their own Hidden section", () => {
    const sections = build([
      thread(NODE_A, "nightly", "p", { hiddenAt: "2026-07-26T09:00:00.000Z" }),
      thread(NODE_A, "visible", "p"),
    ]);
    expect(sections.map((section) => section.key)).toEqual(["active", "hidden"]);
    expect(sections[1]?.rows[0]).toMatchObject({
      attentionState: "hidden",
      hiddenByUser: true,
      hideActionEnabled: true,
    });
    expect(sections[0]?.rows[0]).toMatchObject({ hiddenByUser: false, hideActionEnabled: true });
  });

  it("brings a hidden task that needs an answer back to Active", () => {
    const sections = build([
      thread(NODE_A, "asking", "p", {
        hiddenAt: "2026-07-26T09:00:00.000Z",
        hasPendingUserInput: true,
      }),
    ]);
    expect(sections.map((section) => section.key)).toEqual(["active"]);
  });

  it("lets a working task settle, and lists a filed one as settled while it works", () => {
    const [active] = build([thread(NODE_A, "working", "p", running)]);
    expect(active?.rows[0]).toMatchObject({ canSettle: true, state: "working" });

    const sections = build([
      thread(NODE_A, "filed", "p", { ...running, settleWhenIdleAt: "2026-07-26T09:00:00.000Z" }),
    ]);
    expect(sections.map((section) => section.key)).toEqual(["settled"]);
    expect(sections[0]?.rows[0]).toMatchObject({
      attentionState: "settled",
      filed: true,
      state: "working",
      statusLabel: "Settles when done",
    });
  });
});
