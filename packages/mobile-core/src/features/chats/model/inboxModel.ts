import type { ThreadCapabilitySupport } from "@ryco/client-runtime/rpc";
import type {
  Project,
  SidebarThreadOrStub,
  SidebarThreadSummary,
  SidebarWorktreeSummary,
  ThreadInboxEnvironment,
  ThreadInboxMutationBlocker,
  WorkGroupSummary,
} from "@ryco/client-runtime/state/threads";
import {
  buildThreadInbox,
  createLinkedThreadLookup,
  delegatedParentTitle,
  deriveUsageLimitStatus,
  liveThreadRowState,
  resolveRunningSince,
  resolveThreadHideAvailability,
  resolveThreadLifecycleAvailability,
  threadInboxConnectionBlocker,
} from "@ryco/client-runtime/state/threads";
import {
  followUpQueueBadgeOf,
  type FollowUpQueueBadge,
} from "@ryco/client-runtime/state/message-queue/queueBadge";
import { CHAT_WORKSPACE_LABEL, projectDisplayLabel } from "@ryco/client-runtime/state/composer";
import type { EnvironmentId, NodeSessionRole, ThreadId } from "@ryco/contracts";
import type { ThreadLineage } from "@ryco/contracts/orchestration";
import type { SidebarAutoSettleAfterDays } from "@ryco/contracts/settings";
import { isChatProject } from "@ryco/shared/projectKind";
import type { ThreadSettlementBlocker } from "@ryco/shared/threadSettlement";
import { isThreadWokeUnseen, threadSnoozeWokeAt } from "@ryco/shared/threadSnooze";

import { buildChangeRequestBadge, type ChangeRequestBadge } from "./changeRequestBadge.ts";
import { builtInProviderDriverForInstanceId, providerDisplayLabel } from "./providerDisplay.ts";
import { type NodeTrust } from "./nodeTrustModel.ts";
import type { InboxMessageMatch } from "./inboxMessageSearchModel.ts";

export type InboxThreadState =
  | "needs-input"
  | "delivery-unknown"
  | "working"
  | "connecting"
  | "limited"
  | "error"
  | "reconnecting"
  | "offline"
  | "idle"
  | "settled";

export interface InboxEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: "connected" | "reconnecting" | "offline" | "read-only";
  /**
   * Wave 2: set when this environment's rows are cache-provenance — hydrated
   * from the snapshot cache or demoted after disconnect, with no live snapshot
   * since. Stale rows render as last-known state, never as live, with
   * `staleDetail` carrying the Hub-presence-derived "Offline · last seen" text.
   */
  readonly stale?: boolean;
  readonly staleDetail?: string;
  /**
   * Wave 4: the effective role on this environment — the hosted/roster role, or
   * the direct plane's `"client"` / `"owner"`. Absent when the plane reports
   * none; it is never defaulted, because "no role known" and "viewer" differ in
   * exactly what the user may do.
   */
  readonly role?: NodeSessionRole;
  /**
   * Wave 4: per-node E2EE trust, DISPLAY ONLY (see `nodeTrustModel.ts`). Absent
   * whenever this device has no evidence to claim from — never defaulted to
   * `"unverified"`, which would be a fabricated claim.
   */
  readonly trust?: NodeTrust;
  /** Wave 3b: this environment, not the whole app, has an unconfirmed send. */
  readonly deliveryUnknown?: boolean;
  readonly threadSettlementSupported?: ThreadCapabilitySupport;
  readonly threadSnoozeSupported?: ThreadCapabilitySupport;
  /** The Hidden shelf and settling a working task (`threadTriage`). */
  readonly threadTriageSupported?: ThreadCapabilitySupport;
  /** The node's own auto-settle rule; absent lists its threads by this device's rule. */
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays;
  readonly mutationReady?: boolean;
  readonly shellCurrent?: boolean;
}

