import { isChatProject } from "@ryco/shared/projectKind";
import { threadHasConversation } from "@ryco/shared/threadFork";
import { canSnoozeThread, isThreadSnoozed } from "@ryco/shared/threadSnooze";
import { threadMatchesTagFilter } from "@ryco/shared/threadTags";
import { deriveThreadActivityStatus } from "./threadActivityStatus.ts";
import { isThreadFailed } from "./threadFailure.ts";
import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  SidebarAutoSettleAfterDays,
  ThreadId,
  WorktreeId,
} from "@ryco/contracts";
import {
  resolveAutoSettleAfterDays,
  canFileThreadForSettlement,
  canSettleThread,
  classifyThreadSettlement,
  compareActiveInboxEntries,
  compareSettledInboxEntries,
  getEffectiveSettlementTimestamp,
  getNextThreadSettlementEvaluationAtMs,
  getThreadAutoSettlementBlocker,
  threadUserAnchorTimestamp,
  type CanSettleThreadResult,
  type ThreadAutoSettlementBlocker,
  type ThreadSettlementBlocker,
  type ThreadSettlementClassification,
  type ThreadSettlementInput,
} from "@ryco/shared/threadSettlement";
import {
  pullRequestLinkSearchTerms,
  resolveThreadPullRequestLink,
  type WorktreePullRequestLink,
} from "@ryco/shared/worktreePullRequests";

import type { ThreadCapabilitySupport } from "../../rpc/environmentServerConfigs.ts";
import { scopeThreadRef, scopedProjectKey, scopedThreadKey } from "../../scoped.ts";
import { CHAT_PROJECT_LABEL } from "../composer/chatDrafts.ts";
import { isThreadArchiveBlockedByTurn } from "../lifecycle/index.ts";
import {
  isArchivedThreadStub,
  type Project,
  type SidebarThreadOrStub,
  type SidebarThreadSummary,
  type SidebarWorktreeSummary,
} from "./types.ts";

export interface ThreadInboxEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /**
   * The environment's own answer (`resolveEnvironmentThreadCapabilities`). An
   * explicit `false` keeps every thread Active, as on nodes that predate
   * settlement; `"unknown"` classifies by what the node recorded and allows no
   * settlement or snooze change.
   */
  readonly threadSettlementSupported: ThreadCapabilitySupport;
  readonly threadSnoozeSupported?: ThreadCapabilitySupport | undefined;
  /** The Hidden shelf and settling a working thread (`threadTriage`). */
  readonly threadTriageSupported?: ThreadCapabilitySupport | undefined;
  /**
   * The node's own automatic settlement rule, so every client lists its threads
   * alike. Undefined for a node that leaves the rule to clients (an older one)
   * or one this client knows no rule of: its threads follow the client's
   * `autoSettleAfterDays`.
   */
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays | undefined;
  readonly connected: boolean;
  readonly mutationReady: boolean;
  readonly shellCurrent: boolean;
}

export interface ThreadInboxDraftSummary {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly createdAt: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly worktreeId?: WorktreeId | null | undefined;
  readonly promotedTo?: ScopedThreadRef | null | undefined;
}

export interface ThreadInboxFilters {
  readonly environmentIds?: ReadonlyArray<EnvironmentId> | undefined;
  readonly projectKeys?: ReadonlyArray<string> | undefined;
  readonly worktreeKeys?: ReadonlyArray<string> | undefined;
  /** Tags a thread must all carry (case-insensitive); a draft carries none. */
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly text?: string | undefined;
  /**
   * Thread keys the text found elsewhere (a message search on the node): they
   * pass the text filter whatever their title says. The other filters still apply.
   */
  readonly textMatchedKeys?: ReadonlySet<string> | undefined;
}

export type ThreadInboxMutationBlocker =
  | "client-draft"
  | "unsupported"
  | "disconnected"
  | "read-only"
  | "shell-stale";

/** The owning node cannot take a change from this client right now. */
export type ThreadInboxConnectionBlocker = Extract<
  ThreadInboxMutationBlocker,
  "disconnected" | "shell-stale" | "read-only"
>;

export interface ThreadInboxLifecycle {
  readonly classification:
    | Exclude<ThreadSettlementClassification, "excluded">
    | "snoozed"
    | "hidden";
  /**
   * Settled while it worked: it lists as settled, and the node settles it when the work ends
   * (`settleWhenIdleAt`).
   */
  readonly filed?: boolean | undefined;
  /** Settle would file the thread now: it is working and its node supports filing. */
  readonly settleFiles?: boolean | undefined;
  readonly eligibility: CanSettleThreadResult;
  readonly effectiveSettlementTimestamp: string | null;
  readonly settlementBlocker: ThreadSettlementBlocker | null;
  /** Why the thread cannot be snoozed, by `canSnoozeThread`'s rule. */
  readonly snoozeBlocker: ThreadSettlementBlocker | null;
  /** Why automatic settlement is held back; manual settle is unaffected. */
  readonly autoSettlementBlocker: ThreadAutoSettlementBlocker | null;
}

