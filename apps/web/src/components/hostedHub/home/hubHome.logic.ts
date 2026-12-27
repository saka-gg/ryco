// What the Hub's home says about the account's devices and threads, from what this browser already
// holds. Free of React and of the stores: counts and ordering are claims about machines, so a node
// test exercises them directly. Nothing here asks for a connection.

import { scopedProjectKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isDelegatedThreadLineage,
  isUnarchivedThreadEntry,
} from "@ryco/client-runtime/state/threads";
import type {
  Project,
  SidebarThreadOrStub,
  SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import {
  AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@ryco/contracts";
import type { HubAppsOverview } from "@ryco/contracts/hub-apps";
import { isChatProject } from "@ryco/shared/projectKind";

import type { HostedHubNode } from "../../../hostedHub/types";
import { hubAppMayUseNode } from "../apps/hubAppAccess.logic";
import {
  resolveInboxThreadStatus,
  type InboxSidebarRow,
  type InboxSidebarThreadState,
} from "../../inboxSidebar/inboxSidebarModel";

/** How many of a device's threads run, how many wait for the person, and the latest of each. */
export interface DeviceActivity {
  readonly working: number;
  readonly waiting: number;
  readonly workingThread: ScopedThreadRef | null;
  readonly waitingThread: ScopedThreadRef | null;
}

const QUIET: DeviceActivity = {
  working: 0,
  waiting: 0,
  workingThread: null,
  waitingThread: null,
};

function onHiddenShelf(thread: SidebarThreadSummary, nowMs: number): boolean {
  if (thread.hiddenAt != null) return true;
  return thread.snoozedUntil != null && Date.parse(thread.snoozedUntil) > nowMs;
}

/**
 * Each online device's activity. An offline device has none to state: its last
 * known "working" says nothing about now.
 */
export function deviceActivityByEnvironment(
  threads: ReadonlyArray<SidebarThreadOrStub>,
  nodes: ReadonlyArray<HostedHubNode>,
): ReadonlyMap<EnvironmentId, DeviceActivity> {
  const online = new Set(
    nodes
      .filter((node) => node.revokedAt === null && node.presence.online)
      .map((node) => node.environmentId),
  );
  const active = threads
    .filter(isUnarchivedThreadEntry)
    .filter((thread) => online.has(thread.environmentId))
    .map((thread) => ({ thread, state: resolveInboxThreadStatus(thread).state }))
    .filter(({ state }) => state === "working" || state === "needs-input")
    .toSorted(
      (left, right) => Date.parse(lastMovedAt(right.thread)) - Date.parse(lastMovedAt(left.thread)),
    );
  const counts = new Map<EnvironmentId, DeviceActivity>();
  for (const { thread, state } of active) {
    const current = counts.get(thread.environmentId) ?? QUIET;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    counts.set(
      thread.environmentId,
      state === "working"
        ? {
            ...current,
            working: current.working + 1,
            workingThread: current.workingThread ?? ref,
          }
        : {
            ...current,
            waiting: current.waiting + 1,
            waitingThread: current.waitingThread ?? ref,
          },
    );
  }
  return counts;
}

export function activityOf(
  counts: ReadonlyMap<EnvironmentId, DeviceActivity>,
  environmentId: EnvironmentId,
): DeviceActivity {
  return counts.get(environmentId) ?? QUIET;
}

function countOf(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** The home header's one line: "2 devices online · 1 thread working · 1 waiting for you". */
export function homeStateLine(
  nodes: ReadonlyArray<HostedHubNode>,
  counts: ReadonlyMap<EnvironmentId, DeviceActivity>,
  /** What apps asked for that waits for the person's approval. */
  requests = 0,
): string {
  const online = nodes.filter((node) => node.revokedAt === null && node.presence.online).length;
  let working = 0;
  let waiting = requests;
  for (const activity of counts.values()) {
    working += activity.working;
    waiting += activity.waiting;
  }
  return [
    online === 0 ? "No devices online" : `${countOf(online, "device", "devices")} online`,
    working === 0 ? null : `${countOf(working, "thread", "threads")} working`,
    waiting === 0 ? null : `${String(waiting)} waiting for you`,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/**
 * The devices where a request of an app may wait for approval now: apps are on
 * there, and one that has something to ask first there was used within the time
 * a request is held. The Hub knows no more than that; the device has the rest.
 */
export function environmentsAskedLately(
  overview: HubAppsOverview | null,
  environmentIds: ReadonlyArray<EnvironmentId>,
  nowMs: number,
): ReadonlyArray<EnvironmentId> {
  if (overview === null) return [];
  const recent = overview.connections.filter(
    ({ lastUsedAt }) =>
      lastUsedAt !== null && nowMs - lastUsedAt < AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS,
  );
  return environmentIds.filter((environmentId) => {
    const node = overview.nodes.find((entry) => entry.environmentId === environmentId);
    if (node === undefined || node.status !== "on") return false;
    return recent.some(({ access }) => {
      if (!hubAppMayUseNode(access, node.nodeId)) return false;
      // Adding a project always waits, whatever either side allows.
      if (access.permissions.includes("projects:write")) return true;
      return (
        access.permissions.includes("threads:write") &&
        (access.approvals === "device" || node.approvals === "device")
      );
    });
  });
}

export function homeGreeting(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export interface HomeThreadRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: SidebarThreadSummary["id"];
  readonly title: string;
  readonly projectLabel: string;
  readonly deviceLabel: string;
  readonly status: Pick<InboxSidebarRow, "state" | "statusLabel" | "attention">;
  /** The device is offline: what the row says is the last known. */
  readonly offline: boolean;
  /** When it last moved, for the row's age. */
  readonly at: string;
}

/** What is on the person first, then what runs, then what they last touched. */
const STATE_RANK: Readonly<Record<InboxSidebarThreadState, number>> = {
  "needs-input": 0,
  "delivery-unknown": 0,
  error: 1,
  limited: 1,
  working: 1,
  connecting: 1,
  reconnecting: 2,
  offline: 2,
  idle: 2,
};

function lastMovedAt(thread: SidebarThreadSummary): string {
  return (
    thread.latestCompletedTurnAt ??
    thread.latestUserMessageAt ??
    thread.updatedAt ??
    thread.createdAt
  );
}

/**
 * The few threads worth continuing, across devices or on one of them. Delegated
 * children stay with the thread that started them unless they need the person;
 * hidden and snoozed threads are left alone.
 */
export function homeThreadRows(input: {
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly projects: ReadonlyArray<Project>;
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly environmentId?: EnvironmentId | null;
  readonly limit: number;
  readonly nowMs: number;
}): ReadonlyArray<HomeThreadRow> {
  const nodeByEnvironment = new Map(
    input.nodes.filter((node) => node.revokedAt === null).map((node) => [node.environmentId, node]),
  );
  const projectByKey = new Map(
    input.projects.map((project) => [
      scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
      project,
    ]),
  );
  const ranked: { readonly rank: number; readonly at: number; readonly row: HomeThreadRow }[] = [];
  for (const thread of input.threads) {
    if (!isUnarchivedThreadEntry(thread) || onHiddenShelf(thread, input.nowMs)) continue;
    if (input.environmentId != null && thread.environmentId !== input.environmentId) continue;
    const node = nodeByEnvironment.get(thread.environmentId);
    if (!node) continue;
    const status = resolveInboxThreadStatus(thread);
    if (isDelegatedThreadLineage(thread.lineage) && status.state !== "needs-input") continue;
    const project = projectByKey.get(
      scopedProjectKey({ environmentId: thread.environmentId, projectId: thread.projectId }),
    );
    const offline = !node.presence.online;
    const at = lastMovedAt(thread);
    ranked.push({
      rank: offline ? STATE_RANK.offline : STATE_RANK[status.state],
      at: Date.parse(at) || 0,
      row: {
        key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: thread.title.trim() || "Untitled thread",
        projectLabel: project
          ? isChatProject(project)
            ? "Chat"
            : project.name
          : "Unknown project",
        deviceLabel: node.label,
        status,
        offline,
        at,
      },
    });
  }
  return ranked
    .toSorted((left, right) => left.rank - right.rank || right.at - left.at)
    .slice(0, input.limit)
    .map((entry) => entry.row);
}