export interface InboxThreadRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly nodeLabel: string;
  readonly projectLabel: string;
  readonly project: Project | null;
  /** The thread is a "No project" chat: its project is a chat folder, labelled "No project". */
  readonly isChat: boolean;
  readonly isWorktree: boolean;
  readonly worktreeLabel: string;
  readonly contextLabel: string;
  readonly state: InboxThreadState;
  readonly statusLabel: string;
  readonly updatedAt: string;
  /**
   * The worktree's pull request / work item, when it has one. Last known state
   * — nothing refreshes it in the background. See changeRequestBadge.ts.
   */
  readonly changeRequest: ChangeRequestBadge | null;
  /**
   * A viewer has read-only access, including a standalone direct client.
   * Owner and operator render no badge.
   */
  readonly roleLabel: "Viewer" | null;
  /**
   * The node's follow-up queue for the thread, as web's sidebar marks it: "2 queued", or
   * "2 held" when nothing goes out without the person. Null while it holds none.
   */
  readonly followUpQueue: FollowUpQueueBadge | null;
  /** A temporary chat: its node deletes it. Absent on an ordinary thread. */
  readonly temporary?: true;
  /** Current provider brand for the task; null renders the neutral mark. */
  readonly providerDriver: string | null;
  readonly providerLabel: string | null;
  readonly attentionState: "active" | "settled" | "snoozed" | "hidden";
  /** Settled while it works: the node settles it when the work ends. */
  readonly filed?: boolean;
  /** The person hid it: its toggle shows it in the Inbox again, else it hides it. */
  readonly hiddenByUser?: boolean;
  /** Whether Hide (or Show in Inbox) can run now; false on a node without the Hidden shelf. */
  readonly hideActionEnabled?: boolean;
  readonly snoozedUntil?: string | null;
  /** When an awake, unsettled thread woke from its snooze by the timer. */
  readonly wokeAt?: string | null;
  /** It woke from its snooze and this device has not opened it since: the row says "Woke". */
  readonly woke?: boolean;
  readonly canSnooze?: boolean;
  readonly canUnsnooze?: boolean;
  readonly canSettle: boolean;
  /** Pinned on this device: the row leads the Inbox in the Pinned section. */
  readonly pinned: boolean;
  /** Archive can run now: a connected node and no turn running (`resolveThreadLifecycleAvailability`). */
  readonly canArchive: boolean;
  /** The message the search found in this thread, with the words to highlight; null otherwise. */
  readonly messageMatch?: (InboxMessageMatch & { readonly query: string }) | null;
  /** Server-owned provenance: set on a thread created on behalf of another (`ThreadLineage`). */
  readonly lineage?: ThreadLineage | null;
  /**
   * The title of the thread that started this one, or its machine's name when this phone does
   * not list it: the row names it ("from …") wherever the child shows alone.
   */
  readonly parentTitle?: string | null;
  /** Start of the running turn, if one runs. */
  readonly runningSince?: string | null;
  /** Done for its work group: settled, or at rest with nothing queued, whatever its connection. */
  readonly finished?: boolean;
  /** This row stands for its whole work group (`inboxWorkGroupModel.ts`). */
  readonly workGroup?: InboxWorkGroup;
  /** Delegated children folded under this row in Chats (`nestDelegatedInboxRows`). */
  readonly delegatedChildren?: ReadonlyArray<InboxThreadRow>;
  readonly settlementBlocker: ThreadSettlementBlocker | null;
  readonly mutationEnabled: boolean;
  readonly mutationBlocker: ThreadInboxMutationBlocker | null;
}

export interface InboxWorkGroup extends WorkGroupSummary {
  /** Every thread of the group, its first one included, in the group's order. */
  readonly rows: ReadonlyArray<InboxThreadRow>;
}

export interface InboxSection {
  /**
   * `buildInboxSections` lists Pinned, Active, Snoozed, Settled and Hidden;
   * Chats splits Active by what it needs (`chatsListModel.ts`) and lists the work groups.
   */
  readonly key:
    | "pinned"
    | "active"
    | "needs-you"
    | "groups"
    | "working"
    | "recent"
    | "settled"
    | "snoozed"
    | "hidden";
  readonly title:
    | "Pinned"
    | "Active"
    | "Needs you"
    | "Work groups"
    | "Working"
    | "Recent"
    | "Settled"
    | "Done"
    | "Snoozed"
    | "Hidden";
  readonly rows: ReadonlyArray<InboxThreadRow>;
}