export interface ThreadInboxEntry {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly thread: SidebarThreadSummary | null;
  readonly draft: ThreadInboxDraftSummary | null;
  readonly title: string;
  readonly createdAt: string;
  readonly project: Project | null;
  readonly worktree: SidebarWorktreeSummary | null;
  readonly environment: ThreadInboxEnvironment;
  readonly lifecycle: ThreadInboxLifecycle;
  readonly mutationEnabled: boolean;
  readonly mutationBlocker: ThreadInboxMutationBlocker | null;
  readonly pinned: boolean;
  readonly current: boolean;
  readonly isDraft: boolean;
  readonly canSnooze: boolean;
}

/** Why settling a thread, or moving it back to Active, cannot run. */
export type ThreadSettleBlocker = ThreadInboxMutationBlocker | ThreadSettlementBlocker;
/** Why snoozing a thread, or waking it, cannot run. */
export type ThreadSnoozeBlocker = ThreadInboxMutationBlocker | ThreadSettlementBlocker;
export type ThreadArchiveBlocker =
  | ThreadInboxConnectionBlocker
  | "no-conversation"
  | "turn-running";
export type ThreadMarkUnreadBlocker = "no-completed-turn";

export interface ThreadLifecycleActionAvailability<Blocker extends string> {
  readonly enabled: boolean;
  /** Why the action cannot run; null while it can. Clients word it themselves. */
  readonly blocker: Blocker | null;
}

/**
 * What can be done to one inbox thread now, for every surface that offers it:
 * Inbox rows, the command palette and the keyboard shortcuts. Settle and
 * snooze describe what their toggle runs: Move to Active on a settled thread,
 * Unsnooze on a snoozed one.
 */
export interface ThreadLifecycleAvailability {
  readonly settle: ThreadLifecycleActionAvailability<ThreadSettleBlocker> & {
    readonly settled: boolean;
  };
  readonly snooze: ThreadLifecycleActionAvailability<ThreadSnoozeBlocker> & {
    readonly snoozedUntil: string | null;
  };
  readonly archive: ThreadLifecycleActionAvailability<ThreadArchiveBlocker>;
  readonly markUnread: ThreadLifecycleActionAvailability<ThreadMarkUnreadBlocker>;
}

export type ThreadLifecycleAction = keyof ThreadLifecycleAvailability;

export interface BuildThreadInboxInput {
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
  /** Archived stubs are accepted and, like every archived thread, excluded. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<ThreadInboxEnvironment>;
  readonly pinnedThreadKeys?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  readonly localQueuedThreadKeys?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  readonly deliveryUnknownThreadKeys?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  readonly drafts?: ReadonlyArray<ThreadInboxDraftSummary> | undefined;
  readonly filters?: ThreadInboxFilters | undefined;
  readonly currentThreadKey?: string | null | undefined;
  /** This client's rule, for environments whose node states none of its own. */
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays | undefined;
  readonly nowMs: number;
}

export interface ThreadInboxModel {
  readonly active: ThreadInboxEntry[];
  readonly settled: ThreadInboxEntry[];
  readonly snoozed: ThreadInboxEntry[];
  /** The Hidden shelf, newest first. */
  readonly hidden: ThreadInboxEntry[];
  readonly excludedCount: number;
  readonly nextSettlementEvaluationAtMs: number | null;
}

export type ThreadHiddenShelfInput = Pick<
  SidebarThreadSummary,
  | "hiddenAt"
  | "session"
  | "latestTurn"
  | "interactionMode"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "hasActionableProposedPlan"
  | "backgroundLiveness"
>;

/**
 * Whether a thread needs the person: an approval, an answer or a plan to review, or a failure
 * since it was put on the Hidden shelf (`since`). Hiding it again after the failure puts it back.
 */
export function threadNeedsAttention(
  thread: ThreadHiddenShelfInput,
  since: string | null,
): boolean {
  const activity = deriveThreadActivityStatus(thread);
  if (activity === "approval" || activity === "input" || activity === "plan-ready") return true;
  if (!isThreadFailed(thread)) return false;
  const failedAt = Date.parse(
    (thread.latestTurn?.state === "error" ? thread.latestTurn.completedAt : null) ??
      thread.session?.updatedAt ??
      "",
  );
  const sinceMs = Date.parse(since ?? "");
  // A failure of unknown time counts as new.
  return !Number.isFinite(failedAt) || !Number.isFinite(sinceMs) || failedAt >= sinceMs;
}

/**
 * The Hidden shelf (T3 Code #21105): a hidden thread stays out of the Inbox while it works and
 * after it finishes, and comes back on its own only while it needs the person.
 */
export function isThreadOnHiddenShelf(thread: ThreadHiddenShelfInput): boolean {
  if (thread.hiddenAt == null) return false;
  return !threadNeedsAttention(thread, thread.hiddenAt);
}

export function scopedInboxWorktreeKey(
  environmentId: EnvironmentId,
  worktreeId: WorktreeId,
): string {
  return `${environmentId}:${worktreeId}`;
}

function toKeySet(
  values: ReadonlySet<string> | ReadonlyArray<string> | undefined,
): ReadonlySet<string> {
  return values instanceof Set ? values : new Set(values ?? []);
}

function fallbackEnvironment(environmentId: EnvironmentId): ThreadInboxEnvironment {
  return {
    environmentId,
    label: environmentId,
    threadSettlementSupported: "unknown",
    connected: false,
    mutationReady: false,
    shellCurrent: false,
  };
}

function resolveWorktree(input: {
  readonly thread: Pick<
    SidebarThreadSummary,
    "environmentId" | "projectId" | "worktreeId" | "worktreePath"
  >;
  readonly worktreeByKey: ReadonlyMap<string, SidebarWorktreeSummary>;
  readonly worktreesByProjectKey: ReadonlyMap<string, ReadonlyArray<SidebarWorktreeSummary>>;
}): SidebarWorktreeSummary | null {
  if (input.thread.worktreeId) {
    return (
      input.worktreeByKey.get(
        scopedInboxWorktreeKey(input.thread.environmentId, input.thread.worktreeId as WorktreeId),
      ) ?? null
    );
  }
  if (input.thread.worktreePath === null) {
    return null;
  }
  return (
    input.worktreesByProjectKey
      .get(
        scopedProjectKey({
          environmentId: input.thread.environmentId,
          projectId: input.thread.projectId,
        }),
      )
      ?.find((worktree) => worktree.worktreePath === input.thread.worktreePath) ?? null
  );
}

function indexWorktrees(worktrees: ReadonlyArray<SidebarWorktreeSummary>) {
  const worktreeByKey = new Map(
    worktrees.map(
      (worktree) =>
        [scopedInboxWorktreeKey(worktree.environmentId, worktree.id), worktree] as const,
    ),
  );
  const worktreesByProjectKey = new Map<string, SidebarWorktreeSummary[]>();
  for (const worktree of worktrees) {
    const key = scopedProjectKey({
      environmentId: worktree.environmentId,
      projectId: worktree.projectId,
    });
    const projectWorktrees = worktreesByProjectKey.get(key);
    if (projectWorktrees) projectWorktrees.push(worktree);
    else worktreesByProjectKey.set(key, [worktree]);
  }
  return { worktreeByKey, worktreesByProjectKey };
}

/**
 * The workspace each thread belongs to, by the inbox's rule (its workspace id, else its
 * checkout path): for surfaces that list threads outside the inbox, such as the palette.
 */
export function createThreadWorktreeResolver(
  worktrees: ReadonlyArray<SidebarWorktreeSummary>,
): (
  thread: Pick<SidebarThreadSummary, "environmentId" | "projectId" | "worktreeId" | "worktreePath">,
) => SidebarWorktreeSummary | null {
  const index = indexWorktrees(worktrees);
  return (thread) => resolveWorktree({ thread, ...index });
}

/**
 * Why a change cannot reach the thread's node now, or null: it must be
 * connected, its shell current and mutations allowed for this client. Archive,
 * restore and every other lifecycle change share it.
 */
export function threadInboxConnectionBlocker(
  environment: Pick<ThreadInboxEnvironment, "connected" | "shellCurrent" | "mutationReady">,
): ThreadInboxConnectionBlocker | null {
  if (!environment.connected) return "disconnected";
  if (!environment.shellCurrent) return "shell-stale";
  if (!environment.mutationReady) return "read-only";
  return null;
}

/** A change that needs `support`, the node's own answer for the capability. */
function capabilityBlocker(
  environment: ThreadInboxEnvironment,
  support: ThreadCapabilitySupport | undefined,
): ThreadInboxMutationBlocker | null {
  if (support === false) return "unsupported";
  const blocker = threadInboxConnectionBlocker(environment);
  if (blocker !== null) return blocker;
  // Connected, but the node's own capabilities have not arrived yet.
  if (support !== true) return "shell-stale";
  return null;
}