export interface BuildInboxInput {
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
  /** Archived stubs are accepted; the inbox excludes every archived thread. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<InboxEnvironment>;
  readonly nodeScope?: EnvironmentId | null;
  /** Only this project's threads (`scopedProjectKey`); null or absent lists every project. */
  readonly projectScope?: string | null;
  readonly query?: string;
  readonly deliveryUnknownThreadIds?: ReadonlySet<string>;
  readonly localQueuedThreadIds?: ReadonlySet<string>;
  readonly pinnedThreadKeys?: ReadonlySet<string> | ReadonlyArray<string>;
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays;
  readonly nowMs?: number;
  /** When this device last saw each thread after it woke from snooze, by scoped key. */
  readonly wokeSeenAtByThreadKey?: Readonly<Record<string, string>>;
  /** What the nodes' message search found for `query`, by scoped key (`useInboxMessageSearch`). */
  readonly messageMatches?: ReadonlyMap<string, InboxMessageMatch>;
}

function scopedKey(environmentId: EnvironmentId, id: string): string {
  return `${environmentId}:${id}`;
}

function threadState(
  thread: SidebarThreadSummary,
  environment: InboxEnvironment | undefined,
  deliveryUnknownThreadIds: ReadonlySet<string>,
): InboxThreadState {
  // A stale environment's rows are last-known state: nothing on them may
  // present as live activity (or as actionable), whatever the cached fields
  // claim. Sourced from Hub presence via the environment row, not WS status.
  if (environment?.stale) return "offline";
  // The row as its own machine sees it (shared with the node's Live Activity counts); a request
  // outranks every machine-level state below.
  const live = liveThreadRowState(thread);
  if (live === "needs-input") return live;
  if (
    environment?.deliveryUnknown === true ||
    deliveryUnknownThreadIds.has(scopedKey(thread.environmentId, thread.id))
  ) {
    return "delivery-unknown";
  }
  if (environment?.connectionState === "offline") return "offline";
  if (live === "idle" && environment?.connectionState === "reconnecting") return "reconnecting";
  return live;
}

function statusLabel(state: InboxThreadState): string {
  switch (state) {
    case "needs-input":
      return "Needs input";
    case "delivery-unknown":
      return "Check delivery";
    case "working":
      return "Working";
    case "connecting":
      return "Connecting";
    case "limited":
      return "Limited";
    case "error":
      return "Error";
    case "reconnecting":
      return "Unavailable";
    case "offline":
      return "Offline";
    case "idle":
      return "Idle";
    case "settled":
      return "Settled";
  }
}

/**
 * One thread's state and its words as its inbox row shows them, for a surface
 * that lists the thread outside the inbox (a chat's delegated tasks).
 */
export function inboxThreadStatus(
  thread: SidebarThreadSummary,
  environment: InboxEnvironment | undefined,
): { readonly state: InboxThreadState; readonly label: string } {
  const state = threadState(thread, environment, new Set());
  return { state, label: statusLabel(state) };
}

function timestamp(thread: SidebarThreadSummary): string {
  return thread.updatedAt ?? thread.latestUserMessageAt ?? thread.createdAt;
}

/** A listed machine as the shared inbox model (and its mutation readiness) reads it. */
export function toThreadInboxEnvironment(environment: InboxEnvironment): ThreadInboxEnvironment {
  return {
    environmentId: environment.environmentId,
    label: environment.label,
    threadSettlementSupported: environment.threadSettlementSupported ?? false,
    threadSnoozeSupported: environment.threadSnoozeSupported ?? false,
    threadTriageSupported: environment.threadTriageSupported ?? false,
    autoSettleAfterDays: environment.autoSettleAfterDays,
    connected:
      environment.connectionState === "connected" || environment.connectionState === "read-only",
    mutationReady:
      environment.connectionState === "connected" && environment.mutationReady === true,
    shellCurrent: environment.stale !== true && environment.shellCurrent === true,
  };
}

/** Whether a change (archive, restore) can reach this machine now, by the shared rule. */
export function canChangeThreadsOn(environment: InboxEnvironment): boolean {
  return (
    environment.stale !== true &&
    threadInboxConnectionBlocker(toThreadInboxEnvironment(environment)) === null
  );
}