function mutationBlocker(
  environment: ThreadInboxEnvironment,
  isDraft: boolean,
): ThreadInboxMutationBlocker | null {
  if (isDraft) return "client-draft";
  return capabilityBlocker(environment, environment.threadSettlementSupported);
}

/**
 * Why an awake thread cannot be snoozed: the node must take settlement and
 * Snooze, then the thread must be snoozable by `canSnoozeThread`'s rule. One
 * rule for the entry's `canSnooze` and its lifecycle availability.
 */
function awakeSnoozeBlocker(
  environment: ThreadInboxEnvironment,
  mutation: ThreadInboxMutationBlocker | null,
  eligibility: ThreadSettlementBlocker | null,
): ThreadSnoozeBlocker | null {
  return (
    mutation ?? capabilityBlocker(environment, environment.threadSnoozeSupported) ?? eligibility
  );
}

/**
 * The settlement policy's capability input, decided here only. A node's own
 * `false` turns settlement off; an environment not heard from yet still
 * classifies by what its node recorded (manual settlement, the automatic
 * rule), while its mutations stay blocked by {@link mutationBlocker}.
 */
function policySettlementSupported(support: ThreadCapabilitySupport): boolean {
  return support !== false;
}

/**
 * The pull request a thread is judged by. A workspace that carried several
 * (a shipped one, then its follow-up) settles each thread on the one its own
 * activity belongs to, so shipping #675 still settles its thread while the
 * follow-up #677 stays open.
 */
function threadPullRequestSettlementFields(
  thread: SidebarThreadSummary,
  worktree: SidebarWorktreeSummary | null,
): Pick<ThreadSettlementInput, "prNumber" | "prState" | "prTerminalAt"> {
  if (worktree === null) return { prNumber: null, prState: null, prTerminalAt: null };
  if (worktree.pullRequests === undefined) {
    return {
      prNumber: worktree.prNumber,
      prState: worktree.prState,
      // Absent (undefined) means the server predates the field: legacy merged rule.
      prTerminalAt: worktree.prTerminalAt,
    };
  }
  const link = resolveThreadWorkspacePullRequestLink(thread, worktree);
  return {
    prNumber: link?.number ?? null,
    prState: link?.state ?? null,
    prTerminalAt: link?.terminalAt ?? null,
  };
}

/**
 * The one of its workspace's pull requests a thread answers to — what settles
 * it, and what its inbox row names. Undefined when the workspace comes from a
 * server that predates links (callers fall back to its one flat pull request).
 */
export function resolveThreadWorkspacePullRequestLink(
  thread: Pick<SidebarThreadSummary, "createdAt" | "latestUserMessageAt" | "latestTurn">,
  worktree: Pick<SidebarWorktreeSummary, "pullRequests"> | null,
): WorktreePullRequestLink | null | undefined {
  if (worktree === null) return null;
  if (worktree.pullRequests === undefined) return undefined;
  return resolveThreadPullRequestLink(
    worktree.pullRequests,
    threadUserAnchorTimestamp({
      createdAt: thread.createdAt,
      latestUserMessageAt: thread.latestUserMessageAt,
      latestTurnRequestedAt: thread.latestTurn?.requestedAt ?? null,
    }),
  );
}

/** What copying a thread's reference puts on the clipboard. */
export interface ThreadReferenceCopyTarget {
  readonly kind: "pull-request" | "thread";
  readonly value: string;
}

/**
 * A thread's pull request link when it is known (the URL of the link
 * `resolveThreadWorkspacePullRequestLink` picks, which is never a dismissed
 * one), else its ID.
 */
export function resolveThreadReferenceCopyTarget(input: {
  readonly threadId: ThreadId;
  readonly pullRequestUrl: string | null | undefined;
}): ThreadReferenceCopyTarget {
  return input.pullRequestUrl
    ? { kind: "pull-request", value: input.pullRequestUrl }
    : { kind: "thread", value: input.threadId };
}

function settlementInput(input: {
  readonly thread: SidebarThreadSummary;
  readonly worktree: SidebarWorktreeSummary | null;
  readonly environment: Pick<ThreadInboxEnvironment, "threadSettlementSupported">;
  readonly pinned: boolean;
  readonly hasLocalQueuedMessage: boolean;
  readonly deliveryUnknown: boolean;
  readonly autoSettleAfterDays: SidebarAutoSettleAfterDays;
  readonly nowMs: number;
}): ThreadSettlementInput {
  return {
    threadSettlementSupported: policySettlementSupported(
      input.environment.threadSettlementSupported,
    ),
    archivedAt: input.thread.archivedAt,
    deletedAt: null,
    worktreeArchivedAt: input.worktree?.archivedAt ?? null,
    settledOverride: input.thread.settledOverride ?? null,
    settledAt: input.thread.settledAt ?? null,
    sessionStatus: input.thread.session?.orchestrationStatus ?? null,
    latestTurnState: input.thread.latestTurn?.state ?? null,
    latestTurnRequestedAt: input.thread.latestTurn?.requestedAt ?? null,
    latestTurnStartedAt: input.thread.latestTurn?.startedAt ?? null,
    latestTurnCompletedAt: input.thread.latestTurn?.completedAt ?? null,
    latestUserMessageAt: input.thread.latestUserMessageAt,
    hasPendingApprovals: input.thread.hasPendingApprovals,
    hasPendingUserInput:
      input.thread.hasPendingUserInput || deriveThreadActivityStatus(input.thread) === "plan-ready",
    hasLocalQueuedMessage: input.hasLocalQueuedMessage,
    deliveryUnknown: input.deliveryUnknown,
    pinned: input.pinned,
    backgroundLiveness: input.thread.backgroundLiveness ?? null,
    pullRequestWatched: (input.thread.pullRequestWatches?.active.length ?? 0) > 0,
    commandWatched: input.thread.commandWatchCount !== undefined,
    ...threadPullRequestSettlementFields(input.thread, input.worktree),
    worktreeUpdatedAt: input.worktree?.updatedAt ?? null,
    updatedAt: input.thread.updatedAt ?? null,
    createdAt: input.thread.createdAt,
    autoSettleAfterDays: input.autoSettleAfterDays,
    nowMs: input.nowMs,
  };
}

export interface ThreadSnoozeEligibilityInput {
  readonly thread: SidebarThreadSummary;
  readonly worktree?: SidebarWorktreeSummary | null | undefined;
  readonly environment: Pick<ThreadInboxEnvironment, "threadSettlementSupported">;
  /** A locally queued follow-up blocks snoozing, as in the inbox. */
  readonly hasLocalQueuedMessage: boolean;
  readonly deliveryUnknown?: boolean | undefined;
  readonly nowMs: number;
}

/**
 * The inbox's snooze eligibility for one thread, for surfaces outside the
 * inbox. Snoozing is a change, so only a node that stated settlement support
 * allows it.
 */
export function deriveThreadSnoozeEligibility(
  input: ThreadSnoozeEligibilityInput,
): ReturnType<typeof canSnoozeThread> {
  return canSnoozeThread(
    settlementInput({
      thread: input.thread,
      worktree: input.worktree ?? null,
      environment: {
        threadSettlementSupported: input.environment.threadSettlementSupported === true,
      },
      pinned: false,
      hasLocalQueuedMessage: input.hasLocalQueuedMessage,
      deliveryUnknown: input.deliveryUnknown ?? false,
      autoSettleAfterDays: resolveAutoSettleAfterDays(undefined),
      nowMs: input.nowMs,
    }),
  );
}

function filterEntry(entry: ThreadInboxEntry, filters: ThreadInboxFilters | undefined): boolean {
  if (!filters) return true;
  if (filters.environmentIds && !filters.environmentIds.includes(entry.environment.environmentId)) {
    return false;
  }
  if (
    filters.projectKeys &&
    !filters.projectKeys.includes(
      scopedProjectKey({
        environmentId: entry.ref.environmentId,
        projectId: entry.project?.id ?? entry.thread?.projectId ?? entry.draft!.projectId,
      }),
    )
  ) {
    return false;
  }
  if (filters.worktreeKeys) {
    if (
      entry.worktree === null ||
      !filters.worktreeKeys.includes(
        scopedInboxWorktreeKey(entry.environment.environmentId, entry.worktree.id),
      )
    ) {
      return false;
    }
  }

  if (filters.tags && !threadMatchesTagFilter(entry.thread?.tags, filters.tags)) return false;

  const text = filters.text?.trim().toLocaleLowerCase();
  if (!text) return true;
  if (filters.textMatchedKeys?.has(entry.key)) return true;
  return [
    entry.title,
    ...(entry.thread?.tags ?? []),
    entry.environment.label,
    entry.project?.name,
    // A chat reads "No project" everywhere it is listed, so that is what finds it.
    isChatProject(entry.project) ? CHAT_PROJECT_LABEL : null,
    entry.project?.cwd,
    entry.worktree?.title,
    entry.worktree?.branch,
    entry.worktree?.prTitle,
    entry.worktree?.issueTitle,
    entry.worktree?.workItemKey,
    entry.worktree?.workItemTitle,
    // Every pull request the workspace carried, so "#675", "owner/repo#675" or its URL finds
    // its thread.
    ...pullRequestLinkSearchTerms(entry.worktree?.pullRequests ?? []),
  ].some((value) => value?.toLocaleLowerCase().includes(text) === true);
}