export function buildInboxSections(input: BuildInboxInput): ReadonlyArray<InboxSection> {
  const environmentById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment] as const),
  );
  const nowMs = input.nowMs ?? Date.now();
  const deliveryUnknown = new Set(input.deliveryUnknownThreadIds);
  for (const thread of input.threads) {
    if (environmentById.get(thread.environmentId)?.deliveryUnknown) {
      deliveryUnknown.add(scopedKey(thread.environmentId, thread.id));
    }
  }
  const inbox = buildThreadInbox({
    projects: input.projects,
    worktrees: input.worktrees,
    threads: input.threads,
    environments: input.environments.map(toThreadInboxEnvironment),
    localQueuedThreadKeys: input.localQueuedThreadIds,
    deliveryUnknownThreadKeys: deliveryUnknown,
    pinnedThreadKeys: input.pinnedThreadKeys,
    autoSettleAfterDays: input.autoSettleAfterDays,
    filters: {
      ...(input.nodeScope ? { environmentIds: [input.nodeScope] } : {}),
      ...(input.projectScope ? { projectKeys: [input.projectScope] } : {}),
      text: input.query,
      ...(input.messageMatches && input.messageMatches.size > 0
        ? { textMatchedKeys: new Set(input.messageMatches.keys()) }
        : {}),
    },
    nowMs,
  });

  const titleByThreadKey = new Map(
    input.threads.map(
      (thread) => [scopedKey(thread.environmentId, thread.id), thread.title] as const,
    ),
  );
  const linkedThreadKey = createLinkedThreadLookup(
    () => titleByThreadKey.keys(),
    (key) => titleByThreadKey.has(key),
  );
  const parentTitleOf = (thread: SidebarThreadSummary): string | null => {
    const remote = thread.workGroup?.startedBy;
    if (remote === undefined) {
      return delegatedParentTitle(thread.lineage, (parentId) =>
        titleByThreadKey.get(scopedKey(thread.environmentId, parentId)),
      );
    }
    const key = linkedThreadKey(thread.environmentId, remote.environmentId, remote.threadId);
    return titleByThreadKey.get(key)?.trim() || remote.nodeLabel;
  };

  const searchedText = input.query?.trim() ?? "";
  const messageMatchFor = (key: string) => {
    const match = searchedText.length > 0 ? input.messageMatches?.get(key) : undefined;
    return match ? { ...match, query: searchedText } : null;
  };
  const toRow = (entry: (typeof inbox.active)[number]): InboxThreadRow => {
    const thread = entry.thread!;
    const environment = environmentById.get(thread.environmentId);
    const nodeLabel = environment?.label || "Unknown machine";
    const isChat = isChatProject(entry.project);
    const projectLabel = projectDisplayLabel(entry.project, "Unknown project");
    const worktreeLabel = isChat
      ? CHAT_WORKSPACE_LABEL
      : entry.worktree?.title || entry.worktree?.branch || thread.branch || "Local workspace";
    const contextLabel = `${nodeLabel} · ${projectLabel} · ${worktreeLabel}`;
    const filed = entry.lifecycle.filed === true;
    const state =
      environment?.stale ||
      (environment?.connectionState === "offline" && !deliveryUnknown.has(entry.key))
        ? "offline"
        : entry.lifecycle.classification === "settled" && !filed
          ? "settled"
          : threadState(thread, environment, deliveryUnknown);
    const hide = resolveThreadHideAvailability(entry);
    const followUpQueue = followUpQueueBadgeOf(thread.followUpQueueSummary);
    const wokeAt =
      entry.lifecycle.classification === "active" ? threadSnoozeWokeAt(thread, nowMs) : null;
    const providerDriver =
      thread.session?.provider ??
      thread.providerDriver ??
      builtInProviderDriverForInstanceId(thread.modelSelection?.instanceId);
    return {
      key: entry.key,
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: entry.title || "Untitled task",
      nodeLabel,
      projectLabel,
      project: entry.project,
      isChat,
      isWorktree: Boolean(entry.worktree?.worktreePath ?? thread.worktreePath),
      worktreeLabel,
      contextLabel,
      state,
      statusLabel:
        state === "offline"
          ? (environment?.staleDetail ?? "Offline")
          : state === "limited"
            ? (deriveUsageLimitStatus(thread, nowMs)?.label ?? statusLabel(state))
            : filed && state === "working"
              ? "Settles when done"
              : statusLabel(state),
      updatedAt: entry.lifecycle.effectiveSettlementTimestamp ?? timestamp(thread),
      changeRequest: buildChangeRequestBadge(entry.worktree),
      roleLabel: environment?.role === "viewer" || environment?.role === "client" ? "Viewer" : null,
      followUpQueue,
      ...(thread.temporary !== undefined ? { temporary: true as const } : {}),
      providerDriver,
      providerLabel: providerDisplayLabel(providerDriver),
      attentionState: entry.lifecycle.classification,
      ...(filed ? { filed } : {}),
      hiddenByUser: hide.hidden,
      hideActionEnabled: hide.enabled,
      snoozedUntil:
        entry.lifecycle.classification === "snoozed" ? (thread.snoozedUntil ?? null) : null,
      wokeAt,
      // Only an idle row: a request, a failure or running work says more.
      woke:
        state === "idle" &&
        isThreadWokeUnseen({
          wokeAt,
          lastVisitedAt: input.wokeSeenAtByThreadKey?.[entry.key],
        }),
      canSnooze: entry.canSnooze,
      canUnsnooze:
        environment?.threadSnoozeSupported === true &&
        environment.mutationReady === true &&
        environment.shellCurrent === true &&
        environment.connectionState === "connected",
      // A working task files: the node settles it when the work ends.
      canSettle: entry.lifecycle.eligibility.canSettle || entry.lifecycle.settleFiles === true,
      pinned: entry.pinned,
      messageMatch: messageMatchFor(entry.key),
      lineage: thread.lineage ?? null,
      parentTitle: parentTitleOf(thread),
      runningSince: resolveRunningSince(thread),
      // Unconfirmed delivery must not look finished in a work group's summary.
      finished:
        !deliveryUnknown.has(entry.key) &&
        (entry.lifecycle.classification === "settled" ||
          (followUpQueue === null && liveThreadRowState(thread) === "idle")),
      // Archive's own rule: the shared connection rule plus a conversation and no running turn.
      canArchive:
        environment?.stale !== true && resolveThreadLifecycleAvailability(entry).archive.enabled,
      settlementBlocker: entry.lifecycle.settlementBlocker,
      mutationEnabled: entry.mutationEnabled,
      mutationBlocker: entry.mutationBlocker,
    };
  };

  // Pinned threads lead Active (`buildThreadInbox`); the phone lists them on their own.
  const pinned = inbox.active.filter((entry) => entry.pinned).map(toRow);
  const active = inbox.active.filter((entry) => !entry.pinned).map(toRow);
  const settled = inbox.settled.map(toRow);
  const snoozed = inbox.snoozed.map(toRow);
  const hidden = inbox.hidden.map(toRow);

  const sections: InboxSection[] = [];
  if (pinned.length > 0) sections.push({ key: "pinned", title: "Pinned", rows: pinned });
  if (active.length > 0) sections.push({ key: "active", title: "Active", rows: active });
  if (snoozed.length > 0) sections.push({ key: "snoozed", title: "Snoozed", rows: snoozed });
  if (settled.length > 0) sections.push({ key: "settled", title: "Settled", rows: settled });
  if (hidden.length > 0) sections.push({ key: "hidden", title: "Hidden", rows: hidden });
  return sections;
}