/**
 * A local draft as a thread summary with nothing sent: what an inbox row shows
 * for a draft entry, whose `thread` stays null.
 */
export function inboxDraftThreadSummary(draft: ThreadInboxDraftSummary): SidebarThreadSummary {
  return {
    id: draft.threadId,
    environmentId: draft.environmentId,
    projectId: draft.projectId,
    title: draft.title,
    interactionMode: "default",
    session: null,
    createdAt: draft.createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestTurn: null,
    branch: draft.branch,
    worktreePath: draft.worktreePath,
    worktreeId: draft.worktreeId ?? null,
    manualStatusBucket: null,
    manualPosition: 0,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  };
}

/** One thread's place in the inbox, before anything a list or an action needs. */
export interface ThreadInboxPlacement {
  /** The settlement policy's input, for eligibility and timing. */
  readonly policyInput: ThreadSettlementInput;
  /** Excluded threads are not listed at all. */
  readonly classification: ThreadSettlementClassification | "snoozed" | "hidden";
  /** Snoozed and still asleep. */
  readonly snoozed: boolean;
  /** Settled while it worked: listed as settled until the node settles it. */
  readonly filed: boolean;
}

/**
 * Where one thread sits in the inbox: the settlement policy, then snooze, the Hidden shelf and
 * filing. The inbox lists by it; a surface that only needs the rule (the node's Live Activity
 * counts) uses it without building the whole inbox.
 */
export function placeThreadInInbox(input: {
  readonly thread: SidebarThreadSummary;
  readonly worktree: SidebarWorktreeSummary | null;
  readonly environment: Pick<
    ThreadInboxEnvironment,
    "threadSettlementSupported" | "autoSettleAfterDays"
  >;
  readonly pinned: boolean;
  readonly hasLocalQueuedMessage: boolean;
  readonly deliveryUnknown: boolean;
  /** This client's rule, for an environment that states none of its own. */
  readonly clientAutoSettleAfterDays: SidebarAutoSettleAfterDays;
  readonly nowMs: number;
}): ThreadInboxPlacement {
  const { thread } = input;
  const policyInput = settlementInput({
    thread,
    worktree: input.worktree,
    environment: input.environment,
    pinned: input.pinned,
    hasLocalQueuedMessage: input.hasLocalQueuedMessage,
    deliveryUnknown: input.deliveryUnknown,
    // Each node's threads by its own rule; time boundaries use this client's clock.
    autoSettleAfterDays:
      input.environment.autoSettleAfterDays === undefined
        ? input.clientAutoSettleAfterDays
        : input.environment.autoSettleAfterDays,
    nowMs: input.nowMs,
  });
  const classification = classifyThreadSettlement(policyInput);
  if (classification === "excluded") {
    return { policyInput, classification, snoozed: false, filed: false };
  }
  const snoozed =
    isThreadSnoozed(thread, input.nowMs) &&
    !policyInput.hasLocalQueuedMessage &&
    !policyInput.deliveryUnknown;
  // Settled while it worked: listed as settled until the node settles it, unless it needs
  // the person meanwhile.
  const filed =
    thread.settleWhenIdleAt != null &&
    classification === "active" &&
    !threadNeedsAttention(thread, thread.settleWhenIdleAt);
  return {
    policyInput,
    classification: isThreadOnHiddenShelf(thread)
      ? "hidden"
      : snoozed
        ? "snoozed"
        : filed
          ? "settled"
          : classification,
    snoozed,
    filed,
  };
}

export function buildThreadInbox(input: BuildThreadInboxInput): ThreadInboxModel {
  const pinnedKeys = toKeySet(input.pinnedThreadKeys);
  const localQueueKeys = toKeySet(input.localQueuedThreadKeys);
  const deliveryUnknownKeys = toKeySet(input.deliveryUnknownThreadKeys);
  const environmentById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment] as const),
  );
  const projectByKey = new Map(
    input.projects.map(
      (project) =>
        [
          scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
          project,
        ] as const,
    ),
  );
  const { worktreeByKey, worktreesByProjectKey } = indexWorktrees(input.worktrees);
  const serverThreadKeys = new Set(
    input.threads.map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );

  const clientAutoSettleAfterDays = resolveAutoSettleAfterDays(input.autoSettleAfterDays);
  let excludedCount = 0;
  let nextSettlementEvaluationAtMs: number | null = null;
  const entries: ThreadInboxEntry[] = [];
  for (const thread of input.threads) {
    // Archived threads are never in the inbox, whatever their state; a stub knows no more.
    if (isArchivedThreadStub(thread)) {
      excludedCount += 1;
      continue;
    }
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    const environment =
      environmentById.get(thread.environmentId) ?? fallbackEnvironment(thread.environmentId);
    const project =
      projectByKey.get(
        scopedProjectKey({
          environmentId: thread.environmentId,
          projectId: thread.projectId,
        }),
      ) ?? null;
    const worktree = resolveWorktree({ thread, worktreeByKey, worktreesByProjectKey });
    const pinned = pinnedKeys.has(key);
    const placement = placeThreadInInbox({
      thread,
      worktree,
      environment,
      pinned,
      // The node's own follow-up queue counts like this device's.
      hasLocalQueuedMessage: localQueueKeys.has(key) || thread.followUpQueueSummary !== undefined,
      deliveryUnknown: deliveryUnknownKeys.has(key),
      clientAutoSettleAfterDays,
      nowMs: input.nowMs,
    });
    const { policyInput, snoozed, filed } = placement;
    const nextEvaluationAtMs = getNextThreadSettlementEvaluationAtMs(policyInput);
    if (
      nextEvaluationAtMs !== null &&
      (nextSettlementEvaluationAtMs === null || nextEvaluationAtMs < nextSettlementEvaluationAtMs)
    ) {
      nextSettlementEvaluationAtMs = nextEvaluationAtMs;
    }
    if (placement.classification === "excluded") {
      excludedCount += 1;
      continue;
    }
    const classification = placement.classification;
    if (snoozed) {
      const wake = Date.parse(thread.snoozedUntil!);
      nextSettlementEvaluationAtMs = Math.min(nextSettlementEvaluationAtMs ?? wake, wake);
    }
    const eligibility = canSettleThread(policyInput);
    const snoozeEligibility = canSnoozeThread(policyInput);
    const blocker = mutationBlocker(environment, false);
    entries.push({
      key,
      ref,
      thread,
      draft: null,
      title: thread.title,
      createdAt: thread.createdAt,
      project,
      worktree,
      environment,
      lifecycle: {
        classification,
        ...(filed ? { filed } : {}),
        ...(environment.threadTriageSupported === true && canFileThreadForSettlement(policyInput)
          ? { settleFiles: true }
          : {}),
        eligibility,
        effectiveSettlementTimestamp: filed
          ? thread.settleWhenIdleAt!
          : getEffectiveSettlementTimestamp(policyInput),
        settlementBlocker: eligibility.blocker,
        snoozeBlocker: snoozeEligibility.blocker,
        autoSettlementBlocker: getThreadAutoSettlementBlocker(policyInput),
      },
      mutationEnabled: blocker === null,
      mutationBlocker: blocker,
      pinned,
      current: input.currentThreadKey === key,
      isDraft: false,
      canSnooze: awakeSnoozeBlocker(environment, blocker, snoozeEligibility.blocker) === null,
    });
  }

  for (const draft of input.drafts ?? []) {
    const promotedKey = draft.promotedTo ? scopedThreadKey(draft.promotedTo) : null;
    if (promotedKey !== null && serverThreadKeys.has(promotedKey)) {
      continue;
    }
    const ref = draft.promotedTo ?? scopeThreadRef(draft.environmentId, draft.threadId);
    const key = scopedThreadKey(ref);
    if (serverThreadKeys.has(key)) {
      continue;
    }
    const environment =
      environmentById.get(draft.environmentId) ?? fallbackEnvironment(draft.environmentId);
    const thread = inboxDraftThreadSummary(draft);
    const project =
      projectByKey.get(
        scopedProjectKey({
          environmentId: draft.environmentId,
          projectId: draft.projectId,
        }),
      ) ?? null;
    const worktree = resolveWorktree({ thread, worktreeByKey, worktreesByProjectKey });
    entries.push({
      key,
      ref,
      thread: null,
      draft,
      title: draft.title,
      createdAt: draft.createdAt,
      project,
      worktree,
      environment,
      lifecycle: {
        classification: "active",
        eligibility: { canSettle: false, blocker: "unsupported" },
        effectiveSettlementTimestamp: null,
        settlementBlocker: "unsupported",
        snoozeBlocker: "unsupported",
        autoSettlementBlocker: null,
      },
      mutationEnabled: false,
      mutationBlocker: "client-draft",
      pinned: pinnedKeys.has(key),
      current: input.currentThreadKey === key,
      isDraft: true,
      canSnooze: false,
    });
  }

  const visibleEntries = entries.filter(
    (entry) => entry.current || filterEntry(entry, input.filters),
  );
  const active = visibleEntries
    .filter((entry) => entry.lifecycle.classification === "active")
    .toSorted((left, right) =>
      compareActiveInboxEntries(
        { scopedKey: left.key, pinned: left.pinned, createdAt: left.createdAt },
        { scopedKey: right.key, pinned: right.pinned, createdAt: right.createdAt },
      ),
    );

  return {
    hidden: visibleEntries
      .filter((entry) => entry.lifecycle.classification === "hidden")
      .toSorted((left, right) =>
        (right.thread?.hiddenAt ?? "").localeCompare(left.thread?.hiddenAt ?? ""),
      ),
    snoozed: visibleEntries
      .filter((entry) => entry.lifecycle.classification === "snoozed")
      .toSorted((left, right) =>
        (left.thread?.snoozedUntil ?? "").localeCompare(right.thread?.snoozedUntil ?? ""),
      ),
    active,
    settled: visibleEntries
      .filter((entry) => entry.lifecycle.classification === "settled")
      .toSorted((left, right) =>
        compareSettledInboxEntries(
          {
            scopedKey: left.key,
            effectiveSettlementTimestamp: left.lifecycle.effectiveSettlementTimestamp,
            createdAt: left.createdAt,
          },
          {
            scopedKey: right.key,
            effectiveSettlementTimestamp: right.lifecycle.effectiveSettlementTimestamp,
            createdAt: right.createdAt,
          },
        ),
      ),
    excludedCount,
    nextSettlementEvaluationAtMs,
  };
}