export type InboxEmptyState = "connect-node" | "add-project" | "new-task" | "clear-filter" | null;

/** What an empty list says and offers. */
export const INBOX_EMPTY_COPY: Readonly<
  Record<
    Exclude<InboxEmptyState, null>,
    { readonly title: string; readonly detail: string; readonly actionLabel: string }
  >
> = {
  // The internal id stays `connect-node`; only the copy moves off the noun.
  "connect-node": {
    title: "Add a machine",
    detail: "Use your Hub or pair a machine directly to bring its work into Ryco.",
    actionLabel: "Add a machine",
  },
  "add-project": {
    title: "No projects yet",
    detail: "Add a remote workspace on a connected machine to start working.",
    actionLabel: "Open Projects",
  },
  "new-task": {
    title: "No tasks yet",
    detail: "Start a task inside one of your projects.",
    actionLabel: "Open Projects",
  },
  "clear-filter": {
    title: "Nothing matches",
    detail: "No chats for this filter, machine or project.",
    actionLabel: "Show all chats",
  },
};

export function resolveInboxEmptyState(input: {
  readonly environmentCount: number;
  readonly projectCount: number;
  readonly threadCount: number;
  readonly hasFilter: boolean;
}): InboxEmptyState {
  if (input.environmentCount === 0) return "connect-node";
  // "No project" chats are threads without a project to start new work in (projectCount
  // excludes them), so hidden threads point at the filter before any missing project.
  if (input.threadCount > 0 && input.hasFilter) return "clear-filter";
  if (input.projectCount === 0) return "add-project";
  if (input.threadCount === 0) return "new-task";
  return null;
}