function availability<Blocker extends string>(
  blocker: Blocker | null,
): ThreadLifecycleActionAvailability<Blocker> {
  return { enabled: blocker === null, blocker };
}

/** Archiving needs a connected node, not settlement: it works on nodes that predate it. */
function archiveBlocker(entry: ThreadInboxEntry): ThreadArchiveBlocker | null {
  // A draft has sent nothing yet.
  if (entry.thread === null) return "no-conversation";
  const blocker = threadInboxConnectionBlocker(entry.environment);
  if (blocker !== null) return blocker;
  if (!threadHasConversation(entry.thread)) return "no-conversation";
  if (isThreadArchiveBlockedByTurn(entry.thread)) return "turn-running";
  return null;
}

export function resolveThreadLifecycleAvailability(
  entry: ThreadInboxEntry,
): ThreadLifecycleAvailability {
  const { environment, lifecycle, thread } = entry;
  const settled = lifecycle.classification === "settled";
  const snoozedUntil =
    lifecycle.classification === "snoozed" ? (thread?.snoozedUntil ?? null) : null;
  return {
    settle: {
      // Moving a settled thread back to Active needs only the node; a working thread files.
      ...availability(
        entry.mutationBlocker ??
          (settled || lifecycle.settleFiles === true ? null : lifecycle.settlementBlocker),
      ),
      settled,
    },
    snooze: {
      // Waking needs only Snooze on the node; snoozing also needs settlement.
      ...availability(
        snoozedUntil !== null
          ? capabilityBlocker(environment, environment.threadSnoozeSupported)
          : awakeSnoozeBlocker(environment, entry.mutationBlocker, lifecycle.snoozeBlocker),
      ),
      snoozedUntil,
    },
    archive: availability(archiveBlocker(entry)),
    // Local to this client: only a completed turn has anything to mark.
    markUnread: availability(thread?.latestTurn?.completedAt ? null : "no-completed-turn"),
  };
}

/** Why hiding a thread, or showing a hidden one again, cannot run. */
export type ThreadHideBlocker = ThreadInboxMutationBlocker;

/**
 * Hide and Unhide for one Inbox thread. `hidden` says what the toggle runs: Unhide for a thread
 * the person hid, whether it is on the shelf or came back because it needs them.
 */
export function resolveThreadHideAvailability(
  entry: ThreadInboxEntry,
): ThreadLifecycleActionAvailability<ThreadHideBlocker> & { readonly hidden: boolean } {
  const blocker =
    entry.thread === null
      ? "client-draft"
      : capabilityBlocker(entry.environment, entry.environment.threadTriageSupported);
  return { ...availability(blocker), hidden: entry.thread?.hiddenAt != null };
}