/**
 * Structural equality for row field values, bounded in depth. Row fields are
 * primitives or small plain records (badge, the store's
 * project record); anything deeper than `depth` compares by identity.
 */
function rowValueEqual(left: unknown, right: unknown, depth: number): boolean {
  if (Object.is(left, right)) return true;
  if (depth === 0 || typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  if (leftKeys.length !== Object.keys(rightRecord).length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    if (!rowValueEqual(leftRecord[key], rightRecord[key], depth - 1)) return false;
  }
  return true;
}

const ROW_EQUALITY_DEPTH = 4;

/**
 * Reuse the previous build's row (and section, and section list) objects
 * wherever the new build is structurally identical.
 *
 * `buildInboxSections` derives every row afresh, so a single live event used
 * to hand every memoized row a new object and re-render the whole list. With
 * identity preserved for unchanged rows, only the rows whose content moved
 * re-render.
 */
export function stabilizeInboxSections(
  previous: ReadonlyArray<InboxSection>,
  next: ReadonlyArray<InboxSection>,
): ReadonlyArray<InboxSection> {
  if (previous.length === 0) return next;
  // A row that stands for a work group or holds folded children shares its key with the plain one.
  const rowId = (row: InboxThreadRow) =>
    `${row.workGroup ? "group" : row.delegatedChildren ? "host" : "row"}:${row.key}`;
  const previousRows = new Map<string, InboxThreadRow>();
  const remember = (row: InboxThreadRow) => {
    previousRows.set(rowId(row), row);
    row.workGroup?.rows.forEach(remember);
    row.delegatedChildren?.forEach(remember);
  };
  for (const section of previous) section.rows.forEach(remember);
  const stabilizeRow = (row: InboxThreadRow): InboxThreadRow => {
    // The rows inside keep their identity too, so a change in one re-renders only that one.
    const next: InboxThreadRow = row.workGroup
      ? { ...row, workGroup: { ...row.workGroup, rows: row.workGroup.rows.map(stabilizeRow) } }
      : row.delegatedChildren
        ? { ...row, delegatedChildren: row.delegatedChildren.map(stabilizeRow) }
        : row;
    const candidate = previousRows.get(rowId(row));
    return candidate !== undefined && rowValueEqual(candidate, next, ROW_EQUALITY_DEPTH)
      ? candidate
      : next;
  };
  const previousSections = new Map(previous.map((section) => [section.key, section] as const));
  let sectionsReused = previous.length === next.length;
  const sections = next.map((section, sectionIndex) => {
    const before = previousSections.get(section.key);
    let rowsReused = before !== undefined && before.rows.length === section.rows.length;
    const rows = section.rows.map((row, rowIndex) => {
      const stable = stabilizeRow(row);
      if (before?.rows[rowIndex] !== stable) rowsReused = false;
      return stable;
    });
    const stableSection =
      rowsReused && before !== undefined && before.title === section.title
        ? before
        : { ...section, rows };
    if (previous[sectionIndex] !== stableSection) sectionsReused = false;
    return stableSection;
  });
  return sectionsReused ? previous : sections;
}

/** A per-screen `stabilizeInboxSections` that remembers its previous result. */
export function createInboxSectionStabilizer(): (
  next: ReadonlyArray<InboxSection>,
) => ReadonlyArray<InboxSection> {
  let previous: ReadonlyArray<InboxSection> = [];
  return (next) => {
    previous = stabilizeInboxSections(previous, next);
    return previous;
  };
}
