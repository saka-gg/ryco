import { pendingRequestActivityInOrchestrationOrder } from "@ryco/shared/threadActivity";
import type {
  AgentToolOverrides,
  EnvironmentId,
  MessageId,
  OrchestrationCheckpointSummary,
  OrchestrationEvent,
  OrchestrationLatestTurn,
  OrchestrationMessage,
  OrchestrationProposedPlan,
  OrchestrationReadModel,
  OrchestrationReleasedTurn,
  OrchestrationArchivedThreadStub,
  OrchestrationShellSnapshot,
  OrchestrationShellStreamEvent,
  OrchestrationStubbedShellSnapshot,
  OrchestrationSession,
  OrchestrationSessionStatus,
  OrchestrationThread,
  OrchestrationThreadHistoryCollection,
  OrchestrationThreadHistoryPage,
  OrchestrationThreadHistoryState,
  OrchestrationThreadWindowSnapshot,
  OrchestrationThreadShell,
  OrchestrationThreadActivity,
  OrchestrationWorktreeShell,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadFollowUpQueue,
  ThreadBotMembership,
  ThreadTemporary,
  ThreadWorkGroup,
  WorktreeId,
} from "@ryco/contracts";
import { isProviderDriverKind, ProviderDriverKind } from "@ryco/contracts/provider-instance";
import type { ThreadId, TurnId } from "@ryco/contracts";
import * as Schema from "effect/Schema";
import {
  agentToolOverridesEqual,
  normalizeAgentToolOverrides,
} from "@ryco/shared/agentToolOverrides";
import { resolveModelSlugForProvider } from "@ryco/shared/model";
import { projectKindOf } from "@ryco/shared/projectKind";
import { isMeaningfulCheckpointFile } from "@ryco/shared/checkpointFiles";
import {
  capThreadActivitiesPreservingMilestones,
  compareThreadActivities,
  resolveRevertRetention,
  retainThreadMessagesAfterForkRevert,
  retainTurnItemsAfterRevert,
} from "@ryco/shared/threadActivity";
import { checkpointStatusToTurnState, mergeReleasedTurn } from "@ryco/shared/turnFinalization";
import {
  applySourceControlStateToPullRequestLinks,
  pullRequestLinksEqual,
} from "@ryco/shared/worktreePullRequests";
import { create } from "zustand";
import {
  type ArchivedThreadStub,
  type ChatMessage,
  DEFAULT_AGENT_TOKEN_MODE,
  isArchivedThreadStub,
  type Project,
  type SidebarThreadOrStub,
  type ThreadShellOrStub,
  type ProposedPlan,
  type SidebarThreadSummary,
  type SidebarWorktreeSummary,
  type Thread,
  type ThreadSession,
  type ThreadShell,
  type ThreadTurnState,
  type TurnDiffSummary,
} from "./types.ts";
import { sanitizeThreadErrorMessage } from "../../errors/transportError.ts";
import { getThreadFromEnvironmentState } from "./threadDerivation.ts";
import { sessionFailureDetail } from "./threadFailure.ts";
import { applyFollowUpQueueEvent, isFollowUpQueueEvent } from "./followUpQueue.ts";
import {
  forgetCollectedRows,
  forgetDerivedThread,
  retireDerivedThread,
} from "./threadDerivationMemo.ts";
import {
  MAX_THREAD_ACTIVITIES,
  MAX_THREAD_CHECKPOINTS,
  MAX_THREAD_MESSAGES,
  MAX_THREAD_PROPOSED_PLANS,
} from "./limits.ts";
import { getThreadsRuntimeConfiguration, type CheckoutRelocation } from "./runtime.ts";
import { scopeThreadRef } from "../../scoped.ts";
import { selectDelegatedChildThreads, threadLineagesEqual } from "./threadLineage.ts";

export interface EnvironmentState {
  projectIds: ProjectId[];
  projectById: Record<ProjectId, Project>;
  worktreeIds?: WorktreeId[] | undefined;
  worktreeIdsByProjectId?: Record<ProjectId, WorktreeId[]> | undefined;
  worktreeById?: Record<WorktreeId, SidebarWorktreeSummary> | undefined;

  // ---------------------------------------------------------------------------
  // Thread bookkeeping — written by BOTH shell stream and detail stream.
  // Both streams ensure the thread is registered here; the bookkeeping is
  // additive (append-only IDs) so concurrent writes are safe.
  // ---------------------------------------------------------------------------
  relocatedCheckoutPaths?: Record<string, Omit<CheckoutRelocation, "environmentId">> | undefined;
  threadIds: ThreadId[];
  threadIdsByProjectId: Record<ProjectId, ThreadId[]>;

  // ---------------------------------------------------------------------------
  // Thread shell / session / turn — written by BOTH shell stream and detail
  // stream.  The shell stream is the *authoritative* source (server pre-
  // computes these from the projection pipeline), but the detail stream also
  // writes them so the active thread has up-to-date state even if the shell
  // event hasn't arrived yet.  Structural equality checks in both write
  // functions prevent unnecessary React re-renders when both streams deliver
  // equivalent data.
  // ---------------------------------------------------------------------------
  /** Archived threads a stubbed shell snapshot listed hold their stub here (see `ArchivedThreadStub`). */
  threadShellById: Record<ThreadId, ThreadShellOrStub>;
  threadSessionById: Record<ThreadId, ThreadSession | null>;
  threadTurnStateById: Record<ThreadId, ThreadTurnState>;

  // ---------------------------------------------------------------------------
  // Thread detail content — written ONLY by the detail stream
  // (writeThreadState / syncServerThreadDetail).  The shell stream never
  // touches these.
  // ---------------------------------------------------------------------------
  messageIdsByThreadId: Record<ThreadId, MessageId[]>;
  messageByThreadId: Record<ThreadId, Record<MessageId, ChatMessage>>;
  pendingMessagesByThreadId: Record<ThreadId, ChatMessage[]>;
  activityIdsByThreadId: Record<ThreadId, string[]>;
  activityByThreadId: Record<ThreadId, Record<string, OrchestrationThreadActivity>>;
  proposedPlanIdsByThreadId: Record<ThreadId, string[]>;
  proposedPlanByThreadId: Record<ThreadId, Record<string, ProposedPlan>>;
  turnDiffIdsByThreadId: Record<ThreadId, TurnId[]>;
  turnDiffSummaryByThreadId: Record<ThreadId, Record<TurnId, TurnDiffSummary>>;
  threadHistoryByThreadId?: Record<ThreadId, OrchestrationThreadHistoryState> | undefined;
  threadHistoryLoadByThreadId?:
    | Record<
        ThreadId,
        Partial<Record<OrchestrationThreadHistoryCollection, ThreadHistoryLoadState>>
      >
    | undefined;
  /**
   * The server-owned follow-up queue of each thread whose detail is loaded (absent while
   * empty and from older servers). Not thread activity: its events never touch the shell.
   */
  followUpQueueByThreadId?: Record<ThreadId, ThreadFollowUpQueue> | undefined;

  // ---------------------------------------------------------------------------
  // Sidebar summary — written ONLY by the shell stream
  // (writeThreadShellState / mapThreadShell).  Pre-computed server-side with
  // fields like latestUserMessageAt, hasPendingApprovals, etc.  The detail
  // stream must NOT write here; the shell stream is the single source of
  // truth for sidebar data.
  // ---------------------------------------------------------------------------
  /** The same stub object as `threadShellById` for an archived thread listed as a stub. */
  sidebarThreadSummaryById: Record<ThreadId, SidebarThreadOrStub>;

  bootstrapComplete: boolean;

  // ---------------------------------------------------------------------------
  // Cache provenance — set when this environment's rows came from a persisted
  // snapshot (cold-start hydration) or were demoted after its connection was
  // disposed, cleared the moment a live shell snapshot is applied. While set,
  // rows must be presented as last-known state, never as live.
  // ---------------------------------------------------------------------------
  hydratedFromCacheAt?: number | undefined;
  /** Node sequence for comparing display rows only. Never used to resume a connection. */
  displayShellSequence?: number | undefined;
  /** A disconnected live body remains authoritative over Hub display snapshots. */
  retainedLiveSnapshot?: boolean | undefined;
  /** Bodies hydrated from display caches may refresh; live detail snapshots always win. */
  cachedMessageThreadIds?: Record<ThreadId, true> | undefined;
}

export interface AppState {
  activeEnvironmentId: EnvironmentId | null;
  environmentStateById: Record<string, EnvironmentState>;
}

const initialEnvironmentState: EnvironmentState = {
  projectIds: [],
  projectById: {},
  worktreeIds: [],
  worktreeIdsByProjectId: {},
  worktreeById: {},
  threadIds: [],
  threadIdsByProjectId: {},
  threadShellById: {},
  threadSessionById: {},
  threadTurnStateById: {},
  messageIdsByThreadId: {},
  messageByThreadId: {},
  pendingMessagesByThreadId: {},
  activityIdsByThreadId: {},
  activityByThreadId: {},
  proposedPlanIdsByThreadId: {},
  proposedPlanByThreadId: {},
  turnDiffIdsByThreadId: {},
  turnDiffSummaryByThreadId: {},
  threadHistoryByThreadId: {},
  threadHistoryLoadByThreadId: {},
  sidebarThreadSummaryById: {},
  bootstrapComplete: false,
  hydratedFromCacheAt: undefined,
};

const initialState: AppState = {
  activeEnvironmentId: null,
  environmentStateById: {},
};

const EMPTY_THREAD_IDS: ThreadId[] = [];
const EMPTY_WORKTREE_IDS: WorktreeId[] = [];
const EMPTY_MESSAGE_IDS: MessageId[] = [];
const EMPTY_ACTIVITY_IDS: string[] = [];

export interface ThreadHistoryLoadState {
  readonly status: "idle" | "loading" | "error";
  readonly cursor: string | null;
  readonly error: string | null;
}

function arraysEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Deep equality for decoded wire data (plain objects, arrays and primitives).
 * Snapshot re-application uses it to keep the previous object when a mapped
 * value is unchanged, so selectors over it short-circuit on identity.
 */
function plainDataEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => plainDataEqual(value, right[index]))
    );
  }
  if (Array.isArray(right)) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  if (leftKeys.length !== Object.keys(rightRecord).length) return false;
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && plainDataEqual(leftRecord[key], rightRecord[key]),
  );
}

/**
 * `next`, with each object field that holds the same plain data as `previous`'s
 * taking `previous`'s object. The shell stream re-reads a thread's row after
 * every event of the thread, streamed text included, and maps it into new
 * nested objects (model selection, session, latest turn, ...). Kept identities
 * make such an upsert, which usually moves only `updatedAt`, change nothing a
 * selector compares by reference (`createThreadStructureSelectorByRef`,
 * `createThreadSummaryStructureSelectorByRef`).
 */
function reuseUnchangedObjectFields<T extends object>(
  previous: T | ArchivedThreadStub | undefined,
  next: T,
): T {
  if (previous === undefined || isArchivedThreadStub(previous)) return next;
  const previousRecord = previous as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  let result: Record<string, unknown> | undefined;
  for (const key of Object.keys(nextRecord)) {
    const value = nextRecord[key];
    const previousValue = previousRecord[key];
    if (
      value !== previousValue &&
      typeof value === "object" &&
      value !== null &&
      plainDataEqual(previousValue, value)
    ) {
      result ??= { ...nextRecord };
      result[key] = previousValue;
    }
  }
  return (result as T | undefined) ?? next;
}

function modelSelectionsEqual(
  left: ThreadShell["modelSelection"] | undefined,
  right: ThreadShell["modelSelection"] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return (
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    plainDataEqual(left.options, right.options)
  );
}

// Accepts the open `instanceId` string carried on `ModelSelection`; malformed
// values pass through unchanged, while valid slugs use any registered alias
// table for model normalization.
function normalizeModelSelection<T extends { instanceId: string; model: string }>(selection: T): T {
  if (!isProviderDriverKind(selection.instanceId)) {
    return selection;
  }
  return {
    ...selection,
    model: resolveModelSlugForProvider(selection.instanceId, selection.model),
  };
}

function mapProjectScripts(scripts: ReadonlyArray<Project["scripts"][number]>): Project["scripts"] {
  return scripts.map((script) => ({ ...script }));
}

function mapSession(session: OrchestrationSession): ThreadSession {
  return {
    provider: toLegacyProvider(session.providerName),
    providerInstanceId: session.providerInstanceId ?? undefined,
    runtimeSessionId: session.runtimeSessionId ?? undefined,
    status: toLegacySessionStatus(session.status),
    orchestrationStatus: session.status,
    activeTurnId: session.activeTurnId ?? undefined,
    createdAt: session.updatedAt,
    updatedAt: session.updatedAt,
    ...(session.lastError ? { lastError: session.lastError } : {}),
  };
}

function attachmentPreviewUrl(
  environmentId: EnvironmentId,
  attachmentId: string,
): string | undefined {
  const runtime = getThreadsRuntimeConfiguration();
  return runtime.isHostedHubMode()
    ? undefined
    : runtime.resolveAttachmentPreviewUrl({ environmentId, attachmentId });
}

function mapMessage(environmentId: EnvironmentId, message: OrchestrationMessage): ChatMessage {
  const attachments = message.attachments?.map((attachment) => {
    if ((attachment.type !== "image" && attachment.type !== "file") || attachment.id === undefined)
      return { ...attachment };
    const previewUrl = attachmentPreviewUrl(environmentId, attachment.id);
    return previewUrl === undefined ? { ...attachment } : { ...attachment, previewUrl };
  });

  return {
    id: message.id,
    role: message.role,
    text: message.text,
    turnId: message.turnId,
    ...(message.dispatchMode !== undefined ? { dispatchMode: message.dispatchMode } : {}),
    ...(message.modelSelection !== undefined ? { modelSelection: message.modelSelection } : {}),
    createdAt: message.createdAt,
    streaming: message.streaming,
    ...(message.streaming ? {} : { completedAt: message.updatedAt }),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(message.textPreview !== undefined ? { textPreview: message.textPreview } : {}),
  };
}

function mapProposedPlan(proposedPlan: OrchestrationProposedPlan): ProposedPlan {
  return {
    id: proposedPlan.id,
    turnId: proposedPlan.turnId,
    planMarkdown: proposedPlan.planMarkdown,
    implementedAt: proposedPlan.implementedAt,
    implementationThreadId: proposedPlan.implementationThreadId,
    createdAt: proposedPlan.createdAt,
    updatedAt: proposedPlan.updatedAt,
  };
}

function mapTurnDiffSummary(checkpoint: OrchestrationCheckpointSummary): TurnDiffSummary {
  return {
    turnId: checkpoint.turnId,
    completedAt: checkpoint.completedAt,
    status: checkpoint.status,
    assistantMessageId: checkpoint.assistantMessageId ?? undefined,
    checkpointTurnCount: checkpoint.checkpointTurnCount,
    checkpointRef: checkpoint.checkpointRef,
    files: checkpoint.files.filter(isMeaningfulCheckpointFile).map((file) => ({
      path: file.path,
      kind: file.kind,
      additions: file.additions,
      deletions: file.deletions,
    })),
    ...(checkpoint.filesDeferred
      ? { filesDeferred: { fileCount: checkpoint.filesDeferred.fileCount } }
      : {}),
  };
}

function mapProject(
  project:
    | OrchestrationReadModel["projects"][number]
    | OrchestrationShellSnapshot["projects"][number],
  environmentId: EnvironmentId,
): Project {
  return {
    id: project.id,
    environmentId,
    kind: projectKindOf(project),
    name: project.title,
    cwd: project.workspaceRoot,
    projectMetadataDir: project.projectMetadataDir,
    repositoryIdentity: project.repositoryIdentity ?? null,
    defaultModelSelection: project.defaultModelSelection
      ? normalizeModelSelection(project.defaultModelSelection)
      : null,
    customSystemPrompt: project.customSystemPrompt ?? null,
    customAvatarContentHash: project.customAvatarContentHash ?? null,
    preferredRemoteName: project.preferredRemoteName ?? null,
    // Only while set, like the node's shells.
    ...(project.pinnedAt ? { pinnedAt: project.pinnedAt } : {}),
    ...(project.archivedAt ? { archivedAt: project.archivedAt } : {}),
    ...(project.bot ? { bot: project.bot } : {}),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    scripts: mapProjectScripts(project.scripts),
  };
}

/** A worktree shell row as the sidebar and the Inbox read it. */
export function mapWorktreeShellSummary(
  worktree: OrchestrationWorktreeShell,
  environmentId: EnvironmentId,
): SidebarWorktreeSummary {
  return {
    id: worktree.worktreeId,
    environmentId,
    projectId: worktree.projectId,
    title: worktree.title ?? null,
    branch: worktree.branch,
    worktreePath: worktree.worktreePath,
    origin: worktree.origin,
    prNumber: worktree.prNumber,
    issueNumber: worktree.issueNumber,
    prTitle: worktree.prTitle,
    issueTitle: worktree.issueTitle,
    prState: worktree.prState ?? null,
    prIsDraft: worktree.prIsDraft ?? null,
    // Absent stays absent: it tells the classifier the server predates the field.
    ...(worktree.prTerminalAt !== undefined ? { prTerminalAt: worktree.prTerminalAt } : {}),
    issueState: worktree.issueState ?? null,
    workItemProvider: worktree.workItemProvider ?? null,
    workItemKey: worktree.workItemKey ?? null,
    workItemTitle: worktree.workItemTitle ?? null,
    workItemState: worktree.workItemState ?? null,
    workItemStateName: worktree.workItemStateName ?? null,
    workItemUrl: worktree.workItemUrl ?? null,
    createdAt: worktree.createdAt,
    updatedAt: worktree.updatedAt,
    archivedAt: worktree.archivedAt,
    checkoutRemovedAt: worktree.checkoutRemovedAt ?? null,
    checkoutRemovalReason: worktree.checkoutRemovalReason ?? null,
    manualPosition: worktree.manualPosition,
    // Absent stays absent: readers derive one link from the `pr*` fields.
    ...(worktree.pullRequests !== undefined ? { pullRequests: worktree.pullRequests } : {}),
  };
}

/** A thread's tool switches only when it has some: absent and empty both inherit. */
function threadToolOverridesField(overrides: AgentToolOverrides | undefined): {
  toolOverrides?: AgentToolOverrides;
} {
  const normalized = normalizeAgentToolOverrides(overrides);
  if (normalized === undefined || overrides === undefined) return {};
  // Switches with nothing to drop keep their identity, so selectors reading them do not
  // re-render on unrelated thread updates.
  const unchanged = Object.keys(normalized).length === Object.keys(overrides).length;
  return { toolOverrides: unchanged ? overrides : normalized };
}

function mapThread(thread: OrchestrationThread, environmentId: EnvironmentId): Thread {
  return {
    id: thread.id,
    environmentId,
    codexThreadId: null,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: normalizeModelSelection(thread.modelSelection),
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    ...threadToolOverridesField(thread.toolOverrides),
    session: thread.session ? mapSession(thread.session) : null,
    messages: thread.messages.map((message) => mapMessage(environmentId, message)),
    proposedPlans: thread.proposedPlans.map(mapProposedPlan),
    error: sanitizeThreadErrorMessage(sessionFailureDetail(thread.session)),
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    hiddenAt: thread.hiddenAt ?? null,
    settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
    ...threadTagsField(thread.tags),
    ...threadWorkGroupField(thread.workGroup),
    ...threadTemporaryField(thread.temporary),
    ...threadWithBotField(thread.withBot),
    usageLimit: thread.usageLimit ?? null,
    updatedAt: thread.updatedAt,
    latestTurn: thread.latestTurn,
    pendingSourceProposedPlan: thread.latestTurn?.sourceProposedPlan,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    worktreeId: thread.worktreeId ?? null,
    manualStatusBucket: thread.manualStatusBucket ?? null,
    manualPosition: thread.manualPosition ?? 0,
    goal: thread.goal ?? null,
    lineage: thread.lineage ?? null,
    turnDiffSummaries: thread.checkpoints.map(mapTurnDiffSummary),
    activities: thread.activities.map((activity) => ({ ...activity })),
  };
}

function mapThreadShell(
  thread: OrchestrationThreadShell,
  environmentId: EnvironmentId,
): {
  shell: ThreadShell;
  session: ThreadSession | null;
  turnState: ThreadTurnState;
  summary: SidebarThreadSummary;
} {
  const shell: ThreadShell = {
    id: thread.id,
    environmentId,
    codexThreadId: null,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: normalizeModelSelection(thread.modelSelection),
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    ...threadToolOverridesField(thread.toolOverrides),
    error: sanitizeThreadErrorMessage(sessionFailureDetail(thread.session)),
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    hiddenAt: thread.hiddenAt ?? null,
    settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
    ...threadTagsField(thread.tags),
    ...threadWorkGroupField(thread.workGroup),
    ...threadTemporaryField(thread.temporary),
    ...threadWithBotField(thread.withBot),
    usageLimit: thread.usageLimit ?? null,
    updatedAt: thread.updatedAt,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    worktreeId: thread.worktreeId ?? null,
    manualStatusBucket: thread.manualStatusBucket ?? null,
    manualPosition: thread.manualPosition ?? 0,
    goal: thread.goal ?? null,
    lineage: thread.lineage ?? null,
  };
  const session = thread.session ? mapSession(thread.session) : null;
  const turnState: ThreadTurnState = {
    latestTurn: thread.latestTurn,
    pendingSourceProposedPlan: thread.latestTurn?.sourceProposedPlan,
  };
  const summary = mapThreadSummary(thread, environmentId, session);
  return {
    shell,
    session,
    turnState,
    summary,
  };
}

function mapThreadSummary(
  thread: OrchestrationThreadShell,
  environmentId: EnvironmentId,
  session: ThreadSession | null,
): SidebarThreadSummary {
  return {
    id: thread.id,
    environmentId,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: normalizeModelSelection(thread.modelSelection),
    interactionMode: thread.interactionMode,
    tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    session,
    providerDriver: session?.provider ?? null,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    hiddenAt: thread.hiddenAt ?? null,
    settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
    ...threadTagsField(thread.tags),
    ...threadWorkGroupField(thread.workGroup),
    ...threadTemporaryField(thread.temporary),
    ...threadWithBotField(thread.withBot),
    usageLimit: thread.usageLimit ?? null,
    updatedAt: thread.updatedAt,
    latestTurn: thread.latestTurn,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    worktreeId: thread.worktreeId ?? null,
    manualStatusBucket: thread.manualStatusBucket ?? null,
    manualPosition: thread.manualPosition ?? 0,
    latestUserMessageAt: thread.latestUserMessageAt,
    latestCompletedTurnAt: thread.latestCompletedTurnAt,
    hasPendingApprovals: thread.hasPendingApprovals,
    ...(thread.pendingApprovalRequestId === undefined
      ? {}
      : { pendingApprovalRequestId: thread.pendingApprovalRequestId }),
    hasPendingUserInput: thread.hasPendingUserInput,
    hasActionableProposedPlan: thread.hasActionableProposedPlan,
    backgroundLiveness: thread.backgroundLiveness ?? null,
    lineage: thread.lineage ?? null,
    ...(thread.pullRequestWatches === undefined
      ? {}
      : { pullRequestWatches: thread.pullRequestWatches }),
    ...(thread.commandWatchCount === undefined
      ? {}
      : { commandWatchCount: thread.commandWatchCount }),
    ...(thread.followUpQueueSummary === undefined
      ? {}
      : { followUpQueueSummary: thread.followUpQueueSummary }),
  };
}

/**
 * The summary a `thread-upserted` event writes for `thread` (a relocated
 * checkout's path aside), for consumers that follow shell events one by one.
 */
export function mapThreadShellSummary(
  thread: OrchestrationThreadShell,
  environmentId: EnvironmentId,
): SidebarThreadSummary {
  return mapThreadSummary(
    thread,
    environmentId,
    thread.session ? mapSession(thread.session) : null,
  );
}

function mapArchivedThreadStub(
  stub: OrchestrationArchivedThreadStub,
  environmentId: EnvironmentId,
): ArchivedThreadStub {
  return {
    shellDetail: "archived-stub",
    id: stub.id,
    environmentId,
    projectId: stub.projectId,
    title: stub.title,
    createdAt: stub.createdAt,
    updatedAt: stub.updatedAt,
    archivedAt: stub.archivedAt,
    branch: stub.branch,
    worktreePath: stub.worktreePath,
    worktreeId: stub.worktreeId ?? null,
    latestUserMessageAt: stub.latestUserMessageAt,
    lineage: stub.lineage ?? null,
    ...threadWorkGroupField(stub.workGroup),
    ...threadTemporaryField(stub.temporary),
    ...threadWithBotField(stub.withBot),
  };
}

function archivedThreadStubsEqual(
  left: ThreadShellOrStub | SidebarThreadOrStub | undefined,
  right: ArchivedThreadStub,
): boolean {
  return (
    isArchivedThreadStub(left) &&
    left.id === right.id &&
    left.environmentId === right.environmentId &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.archivedAt === right.archivedAt &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.worktreeId === right.worktreeId &&
    left.latestUserMessageAt === right.latestUserMessageAt &&
    plainDataEqual(left.workGroup, right.workGroup) &&
    plainDataEqual(left.temporary, right.temporary) &&
    plainDataEqual(left.withBot, right.withBot) &&
    threadLineagesEqual(left.lineage, right.lineage)
  );
}

/**
 * Whether a full shell and summary already held for a thread are what `stub`
 * lists: archived at the same moment with the same row `updatedAt` (which
 * every thread event bumps, session changes included) and the same stub
 * fields. A re-applied stubbed snapshot keeps such a thread's full entries
 * instead of downgrading a thread that is open, or was loaded on demand.
 */
function fullEntriesMatchStub(
  shell: ThreadShellOrStub | undefined,
  summary: SidebarThreadOrStub | undefined,
  stub: ArchivedThreadStub,
): boolean {
  if (shell === undefined || summary === undefined) return false;
  if (isArchivedThreadStub(shell) || isArchivedThreadStub(summary)) return false;
  return (
    shell.id === stub.id &&
    shell.environmentId === stub.environmentId &&
    shell.projectId === stub.projectId &&
    shell.title === stub.title &&
    shell.createdAt === stub.createdAt &&
    shell.updatedAt === stub.updatedAt &&
    shell.archivedAt === stub.archivedAt &&
    shell.branch === stub.branch &&
    shell.worktreePath === stub.worktreePath &&
    (shell.worktreeId ?? null) === stub.worktreeId &&
    summary.updatedAt === stub.updatedAt &&
    summary.archivedAt === stub.archivedAt &&
    summary.latestUserMessageAt === stub.latestUserMessageAt &&
    plainDataEqual(shell.workGroup, stub.workGroup) &&
    plainDataEqual(shell.temporary, stub.temporary) &&
    plainDataEqual(shell.withBot, stub.withBot) &&
    threadLineagesEqual(shell.lineage, stub.lineage)
  );
}

function toThreadShell(thread: Thread): ThreadShell {
  return {
    id: thread.id,
    environmentId: thread.environmentId,
    codexThreadId: thread.codexThreadId,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    ...threadToolOverridesField(thread.toolOverrides),
    error: thread.error,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    hiddenAt: thread.hiddenAt ?? null,
    settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
    ...threadTagsField(thread.tags),
    ...threadWorkGroupField(thread.workGroup),
    ...threadTemporaryField(thread.temporary),
    ...threadWithBotField(thread.withBot),
    usageLimit: thread.usageLimit ?? null,
    updatedAt: thread.updatedAt,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    worktreeId: thread.worktreeId,
    manualStatusBucket: thread.manualStatusBucket,
    manualPosition: thread.manualPosition,
    goal: thread.goal ?? null,
    lineage: thread.lineage ?? null,
  };
}

function toThreadTurnState(thread: Thread): ThreadTurnState {
  return {
    latestTurn: thread.latestTurn,
    ...(thread.pendingSourceProposedPlan
      ? { pendingSourceProposedPlan: thread.pendingSourceProposedPlan }
      : {}),
  };
}

function sourceProposedPlansEqual(
  left: OrchestrationLatestTurn["sourceProposedPlan"] | undefined,
  right: OrchestrationLatestTurn["sourceProposedPlan"] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return left.threadId === right.threadId && left.planId === right.planId;
}

function threadGoalsEqual(
  left: ThreadShell["goal"] | undefined,
  right: ThreadShell["goal"] | undefined,
): boolean {
  if (left === right) return true;
  if (left == null || right == null) return false;
  return (
    left.synchronization?.requestId === right.synchronization?.requestId &&
    left.synchronization?.state === right.synchronization?.state &&
    left.synchronization?.action === right.synchronization?.action &&
    left.synchronization?.startTurn === right.synchronization?.startTurn &&
    left.synchronization?.deferUntilTurn === right.synchronization?.deferUntilTurn &&
    left.synchronization?.fields?.length === right.synchronization?.fields?.length &&
    (left.synchronization?.fields?.every(
      (field, index) => field === right.synchronization?.fields?.[index],
    ) ??
      true) &&
    left.synchronization?.error === right.synchronization?.error &&
    left.objective === right.objective &&
    left.status === right.status &&
    left.tokenBudget === right.tokenBudget &&
    left.tokensUsed === right.tokensUsed &&
    left.timeUsedSeconds === right.timeUsedSeconds &&
    left.checks === right.checks &&
    left.lastCheck === right.lastCheck &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt
  );
}

function latestTurnsEqual(
  left: OrchestrationLatestTurn | null | undefined,
  right: OrchestrationLatestTurn | null | undefined,
): boolean {
  if (left === right) return true;
  if (left == null || right == null) return false;
  return (
    left.turnId === right.turnId &&
    left.userMessageId === right.userMessageId &&
    left.state === right.state &&
    left.requestedAt === right.requestedAt &&
    left.startedAt === right.startedAt &&
    left.completedAt === right.completedAt &&
    left.assistantMessageId === right.assistantMessageId &&
    sourceProposedPlansEqual(left.sourceProposedPlan, right.sourceProposedPlan)
  );
}

function threadSessionsEqual(
  left: ThreadSession | null | undefined,
  right: ThreadSession | null | undefined,
): boolean {
  if (left === right) return true;
  if (left == null || right == null) return false;
  return (
    left.provider === right.provider &&
    left.providerInstanceId === right.providerInstanceId &&
    left.status === right.status &&
    left.orchestrationStatus === right.orchestrationStatus &&
    left.runtimeSessionId === right.runtimeSessionId &&
    left.activeTurnId === right.activeTurnId &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.lastError === right.lastError
  );
}

function sidebarThreadSummariesEqual(
  left: SidebarThreadOrStub | undefined,
  right: SidebarThreadSummary,
): boolean {
  return (
    left !== undefined &&
    !isArchivedThreadStub(left) &&
    left.id === right.id &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    modelSelectionsEqual(left.modelSelection, right.modelSelection) &&
    (left.providerDriver ?? null) === (right.providerDriver ?? null) &&
    left.interactionMode === right.interactionMode &&
    left.tokenMode === right.tokenMode &&
    threadSessionsEqual(left.session, right.session) &&
    left.createdAt === right.createdAt &&
    left.archivedAt === right.archivedAt &&
    left.settledOverride === right.settledOverride &&
    left.settledAt === right.settledAt &&
    left.snoozedUntil === right.snoozedUntil &&
    left.snoozedAt === right.snoozedAt &&
    (left.hiddenAt ?? null) === (right.hiddenAt ?? null) &&
    (left.settleWhenIdleAt ?? null) === (right.settleWhenIdleAt ?? null) &&
    threadTagsEqual(left.tags, right.tags) &&
    plainDataEqual(left.workGroup, right.workGroup) &&
    plainDataEqual(left.temporary, right.temporary) &&
    plainDataEqual(left.withBot, right.withBot) &&
    threadUsageLimitsEqual(left.usageLimit, right.usageLimit) &&
    left.updatedAt === right.updatedAt &&
    latestTurnsEqual(left.latestTurn, right.latestTurn) &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.worktreeId === right.worktreeId &&
    left.manualStatusBucket === right.manualStatusBucket &&
    left.manualPosition === right.manualPosition &&
    left.latestUserMessageAt === right.latestUserMessageAt &&
    left.latestCompletedTurnAt === right.latestCompletedTurnAt &&
    left.hasPendingApprovals === right.hasPendingApprovals &&
    left.pendingApprovalRequestId === right.pendingApprovalRequestId &&
    left.hasPendingUserInput === right.hasPendingUserInput &&
    left.hasActionableProposedPlan === right.hasActionableProposedPlan &&
    (left.backgroundLiveness ?? null) === (right.backgroundLiveness ?? null) &&
    threadLineagesEqual(left.lineage, right.lineage) &&
    // Watch progress does not move the thread's `updatedAt` (it is not thread activity), so a
    // shell whose only change is its watches must still compare unequal here. Plain wire data,
    // compared whole so a field the summary gains later can never be missed.
    plainDataEqual(left.pullRequestWatches, right.pullRequestWatches) &&
    left.commandWatchCount === right.commandWatchCount &&
    // Queue events do not move `updatedAt` either.
    plainDataEqual(left.followUpQueueSummary, right.followUpQueueSummary)
  );
}

/** A record's `tags` key: left out while the thread has none. */
function threadTagsField(tags: ReadonlyArray<string> | undefined): {
  readonly tags?: ReadonlyArray<string>;
} {
  return tags && tags.length > 0 ? { tags } : {};
}

/** A record's `workGroup` key: left out while the thread records nothing. */
function threadWorkGroupField(workGroup: ThreadWorkGroup | undefined): {
  readonly workGroup?: ThreadWorkGroup;
} {
  return workGroup && Object.keys(workGroup).length > 0 ? { workGroup } : {};
}

/** A record's `temporary` key: left out on an ordinary thread. */
function threadTemporaryField(temporary: ThreadTemporary | undefined): {
  readonly temporary?: ThreadTemporary;
} {
  return temporary ? { temporary } : {};
}

/** A record's `withBot` key: left out on a thread of the person's own. */
function threadWithBotField(withBot: ThreadBotMembership | undefined): {
  readonly withBot?: ThreadBotMembership;
} {
  return withBot ? { withBot } : {};
}

function threadTagsEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

function threadUsageLimitsEqual(
  left: ThreadShell["usageLimit"],
  right: ThreadShell["usageLimit"],
): boolean {
  const a = left ?? null;
  const b = right ?? null;
  if (a === b) return true;
  return (
    a !== null &&
    b !== null &&
    a.limitId === b.limitId &&
    a.provider === b.provider &&
    a.providerInstanceId === b.providerInstanceId &&
    a.turnId === b.turnId &&
    a.message === b.message &&
    a.limitedAt === b.limitedAt &&
    a.resetAt === b.resetAt &&
    a.autoResume === b.autoResume &&
    a.updatedAt === b.updatedAt
  );
}

function threadShellsEqual(left: ThreadShellOrStub | undefined, right: ThreadShell): boolean {
  return (
    left !== undefined &&
    !isArchivedThreadStub(left) &&
    left.id === right.id &&
    left.environmentId === right.environmentId &&
    left.codexThreadId === right.codexThreadId &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    modelSelectionsEqual(left.modelSelection, right.modelSelection) &&
    left.runtimeMode === right.runtimeMode &&
    left.interactionMode === right.interactionMode &&
    left.tokenMode === right.tokenMode &&
    agentToolOverridesEqual(left.toolOverrides, right.toolOverrides) &&
    left.error === right.error &&
    left.createdAt === right.createdAt &&
    left.archivedAt === right.archivedAt &&
    left.settledOverride === right.settledOverride &&
    left.settledAt === right.settledAt &&
    left.snoozedUntil === right.snoozedUntil &&
    left.snoozedAt === right.snoozedAt &&
    (left.hiddenAt ?? null) === (right.hiddenAt ?? null) &&
    (left.settleWhenIdleAt ?? null) === (right.settleWhenIdleAt ?? null) &&
    threadTagsEqual(left.tags, right.tags) &&
    plainDataEqual(left.workGroup, right.workGroup) &&
    plainDataEqual(left.temporary, right.temporary) &&
    plainDataEqual(left.withBot, right.withBot) &&
    threadUsageLimitsEqual(left.usageLimit, right.usageLimit) &&
    left.updatedAt === right.updatedAt &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.worktreeId === right.worktreeId &&
    left.manualStatusBucket === right.manualStatusBucket &&
    left.manualPosition === right.manualPosition &&
    threadGoalsEqual(left.goal, right.goal) &&
    threadLineagesEqual(left.lineage, right.lineage)
  );
}

function sidebarWorktreesEqual(
  left: SidebarWorktreeSummary | undefined,
  right: SidebarWorktreeSummary,
): boolean {
  return (
    left !== undefined &&
    left.id === right.id &&
    left.environmentId === right.environmentId &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    left.origin === right.origin &&
    left.prNumber === right.prNumber &&
    left.issueNumber === right.issueNumber &&
    left.prTitle === right.prTitle &&
    left.issueTitle === right.issueTitle &&
    left.prState === right.prState &&
    left.prIsDraft === right.prIsDraft &&
    left.prTerminalAt === right.prTerminalAt &&
    left.issueState === right.issueState &&
    left.workItemProvider === right.workItemProvider &&
    left.workItemKey === right.workItemKey &&
    left.workItemTitle === right.workItemTitle &&
    left.workItemState === right.workItemState &&
    left.workItemStateName === right.workItemStateName &&
    left.workItemUrl === right.workItemUrl &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.archivedAt === right.archivedAt &&
    (left.checkoutRemovedAt ?? null) === (right.checkoutRemovedAt ?? null) &&
    (left.checkoutRemovalReason ?? null) === (right.checkoutRemovalReason ?? null) &&
    left.manualPosition === right.manualPosition &&
    pullRequestLinksEqual(left.pullRequests, right.pullRequests)
  );
}

function threadTurnStatesEqual(left: ThreadTurnState | undefined, right: ThreadTurnState): boolean {
  return (
    left !== undefined &&
    latestTurnsEqual(left.latestTurn, right.latestTurn) &&
    sourceProposedPlansEqual(left.pendingSourceProposedPlan, right.pendingSourceProposedPlan)
  );
}

function appendId<T extends string>(ids: readonly T[], id: T): T[] {
  return ids.includes(id) ? [...ids] : [...ids, id];
}

function removeId<T extends string>(ids: readonly T[], id: T): T[] {
  return ids.filter((value) => value !== id);
}

/**
 * Containers a batch apply copied and has not published yet. A later event in
 * the same batch may write into such a copy in place instead of copying a
 * record keyed by every thread again; anything not in the set is copied on its
 * first write, so a published state is never mutated. Single-event entry
 * points pass `undefined` and keep plain copy-on-write.
 */
type BatchOwnedContainers = WeakSet<object>;

function writeRecordEntry<K extends string, V>(
  record: Record<K, V>,
  key: K,
  value: V,
  owned: BatchOwnedContainers | undefined,
): Record<K, V> {
  if (owned?.has(record)) {
    record[key] = value;
    return record;
  }
  const next = { ...record, [key]: value } as Record<K, V>;
  owned?.add(next);
  return next;
}

function markThreadMessagesLive(state: EnvironmentState, threadId: ThreadId) {
  if (!state.cachedMessageThreadIds?.[threadId]) return state.cachedMessageThreadIds;
  const { [threadId]: _cached, ...rest } = state.cachedMessageThreadIds ?? {};
  return rest;
}

/** One thread's collection as an ordered id list plus the items keyed by id. */
interface KeyedSlice<K extends string, V> {
  ids: K[];
  byId: Record<K, V>;
}

/**
 * Builds a thread collection's slice. When `previous` is the slice stored for
 * the same collection, an item deep-equal to its stored counterpart keeps the
 * stored object, an unchanged id order keeps the stored `ids` array, and an
 * unchanged set of entries keeps the stored `byId` record, so a re-applied
 * window leaves every selector over the collection on the same references.
 */
function buildKeyedSlice<K extends string, V>(
  items: ReadonlyArray<V>,
  keyOf: (item: V) => K,
  previous: KeyedSlice<K, V> | undefined,
): KeyedSlice<K, V> {
  const ids = items.map(keyOf);
  // Without a prototype V8 fills it as a dictionary. An object literal or `Object.fromEntries`
  // builds a hidden class per key: 0.7 ms for 500 activity ids against 0.02 ms, on every event
  // of a thread at the activity cap.
  const byId = Object.create(null) as Record<K, V>;
  for (const [index, item] of items.entries()) {
    const id = ids[index]!;
    const stored = previous !== undefined ? ownValue(previous.byId, id) : undefined;
    byId[id] = stored !== undefined && plainDataEqual(stored, item) ? stored : item;
  }
  if (previous === undefined) return { ids, byId };
  return {
    ids: reuseUnchangedIds(previous.ids, ids),
    byId: reuseUnchangedRecord(previous.byId, byId, Object.keys(byId) as K[]),
  };
}

function buildMessageSlice(
  messages: ReadonlyArray<ChatMessage>,
  previous?: KeyedSlice<MessageId, ChatMessage>,
): KeyedSlice<MessageId, ChatMessage> {
  return buildKeyedSlice(messages, (message) => message.id, previous);
}

function buildActivitySliceFromActivities(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  previous?: KeyedSlice<string, OrchestrationThreadActivity>,
): KeyedSlice<string, OrchestrationThreadActivity> {
  return buildKeyedSlice(activities, (activity) => activity.id, previous);
}

function buildProposedPlanSlice(
  plans: ReadonlyArray<ProposedPlan>,
  previous?: KeyedSlice<string, ProposedPlan>,
): KeyedSlice<string, ProposedPlan> {
  return buildKeyedSlice(plans, (plan) => plan.id, previous);
}

function buildTurnDiffSlice(
  summaries: ReadonlyArray<TurnDiffSummary>,
  previous?: KeyedSlice<TurnId, TurnDiffSummary>,
): KeyedSlice<TurnId, TurnDiffSummary> {
  return buildKeyedSlice(summaries, (summary) => summary.turnId, previous);
}

/** The slice stored for a thread, when both of its records are present. */
function storedThreadSlice<K extends string, V>(
  idsByThreadId: Record<ThreadId, K[]>,
  byIdByThreadId: Record<ThreadId, Record<K, V>>,
  threadId: ThreadId,
): KeyedSlice<K, V> | undefined {
  const ids = ownValue(idsByThreadId, threadId);
  const byId = ownValue(byIdByThreadId, threadId);
  return ids !== undefined && byId !== undefined ? { ids, byId } : undefined;
}

/**
 * Stores a thread's slice in its two per-thread records. A record whose entry
 * is already the given array or object is returned as is, so an unchanged
 * collection publishes no new container.
 */
function writeThreadSliceRecords<K extends string, V>(
  idsByThreadId: Record<ThreadId, K[]>,
  byIdByThreadId: Record<ThreadId, Record<K, V>>,
  threadId: ThreadId,
  slice: KeyedSlice<K, V>,
): { idsByThreadId: Record<ThreadId, K[]>; byIdByThreadId: Record<ThreadId, Record<K, V>> } {
  return {
    idsByThreadId: writeChangedRecordEntry(idsByThreadId, threadId, slice.ids),
    byIdByThreadId: writeChangedRecordEntry(byIdByThreadId, threadId, slice.byId),
  };
}

function writeChangedRecordEntry<K extends string, V>(
  record: Record<K, V>,
  key: K,
  value: V,
): Record<K, V> {
  return Object.hasOwn(record, key) && record[key] === value
    ? record
    : ({ ...record, [key]: value } as Record<K, V>);
}

function getProjects(state: EnvironmentState): Project[] {
  return state.projectIds.flatMap((projectId) => {
    const project = state.projectById[projectId];
    return project ? [project] : [];
  });
}

function getThreads(state: EnvironmentState): Thread[] {
  return state.threadIds.flatMap((threadId) => {
    const thread = getThreadFromEnvironmentState(state, threadId);
    return thread ? [thread] : [];
  });
}

/**
 * Ensure a thread is registered in the bookkeeping indices (threadIds,
 * threadIdsByProjectId).  Shared by both the shell stream and detail stream
 * write paths — the bookkeeping is additive (append-only IDs) so concurrent
 * writes from both streams are safe.
 */
function ensureThreadRegistered(
  state: EnvironmentState,
  threadId: ThreadId,
  nextProjectId: ProjectId,
  previousProjectId: ProjectId | undefined,
): EnvironmentState {
  let nextState = state;

  // A thread with a shell is registered already (every write of a shell registers it), so the
  // O(threads) membership scan only runs for threads seen for the first time.
  if (previousProjectId === undefined && !state.threadIds.includes(threadId)) {
    nextState = {
      ...nextState,
      threadIds: [...nextState.threadIds, threadId],
    };
  }

  if (previousProjectId !== nextProjectId) {
    let threadIdsByProjectId = nextState.threadIdsByProjectId;
    if (previousProjectId) {
      const previousIds = threadIdsByProjectId[previousProjectId] ?? EMPTY_THREAD_IDS;
      const nextIds = removeId(previousIds, threadId);
      if (nextIds.length === 0) {
        const { [previousProjectId]: _removed, ...rest } = threadIdsByProjectId;
        threadIdsByProjectId = rest as Record<ProjectId, ThreadId[]>;
      } else if (!arraysEqual(previousIds, nextIds)) {
        threadIdsByProjectId = {
          ...threadIdsByProjectId,
          [previousProjectId]: nextIds,
        };
      }
    }
    const projectThreadIds = threadIdsByProjectId[nextProjectId] ?? EMPTY_THREAD_IDS;
    const nextProjectThreadIds = appendId(projectThreadIds, threadId);
    if (!arraysEqual(projectThreadIds, nextProjectThreadIds)) {
      threadIdsByProjectId = {
        ...threadIdsByProjectId,
        [nextProjectId]: nextProjectThreadIds,
      };
    }
    if (threadIdsByProjectId !== nextState.threadIdsByProjectId) {
      nextState = {
        ...nextState,
        threadIdsByProjectId,
      };
    }
  }

  return nextState;
}

/**
 * Write thread state from the **detail stream** (per-thread subscription).
 *
 * Owns: messages, activities, proposed plans, turn diff summaries.
 * Also writes threadShellById / threadSessionById / threadTurnStateById so
 * the active thread has up-to-date state even if the shell stream event
 * hasn't arrived yet (both streams use structural equality checks to avoid
 * unnecessary re-renders when delivering equivalent data).
 * Does NOT write sidebarThreadSummaryById — that is shell-stream-only.
 */
function resolveRelocatedThreadPath<
  T extends { projectId: ProjectId; worktreePath: string | null },
>(state: EnvironmentState, thread: T): T {
  const destination =
    thread.worktreePath &&
    state.relocatedCheckoutPaths?.[`${thread.projectId}\u0000${thread.worktreePath}`]
      ?.destinationPath;
  return destination ? { ...thread, worktreePath: destination } : thread;
}

function retargetCheckoutState(
  state: EnvironmentState,
  input: {
    projectId: ProjectId;
    worktreeId: WorktreeId;
    sourcePath: string;
    destinationPath: string;
  },
): EnvironmentState {
  let next: EnvironmentState = {
    ...state,
    relocatedCheckoutPaths: {
      ...state.relocatedCheckoutPaths,
      [`${input.projectId}\u0000${input.sourcePath}`]: {
        projectId: input.projectId,
        sourcePath: input.sourcePath,
        destinationPath: input.destinationPath,
      },
    },
  };
  for (const id of state.threadIds) {
    const thread = state.threadShellById[id];
    if (
      thread?.projectId === input.projectId &&
      (thread.worktreeId === input.worktreeId || thread.worktreePath === input.sourcePath)
    ) {
      next = isArchivedThreadStub(thread)
        ? writeArchivedThreadStub(next, { ...thread, worktreePath: input.destinationPath })
        : updateThreadState(next, id, (current) => ({
            ...current,
            worktreePath: input.destinationPath,
          }));
    }
  }
  return next;
}

function writeThreadState(
  state: EnvironmentState,
  nextThread: Thread,
  previousThread?: Thread,
): EnvironmentState {
  nextThread = resolveRelocatedThreadPath(state, nextThread);
  const pendingMessages = state.pendingMessagesByThreadId[nextThread.id] ?? [];
  const resolvedThread =
    pendingMessages.length === 0
      ? nextThread
      : {
          ...nextThread,
          messages: [...nextThread.messages, ...pendingMessages].toSorted(
            (left, right) =>
              left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
          ),
        };
  const nextShell = toThreadShell(nextThread);
  const nextTurnState = toThreadTurnState(nextThread);
  const previousShell = state.threadShellById[nextThread.id];
  const previousTurnState = state.threadTurnStateById[nextThread.id];

  let nextState = ensureThreadRegistered(
    state,
    nextThread.id,
    nextThread.projectId,
    // A stub composes no thread, but its project already lists it.
    previousThread?.projectId ?? previousShell?.projectId,
  );

  if (!threadShellsEqual(previousShell, nextShell)) {
    retireDerivedThread(previousShell, nextShell);
    nextState = {
      ...nextState,
      threadShellById: {
        ...nextState.threadShellById,
        [nextThread.id]: nextShell,
      },
    };
  }

  if (!threadSessionsEqual(previousThread?.session ?? null, nextThread.session)) {
    nextState = {
      ...nextState,
      threadSessionById: {
        ...nextState.threadSessionById,
        [nextThread.id]: nextThread.session,
      },
    };
  }

  if (!threadTurnStatesEqual(previousTurnState, nextTurnState)) {
    nextState = {
      ...nextState,
      threadTurnStateById: {
        ...nextState.threadTurnStateById,
        [nextThread.id]: nextTurnState,
      },
    };
  }

  if (previousThread?.messages !== resolvedThread.messages) {
    const { idsByThreadId: messageIdsByThreadId, byIdByThreadId: messageByThreadId } =
      writeThreadSliceRecords(
        nextState.messageIdsByThreadId,
        nextState.messageByThreadId,
        resolvedThread.id,
        buildMessageSlice(
          resolvedThread.messages,
          storedThreadSlice(
            nextState.messageIdsByThreadId,
            nextState.messageByThreadId,
            resolvedThread.id,
          ),
        ),
      );
    // Identical messages still end the cached-body state: the body is live now.
    const cachedMessageThreadIds = markThreadMessagesLive(nextState, resolvedThread.id);
    if (
      messageIdsByThreadId !== nextState.messageIdsByThreadId ||
      messageByThreadId !== nextState.messageByThreadId ||
      cachedMessageThreadIds !== nextState.cachedMessageThreadIds
    ) {
      nextState = {
        ...nextState,
        cachedMessageThreadIds,
        messageIdsByThreadId,
        messageByThreadId,
      };
    }
  }
  if (pendingMessages.length > 0) {
    const { [resolvedThread.id]: _removed, ...rest } = nextState.pendingMessagesByThreadId;
    nextState = {
      ...nextState,
      pendingMessagesByThreadId: rest,
    };
  }

  if (previousThread?.activities !== nextThread.activities) {
    const { idsByThreadId: activityIdsByThreadId, byIdByThreadId: activityByThreadId } =
      writeThreadSliceRecords(
        nextState.activityIdsByThreadId,
        nextState.activityByThreadId,
        nextThread.id,
        buildActivitySliceFromActivities(
          nextThread.activities,
          storedThreadSlice(
            nextState.activityIdsByThreadId,
            nextState.activityByThreadId,
            nextThread.id,
          ),
        ),
      );
    if (
      activityIdsByThreadId !== nextState.activityIdsByThreadId ||
      activityByThreadId !== nextState.activityByThreadId
    ) {
      nextState = { ...nextState, activityIdsByThreadId, activityByThreadId };
    }
  }

  if (previousThread?.proposedPlans !== nextThread.proposedPlans) {
    const { idsByThreadId: proposedPlanIdsByThreadId, byIdByThreadId: proposedPlanByThreadId } =
      writeThreadSliceRecords(
        nextState.proposedPlanIdsByThreadId,
        nextState.proposedPlanByThreadId,
        nextThread.id,
        buildProposedPlanSlice(
          nextThread.proposedPlans,
          storedThreadSlice(
            nextState.proposedPlanIdsByThreadId,
            nextState.proposedPlanByThreadId,
            nextThread.id,
          ),
        ),
      );
    if (
      proposedPlanIdsByThreadId !== nextState.proposedPlanIdsByThreadId ||
      proposedPlanByThreadId !== nextState.proposedPlanByThreadId
    ) {
      nextState = { ...nextState, proposedPlanIdsByThreadId, proposedPlanByThreadId };
    }
  }

  if (previousThread?.turnDiffSummaries !== nextThread.turnDiffSummaries) {
    const { idsByThreadId: turnDiffIdsByThreadId, byIdByThreadId: turnDiffSummaryByThreadId } =
      writeThreadSliceRecords(
        nextState.turnDiffIdsByThreadId,
        nextState.turnDiffSummaryByThreadId,
        nextThread.id,
        buildTurnDiffSlice(
          nextThread.turnDiffSummaries,
          storedThreadSlice(
            nextState.turnDiffIdsByThreadId,
            nextState.turnDiffSummaryByThreadId,
            nextThread.id,
          ),
        ),
      );
    if (
      turnDiffIdsByThreadId !== nextState.turnDiffIdsByThreadId ||
      turnDiffSummaryByThreadId !== nextState.turnDiffSummaryByThreadId
    ) {
      nextState = { ...nextState, turnDiffIdsByThreadId, turnDiffSummaryByThreadId };
    }
  }

  return nextState;
}

/**
 * Write thread state from the **shell stream** (all-threads subscription).
 *
 * Owns: sidebarThreadSummaryById (pre-computed server-side sidebar data).
 * Also writes threadShellById / threadSessionById / threadTurnStateById as
 * the authoritative source for these fields.  The detail stream may also
 * write them for the focused thread (see writeThreadState); structural
 * equality checks prevent unnecessary re-renders.
 * Does NOT write message/activity/proposedPlan/turnDiff content — that is
 * detail-stream-only.
 */
function writeThreadShellState(
  state: EnvironmentState,
  nextThread: {
    shell: ThreadShell;
    session: ThreadSession | null;
    turnState: ThreadTurnState;
    summary: SidebarThreadSummary;
  },
  owned?: BatchOwnedContainers,
): EnvironmentState {
  const shell = resolveRelocatedThreadPath(state, nextThread.shell);
  if (shell !== nextThread.shell)
    nextThread = {
      ...nextThread,
      shell,
      summary: { ...nextThread.summary, worktreePath: shell.worktreePath },
    };
  const previousShell = state.threadShellById[nextThread.shell.id];

  let nextState = ensureThreadRegistered(
    state,
    nextThread.shell.id,
    nextThread.shell.projectId,
    previousShell?.projectId,
  );

  if (!threadShellsEqual(previousShell, nextThread.shell)) {
    const storedShell = reuseUnchangedObjectFields(previousShell, nextThread.shell);
    retireDerivedThread(previousShell, storedShell);
    nextState = {
      ...nextState,
      threadShellById: writeRecordEntry(
        nextState.threadShellById,
        storedShell.id,
        storedShell,
        owned,
      ),
    };
  }

  if (
    !threadSessionsEqual(state.threadSessionById[nextThread.shell.id] ?? null, nextThread.session)
  ) {
    nextState = {
      ...nextState,
      threadSessionById: writeRecordEntry(
        nextState.threadSessionById,
        nextThread.shell.id,
        nextThread.session,
        owned,
      ),
    };
  }

  if (
    !threadTurnStatesEqual(state.threadTurnStateById[nextThread.shell.id], nextThread.turnState)
  ) {
    nextState = {
      ...nextState,
      threadTurnStateById: writeRecordEntry(
        nextState.threadTurnStateById,
        nextThread.shell.id,
        nextThread.turnState,
        owned,
      ),
    };
  }

  const previousSummary = state.sidebarThreadSummaryById[nextThread.shell.id];
  if (!sidebarThreadSummariesEqual(previousSummary, nextThread.summary)) {
    nextState = {
      ...nextState,
      sidebarThreadSummaryById: writeRecordEntry(
        nextState.sidebarThreadSummaryById,
        nextThread.shell.id,
        reuseUnchangedObjectFields(previousSummary, nextThread.summary),
        owned,
      ),
    };
  }

  return nextState;
}

/** Replaces an archived thread's stub, which stands in for both its shell and its summary. */
function writeArchivedThreadStub(
  state: EnvironmentState,
  stub: ArchivedThreadStub,
): EnvironmentState {
  retireDerivedThread(state.threadShellById[stub.id], stub);
  return {
    ...state,
    threadShellById: { ...state.threadShellById, [stub.id]: stub },
    sidebarThreadSummaryById: { ...state.sidebarThreadSummaryById, [stub.id]: stub },
  };
}

function retainThreadScopedRecord<T>(
  record: Record<ThreadId, T>,
  nextThreadIds: ReadonlySet<ThreadId>,
): Record<ThreadId, T> {
  return Object.fromEntries(
    Object.entries(record).flatMap(([threadId, value]) =>
      nextThreadIds.has(threadId as ThreadId) ? [[threadId, value] as const] : [],
    ),
  ) as Record<ThreadId, T>;
}

function removeThreadState(state: EnvironmentState, threadId: ThreadId): EnvironmentState {
  const shell = state.threadShellById[threadId];
  if (!shell) {
    return state;
  }
  retireDerivedThread(shell, undefined);

  const nextThreadIds = removeId(state.threadIds, threadId);
  const currentProjectThreadIds = state.threadIdsByProjectId[shell.projectId] ?? EMPTY_THREAD_IDS;
  const nextProjectThreadIds = removeId(currentProjectThreadIds, threadId);
  const nextThreadIdsByProjectId =
    nextProjectThreadIds.length === 0
      ? (() => {
          const { [shell.projectId]: _removed, ...rest } = state.threadIdsByProjectId;
          return rest as Record<ProjectId, ThreadId[]>;
        })()
      : {
          ...state.threadIdsByProjectId,
          [shell.projectId]: nextProjectThreadIds,
        };

  const { [threadId]: _removedShell, ...threadShellById } = state.threadShellById;
  const { [threadId]: _removedSession, ...threadSessionById } = state.threadSessionById;
  const { [threadId]: _removedTurnState, ...threadTurnStateById } = state.threadTurnStateById;
  const { [threadId]: _removedMessageIds, ...messageIdsByThreadId } = state.messageIdsByThreadId;
  const { [threadId]: _removedMessages, ...messageByThreadId } = state.messageByThreadId;
  const { [threadId]: _removedPendingMessages, ...pendingMessagesByThreadId } =
    state.pendingMessagesByThreadId;
  const { [threadId]: _removedActivityIds, ...activityIdsByThreadId } = state.activityIdsByThreadId;
  const { [threadId]: _removedActivities, ...activityByThreadId } = state.activityByThreadId;
  const { [threadId]: _removedPlanIds, ...proposedPlanIdsByThreadId } =
    state.proposedPlanIdsByThreadId;
  const { [threadId]: _removedPlans, ...proposedPlanByThreadId } = state.proposedPlanByThreadId;
  const { [threadId]: _removedTurnDiffIds, ...turnDiffIdsByThreadId } = state.turnDiffIdsByThreadId;
  const { [threadId]: _removedTurnDiffs, ...turnDiffSummaryByThreadId } =
    state.turnDiffSummaryByThreadId;
  const { [threadId]: _removedHistory, ...threadHistoryByThreadId } =
    state.threadHistoryByThreadId ?? {};
  const { [threadId]: _removedHistoryLoad, ...threadHistoryLoadByThreadId } =
    state.threadHistoryLoadByThreadId ?? {};
  const { [threadId]: _removedSidebarSummary, ...sidebarThreadSummaryById } =
    state.sidebarThreadSummaryById;
  const followUpQueueByThreadId = withoutThreadEntries(
    state.followUpQueueByThreadId,
    new Set([threadId]),
  );

  return {
    ...state,
    threadIds: nextThreadIds,
    threadIdsByProjectId: nextThreadIdsByProjectId,
    threadShellById,
    threadSessionById,
    threadTurnStateById,
    messageIdsByThreadId,
    messageByThreadId,
    cachedMessageThreadIds: markThreadMessagesLive(state, threadId),
    pendingMessagesByThreadId,
    activityIdsByThreadId,
    activityByThreadId,
    proposedPlanIdsByThreadId,
    proposedPlanByThreadId,
    turnDiffIdsByThreadId,
    turnDiffSummaryByThreadId,
    threadHistoryByThreadId,
    threadHistoryLoadByThreadId,
    sidebarThreadSummaryById,
    ...(followUpQueueByThreadId === undefined ? {} : { followUpQueueByThreadId }),
  };
}

export function removeThreadByRef(state: AppState, threadRef: ScopedThreadRef): AppState {
  const environmentState = state.environmentStateById[threadRef.environmentId];
  if (!environmentState) {
    return state;
  }
  return commitEnvironmentState(
    state,
    threadRef.environmentId,
    removeThreadState(environmentState, threadRef.threadId),
  );
}

/** The record without the given threads' entries; the record itself when it holds none of them. */
function withoutThreadEntries<R extends Record<ThreadId, unknown> | undefined>(
  record: R,
  threadIds: ReadonlySet<ThreadId>,
): R {
  if (record === undefined) return record;
  let next: Record<ThreadId, unknown> | undefined;
  for (const threadId of threadIds) {
    if (!Object.hasOwn(record, threadId)) continue;
    next ??= { ...record };
    delete next[threadId];
  }
  return (next ?? record) as R;
}

function evictThreadBodiesFromEnvironment(
  state: EnvironmentState,
  threadIds: ReadonlySet<ThreadId>,
): EnvironmentState {
  const next: EnvironmentState = {
    ...state,
    messageIdsByThreadId: withoutThreadEntries(state.messageIdsByThreadId, threadIds),
    messageByThreadId: withoutThreadEntries(state.messageByThreadId, threadIds),
    pendingMessagesByThreadId: withoutThreadEntries(state.pendingMessagesByThreadId, threadIds),
    activityIdsByThreadId: withoutThreadEntries(state.activityIdsByThreadId, threadIds),
    activityByThreadId: withoutThreadEntries(state.activityByThreadId, threadIds),
    proposedPlanIdsByThreadId: withoutThreadEntries(state.proposedPlanIdsByThreadId, threadIds),
    proposedPlanByThreadId: withoutThreadEntries(state.proposedPlanByThreadId, threadIds),
    turnDiffIdsByThreadId: withoutThreadEntries(state.turnDiffIdsByThreadId, threadIds),
    turnDiffSummaryByThreadId: withoutThreadEntries(state.turnDiffSummaryByThreadId, threadIds),
    threadHistoryByThreadId: withoutThreadEntries(state.threadHistoryByThreadId, threadIds),
    threadHistoryLoadByThreadId: withoutThreadEntries(state.threadHistoryLoadByThreadId, threadIds),
    cachedMessageThreadIds: withoutThreadEntries(state.cachedMessageThreadIds, threadIds),
    followUpQueueByThreadId: withoutThreadEntries(state.followUpQueueByThreadId, threadIds),
  };
  return (Object.keys(next) as Array<keyof EnvironmentState>).every(
    (key) => next[key] === state[key],
  )
    ? state
    : next;
}

/**
 * Drops the loaded body of each given thread: its messages, activities,
 * proposed plans, turn diffs and history pages, with their load state. The
 * thread's shell, session, turn state and sidebar summary stay, as does every
 * other thread's body (by identity), so the thread still lists and a later
 * open loads its window again as for a thread never opened.
 *
 * The thread composed from the dropped body is forgotten too (a cache-only
 * side effect): it is memoized under the shell, which stays, and would keep
 * the body reachable until the thread was composed again. So are the arrays
 * collected from the dropped body, so a holder of an older state does not keep
 * them reachable through the module-level memo.
 */
export function evictThreadBodies(
  state: AppState,
  threadRefs: ReadonlyArray<ScopedThreadRef>,
): AppState {
  const threadIdsByEnvironmentId = new Map<EnvironmentId, Set<ThreadId>>();
  for (const { environmentId, threadId } of threadRefs) {
    const threadIds = threadIdsByEnvironmentId.get(environmentId) ?? new Set<ThreadId>();
    threadIds.add(threadId);
    threadIdsByEnvironmentId.set(environmentId, threadIds);
  }
  let nextState = state;
  for (const [environmentId, threadIds] of threadIdsByEnvironmentId) {
    const environmentState = state.environmentStateById[environmentId];
    if (!environmentState) continue;
    for (const threadId of threadIds) {
      const shell = ownValue(environmentState.threadShellById, threadId);
      if (shell !== undefined) forgetDerivedThread(shell);
      forgetCollectedRows(
        ownValue(environmentState.messageIdsByThreadId, threadId),
        ownValue(environmentState.activityIdsByThreadId, threadId),
        ownValue(environmentState.proposedPlanIdsByThreadId, threadId),
        ownValue(environmentState.turnDiffIdsByThreadId, threadId),
      );
    }
    nextState = commitEnvironmentState(
      nextState,
      environmentId,
      evictThreadBodiesFromEnvironment(environmentState, threadIds),
    );
  }
  return nextState;
}

function upsertWorktreeState(
  state: EnvironmentState,
  worktree: SidebarWorktreeSummary,
): EnvironmentState {
  const worktreeById = state.worktreeById ?? {};
  const currentWorktreeIds = state.worktreeIds ?? EMPTY_WORKTREE_IDS;
  const previous = worktreeById[worktree.id];
  const projectChanged = previous !== undefined && previous.projectId !== worktree.projectId;
  let worktreeIds = currentWorktreeIds.includes(worktree.id)
    ? currentWorktreeIds
    : [...currentWorktreeIds, worktree.id];
  let worktreeIdsByProjectId = state.worktreeIdsByProjectId ?? {};
  const existingProjectIds = worktreeIdsByProjectId[worktree.projectId] ?? [];

  if (
    sidebarWorktreesEqual(previous, worktree) &&
    currentWorktreeIds.includes(worktree.id) &&
    existingProjectIds.includes(worktree.id)
  ) {
    return state;
  }

  if (projectChanged) {
    const previousIds = worktreeIdsByProjectId[previous.projectId] ?? [];
    const nextPreviousIds = removeId(previousIds, worktree.id);
    if (nextPreviousIds.length === 0) {
      const { [previous.projectId]: _removed, ...rest } = worktreeIdsByProjectId;
      worktreeIdsByProjectId = rest as Record<ProjectId, WorktreeId[]>;
    } else {
      worktreeIdsByProjectId = {
        ...worktreeIdsByProjectId,
        [previous.projectId]: nextPreviousIds,
      };
    }
  }

  const projectIds = worktreeIdsByProjectId[worktree.projectId] ?? [];
  if (!projectIds.includes(worktree.id)) {
    worktreeIdsByProjectId = {
      ...worktreeIdsByProjectId,
      [worktree.projectId]: [...projectIds, worktree.id],
    };
  }

  if (previous === undefined && worktreeIds === currentWorktreeIds) {
    worktreeIds = [...worktreeIds];
  }

  return {
    ...state,
    worktreeIds,
    worktreeIdsByProjectId,
    worktreeById: {
      ...worktreeById,
      [worktree.id]: worktree,
    },
  };
}

function removeWorktreeState(state: EnvironmentState, worktreeId: WorktreeId): EnvironmentState {
  const worktreeByIdRecord = state.worktreeById ?? {};
  const existing = worktreeByIdRecord[worktreeId];
  if (!existing) {
    return state;
  }
  const { [worktreeId]: _removed, ...worktreeById } = worktreeByIdRecord;
  const worktreeIdsByProjectIdRecord = state.worktreeIdsByProjectId ?? {};
  const projectIds = worktreeIdsByProjectIdRecord[existing.projectId] ?? [];
  const nextProjectIds = removeId(projectIds, worktreeId);
  const worktreeIdsByProjectId =
    nextProjectIds.length === 0
      ? Object.fromEntries(
          Object.entries(worktreeIdsByProjectIdRecord).filter(
            ([projectId]) => projectId !== existing.projectId,
          ),
        )
      : {
          ...worktreeIdsByProjectIdRecord,
          [existing.projectId]: nextProjectIds,
        };
  return {
    ...state,
    worktreeIds: removeId(state.worktreeIds ?? EMPTY_WORKTREE_IDS, worktreeId),
    worktreeIdsByProjectId: worktreeIdsByProjectId as Record<ProjectId, WorktreeId[]>,
    worktreeById,
  };
}

/** Apply a server-decided release to the latest turn it names; other turns are untouched. */
function settleReleasedLatestTurn(
  latestTurn: Thread["latestTurn"],
  releasedTurn: OrchestrationReleasedTurn | undefined,
): Thread["latestTurn"] {
  if (latestTurn === null || releasedTurn === undefined) return latestTurn;
  if (latestTurn.turnId !== releasedTurn.turnId) return latestTurn;
  const merged = mergeReleasedTurn(latestTurn, releasedTurn);
  return buildLatestTurn({
    previous: latestTurn,
    turnId: latestTurn.turnId,
    state: merged.state,
    requestedAt: latestTurn.requestedAt,
    startedAt: latestTurn.startedAt,
    completedAt: merged.completedAt,
    assistantMessageId: latestTurn.assistantMessageId,
  });
}

function buildLatestTurn(params: {
  previous: Thread["latestTurn"];
  turnId: NonNullable<Thread["latestTurn"]>["turnId"];
  state: NonNullable<Thread["latestTurn"]>["state"];
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  assistantMessageId: NonNullable<Thread["latestTurn"]>["assistantMessageId"];
  sourceProposedPlan?: Thread["pendingSourceProposedPlan"];
}): NonNullable<Thread["latestTurn"]> {
  const resolvedPlan =
    params.previous?.turnId === params.turnId
      ? params.previous.sourceProposedPlan
      : params.sourceProposedPlan;
  // An event that leaves the turn as it was keeps its object: the thread derived from it, and
  // every view selecting it, stay as they are (a streamed delta would otherwise re-render them).
  const previous = params.previous;
  if (
    previous !== null &&
    previous.turnId === params.turnId &&
    previous.state === params.state &&
    previous.requestedAt === params.requestedAt &&
    previous.startedAt === params.startedAt &&
    previous.completedAt === params.completedAt &&
    previous.assistantMessageId === params.assistantMessageId &&
    previous.sourceProposedPlan === resolvedPlan
  ) {
    return previous;
  }
  return {
    turnId: params.turnId,
    state: params.state,
    requestedAt: params.requestedAt,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    assistantMessageId: params.assistantMessageId,
    ...(resolvedPlan ? { sourceProposedPlan: resolvedPlan } : {}),
  };
}

function toLegacySessionStatus(
  status: OrchestrationSessionStatus,
): "connecting" | "ready" | "running" | "error" | "closed" {
  switch (status) {
    case "starting":
      return "connecting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "ready":
    case "interrupted":
      return "ready";
    case "idle":
    case "stopped":
      return "closed";
  }
}

function toLegacyProvider(providerName: string | null): ProviderDriverKind {
  if (Schema.is(ProviderDriverKind)(providerName)) {
    return providerName;
  }
  return ProviderDriverKind.make("codex");
}

function updateThreadState(
  state: EnvironmentState,
  threadId: ThreadId,
  updater: (thread: Thread) => Thread,
): EnvironmentState {
  const currentThread = getThreadFromEnvironmentState(state, threadId);
  if (!currentThread) {
    return state;
  }
  const nextThread = updater(currentThread);
  if (nextThread === currentThread) {
    return state;
  }
  return writeThreadState(state, nextThread, currentThread);
}

function updateThreadShellTimestamp(
  state: EnvironmentState,
  threadId: ThreadId,
  updatedAt: string,
  owned?: BatchOwnedContainers,
): EnvironmentState {
  const shell = state.threadShellById[threadId];
  // A stub keeps the row's `updatedAt` the shell listed, in both its records: a detail
  // event's time would make the full shell loaded for it look stale, and split the one
  // stub object the shell and summary records share. The full shell replaces it anyway.
  if (!shell || shell.updatedAt === updatedAt || isArchivedThreadStub(shell)) {
    return state;
  }
  retireDerivedThread(shell, undefined);

  return {
    ...state,
    threadShellById: writeRecordEntry(
      state.threadShellById,
      threadId,
      { ...shell, updatedAt },
      owned,
    ),
  };
}

type ThreadSidebarStatePatch = Partial<
  Pick<
    ThreadShell,
    "settledOverride" | "settledAt" | "snoozedUntil" | "snoozedAt" | "hiddenAt" | "settleWhenIdleAt"
  >
> & {
  readonly updatedAt: string;
};

/**
 * Replaces one field of a shell and its summary that is not activity (its tags, its work group,
 * what makes it temporary, its place with a bot): `updatedAt` stays, so the thread keeps its place
 * in recency-ordered lists. The key is left out where `value` is undefined, as on a shell that
 * never had it.
 */
function updateThreadOrganisation<K extends "tags" | "workGroup" | "temporary" | "withBot">(
  state: EnvironmentState,
  threadId: ThreadId,
  key: K,
  value: ThreadShell[K],
): EnvironmentState {
  const patch = <T extends Partial<Record<K, unknown>>>(record: T): T => {
    if (plainDataEqual(record[key], value)) return record;
    const next = { ...record, [key]: value };
    if (value === undefined) delete next[key];
    return next;
  };
  // A stub is replaced by the full upsert that follows.
  const storedShell = state.threadShellById[threadId];
  const storedSummary = state.sidebarThreadSummaryById[threadId];
  const shell = isArchivedThreadStub(storedShell) ? undefined : storedShell;
  const summary = isArchivedThreadStub(storedSummary) ? undefined : storedSummary;
  const nextShell = shell && patch(shell);
  const nextSummary = summary && patch(summary);
  if (nextShell === shell && nextSummary === summary) return state;
  if (shell && nextShell !== shell) retireDerivedThread(shell, undefined);
  return {
    ...state,
    ...(nextShell && nextShell !== shell
      ? { threadShellById: { ...state.threadShellById, [threadId]: nextShell } }
      : {}),
    ...(nextSummary && nextSummary !== summary
      ? {
          sidebarThreadSummaryById: {
            ...state.sidebarThreadSummaryById,
            [threadId]: nextSummary,
          },
        }
      : {}),
  };
}

/** Patches the Inbox fields of a shell and its summary; an absent field stays as it is. */
function updateThreadSettlementState(
  state: EnvironmentState,
  threadId: ThreadId,
  input: ThreadSidebarStatePatch,
): EnvironmentState {
  // A stub has no settlement fields to patch; the full upsert that follows replaces it.
  const storedShell = state.threadShellById[threadId];
  const storedSummary = state.sidebarThreadSummaryById[threadId];
  const shell = isArchivedThreadStub(storedShell) ? undefined : storedShell;
  const summary = isArchivedThreadStub(storedSummary) ? undefined : storedSummary;
  if (!shell && !summary) {
    return state;
  }
  const patch = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as ThreadSidebarStatePatch;
  const unchanged = (current: Partial<Record<keyof ThreadSidebarStatePatch, unknown>>) =>
    (Object.keys(patch) as Array<keyof ThreadSidebarStatePatch>).every(
      (key) => (current[key] ?? null) === (patch[key] ?? null),
    );
  const shellUnchanged = !shell || unchanged(shell);
  const summaryUnchanged = !summary || unchanged(summary);
  if (shellUnchanged && summaryUnchanged) {
    return state;
  }
  // A full shell is written anew below even when only the summary differs.
  retireDerivedThread(shell, undefined);

  return {
    ...state,
    ...(shell
      ? {
          threadShellById: {
            ...state.threadShellById,
            [threadId]: { ...shell, ...patch },
          },
        }
      : {}),
    ...(summary
      ? {
          sidebarThreadSummaryById: {
            ...state.sidebarThreadSummaryById,
            [threadId]: { ...summary, ...patch },
          },
        }
      : {}),
  };
}

function mergeMessageUpdate(existing: ChatMessage, message: ChatMessage): ChatMessage {
  // Text that replaces the existing text brings its own preview marker (or none).
  const replacesText = !message.streaming && message.text.length > 0;
  const textPreview = replacesText ? message.textPreview : existing.textPreview;
  const { textPreview: _existingPreview, ...rest } = existing;
  return {
    ...rest,
    ...(textPreview !== undefined ? { textPreview } : {}),
    text: message.streaming
      ? `${existing.text}${message.text}`
      : message.text.length > 0
        ? message.text
        : existing.text,
    streaming: message.streaming,
    ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
    ...(message.streaming
      ? existing.completedAt !== undefined
        ? { completedAt: existing.completedAt }
        : {}
      : message.completedAt !== undefined
        ? { completedAt: message.completedAt }
        : {}),
    ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
    ...(message.modelSelection !== undefined ? { modelSelection: message.modelSelection } : {}),
  };
}

function upsertPendingThreadMessage(
  state: EnvironmentState,
  threadId: ThreadId,
  message: ChatMessage,
): EnvironmentState {
  const pending = state.pendingMessagesByThreadId[threadId] ?? [];
  const existing = pending.find((entry) => entry.id === message.id);
  const nextPending = existing
    ? pending.map((entry) => (entry.id === message.id ? mergeMessageUpdate(entry, message) : entry))
    : [...pending, message];
  return {
    ...state,
    pendingMessagesByThreadId: {
      ...state.pendingMessagesByThreadId,
      [threadId]: nextPending,
    },
  };
}

function rebindTurnDiffSummaryStateForAssistantMessage(
  state: EnvironmentState,
  threadId: ThreadId,
  turnId: TurnId,
  assistantMessageId: MessageId,
): EnvironmentState {
  const summariesById = state.turnDiffSummaryByThreadId[threadId];
  const summary = summariesById?.[turnId];
  if (!summariesById || !summary || summary.assistantMessageId === assistantMessageId) {
    return state;
  }

  return {
    ...state,
    turnDiffSummaryByThreadId: {
      ...state.turnDiffSummaryByThreadId,
      [threadId]: {
        ...summariesById,
        [turnId]: {
          ...summary,
          assistantMessageId,
        },
      },
    },
  };
}

function applyThreadMessageSentEvent(
  state: EnvironmentState,
  event: Extract<OrchestrationEvent, { type: "thread.message-sent" }>,
  environmentId: EnvironmentId,
  owned?: BatchOwnedContainers,
): EnvironmentState {
  const message = mapMessage(environmentId, {
    id: event.payload.messageId,
    role: event.payload.role,
    text: event.payload.text,
    ...(event.payload.attachments !== undefined ? { attachments: event.payload.attachments } : {}),
    ...(event.payload.dispatchMode !== undefined
      ? { dispatchMode: event.payload.dispatchMode }
      : {}),
    ...(event.payload.modelSelection !== undefined
      ? { modelSelection: event.payload.modelSelection }
      : {}),
    turnId: event.payload.turnId,
    streaming: event.payload.streaming,
    createdAt: event.payload.createdAt,
    updatedAt: event.payload.updatedAt,
  });
  const threadId = event.payload.threadId;
  if (!state.threadShellById[threadId]) {
    return upsertPendingThreadMessage(state, threadId, message);
  }

  const currentIds = state.messageIdsByThreadId[threadId] ?? EMPTY_MESSAGE_IDS;
  const currentById = state.messageByThreadId[threadId] ?? {};
  const pendingMessages = state.pendingMessagesByThreadId[threadId] ?? [];
  const pendingMessage = pendingMessages.find((entry) => entry.id === message.id);
  const alreadyStored = Object.hasOwn(currentById, message.id);
  const existingMessage = (alreadyStored ? currentById[message.id] : undefined) ?? pendingMessage;
  const nextMessage = existingMessage ? mergeMessageUpdate(existingMessage, message) : message;
  let nextIds = currentIds;
  // A replay batch can own its unpublished map across consecutive message
  // events. Single-event updates still copy, so published snapshots stay immutable.
  let nextById: Record<MessageId, ChatMessage> = owned?.has(currentById)
    ? currentById
    : Object.assign(Object.create(null) as Record<MessageId, ChatMessage>, currentById);
  nextById[message.id] = nextMessage;
  let nextPendingMessagesByThreadId = state.pendingMessagesByThreadId;

  if (!alreadyStored && !currentIds.includes(message.id)) {
    nextIds = [...currentIds, message.id];
    if (nextIds.length > MAX_THREAD_MESSAGES) {
      const retainedIds = nextIds.slice(-MAX_THREAD_MESSAGES);
      const retainedIdSet = new Set<MessageId>(retainedIds);
      nextById = Object.fromEntries(
        Object.entries(nextById).filter(([messageId]) => retainedIdSet.has(messageId as MessageId)),
      ) as Record<MessageId, ChatMessage>;
      nextIds = retainedIds;
    }
  }

  owned?.add(nextById);

  if (pendingMessage) {
    const nextPendingMessages = pendingMessages.filter((entry) => entry.id !== message.id);
    if (nextPendingMessages.length === 0) {
      const { [threadId]: _removedPendingMessages, ...rest } = state.pendingMessagesByThreadId;
      nextPendingMessagesByThreadId = rest;
    } else {
      nextPendingMessagesByThreadId = {
        ...state.pendingMessagesByThreadId,
        [threadId]: nextPendingMessages,
      };
    }
  }

  let nextState: EnvironmentState = {
    ...state,
    pendingMessagesByThreadId: nextPendingMessagesByThreadId,
    cachedMessageThreadIds: markThreadMessagesLive(state, threadId),
    messageIdsByThreadId:
      nextIds === currentIds
        ? state.messageIdsByThreadId
        : writeRecordEntry(state.messageIdsByThreadId, threadId, nextIds, owned),
    messageByThreadId:
      state.messageByThreadId[threadId] === nextById
        ? state.messageByThreadId
        : writeRecordEntry(state.messageByThreadId, threadId, nextById, owned),
  };

  if (event.payload.role === "assistant" && event.payload.turnId !== null) {
    nextState = rebindTurnDiffSummaryStateForAssistantMessage(
      nextState,
      threadId,
      event.payload.turnId,
      event.payload.messageId,
    );

    const previousTurnState = nextState.threadTurnStateById[threadId];
    const previousLatestTurn = previousTurnState?.latestTurn ?? null;
    if (previousLatestTurn === null || previousLatestTurn.turnId === event.payload.turnId) {
      const nextTurnState: ThreadTurnState = {
        latestTurn: buildLatestTurn({
          previous: previousLatestTurn,
          turnId: event.payload.turnId,
          state: event.payload.streaming
            ? "running"
            : previousLatestTurn?.state === "interrupted"
              ? "interrupted"
              : previousLatestTurn?.state === "error"
                ? "error"
                : "completed",
          requestedAt:
            previousLatestTurn?.turnId === event.payload.turnId
              ? previousLatestTurn.requestedAt
              : event.payload.createdAt,
          startedAt:
            previousLatestTurn?.turnId === event.payload.turnId
              ? (previousLatestTurn.startedAt ?? event.payload.createdAt)
              : event.payload.createdAt,
          sourceProposedPlan: previousTurnState?.pendingSourceProposedPlan,
          completedAt: event.payload.streaming
            ? previousLatestTurn?.turnId === event.payload.turnId
              ? (previousLatestTurn.completedAt ?? null)
              : null
            : event.payload.updatedAt,
          assistantMessageId: event.payload.messageId,
        }),
        ...(previousTurnState?.pendingSourceProposedPlan
          ? {
              pendingSourceProposedPlan: previousTurnState.pendingSourceProposedPlan,
            }
          : {}),
      };

      if (!threadTurnStatesEqual(previousTurnState, nextTurnState)) {
        nextState = {
          ...nextState,
          threadTurnStateById: writeRecordEntry(
            nextState.threadTurnStateById,
            threadId,
            nextTurnState,
            owned,
          ),
        };
      }
    }
  }

  return updateThreadShellTimestamp(nextState, threadId, event.occurredAt, owned);
}

function insertActivityIdByOrder(
  ids: readonly string[],
  byId: Record<string, OrchestrationThreadActivity>,
  activity: OrchestrationThreadActivity,
): string[] {
  const lastActivity = ids.length > 0 ? byId[ids[ids.length - 1]!] : undefined;
  if (!lastActivity || compareThreadActivities(lastActivity, activity) <= 0) {
    return [...ids, activity.id];
  }

  const nextIds = [...ids];
  const insertIndex = nextIds.findIndex((id) => {
    const existing = byId[id];
    return existing ? compareThreadActivities(activity, existing) < 0 : false;
  });
  if (insertIndex === -1) {
    nextIds.push(activity.id);
  } else {
    nextIds.splice(insertIndex, 0, activity.id);
  }
  return nextIds;
}

function applyThreadActivityAppendedEvent(
  state: EnvironmentState,
  event: Extract<OrchestrationEvent, { type: "thread.activity-appended" }>,
  owned?: BatchOwnedContainers,
): EnvironmentState {
  const threadId = event.payload.threadId;
  if (!state.threadShellById[threadId]) {
    return state;
  }

  const activity = pendingRequestActivityInOrchestrationOrder(
    event.payload.activity,
    event.sequence,
  );
  const currentIds = state.activityIdsByThreadId[threadId] ?? EMPTY_ACTIVITY_IDS;
  const currentById = state.activityByThreadId[threadId] ?? {};
  const existingActivity = currentById[activity.id];
  const orderChanged =
    existingActivity !== undefined &&
    (existingActivity.createdAt !== activity.createdAt ||
      existingActivity.sequence !== activity.sequence);
  let nextIds = currentIds;
  let nextById: Record<string, OrchestrationThreadActivity> = owned?.has(currentById)
    ? currentById
    : Object.assign(
        Object.create(null) as Record<string, OrchestrationThreadActivity>,
        currentById,
      );
  nextById[activity.id] = activity;

  if (!existingActivity) {
    nextIds = insertActivityIdByOrder(currentIds, currentById, activity);
  } else if (orderChanged) {
    const idsWithoutCurrent = currentIds.filter((id) => id !== activity.id);
    nextIds = insertActivityIdByOrder(idsWithoutCurrent, nextById, activity);
  }

  if (nextIds.length > MAX_THREAD_ACTIVITIES) {
    const cappedActivities = capThreadActivitiesPreservingMilestones(
      nextIds.flatMap((id) => {
        const entry = nextById[id];
        return entry ? [entry] : [];
      }),
      MAX_THREAD_ACTIVITIES,
    );
    const cappedSlice = buildActivitySliceFromActivities(cappedActivities);
    nextIds = cappedSlice.ids;
    nextById = cappedSlice.byId;
  }

  owned?.add(nextById);
  const nextState: EnvironmentState = {
    ...state,
    activityIdsByThreadId:
      nextIds === currentIds
        ? state.activityIdsByThreadId
        : writeRecordEntry(state.activityIdsByThreadId, threadId, nextIds, owned),
    activityByThreadId:
      state.activityByThreadId[threadId] === nextById
        ? state.activityByThreadId
        : writeRecordEntry(state.activityByThreadId, threadId, nextById, owned),
  };

  return updateThreadShellTimestamp(nextState, threadId, event.occurredAt, owned);
}

function buildProjectState(
  projects: ReadonlyArray<Project>,
): Pick<EnvironmentState, "projectIds" | "projectById"> {
  return {
    projectIds: projects.map((project) => project.id),
    projectById: Object.fromEntries(
      projects.map((project) => [project.id, project] as const),
    ) as Record<ProjectId, Project>,
  };
}

function buildWorktreeState(
  worktrees: ReadonlyArray<SidebarWorktreeSummary>,
): Pick<EnvironmentState, "worktreeIds" | "worktreeIdsByProjectId" | "worktreeById"> {
  const worktreeIdsByProjectId: Record<ProjectId, WorktreeId[]> = {} as Record<
    ProjectId,
    WorktreeId[]
  >;
  for (const worktree of worktrees) {
    worktreeIdsByProjectId[worktree.projectId] = [
      ...(worktreeIdsByProjectId[worktree.projectId] ?? []),
      worktree.id,
    ];
  }
  return {
    worktreeIds: worktrees.map((worktree) => worktree.id),
    worktreeIdsByProjectId,
    worktreeById: Object.fromEntries(
      worktrees.map((worktree) => [worktree.id, worktree] as const),
    ) as Record<WorktreeId, SidebarWorktreeSummary>,
  };
}

function getStoredEnvironmentState(
  state: AppState,
  environmentId: EnvironmentId,
): EnvironmentState {
  return state.environmentStateById[environmentId] ?? initialEnvironmentState;
}

function commitEnvironmentState(
  state: AppState,
  environmentId: EnvironmentId,
  nextEnvironmentState: EnvironmentState,
): AppState {
  const currentEnvironmentState = state.environmentStateById[environmentId];
  const environmentStateById =
    currentEnvironmentState === nextEnvironmentState
      ? state.environmentStateById
      : {
          ...state.environmentStateById,
          [environmentId]: nextEnvironmentState,
        };

  if (environmentStateById === state.environmentStateById) {
    return state;
  }

  return {
    ...state,
    environmentStateById,
  };
}

/**
 * Keeps the previous record container (and its id list) when a snapshot
 * re-application produced exactly the same entries, so selectors over the
 * container short-circuit on identity instead of seeing a fresh object.
 */
function reuseUnchangedRecord<K extends string, V>(
  previous: Record<K, V> | undefined,
  next: Record<K, V>,
  nextKeys: readonly K[],
): Record<K, V> {
  if (previous === undefined) return next;
  const previousKeyCount = Object.keys(previous).length;
  if (previousKeyCount !== nextKeys.length) return next;
  for (const key of nextKeys) {
    if (!Object.hasOwn(previous, key) || previous[key] !== next[key]) return next;
  }
  return previous;
}

function ownValue<K extends string, V>(record: Record<K, V> | undefined, key: K): V | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function reuseUnchangedIds<T>(previous: readonly T[] | undefined, next: T[]): T[] {
  return previous !== undefined && arraysEqual(previous, next) ? (previous as T[]) : next;
}

function reuseUnchangedIdsByKey<K extends string, T>(
  previous: Record<K, T[]> | undefined,
  next: Record<K, T[]>,
): Record<K, T[]> {
  const nextKeys = Object.keys(next) as K[];
  for (const key of nextKeys) {
    // Own keys only: ids such as "constructor" must not hit Object.prototype.
    next[key] = reuseUnchangedIds(ownValue(previous, key), next[key]);
  }
  return reuseUnchangedRecord(previous, next, nextKeys);
}

function syncEnvironmentShellSnapshot(
  state: EnvironmentState,
  snapshot: OrchestrationStubbedShellSnapshot,
  environmentId: EnvironmentId,
): EnvironmentState {
  // Structural sharing: a re-applied snapshot (reconnect, Hub node switch,
  // cache-hydrated -> live) usually leaves most rows unchanged.
  // Reusing the previous objects keeps every row selector and memo stable.
  const nextProjects = snapshot.projects.map((project) => {
    const mapped = mapProject(project, environmentId);
    const previous = ownValue(state.projectById, mapped.id);
    return previous !== undefined && plainDataEqual(previous, mapped) ? previous : mapped;
  });
  const nextWorktrees = (snapshot.worktrees ?? []).map((worktree) => {
    const mapped = mapWorktreeShellSummary(worktree, environmentId);
    const previous = ownValue(state.worktreeById, mapped.id);
    return previous !== undefined &&
      sidebarWorktreesEqual(previous, mapped) &&
      Object.hasOwn(previous, "prTerminalAt") === Object.hasOwn(mapped, "prTerminalAt") &&
      Object.hasOwn(previous, "pullRequests") === Object.hasOwn(mapped, "pullRequests")
      ? previous
      : mapped;
  });
  const projectState = buildProjectState(nextProjects);
  const worktreeState = buildWorktreeState(nextWorktrees);
  const archivedThreadStubs = snapshot.archivedThreadStubs ?? [];
  const nextThreadIds = new Set(snapshot.threads.map((thread) => thread.id));
  for (const stub of archivedThreadStubs) nextThreadIds.add(stub.id);
  const nextState: EnvironmentState = {
    ...state,
    projectIds: reuseUnchangedIds(state.projectIds, projectState.projectIds),
    projectById: reuseUnchangedRecord(
      state.projectById,
      projectState.projectById,
      projectState.projectIds,
    ),
    worktreeIds: reuseUnchangedIds(state.worktreeIds, worktreeState.worktreeIds ?? []),
    worktreeIdsByProjectId: reuseUnchangedIdsByKey(
      state.worktreeIdsByProjectId,
      worktreeState.worktreeIdsByProjectId ?? ({} as Record<ProjectId, WorktreeId[]>),
    ),
    worktreeById: reuseUnchangedRecord(
      state.worktreeById,
      worktreeState.worktreeById ?? ({} as Record<WorktreeId, SidebarWorktreeSummary>),
      worktreeState.worktreeIds ?? [],
    ),
    threadIds: [],
    threadIdsByProjectId: Object.create(null) as EnvironmentState["threadIdsByProjectId"],
    threadShellById: Object.create(null) as EnvironmentState["threadShellById"],
    threadSessionById: Object.create(null) as EnvironmentState["threadSessionById"],
    threadTurnStateById: Object.create(null) as EnvironmentState["threadTurnStateById"],
    sidebarThreadSummaryById: Object.create(null) as EnvironmentState["sidebarThreadSummaryById"],
    messageIdsByThreadId: retainThreadScopedRecord(state.messageIdsByThreadId, nextThreadIds),
    cachedMessageThreadIds: retainThreadScopedRecord(
      state.cachedMessageThreadIds ?? {},
      nextThreadIds,
    ),
    messageByThreadId: retainThreadScopedRecord(state.messageByThreadId, nextThreadIds),
    pendingMessagesByThreadId: retainThreadScopedRecord(
      state.pendingMessagesByThreadId,
      nextThreadIds,
    ),
    activityIdsByThreadId: retainThreadScopedRecord(state.activityIdsByThreadId, nextThreadIds),
    activityByThreadId: retainThreadScopedRecord(state.activityByThreadId, nextThreadIds),
    proposedPlanIdsByThreadId: retainThreadScopedRecord(
      state.proposedPlanIdsByThreadId,
      nextThreadIds,
    ),
    proposedPlanByThreadId: retainThreadScopedRecord(state.proposedPlanByThreadId, nextThreadIds),
    turnDiffIdsByThreadId: retainThreadScopedRecord(state.turnDiffIdsByThreadId, nextThreadIds),
    turnDiffSummaryByThreadId: retainThreadScopedRecord(
      state.turnDiffSummaryByThreadId,
      nextThreadIds,
    ),
    threadHistoryByThreadId: retainThreadScopedRecord(
      state.threadHistoryByThreadId ?? {},
      nextThreadIds,
    ),
    threadHistoryLoadByThreadId: retainThreadScopedRecord(
      state.threadHistoryLoadByThreadId ?? {},
      nextThreadIds,
    ),
    bootstrapComplete: true,
    displayShellSequence: snapshot.snapshotSequence,
    // A live snapshot supersedes any cache-hydrated rows; the environment is
    // no longer presenting last-known state.
    hydratedFromCacheAt: undefined,
    retainedLiveSnapshot: undefined,
  };

  // These containers belong exclusively to the new snapshot. Build them once,
  // then publish atomically instead of copying every growing index per thread.
  for (const thread of snapshot.threads) {
    const mapped = mapThreadShell(thread, environmentId);
    if (!Object.hasOwn(nextState.threadShellById, thread.id)) {
      nextState.threadIds.push(thread.id);
    }
    const previousShell = ownValue(state.threadShellById, thread.id);
    const shell = threadShellsEqual(previousShell, mapped.shell) ? previousShell! : mapped.shell;
    retireDerivedThread(previousShell, shell);
    nextState.threadShellById[thread.id] = shell;
    const previousSession = ownValue(state.threadSessionById, thread.id);
    nextState.threadSessionById[thread.id] =
      previousSession !== undefined && threadSessionsEqual(previousSession, mapped.session)
        ? previousSession
        : mapped.session;
    const previousTurnState = ownValue(state.threadTurnStateById, thread.id);
    nextState.threadTurnStateById[thread.id] = threadTurnStatesEqual(
      previousTurnState,
      mapped.turnState,
    )
      ? previousTurnState!
      : mapped.turnState;
    const previousSummary = ownValue(state.sidebarThreadSummaryById, thread.id);
    nextState.sidebarThreadSummaryById[thread.id] = sidebarThreadSummariesEqual(
      previousSummary,
      mapped.summary,
    )
      ? previousSummary!
      : mapped.summary;
  }
  // Archived threads listed as stubs: the stub stands in for both the shell and the
  // summary, with no session or turn state, unless the full entries already held are
  // exactly what the stub lists (an open or on-demand-loaded archived thread). Only live
  // entries are kept: rows painted from a cache, or demoted ones, are last-known state.
  const previousEntriesLive = state.hydratedFromCacheAt === undefined;
  for (const rawStub of archivedThreadStubs) {
    const stub = mapArchivedThreadStub(rawStub, environmentId);
    if (!Object.hasOwn(nextState.threadShellById, stub.id)) {
      nextState.threadIds.push(stub.id);
    }
    const previousShell = ownValue(state.threadShellById, stub.id);
    const previousSummary = ownValue(state.sidebarThreadSummaryById, stub.id);
    if (previousEntriesLive && fullEntriesMatchStub(previousShell, previousSummary, stub)) {
      nextState.threadShellById[stub.id] = previousShell!;
      nextState.sidebarThreadSummaryById[stub.id] = previousSummary!;
      nextState.threadSessionById[stub.id] = ownValue(state.threadSessionById, stub.id) ?? null;
      const previousTurnState = ownValue(state.threadTurnStateById, stub.id);
      if (previousTurnState !== undefined) {
        nextState.threadTurnStateById[stub.id] = previousTurnState;
      }
      continue;
    }
    const entry = archivedThreadStubsEqual(previousShell, stub)
      ? (previousShell as ArchivedThreadStub)
      : stub;
    retireDerivedThread(previousShell, entry);
    nextState.threadShellById[stub.id] = entry;
    nextState.sidebarThreadSummaryById[stub.id] = entry;
    delete nextState.threadSessionById[stub.id];
    delete nextState.threadTurnStateById[stub.id];
  }
  // A thread the snapshot no longer lists leaves the store with its shell.
  for (const threadId of state.threadIds) {
    if (!nextThreadIds.has(threadId)) {
      retireDerivedThread(ownValue(state.threadShellById, threadId), undefined);
    }
  }
  for (const threadId of nextState.threadIds) {
    const projectId = nextState.threadShellById[threadId]!.projectId;
    (nextState.threadIdsByProjectId[projectId] ??= []).push(threadId);
  }

  nextState.threadIds = reuseUnchangedIds(state.threadIds, nextState.threadIds);
  nextState.threadIdsByProjectId = reuseUnchangedIdsByKey(
    state.threadIdsByProjectId,
    nextState.threadIdsByProjectId,
  );
  nextState.threadShellById = reuseUnchangedRecord(
    state.threadShellById,
    nextState.threadShellById,
    nextState.threadIds,
  );
  // Stubs have no session or turn state entry, so these records key fewer threads.
  nextState.threadSessionById = reuseUnchangedRecord(
    state.threadSessionById,
    nextState.threadSessionById,
    Object.keys(nextState.threadSessionById) as ThreadId[],
  );
  nextState.threadTurnStateById = reuseUnchangedRecord(
    state.threadTurnStateById,
    nextState.threadTurnStateById,
    Object.keys(nextState.threadTurnStateById) as ThreadId[],
  );
  nextState.sidebarThreadSummaryById = reuseUnchangedRecord(
    state.sidebarThreadSummaryById,
    nextState.sidebarThreadSummaryById,
    nextState.threadIds,
  );

  return nextState;
}

export function syncServerShellSnapshot(
  state: AppState,
  snapshot: OrchestrationStubbedShellSnapshot,
  environmentId: EnvironmentId,
): AppState {
  const previous = getStoredEnvironmentState(state, environmentId);
  let next = syncEnvironmentShellSnapshot(previous, snapshot, environmentId);
  for (const worktree of snapshot.worktrees ?? []) {
    const sourcePath =
      worktree.relocatedFromPath ?? previous.worktreeById?.[worktree.worktreeId]?.worktreePath;
    if (sourcePath && worktree.worktreePath && sourcePath !== worktree.worktreePath)
      next = retargetCheckoutState(next, {
        projectId: worktree.projectId,
        worktreeId: worktree.worktreeId,
        sourcePath,
        destinationPath: worktree.worktreePath,
      });
  }
  return commitEnvironmentState(state, environmentId, next);
}

/**
 * Applies full shells loaded on demand for archived stubs (`getThreadShells`) to a
 * live environment. A loaded shell only ever replaces a stub, and only one at least as recent:
 * a thread that a live upsert already made full, that was deleted meanwhile
 * (no entry), or whose newer stub arrived after the read keeps what it has.
 */
export function applyLoadedThreadShells(
  state: AppState,
  threads: ReadonlyArray<OrchestrationThreadShell>,
  environmentId: EnvironmentId,
): AppState {
  let environmentState = getStoredEnvironmentState(state, environmentId);
  // Rows painted from a cache stay last-known state until a live snapshot replaces them.
  if (environmentState.hydratedFromCacheAt !== undefined) return state;
  for (const thread of threads) {
    const current = environmentState.threadShellById[thread.id];
    if (!isArchivedThreadStub(current) || thread.updatedAt < current.updatedAt) continue;
    environmentState = writeThreadShellState(
      environmentState,
      mapThreadShell(thread, environmentId),
    );
  }
  return commitEnvironmentState(state, environmentId, environmentState);
}

/** Writes one thread's follow-up queue; an equal queue keeps its identity. */
function writeFollowUpQueue(
  state: EnvironmentState,
  threadId: ThreadId,
  queue: ThreadFollowUpQueue | undefined,
): EnvironmentState {
  const current = state.followUpQueueByThreadId?.[threadId];
  if (queue === undefined) {
    if (current === undefined) return state;
    return {
      ...state,
      followUpQueueByThreadId: withoutThreadEntries(
        state.followUpQueueByThreadId,
        new Set([threadId]),
      ),
    };
  }
  if (current !== undefined && plainDataEqual(current, queue)) return state;
  return {
    ...state,
    followUpQueueByThreadId: { ...state.followUpQueueByThreadId, [threadId]: queue },
  };
}

export function syncServerThreadDetail(
  state: AppState,
  thread: OrchestrationThread,
  environmentId: EnvironmentId,
): AppState {
  const environmentState = getStoredEnvironmentState(state, environmentId);
  const previousThread = getThreadFromEnvironmentState(environmentState, thread.id);
  return commitEnvironmentState(
    state,
    environmentId,
    writeFollowUpQueue(
      writeThreadState(environmentState, mapThread(thread, environmentId), previousThread),
      thread.id,
      thread.followUpQueue,
    ),
  );
}

const EMPTY_HISTORY_PAGE_INFO = {
  oldestCursor: null,
  newestCursor: null,
  hasMoreBefore: false,
} as const;

function mergeHistoryState(
  current: OrchestrationThreadHistoryState | undefined,
  page: OrchestrationThreadHistoryPage,
): OrchestrationThreadHistoryState {
  const previousPage = current?.[page.collection];
  return {
    messages: current?.messages ?? EMPTY_HISTORY_PAGE_INFO,
    proposedPlans: current?.proposedPlans ?? EMPTY_HISTORY_PAGE_INFO,
    activities: current?.activities ?? EMPTY_HISTORY_PAGE_INFO,
    checkpoints: current?.checkpoints ?? EMPTY_HISTORY_PAGE_INFO,
    [page.collection]: {
      oldestCursor: page.page.oldestCursor ?? previousPage?.oldestCursor ?? null,
      newestCursor: previousPage?.newestCursor ?? page.page.newestCursor,
      hasMoreBefore: page.page.hasMoreBefore,
    },
  };
}

function mergeThreadHistoryPageState(
  state: EnvironmentState,
  page: OrchestrationThreadHistoryPage,
  threadId: ThreadId,
  environmentId: EnvironmentId,
): EnvironmentState {
  let nextState = state;
  if (page.collection === "messages") {
    const byId = { ...state.messageByThreadId[threadId] };
    for (const message of page.items) {
      byId[message.id] = mapMessage(environmentId, message);
    }
    const messages = Object.values(byId)
      .toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      )
      .slice(-MAX_THREAD_MESSAGES);
    const { idsByThreadId: messageIdsByThreadId, byIdByThreadId: messageByThreadId } =
      writeThreadSliceRecords(
        state.messageIdsByThreadId,
        state.messageByThreadId,
        threadId,
        buildMessageSlice(
          messages,
          storedThreadSlice(state.messageIdsByThreadId, state.messageByThreadId, threadId),
        ),
      );
    nextState = {
      ...nextState,
      cachedMessageThreadIds: markThreadMessagesLive(state, threadId),
      messageIdsByThreadId,
      messageByThreadId,
    };
  } else if (page.collection === "activities") {
    const byId = { ...state.activityByThreadId[threadId] };
    for (const activity of page.items) {
      byId[activity.id] = { ...activity };
    }
    const activities = capThreadActivitiesPreservingMilestones(
      Object.values(byId).toSorted(compareThreadActivities),
      MAX_THREAD_ACTIVITIES,
    );
    const { idsByThreadId: activityIdsByThreadId, byIdByThreadId: activityByThreadId } =
      writeThreadSliceRecords(
        state.activityIdsByThreadId,
        state.activityByThreadId,
        threadId,
        buildActivitySliceFromActivities(
          activities,
          storedThreadSlice(state.activityIdsByThreadId, state.activityByThreadId, threadId),
        ),
      );
    nextState = { ...nextState, activityIdsByThreadId, activityByThreadId };
  } else if (page.collection === "proposedPlans") {
    const byId = { ...state.proposedPlanByThreadId[threadId] };
    for (const plan of page.items) {
      byId[plan.id] = mapProposedPlan(plan);
    }
    const plans = Object.values(byId)
      .toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      )
      .slice(-MAX_THREAD_PROPOSED_PLANS);
    const { idsByThreadId: proposedPlanIdsByThreadId, byIdByThreadId: proposedPlanByThreadId } =
      writeThreadSliceRecords(
        state.proposedPlanIdsByThreadId,
        state.proposedPlanByThreadId,
        threadId,
        buildProposedPlanSlice(
          plans,
          storedThreadSlice(
            state.proposedPlanIdsByThreadId,
            state.proposedPlanByThreadId,
            threadId,
          ),
        ),
      );
    nextState = { ...nextState, proposedPlanIdsByThreadId, proposedPlanByThreadId };
  } else {
    const byId = { ...state.turnDiffSummaryByThreadId[threadId] };
    for (const checkpoint of page.items) {
      byId[checkpoint.turnId] = mapTurnDiffSummary(checkpoint);
    }
    const summaries = Object.values(byId)
      .toSorted(
        (left, right) =>
          (left.checkpointTurnCount ?? -1) - (right.checkpointTurnCount ?? -1) ||
          left.turnId.localeCompare(right.turnId),
      )
      .slice(-MAX_THREAD_CHECKPOINTS);
    const { idsByThreadId: turnDiffIdsByThreadId, byIdByThreadId: turnDiffSummaryByThreadId } =
      writeThreadSliceRecords(
        state.turnDiffIdsByThreadId,
        state.turnDiffSummaryByThreadId,
        threadId,
        buildTurnDiffSlice(
          summaries,
          storedThreadSlice(state.turnDiffIdsByThreadId, state.turnDiffSummaryByThreadId, threadId),
        ),
      );
    nextState = { ...nextState, turnDiffIdsByThreadId, turnDiffSummaryByThreadId };
  }

  return {
    ...nextState,
    threadHistoryByThreadId: {
      ...nextState.threadHistoryByThreadId,
      [threadId]: mergeHistoryState(state.threadHistoryByThreadId?.[threadId], page),
    },
  };
}

export function syncServerThreadWindow(
  state: AppState,
  snapshot: OrchestrationThreadWindowSnapshot,
  environmentId: EnvironmentId,
): AppState {
  const withThread = syncServerThreadDetail(state, snapshot.thread, environmentId);
  const environmentState = getStoredEnvironmentState(withThread, environmentId);
  const threadId = snapshot.thread.id;
  const previousHistory = ownValue(environmentState.threadHistoryByThreadId, threadId);
  const hasHistoryLoadState =
    environmentState.threadHistoryLoadByThreadId !== undefined &&
    Object.hasOwn(environmentState.threadHistoryLoadByThreadId, threadId);
  // A re-applied window usually carries the history state already stored.
  const history =
    previousHistory !== undefined && plainDataEqual(previousHistory, snapshot.history)
      ? previousHistory
      : snapshot.history;
  if (history === previousHistory && !hasHistoryLoadState) return withThread;
  const { [threadId]: _previousLoad, ...threadHistoryLoadByThreadId } =
    environmentState.threadHistoryLoadByThreadId ?? {};
  return commitEnvironmentState(withThread, environmentId, {
    ...environmentState,
    threadHistoryByThreadId: {
      ...environmentState.threadHistoryByThreadId,
      [threadId]: history,
    },
    threadHistoryLoadByThreadId,
  });
}

export function syncServerThreadHistoryPage(
  state: AppState,
  page: OrchestrationThreadHistoryPage,
  threadId: ThreadId,
  environmentId: EnvironmentId,
): AppState {
  const environmentState = getStoredEnvironmentState(state, environmentId);
  return commitEnvironmentState(
    state,
    environmentId,
    mergeThreadHistoryPageState(environmentState, page, threadId, environmentId),
  );
}

export function setServerThreadHistoryLoadState(
  state: AppState,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly collection: OrchestrationThreadHistoryCollection;
    readonly loadState: ThreadHistoryLoadState;
  },
): AppState {
  const environmentState = getStoredEnvironmentState(state, input.environmentId);
  return commitEnvironmentState(state, input.environmentId, {
    ...environmentState,
    threadHistoryLoadByThreadId: {
      ...environmentState.threadHistoryLoadByThreadId,
      [input.threadId]: {
        ...environmentState.threadHistoryLoadByThreadId?.[input.threadId],
        [input.collection]: input.loadState,
      },
    },
  });
}

function applyEnvironmentOrchestrationEvent(
  state: EnvironmentState,
  event: OrchestrationEvent,
  environmentId: EnvironmentId,
): EnvironmentState {
  if (isFollowUpQueueEvent(event)) {
    // The queue is not thread activity: the shell and its `updatedAt` stay.
    const threadId = event.payload.threadId;
    return writeFollowUpQueue(
      state,
      threadId,
      applyFollowUpQueueEvent(state.followUpQueueByThreadId?.[threadId], event),
    );
  }
  switch (event.type) {
    case "project.created": {
      const nextProject = mapProject(
        {
          id: event.payload.projectId,
          kind: event.payload.kind,
          title: event.payload.title,
          workspaceRoot: event.payload.workspaceRoot,
          projectMetadataDir: event.payload.projectMetadataDir,
          repositoryIdentity: event.payload.repositoryIdentity ?? null,
          defaultModelSelection: event.payload.defaultModelSelection,
          scripts: event.payload.scripts,
          createdAt: event.payload.createdAt,
          updatedAt: event.payload.updatedAt,
          deletedAt: null,
        },
        environmentId,
      );
      const existingProjectId =
        state.projectIds.find(
          (projectId) =>
            projectId === event.payload.projectId ||
            state.projectById[projectId]?.cwd === event.payload.workspaceRoot,
        ) ?? null;
      let projectById = state.projectById;
      let projectIds = state.projectIds;

      if (existingProjectId !== null && existingProjectId !== nextProject.id) {
        const { [existingProjectId]: _removedProject, ...restProjectById } = state.projectById;
        projectById = {
          ...restProjectById,
          [nextProject.id]: nextProject,
        };
        projectIds = state.projectIds.map((projectId) =>
          projectId === existingProjectId ? nextProject.id : projectId,
        );
      } else {
        projectById = {
          ...state.projectById,
          [nextProject.id]: nextProject,
        };
        projectIds =
          existingProjectId === null && !state.projectIds.includes(nextProject.id)
            ? [...state.projectIds, nextProject.id]
            : state.projectIds;
      }

      return {
        ...state,
        projectById,
        projectIds,
      };
    }

    case "project.meta-updated": {
      const project = state.projectById[event.payload.projectId];
      if (!project) {
        return state;
      }
      const nextProject: Project = {
        ...project,
        ...(event.payload.kind !== undefined ? { kind: event.payload.kind } : {}),
        ...(event.payload.title !== undefined ? { name: event.payload.title } : {}),
        ...(event.payload.workspaceRoot !== undefined ? { cwd: event.payload.workspaceRoot } : {}),
        ...(event.payload.projectMetadataDir !== undefined
          ? { projectMetadataDir: event.payload.projectMetadataDir }
          : {}),
        ...(event.payload.repositoryIdentity !== undefined
          ? { repositoryIdentity: event.payload.repositoryIdentity ?? null }
          : {}),
        ...(event.payload.defaultModelSelection !== undefined
          ? {
              defaultModelSelection: event.payload.defaultModelSelection
                ? normalizeModelSelection(event.payload.defaultModelSelection)
                : null,
            }
          : {}),
        ...(event.payload.scripts !== undefined
          ? { scripts: mapProjectScripts(event.payload.scripts) }
          : {}),
        ...(event.payload.preferredRemoteName !== undefined
          ? { preferredRemoteName: event.payload.preferredRemoteName ?? null }
          : {}),
        ...(event.payload.pinnedAt !== undefined ? { pinnedAt: event.payload.pinnedAt } : {}),
        ...(event.payload.archivedAt !== undefined ? { archivedAt: event.payload.archivedAt } : {}),
        ...(event.payload.bot !== undefined ? { bot: event.payload.bot } : {}),
        updatedAt: event.payload.updatedAt,
      };
      return {
        ...state,
        projectById: {
          ...state.projectById,
          [event.payload.projectId]: nextProject,
        },
      };
    }

    case "project.avatar-set": {
      const project = state.projectById[event.payload.projectId];
      if (!project) {
        return state;
      }
      return {
        ...state,
        projectById: {
          ...state.projectById,
          [event.payload.projectId]: {
            ...project,
            customAvatarContentHash: event.payload.contentHash ?? null,
            updatedAt: event.payload.updatedAt,
          },
        },
      };
    }

    case "project.deleted": {
      if (!state.projectById[event.payload.projectId]) {
        return state;
      }
      const { [event.payload.projectId]: _removedProject, ...projectById } = state.projectById;
      return {
        ...state,
        projectById,
        projectIds: removeId(state.projectIds, event.payload.projectId),
      };
    }

    case "thread.created": {
      const previousThread = getThreadFromEnvironmentState(state, event.payload.threadId);
      const nextThread = mapThread(
        {
          id: event.payload.threadId,
          projectId: event.payload.projectId,
          title: event.payload.title,
          modelSelection: event.payload.modelSelection,
          runtimeMode: event.payload.runtimeMode,
          interactionMode: event.payload.interactionMode,
          tokenMode: event.payload.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
          ...(event.payload.toolOverrides === undefined
            ? {}
            : { toolOverrides: event.payload.toolOverrides }),
          branch: event.payload.branch,
          worktreePath: event.payload.worktreePath,
          worktreeId: null,
          manualStatusBucket: null,
          manualPosition: 0,
          latestTurn: null,
          goal: null,
          createdAt: event.payload.createdAt,
          updatedAt: event.payload.updatedAt,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          deletedAt: null,
          messages: [],
          proposedPlans: [],
          activities: [],
          checkpoints: [],
          session: null,
        },
        environmentId,
      );
      return writeThreadState(state, nextThread, previousThread);
    }

    case "thread.deleted":
    case "thread.trashed":
      return removeThreadState(state, event.payload.threadId);

    // The shell stream re-upserts a restored thread with its full shell.
    case "thread.untrashed":
      return state;

    case "thread.archived":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        archivedAt: event.payload.archivedAt,
        settleWhenIdleAt: null,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.unarchived":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        archivedAt: null,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.snoozed":
      return updateThreadSettlementState(state, event.payload.threadId, {
        settledOverride: "active",
        settledAt: null,
        snoozedUntil: event.payload.snoozedUntil,
        snoozedAt: event.payload.snoozedAt,
        settleWhenIdleAt: null,
        updatedAt: event.payload.updatedAt,
      });
    case "thread.unsnoozed":
      return updateThreadSettlementState(state, event.payload.threadId, {
        settledOverride: "active",
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: event.payload.updatedAt,
        ...event.payload.restoredSidebarState,
      });
    case "thread.settled":
      return updateThreadSettlementState(state, event.payload.threadId, {
        settledOverride: "settled",
        snoozedUntil: null,
        snoozedAt: null,
        settleWhenIdleAt: null,
        settledAt: event.payload.settledAt,
        updatedAt: event.payload.updatedAt,
      });

    case "thread.unsettled":
      return updateThreadSettlementState(state, event.payload.threadId, {
        settledOverride: event.payload.reason === "user" ? "active" : null,
        settledAt: null,
        settleWhenIdleAt: null,
        updatedAt: event.payload.updatedAt,
        ...event.payload.restoredSidebarState,
      });

    case "thread.settle-deferred":
      return updateThreadSettlementState(state, event.payload.threadId, {
        settleWhenIdleAt: event.payload.settleWhenIdleAt,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: event.payload.updatedAt,
      });

    case "thread.hidden":
    case "thread.unhidden":
      return updateThreadSettlementState(state, event.payload.threadId, {
        hiddenAt: event.type === "thread.hidden" ? event.payload.hiddenAt : null,
        updatedAt: event.payload.updatedAt,
      });

    case "thread.tags-updated":
      return updateThreadOrganisation(
        state,
        event.payload.threadId,
        "tags",
        threadTagsField(event.payload.tags).tags,
      );

    case "thread.work-group-updated":
      return updateThreadOrganisation(
        state,
        event.payload.threadId,
        "workGroup",
        threadWorkGroupField(event.payload.workGroup).workGroup,
      );

    case "thread.temporary-updated":
      return updateThreadOrganisation(
        state,
        event.payload.threadId,
        "temporary",
        event.payload.temporary ?? undefined,
      );

    case "thread.bot-membership-updated":
      return updateThreadOrganisation(
        state,
        event.payload.threadId,
        "withBot",
        event.payload.withBot ?? undefined,
      );

    case "thread.meta-updated":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
        ...(event.payload.modelSelection !== undefined
          ? {
              modelSelection: normalizeModelSelection(event.payload.modelSelection),
            }
          : {}),
        ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
        ...(event.payload.worktreePath !== undefined
          ? { worktreePath: event.payload.worktreePath }
          : {}),
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.project-moved":
      // The shell stream's next upsert carries the same; the thread index follows `projectId`.
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        projectId: event.payload.projectId,
        worktreePath: null,
        worktreeId: null,
        branch: null,
        updatedAt: event.payload.movedAt,
      }));

    case "thread.runtime-mode-set":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        runtimeMode: event.payload.runtimeMode,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.interaction-mode-set":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        interactionMode: event.payload.interactionMode,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.token-mode-set":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        tokenMode: event.payload.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.tool-overrides-set":
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const { toolOverrides: _previous, ...rest } = thread;
        return {
          ...rest,
          ...threadToolOverridesField(event.payload.toolOverrides),
          updatedAt: event.payload.updatedAt,
        };
      });

    case "thread.goal-updated":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        goal: event.payload.goal,
        updatedAt: event.payload.goal.updatedAt,
      }));

    case "thread.goal-cleared":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        goal: null,
        updatedAt: event.payload.updatedAt,
      }));

    case "thread.turn-start-requested":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        ...(event.payload.modelSelection !== undefined
          ? {
              modelSelection: normalizeModelSelection(event.payload.modelSelection),
            }
          : {}),
        runtimeMode: event.payload.runtimeMode,
        interactionMode: event.payload.interactionMode,
        tokenMode: event.payload.tokenMode,
        pendingSourceProposedPlan: event.payload.sourceProposedPlan,
        updatedAt: event.occurredAt,
      }));

    case "thread.turn-interrupt-requested": {
      if (event.payload.turnId === undefined) {
        return state;
      }
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const latestTurn = thread.latestTurn;
        if (latestTurn === null || latestTurn.turnId !== event.payload.turnId) {
          return thread;
        }
        return {
          ...thread,
          latestTurn: buildLatestTurn({
            previous: latestTurn,
            turnId: event.payload.turnId,
            state: "interrupted",
            requestedAt: latestTurn.requestedAt,
            startedAt: latestTurn.startedAt ?? event.payload.createdAt,
            completedAt: latestTurn.completedAt ?? event.payload.createdAt,
            assistantMessageId: latestTurn.assistantMessageId,
          }),
          updatedAt: event.occurredAt,
        };
      });
    }

    case "thread.message-sent":
      return applyThreadMessageSentEvent(state, event, environmentId);

    case "thread.session-set":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        session: mapSession(event.payload.session),
        error: sanitizeThreadErrorMessage(sessionFailureDetail(event.payload.session)),
        // The server decided which turn this release ends; settle only that turn, in
        // the same frame as the session, so the open view never flashes Working.
        latestTurn:
          event.payload.session.status === "running" && event.payload.session.activeTurnId !== null
            ? buildLatestTurn({
                previous: thread.latestTurn,
                turnId: event.payload.session.activeTurnId,
                state: "running",
                requestedAt:
                  thread.latestTurn?.turnId === event.payload.session.activeTurnId
                    ? thread.latestTurn.requestedAt
                    : event.payload.session.updatedAt,
                startedAt:
                  thread.latestTurn?.turnId === event.payload.session.activeTurnId
                    ? (thread.latestTurn.startedAt ?? event.payload.session.updatedAt)
                    : event.payload.session.updatedAt,
                completedAt: null,
                assistantMessageId:
                  thread.latestTurn?.turnId === event.payload.session.activeTurnId
                    ? thread.latestTurn.assistantMessageId
                    : null,
                sourceProposedPlan: thread.pendingSourceProposedPlan,
              })
            : settleReleasedLatestTurn(thread.latestTurn, event.payload.releasedTurn),
        updatedAt: event.occurredAt,
      }));

    case "thread.session-stop-requested":
      return updateThreadState(state, event.payload.threadId, (thread) =>
        thread.session === null
          ? thread
          : {
              ...thread,
              session: {
                ...thread.session,
                status: "closed",
                orchestrationStatus: "stopped",
                activeTurnId: undefined,
                updatedAt: event.payload.createdAt,
              },
              updatedAt: event.occurredAt,
            },
      );

    case "thread.proposed-plan-upserted":
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const proposedPlan = mapProposedPlan(event.payload.proposedPlan);
        const proposedPlans = [
          ...thread.proposedPlans.filter((entry) => entry.id !== proposedPlan.id),
          proposedPlan,
        ]
          .toSorted(
            (left, right) =>
              left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
          )
          .slice(-MAX_THREAD_PROPOSED_PLANS);
        return {
          ...thread,
          proposedPlans,
          updatedAt: event.occurredAt,
        };
      });

    case "thread.turn-diff-completed":
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const checkpoint = mapTurnDiffSummary({
          turnId: event.payload.turnId,
          checkpointTurnCount: event.payload.checkpointTurnCount,
          checkpointRef: event.payload.checkpointRef,
          status: event.payload.status,
          files: event.payload.files,
          assistantMessageId: event.payload.assistantMessageId,
          completedAt: event.payload.completedAt,
        });
        const existing = thread.turnDiffSummaries.find(
          (entry) => entry.turnId === checkpoint.turnId,
        );
        if (existing && existing.status !== "missing" && checkpoint.status === "missing") {
          return thread;
        }
        const turnDiffSummaries = [
          ...thread.turnDiffSummaries.filter((entry) => entry.turnId !== checkpoint.turnId),
          checkpoint,
        ]
          .toSorted(
            (left, right) =>
              (left.checkpointTurnCount ?? Number.MAX_SAFE_INTEGER) -
              (right.checkpointTurnCount ?? Number.MAX_SAFE_INTEGER),
          )
          .slice(-MAX_THREAD_CHECKPOINTS);
        // A checkpoint never changes an existing turn's state; it only decides the
        // state of a latest-turn entry it creates.
        const sameTurn =
          thread.latestTurn !== null && thread.latestTurn.turnId === event.payload.turnId
            ? thread.latestTurn
            : null;
        const latestTurn =
          sameTurn !== null
            ? buildLatestTurn({
                previous: sameTurn,
                turnId: sameTurn.turnId,
                state: sameTurn.state,
                requestedAt: sameTurn.requestedAt,
                startedAt: sameTurn.startedAt ?? event.payload.completedAt,
                completedAt:
                  sameTurn.state === "running"
                    ? sameTurn.completedAt
                    : (sameTurn.completedAt ?? event.payload.completedAt),
                assistantMessageId: event.payload.assistantMessageId,
              })
            : thread.latestTurn === null
              ? buildLatestTurn({
                  previous: null,
                  turnId: event.payload.turnId,
                  state: checkpointStatusToTurnState(event.payload.status),
                  requestedAt: event.payload.completedAt,
                  startedAt: event.payload.completedAt,
                  completedAt: event.payload.completedAt,
                  assistantMessageId: event.payload.assistantMessageId,
                  sourceProposedPlan: thread.pendingSourceProposedPlan,
                })
              : thread.latestTurn;
        return {
          ...thread,
          turnDiffSummaries,
          latestTurn,
          updatedAt: event.occurredAt,
        };
      });

    case "thread.reverted":
      return updateThreadState(state, event.payload.threadId, (thread) => {
        const turnDiffSummaries = thread.turnDiffSummaries
          .filter(
            (entry) =>
              entry.checkpointTurnCount !== undefined &&
              entry.checkpointTurnCount <= event.payload.turnCount,
          )
          .toSorted(
            (left, right) =>
              (left.checkpointTurnCount ?? Number.MAX_SAFE_INTEGER) -
              (right.checkpointTurnCount ?? Number.MAX_SAFE_INTEGER),
          )
          .slice(-MAX_THREAD_CHECKPOINTS);
        // Events carrying `latestTurn` are authoritative; older ones keep the count-based rule.
        // The server's projection applies the same retention (`resolveRevertRetention`).
        const { keepTurnItem, boundaryAt } = resolveRevertRetention({
          retainedTurnIds: turnDiffSummaries.map((entry) => entry.turnId),
          latestTurn: event.payload.latestTurn,
          droppedTurnIds: event.payload.droppedTurnIds,
        });
        const messages = retainThreadMessagesAfterForkRevert(
          thread.id,
          thread.messages,
          keepTurnItem,
          event.payload.turnCount,
          boundaryAt,
        ).slice(-MAX_THREAD_MESSAGES);
        const proposedPlans = retainTurnItemsAfterRevert(
          thread.id,
          thread.proposedPlans,
          keepTurnItem,
        ).slice(-MAX_THREAD_PROPOSED_PLANS);
        const activities = retainTurnItemsAfterRevert(thread.id, thread.activities, keepTurnItem);
        const latestCheckpoint = turnDiffSummaries.at(-1) ?? null;
        const latestTurn =
          event.payload.latestTurn !== undefined
            ? event.payload.latestTurn
            : latestCheckpoint === null
              ? null
              : {
                  turnId: latestCheckpoint.turnId,
                  state: checkpointStatusToTurnState(latestCheckpoint.status ?? "ready"),
                  requestedAt: latestCheckpoint.completedAt,
                  startedAt: latestCheckpoint.completedAt,
                  completedAt: latestCheckpoint.completedAt,
                  assistantMessageId: latestCheckpoint.assistantMessageId ?? null,
                };

        return {
          ...thread,
          turnDiffSummaries,
          messages,
          proposedPlans,
          activities,
          pendingSourceProposedPlan: undefined,
          latestTurn,
          updatedAt: event.occurredAt,
        };
      });

    case "thread.activity-appended":
      return applyThreadActivityAppendedEvent(state, event);

    case "worktree.created":
      return upsertWorktreeState(
        state,
        mapWorktreeShellSummary(
          {
            worktreeId: event.payload.worktreeId,
            projectId: event.payload.projectId,
            title: null,
            branch: event.payload.branch,
            worktreePath: event.payload.worktreePath,
            origin: event.payload.origin,
            prNumber: event.payload.prNumber,
            issueNumber: event.payload.issueNumber,
            prTitle: event.payload.prTitle,
            issueTitle: event.payload.issueTitle,
            prState: null,
            prIsDraft: null,
            issueState: null,
            workItemProvider: event.payload.workItemProvider ?? null,
            workItemKey: event.payload.workItemKey ?? null,
            workItemTitle: event.payload.workItemTitle ?? null,
            workItemState: event.payload.workItemState ?? null,
            workItemStateName: event.payload.workItemStateName ?? null,
            workItemUrl: event.payload.workItemUrl ?? null,
            ...(event.payload.pullRequests !== undefined
              ? { pullRequests: event.payload.pullRequests }
              : {}),
            createdAt: event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
            archivedAt: null,
            manualPosition: 0,
          },
          environmentId,
        ),
      );

    case "worktree.archived": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            archivedAt: event.payload.archivedAt,
            updatedAt: event.payload.archivedAt,
          })
        : state;
    }

    case "worktree.metaUpdated": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
            ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
            updatedAt: event.payload.changedAt,
          })
        : state;
    }

    case "worktree.sourceControlStateUpdated": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            ...(event.payload.prNumber !== undefined ? { prNumber: event.payload.prNumber } : {}),
            ...(event.payload.prTitle !== undefined ? { prTitle: event.payload.prTitle } : {}),
            prState: event.payload.prState,
            prIsDraft: event.payload.prIsDraft,
            // Absent on legacy events: keep the stored value.
            ...(event.payload.prTerminalAt !== undefined
              ? { prTerminalAt: event.payload.prTerminalAt }
              : {}),
            issueState: event.payload.issueState,
            // Current servers send the whole list; an older event on a list we
            // already hold is folded in the way the server folds it.
            ...(event.payload.pullRequests !== undefined
              ? { pullRequests: event.payload.pullRequests }
              : existing.pullRequests !== undefined
                ? {
                    pullRequests: applySourceControlStateToPullRequestLinks(
                      existing.pullRequests,
                      event.payload,
                      existing.prNumber,
                    ),
                  }
                : {}),
            updatedAt: event.payload.updatedAt,
          })
        : state;
    }

    case "worktree.restored": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            archivedAt: null,
            updatedAt: event.payload.restoredAt,
          })
        : state;
    }

    case "worktree.deleted":
      return removeWorktreeState(state, event.payload.worktreeId);

    case "worktree.checkoutRemoved": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            checkoutRemovedAt: event.payload.removedAt,
            checkoutRemovalReason: event.payload.reason,
            updatedAt: event.payload.removedAt,
          })
        : state;
    }

    case "worktree.relocated": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      const next = existing
        ? upsertWorktreeState(state, {
            ...existing,
            worktreePath: event.payload.destinationPath,
            updatedAt: event.payload.relocatedAt,
          })
        : state;
      return retargetCheckoutState(next, event.payload);
    }

    case "worktree.checkoutRestored": {
      const existing = state.worktreeById?.[event.payload.worktreeId];
      return existing
        ? upsertWorktreeState(state, {
            ...existing,
            worktreePath: event.payload.worktreePath,
            checkoutRemovedAt: null,
            checkoutRemovalReason: null,
            updatedAt: event.payload.restoredAt,
          })
        : state;
    }

    case "thread.attachedToWorktree":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        worktreeId: event.payload.worktreeId,
        updatedAt: event.payload.attachedAt,
      }));

    case "thread.statusBucketOverridden":
      return updateThreadState(state, event.payload.threadId, (thread) => ({
        ...thread,
        manualStatusBucket: event.payload.bucket,
        updatedAt: event.payload.changedAt,
      }));

    case "thread.approval-response-requested":
    case "thread.user-input-response-requested":
      return state;
  }

  return state;
}

function applyEnvironmentShellEvent(
  state: EnvironmentState,
  event: OrchestrationShellStreamEvent,
  environmentId: EnvironmentId,
  owned?: BatchOwnedContainers,
): EnvironmentState {
  switch (event.kind) {
    case "project-upserted": {
      const nextProject = mapProject(event.project, environmentId);
      const existingProjectId =
        state.projectIds.find(
          (projectId) =>
            projectId === event.project.id ||
            state.projectById[projectId]?.cwd === event.project.workspaceRoot,
        ) ?? null;
      let projectById = state.projectById;
      let projectIds = state.projectIds;

      if (existingProjectId !== null && existingProjectId !== nextProject.id) {
        const { [existingProjectId]: _removedProject, ...restProjectById } = state.projectById;
        projectById = {
          ...restProjectById,
          [nextProject.id]: nextProject,
        };
        projectIds = state.projectIds.map((projectId) =>
          projectId === existingProjectId ? nextProject.id : projectId,
        );
      } else {
        projectById = {
          ...state.projectById,
          [nextProject.id]: nextProject,
        };
        projectIds =
          existingProjectId === null && !state.projectIds.includes(nextProject.id)
            ? [...state.projectIds, nextProject.id]
            : state.projectIds;
      }

      return {
        ...state,
        projectById,
        projectIds,
      };
    }
    case "project-removed": {
      if (!state.projectById[event.projectId]) {
        return state;
      }
      const { [event.projectId]: _removedProject, ...projectById } = state.projectById;
      return {
        ...state,
        projectById,
        projectIds: removeId(state.projectIds, event.projectId),
      };
    }
    case "thread-upserted":
      return writeThreadShellState(state, mapThreadShell(event.thread, environmentId), owned);
    case "worktree-upserted":
      return upsertWorktreeState(state, mapWorktreeShellSummary(event.worktree, environmentId));
    case "worktree-relocated":
      return retargetCheckoutState(
        upsertWorktreeState(state, mapWorktreeShellSummary(event.worktree, environmentId)),
        {
          projectId: event.worktree.projectId,
          worktreeId: event.worktree.worktreeId,
          sourcePath: event.sourcePath,
          destinationPath: event.destinationPath,
        },
      );
    case "thread-removed":
      return removeThreadState(state, event.threadId);
    case "worktree-removed":
      return removeWorktreeState(state, event.worktreeId);
  }
  return state;
}

export function applyOrchestrationEvents(
  state: AppState,
  events: ReadonlyArray<OrchestrationEvent>,
  environmentId: EnvironmentId,
): AppState {
  if (events.length === 0) {
    return state;
  }
  const runtime = getThreadsRuntimeConfiguration();
  const perfEnabled = runtime.observability.performanceEnabled();
  const startedAt = perfEnabled ? runtime.clock.now() : 0;
  const currentEnvironmentState = getStoredEnvironmentState(state, environmentId);
  let nextEnvironmentState = currentEnvironmentState;
  // Streaming message and activity events of one batch write into the records
  // this batch already copied, so a frame of deltas copies each per-thread
  // record once instead of once per event.
  let owned: BatchOwnedContainers = new WeakSet<object>();
  for (const event of events) {
    if (event.type === "thread.message-sent") {
      nextEnvironmentState = applyThreadMessageSentEvent(
        nextEnvironmentState,
        event,
        environmentId,
        owned,
      );
    } else if (event.type === "thread.activity-appended") {
      nextEnvironmentState = applyThreadActivityAppendedEvent(nextEnvironmentState, event, owned);
    } else {
      // Other event handlers may derive/cache an intermediate thread. Stop
      // mutating that generation before crossing an event-type boundary.
      owned = new WeakSet<object>();
      nextEnvironmentState = applyEnvironmentOrchestrationEvent(
        nextEnvironmentState,
        event,
        environmentId,
      );
    }
  }
  const nextState = commitEnvironmentState(state, environmentId, nextEnvironmentState);
  if (perfEnabled) {
    runtime.observability.recordPerformance("web.store.orchestration.events.apply", events, {
      count: events.length,
      durationMs: runtime.clock.now() - startedAt,
    });
  }
  return nextState;
}

/**
 * `applyOrchestrationEvents` for frame-batched stream events. The reducer is
 * pure, so a batch that throws has changed nothing: re-fold it one event at a
 * time and skip only the events that fail, as when every event was its own
 * commit, instead of losing the whole batch. A lone failing event still
 * throws to the caller; skipped ones in a batch are reported.
 */
function applyOrchestrationEventsIsolatingFailures(
  state: AppState,
  events: ReadonlyArray<OrchestrationEvent>,
  environmentId: EnvironmentId,
): AppState {
  try {
    return applyOrchestrationEvents(state, events, environmentId);
  } catch (error) {
    if (events.length < 2) throw error;
  }
  let nextState = state;
  for (const event of events) {
    try {
      nextState = applyOrchestrationEvents(nextState, [event], environmentId);
    } catch (error) {
      console.error("[THREAD_EVENTS] skipped an orchestration event that failed to apply", error);
    }
  }
  return nextState;
}

function getEnvironmentEntries(
  state: AppState,
): ReadonlyArray<readonly [EnvironmentId, EnvironmentState]> {
  return Object.entries(state.environmentStateById) as unknown as ReadonlyArray<
    readonly [EnvironmentId, EnvironmentState]
  >;
}

export function selectEnvironmentState(
  state: AppState,
  environmentId: EnvironmentId | null | undefined,
): EnvironmentState {
  return environmentId ? getStoredEnvironmentState(state, environmentId) : initialEnvironmentState;
}

export function selectProjectsForEnvironment(
  state: AppState,
  environmentId: EnvironmentId | null | undefined,
): Project[] {
  return getProjects(selectEnvironmentState(state, environmentId));
}

export function selectThreadsForEnvironment(
  state: AppState,
  environmentId: EnvironmentId | null | undefined,
): Thread[] {
  return getThreads(selectEnvironmentState(state, environmentId));
}

// ---------------------------------------------------------------------------
// Slice-memoized selectors
//
// Every zustand `set` runs every subscriber's selector. The cross-environment
// and per-project row selectors below are memoized on the identity of the
// underlying slices (id list + record), so a commit that did not touch them
// (a streaming message delta, a history page) returns the previous array and
// `useShallow` short-circuits on identity instead of allocating and comparing
// O(threads) arrays. Results are shared between subscribers: treat them as
// read-only.
// ---------------------------------------------------------------------------

/** Returns `previous` when `next` holds the same elements, else `next`. */
function reuseIfSameElements<T>(previous: T[] | undefined, next: T[]): T[] {
  return previous !== undefined && arraysEqual(previous, next) ? previous : next;
}

function createSliceRowsSelector<Id extends string, Row>(
  readRow: (record: Record<Id, Row>, id: Id) => Row | undefined,
): (ids: readonly Id[], record: Record<Id, Row> | undefined) => Row[] {
  const cache = new WeakMap<readonly Id[], { record: Record<Id, Row> | undefined; rows: Row[] }>();
  return (ids, record) => {
    const cached = cache.get(ids);
    if (cached !== undefined && cached.record === record) return cached.rows;
    const next: Row[] = [];
    if (record !== undefined) {
      for (const id of ids) {
        const row = readRow(record, id);
        if (row !== undefined) next.push(row);
      }
    }
    const rows = reuseIfSameElements(cached?.rows, next);
    cache.set(ids, { record, rows });
    return rows;
  };
}

function createAcrossEnvironmentsSelector<Row>(
  selectForEnvironment: (environmentId: EnvironmentId, environmentState: EnvironmentState) => Row[],
): (state: AppState) => Row[] {
  let lastParts: Row[][] = [];
  let lastRows: Row[] = [];
  return (state) => {
    const parts = getEnvironmentEntries(state).map(([environmentId, environmentState]) =>
      selectForEnvironment(environmentId, environmentState),
    );
    if (arraysEqual(parts, lastParts)) return lastRows;
    lastParts = parts;
    lastRows = reuseIfSameElements(lastRows, parts.flat());
    return lastRows;
  };
}

const selectProjectRows = createSliceRowsSelector<ProjectId, Project>((record, id) => record[id]);
const selectThreadShellRows = createSliceRowsSelector<ThreadId, ThreadShellOrStub>(
  (record, id) => record[id],
);
const environmentSidebarThreadRowSelectors = new Map<
  EnvironmentId,
  ReturnType<typeof createSliceRowsSelector<ThreadId, SidebarThreadOrStub>>
>();
const environmentSidebarWorktreeRowSelectors = new Map<
  EnvironmentId,
  ReturnType<typeof createSliceRowsSelector<WorktreeId, SidebarWorktreeSummary>>
>();

/** Sidebar rows of one environment, ignoring rows that belong to another environment. */
function selectEnvironmentSidebarThreadRows(
  environmentId: EnvironmentId,
  environmentState: EnvironmentState,
): SidebarThreadOrStub[] {
  let select = environmentSidebarThreadRowSelectors.get(environmentId);
  if (select === undefined) {
    select = createSliceRowsSelector<ThreadId, SidebarThreadOrStub>((record, id) => {
      const thread = record[id];
      return thread !== undefined && thread.environmentId === environmentId ? thread : undefined;
    });
    environmentSidebarThreadRowSelectors.set(environmentId, select);
  }
  return select(environmentState.threadIds, environmentState.sidebarThreadSummaryById);
}

function selectEnvironmentSidebarWorktreeRows(
  environmentId: EnvironmentId,
  environmentState: EnvironmentState,
): SidebarWorktreeSummary[] {
  let select = environmentSidebarWorktreeRowSelectors.get(environmentId);
  if (select === undefined) {
    select = createSliceRowsSelector<WorktreeId, SidebarWorktreeSummary>((record, id) => {
      const worktree = record[id];
      return worktree !== undefined && worktree.environmentId === environmentId
        ? worktree
        : undefined;
    });
    environmentSidebarWorktreeRowSelectors.set(environmentId, select);
  }
  return select(environmentState.worktreeIds ?? EMPTY_WORKTREE_IDS, environmentState.worktreeById);
}

export const selectProjectsAcrossEnvironments: (state: AppState) => Project[] =
  createAcrossEnvironmentsSelector((_environmentId, environmentState) =>
    selectProjectRows(environmentState.projectIds, environmentState.projectById),
  );

export function selectThreadsAcrossEnvironments(state: AppState): Thread[] {
  return getEnvironmentEntries(state).flatMap(([, environmentState]) =>
    getThreads(environmentState),
  );
}

/**
 * Like `selectThreadsAcrossEnvironments` but returns stable `ThreadShell` references from the store
 * (no derived data). Unlike it, archived threads listed as stubs are included as their stubs.
 */
export const selectThreadShellsAcrossEnvironments: (state: AppState) => ThreadShellOrStub[] =
  createAcrossEnvironmentsSelector((_environmentId, environmentState) =>
    selectThreadShellRows(environmentState.threadIds, environmentState.threadShellById),
  );

export const selectSidebarThreadsAcrossEnvironments: (state: AppState) => SidebarThreadOrStub[] =
  createAcrossEnvironmentsSelector(selectEnvironmentSidebarThreadRows);

export const selectSidebarWorktreesAcrossEnvironments: (
  state: AppState,
) => SidebarWorktreeSummary[] = createAcrossEnvironmentsSelector(
  selectEnvironmentSidebarWorktreeRows,
);

/**
 * Environments whose rows are cache-provenance (hydrated or demoted, no live
 * snapshot applied since). Sorted so shallow-comparing consumers get a stable
 * value while the set is unchanged.
 */
export function selectCacheHydratedEnvironmentIds(state: AppState): EnvironmentId[] {
  return getEnvironmentEntries(state)
    .filter(([, environmentState]) => environmentState.hydratedFromCacheAt !== undefined)
    .map(([environmentId]) => environmentId)
    .toSorted();
}

export function selectEnvironmentHydratedFromCacheAt(
  state: AppState,
  environmentId: EnvironmentId | null | undefined,
): number | null {
  return selectEnvironmentState(state, environmentId).hydratedFromCacheAt ?? null;
}

const selectWorktreeRows = createSliceRowsSelector<WorktreeId, SidebarWorktreeSummary>(
  (record, id) => record[id],
);
const selectSidebarThreadRows = createSliceRowsSelector<ThreadId, SidebarThreadOrStub>(
  (record, id) => record[id],
);
const EMPTY_SIDEBAR_WORKTREES: SidebarWorktreeSummary[] = [];
const EMPTY_SIDEBAR_THREADS: SidebarThreadOrStub[] = [];

export function selectSidebarWorktreesForProjectRef(
  state: AppState,
  ref: ScopedProjectRef | null | undefined,
): SidebarWorktreeSummary[] {
  if (!ref) {
    return EMPTY_SIDEBAR_WORKTREES;
  }
  const environmentState = selectEnvironmentState(state, ref.environmentId);
  // The shared empty list keeps the slice cache hitting for projects without
  // worktrees (their key is deleted), so the result keeps its identity.
  const worktreeIds =
    environmentState.worktreeIdsByProjectId?.[ref.projectId] ?? EMPTY_WORKTREE_IDS;
  return selectWorktreeRows(worktreeIds, environmentState.worktreeById);
}

/**
 * Combines per-ref row arrays; memoized on the `refs` array identity (a
 * project snapshot's member refs) so an unchanged combination is returned as
 * the same array.
 */
function createProjectRefsRowsSelector<Row>(
  selectForRef: (state: AppState, ref: ScopedProjectRef) => Row[],
): (state: AppState, refs: readonly ScopedProjectRef[]) => Row[] {
  const cache = new WeakMap<readonly ScopedProjectRef[], { parts: Row[][]; rows: Row[] }>();
  const empty: Row[] = [];
  return (state, refs) => {
    if (refs.length === 0) return empty;
    if (refs.length === 1) return selectForRef(state, refs[0]!);
    const parts = refs.map((ref) => selectForRef(state, ref));
    const cached = cache.get(refs);
    if (cached !== undefined && arraysEqual(cached.parts, parts)) return cached.rows;
    const rows = reuseIfSameElements(cached?.rows, parts.flat());
    cache.set(refs, { parts, rows });
    return rows;
  };
}

export const selectSidebarWorktreesForProjectRefs: (
  state: AppState,
  refs: readonly ScopedProjectRef[],
) => SidebarWorktreeSummary[] = createProjectRefsRowsSelector(selectSidebarWorktreesForProjectRef);

export function selectSidebarThreadsForProjectRef(
  state: AppState,
  ref: ScopedProjectRef | null | undefined,
): SidebarThreadOrStub[] {
  if (!ref) {
    return EMPTY_SIDEBAR_THREADS;
  }

  const environmentState = selectEnvironmentState(state, ref.environmentId);
  const threadIds = environmentState.threadIdsByProjectId[ref.projectId] ?? EMPTY_THREAD_IDS;
  return selectSidebarThreadRows(threadIds, environmentState.sidebarThreadSummaryById);
}

/** Delegated children per candidate rows array, then per parent thread. */
const delegatedChildThreadsCache = new WeakMap<
  readonly SidebarThreadOrStub[],
  Map<ThreadId, SidebarThreadOrStub[]>
>();

/**
 * Direct delegated children of a thread, oldest first. Children are always in the
 * parent's project (the decider enforces it); without a parent shell, fall back
 * to every summary in the environment. Memoized on the candidate rows, which
 * keep their identity across commits that do not touch the sidebar summaries.
 */
export function selectDelegatedChildThreadsForThreadRef(
  state: AppState,
  ref: ScopedThreadRef | null | undefined,
): SidebarThreadOrStub[] {
  if (!ref) {
    return EMPTY_SIDEBAR_THREADS;
  }
  const environmentState = selectEnvironmentState(state, ref.environmentId);
  const parentShell = environmentState.threadShellById[ref.threadId];
  const candidates =
    parentShell === undefined
      ? selectEnvironmentSidebarThreadRows(ref.environmentId, environmentState)
      : selectSidebarThreadRows(
          environmentState.threadIdsByProjectId[parentShell.projectId] ?? EMPTY_THREAD_IDS,
          environmentState.sidebarThreadSummaryById,
        );
  // Candidate rows are per environment, so the thread id identifies the parent.
  let byParent = delegatedChildThreadsCache.get(candidates);
  const cached = byParent?.get(ref.threadId);
  if (cached !== undefined) return cached;
  const children = selectDelegatedChildThreads(candidates, ref);
  const rows = children.length === 0 ? EMPTY_SIDEBAR_THREADS : children;
  if (byParent === undefined) {
    byParent = new Map();
    delegatedChildThreadsCache.set(candidates, byParent);
  }
  byParent.set(ref.threadId, rows);
  return rows;
}

/** How deep and how many delegated descendants a Stop looks through. */
const DELEGATED_DESCENDANTS_MAX_DEPTH = 8;
const DELEGATED_DESCENDANTS_MAX = 64;

/**
 * The delegated descendants of a thread that are still working (a running or starting
 * turn, or working background agents), deepest first: stopping a child before its own
 * children would let them report into a chat that no longer waits for them.
 */
export function selectWorkingDelegatedDescendants(
  state: AppState,
  ref: ScopedThreadRef,
): ScopedThreadRef[] {
  const levels: SidebarThreadOrStub[][] = [];
  let frontier: ScopedThreadRef[] = [ref];
  let seen = 0;
  for (let depth = 0; depth < DELEGATED_DESCENDANTS_MAX_DEPTH && frontier.length > 0; depth += 1) {
    const level = frontier.flatMap((parent) =>
      selectDelegatedChildThreadsForThreadRef(state, parent),
    );
    seen += level.length;
    if (level.length === 0 || seen > DELEGATED_DESCENDANTS_MAX) break;
    levels.push(level);
    frontier = level.map((child) => scopeThreadRef(child.environmentId, child.id));
  }
  return levels
    .toReversed()
    .flat()
    .filter(isDelegatedTaskWorking)
    .map((child) => scopeThreadRef(child.environmentId, child.id));
}

function isDelegatedTaskWorking(thread: SidebarThreadOrStub): boolean {
  if (!("session" in thread)) return false;
  const status = thread.session?.orchestrationStatus;
  return (
    status === "running" ||
    status === "starting" ||
    thread.latestTurn?.state === "running" ||
    thread.backgroundLiveness === "working"
  );
}

export const selectSidebarThreadsForProjectRefs: (
  state: AppState,
  refs: readonly ScopedProjectRef[],
) => SidebarThreadOrStub[] = createProjectRefsRowsSelector(selectSidebarThreadsForProjectRef);

export function selectBootstrapCompleteForActiveEnvironment(state: AppState): boolean {
  return selectBootstrapCompleteForEnvironment(state, state.activeEnvironmentId);
}

/**
 * Read shell readiness for an exact environment.
 *
 * The active-environment selector above remains a presentation compatibility
 * helper. Delivery and mutation gates must use this scoped form so another
 * connection becoming active cannot make an unrelated environment look live.
 */
export function selectBootstrapCompleteForEnvironment(
  state: AppState,
  environmentId: EnvironmentId | null | undefined,
): boolean {
  return selectEnvironmentState(state, environmentId).bootstrapComplete;
}

export function selectProjectByRef(
  state: AppState,
  ref: ScopedProjectRef | null | undefined,
): Project | undefined {
  return ref
    ? selectEnvironmentState(state, ref.environmentId).projectById[ref.projectId]
    : undefined;
}

export function selectThreadByRef(
  state: AppState,
  ref: ScopedThreadRef | null | undefined,
): Thread | undefined {
  return ref
    ? getThreadFromEnvironmentState(selectEnvironmentState(state, ref.environmentId), ref.threadId)
    : undefined;
}

export function selectThreadExistsByRef(
  state: AppState,
  ref: ScopedThreadRef | null | undefined,
): boolean {
  return ref
    ? selectEnvironmentState(state, ref.environmentId).threadShellById[ref.threadId] !== undefined
    : false;
}

/**
 * Whether a thread is on its environment, as far as this client can tell:
 * - `available`: its shell is on the stream;
 * - `missing`: the environment's shell snapshot arrived without it (deleted or trashed);
 * - `unknown`: the snapshot has not arrived yet (cold start, deep link, reconnect), so a thread
 *   that is not loaded is never called gone just because this client has not heard of it yet.
 */
export type ThreadAvailability = "available" | "missing" | "unknown";

export function selectThreadAvailabilityByRef(
  state: AppState,
  ref: ScopedThreadRef | null | undefined,
): ThreadAvailability {
  if (!ref) return "unknown";
  if (selectThreadExistsByRef(state, ref)) return "available";
  return selectBootstrapCompleteForEnvironment(state, ref.environmentId) ? "missing" : "unknown";
}

export function selectSidebarThreadSummaryByRef(
  state: AppState,
  ref: ScopedThreadRef | null | undefined,
): SidebarThreadOrStub | undefined {
  return ref
    ? selectEnvironmentState(state, ref.environmentId).sidebarThreadSummaryById[ref.threadId]
    : undefined;
}

export function selectThreadIdsByProjectRef(
  state: AppState,
  ref: ScopedProjectRef | null | undefined,
): ThreadId[] {
  return ref
    ? (selectEnvironmentState(state, ref.environmentId).threadIdsByProjectId[ref.projectId] ??
        EMPTY_THREAD_IDS)
    : EMPTY_THREAD_IDS;
}

export function setThreadError(
  state: AppState,
  threadRef: ScopedThreadRef,
  error: string | null,
): AppState {
  const nextEnvironmentState = updateThreadState(
    getStoredEnvironmentState(state, threadRef.environmentId),
    threadRef.threadId,
    (thread) => {
      if (thread.error === error) return thread;
      return { ...thread, error };
    },
  );
  return commitEnvironmentState(state, threadRef.environmentId, nextEnvironmentState);
}

export function applyOrchestrationEvent(
  state: AppState,
  event: OrchestrationEvent,
  environmentId: EnvironmentId,
): AppState {
  const runtime = getThreadsRuntimeConfiguration();
  const perfEnabled = runtime.observability.performanceEnabled();
  const startedAt = perfEnabled ? runtime.clock.now() : 0;
  const nextState = commitEnvironmentState(
    state,
    environmentId,
    applyEnvironmentOrchestrationEvent(
      getStoredEnvironmentState(state, environmentId),
      event,
      environmentId,
    ),
  );
  if (perfEnabled) {
    runtime.observability.recordPerformance("web.store.orchestration.event.apply", event, {
      durationMs: runtime.clock.now() - startedAt,
    });
  }
  return nextState;
}

export function applyShellEvent(
  state: AppState,
  event: OrchestrationShellStreamEvent,
  environmentId: EnvironmentId,
): AppState {
  return applyShellEventInBatch(state, event, environmentId, undefined);
}

function applyShellEventInBatch(
  state: AppState,
  event: OrchestrationShellStreamEvent,
  environmentId: EnvironmentId,
  owned: BatchOwnedContainers | undefined,
): AppState {
  const runtime = getThreadsRuntimeConfiguration();
  const perfEnabled = runtime.observability.performanceEnabled();
  const startedAt = perfEnabled ? runtime.clock.now() : 0;
  const previous = getStoredEnvironmentState(state, environmentId);
  const updated = applyEnvironmentShellEvent(previous, event, environmentId, owned);
  // A changed shell owns its new top-level object. Do not publish a new state
  // solely to advance a display watermark for an unchanged row.
  if (updated !== previous) updated.displayShellSequence = event.sequence;
  const nextState = commitEnvironmentState(state, environmentId, updated);
  if (perfEnabled) {
    runtime.observability.recordPerformance("web.store.orchestration.shell.apply", event, {
      durationMs: runtime.clock.now() - startedAt,
    });
  }
  return nextState;
}

/**
 * Folds a run of shell updates into `state`. Consecutive thread upserts share
 * the records the run already copied, so a frame of upserts for different
 * threads copies each record keyed by every thread once, not once per upsert.
 * Any other update starts a new generation before it is applied.
 *
 * Because of that sharing, the state handed to `prepare` is only valid during
 * the call: later upserts in the run write into the same records in place.
 * `prepare` must read what it needs synchronously and keep neither the state
 * nor any record reached through it.
 */
function applyOrchestrationShellStreamEvents<Item>(
  state: AppState,
  items: ReadonlyArray<Item>,
  read: (item: Item) => {
    readonly update: OrchestrationShellStreamEvent;
    readonly environmentId: EnvironmentId;
  },
  beforeEach?: (state: AppState, item: Item) => void,
): AppState {
  let nextState = state;
  let owned: BatchOwnedContainers = new WeakSet<object>();
  for (const item of items) {
    beforeEach?.(nextState, item);
    const { update, environmentId } = read(item);
    if (update.kind === "thread-upserted") {
      nextState = applyShellEventInBatch(nextState, update, environmentId, owned);
      continue;
    }
    owned = new WeakSet<object>();
    nextState = applyShellEvent(nextState, update, environmentId);
  }
  return nextState;
}

export function setActiveEnvironmentId(state: AppState, environmentId: EnvironmentId): AppState {
  if (state.activeEnvironmentId === environmentId) {
    return state;
  }

  return {
    ...state,
    activeEnvironmentId: environmentId,
  };
}

export function removeEnvironmentState(state: AppState, environmentId: EnvironmentId): AppState {
  if (!state.environmentStateById[environmentId] && state.activeEnvironmentId !== environmentId) {
    return state;
  }

  const { [environmentId]: _removed, ...environmentStateById } = state.environmentStateById;
  return {
    ...state,
    activeEnvironmentId:
      state.activeEnvironmentId === environmentId ? null : state.activeEnvironmentId,
    environmentStateById,
  };
}

/**
 * The persisted form of an environment's shell projection: the settled rows a
 * client cached while it was live, replayed on cold start so the environment
 * renders before (or without) any connection. Thread rows carry the shell and
 * the sidebar summary; sessions and background liveness are deliberately
 * absent — a cached row must never claim live activity.
 */
export interface CachedEnvironmentShellSnapshot {
  readonly capturedAt: number;
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
  readonly threads: ReadonlyArray<{
    /** An archived thread cached as a stub holds the same stub in both. */
    readonly shell: ThreadShellOrStub;
    readonly summary: SidebarThreadOrStub;
    readonly content?: import("./readCache.ts").CachedThreadContent | undefined;
  }>;
}

/** Project canonical Hub read data through the same mapping as live shell data. */
export function projectThreadReadCacheShell(
  snapshot: OrchestrationShellSnapshot,
  environmentId: EnvironmentId,
  capturedAt: number,
  contents?: ReadonlyMap<ThreadId, import("./readCache.ts").CachedThreadContent>,
): CachedEnvironmentShellSnapshot {
  return {
    capturedAt,
    projects: snapshot.projects.map((project) => mapProject(project, environmentId)),
    worktrees: (snapshot.worktrees ?? []).map((worktree) =>
      mapWorktreeShellSummary(worktree, environmentId),
    ),
    threads: snapshot.threads.map((thread) => {
      const mapped = mapThreadShell(thread, environmentId);
      return {
        shell: mapped.shell,
        summary: { ...mapped.summary, session: null, backgroundLiveness: null },
        content: contents?.get(thread.id),
      };
    }),
  };
}

/**
 * A Hub upload can advance the sidebar after a node switch or a dropped
 * connection. Only the node's sequence orders it against the retained shell:
 * neither the upload clock nor the time we disconnected does. The publisher
 * bounds its thread list by size, so absence is not evidence of deletion.
 * Preserve all bodies and local work, and never publish live session state.
 */
export function hydrateThreadReadCache(
  state: AppState,
  snapshot: OrchestrationShellSnapshot,
  environmentId: EnvironmentId,
  capturedAt: number,
  contents: ReadonlyMap<ThreadId, import("./readCache.ts").CachedThreadContent>,
): AppState {
  const previous = state.environmentStateById[environmentId];
  if (previous?.bootstrapComplete) return state;
  const cached = projectThreadReadCacheShell(snapshot, environmentId, capturedAt, contents);
  if (
    previous?.retainedLiveSnapshot &&
    previous.displayShellSequence !== undefined &&
    snapshot.snapshotSequence > previous.displayShellSequence
  ) {
    let next: EnvironmentState = {
      ...previous,
      ...buildProjectState(cached.projects),
      ...buildWorktreeState(cached.worktrees),
      displayShellSequence: snapshot.snapshotSequence,
    };
    const owned: BatchOwnedContainers = new WeakSet();
    for (const { shell, summary } of cached.threads) {
      if (isArchivedThreadStub(shell) || isArchivedThreadStub(summary)) continue;
      const held = previous.threadShellById[shell.id];
      if (held?.updatedAt && shell.updatedAt && held.updatedAt > shell.updatedAt) continue;
      next = writeThreadShellState(
        next,
        {
          shell,
          summary,
          session: null,
          turnState: {
            latestTurn: summary.latestTurn,
            pendingSourceProposedPlan: summary.latestTurn?.sourceProposedPlan,
          },
        },
        owned,
      );
    }
    state = commitEnvironmentState(state, environmentId, next);
  }
  return hydrateEnvironmentStateFromCache(state, cached, environmentId, { replaceCached: true });
}

/**
 * Populate an environment from a persisted snapshot. A no-op whenever the
 * environment already has state unless replacing an equal/newer cached view is
 * explicitly requested. Live data always wins the connection-startup race. Leaves
 * `bootstrapComplete` false so every "is this environment synced" consumer
 * keeps treating it as not live, and stamps `hydratedFromCacheAt` so rows can
 * be presented as last-known state.
 */
export function hydrateEnvironmentStateFromCache(
  state: AppState,
  cached: CachedEnvironmentShellSnapshot,
  environmentId: EnvironmentId,
  options?: { readonly replaceCached?: boolean },
): AppState {
  const previous = state.environmentStateById[environmentId];
  if (
    previous &&
    (!options?.replaceCached ||
      previous.bootstrapComplete ||
      previous.hydratedFromCacheAt === undefined)
  ) {
    return state;
  }

  if (previous?.retainedLiveSnapshot) {
    // The Hub upload clock cannot order data against a live projection. Fill
    // missing or previously cache-filled bodies; even a known-empty live body wins.
    let next = previous;
    for (const thread of cached.threads) {
      const id = thread.shell.id;
      if (
        !thread.content ||
        thread.shell.environmentId !== environmentId ||
        thread.summary.environmentId !== environmentId ||
        !previous.threadShellById[id] ||
        (Object.hasOwn(previous.messageByThreadId, id) && !previous.cachedMessageThreadIds?.[id]) ||
        (previous.pendingMessagesByThreadId[id]?.length ?? 0) > 0
      )
        continue;
      const ids = previous.messageIdsByThreadId[id];
      if (
        ids?.length === thread.content.messages.length &&
        thread.content.messages.every((message, index) => {
          const existing = previous.messageByThreadId[id]?.[message.id];
          return (
            ids[index] === message.id &&
            existing?.role === message.role &&
            existing.text === message.text &&
            existing.createdAt === message.createdAt &&
            existing.completedAt === message.completedAt &&
            existing.turnId === message.turnId
          );
        })
      )
        continue;
      if (next === previous) {
        next = {
          ...previous,
          cachedMessageThreadIds: { ...previous.cachedMessageThreadIds },
          messageIdsByThreadId: { ...previous.messageIdsByThreadId },
          messageByThreadId: { ...previous.messageByThreadId },
        };
      }
      next.cachedMessageThreadIds![id] = true;
      next.messageIdsByThreadId[id] = thread.content.messages.map((message) => message.id);
      next.messageByThreadId[id] = Object.fromEntries(
        thread.content.messages.map((message) => [message.id, { ...message, streaming: false }]),
      );
    }
    return next === previous ? state : commitEnvironmentState(state, environmentId, next);
  }
  if (previous && cached.capturedAt < previous.hydratedFromCacheAt!) return state;

  const environmentState: EnvironmentState = {
    ...initialEnvironmentState,
    ...buildProjectState(
      cached.projects.filter((project) => project.environmentId === environmentId),
    ),
    ...buildWorktreeState(
      cached.worktrees.filter((worktree) => worktree.environmentId === environmentId),
    ),
    hydratedFromCacheAt: cached.capturedAt,
    cachedMessageThreadIds: {},
    threadIds: [],
    threadIdsByProjectId: Object.create(null) as EnvironmentState["threadIdsByProjectId"],
    threadShellById: Object.create(null) as EnvironmentState["threadShellById"],
    threadSessionById: Object.create(null) as EnvironmentState["threadSessionById"],
    threadTurnStateById: Object.create(null) as EnvironmentState["threadTurnStateById"],
    sidebarThreadSummaryById: Object.create(null) as EnvironmentState["sidebarThreadSummaryById"],
    messageIdsByThreadId: Object.create(null) as EnvironmentState["messageIdsByThreadId"],
    messageByThreadId: Object.create(null) as EnvironmentState["messageByThreadId"],
  };
  for (const thread of cached.threads) {
    if (
      thread.shell.environmentId !== environmentId ||
      thread.summary.environmentId !== environmentId
    ) {
      continue;
    }
    const id = thread.shell.id;
    if (isArchivedThreadStub(thread.shell) || isArchivedThreadStub(thread.summary)) {
      // A stub is cached as the same stub in both halves; half a stub is no usable row.
      if (
        !isArchivedThreadStub(thread.shell) ||
        !archivedThreadStubsEqual(thread.summary, thread.shell)
      ) {
        continue;
      }
      if (!Object.hasOwn(environmentState.threadShellById, id)) {
        environmentState.threadIds.push(id);
      }
      environmentState.threadShellById[id] = thread.shell;
      environmentState.sidebarThreadSummaryById[id] = thread.shell;
    } else {
      if (!Object.hasOwn(environmentState.threadShellById, id)) {
        environmentState.threadIds.push(id);
      }
      environmentState.threadShellById[id] = thread.shell;
      environmentState.threadSessionById[id] = null;
      environmentState.threadTurnStateById[id] = {
        latestTurn: thread.summary.latestTurn,
        pendingSourceProposedPlan: thread.summary.latestTurn?.sourceProposedPlan,
      };
      environmentState.sidebarThreadSummaryById[id] = {
        ...thread.summary,
        modelSelection: thread.summary.modelSelection ?? thread.shell.modelSelection,
        session: null,
        backgroundLiveness: null,
      };
    }
    // Read content cached for a thread stays readable offline, whether it is listed in full
    // or as a stub.
    const content =
      thread.content ??
      (previous && Object.hasOwn(previous.messageByThreadId, id)
        ? {
            messages: (previous.messageIdsByThreadId[id] ?? []).flatMap((messageId) => {
              const message = previous.messageByThreadId[id]?.[messageId];
              return message ? [message] : [];
            }),
          }
        : undefined);
    if (content) {
      environmentState.cachedMessageThreadIds![id] = true;
      environmentState.messageIdsByThreadId[id] = content.messages.map((message) => message.id);
      environmentState.messageByThreadId[id] = Object.fromEntries(
        content.messages.map((message) => [message.id, { ...message, streaming: false }]),
      );
    }
  }
  for (const id of environmentState.threadIds) {
    const projectId = environmentState.threadShellById[id]!.projectId;
    (environmentState.threadIdsByProjectId[projectId] ??= []).push(id);
  }
  return commitEnvironmentState(state, environmentId, environmentState);
}

/** One environment's persisted snapshot for `hydrateEnvironmentStatesFromCache`. */
export interface CachedEnvironmentHydration {
  readonly environmentId: EnvironmentId;
  readonly cached: CachedEnvironmentShellSnapshot;
  readonly options?: { readonly replaceCached?: boolean } | undefined;
}

/**
 * `hydrateEnvironmentStateFromCache` for several environments at once, as one
 * state transition (one store commit, one render) instead of one per
 * environment. Each entry keeps the same live-wins guard. An entry that fails
 * to apply is skipped and reported; the others still land.
 */
export function hydrateEnvironmentStatesFromCache(
  state: AppState,
  entries: ReadonlyArray<CachedEnvironmentHydration>,
  onEntryError: (environmentId: EnvironmentId, error: unknown) => void = (environmentId, error) =>
    console.error("[THREAD_CACHE] could not hydrate environment", environmentId, error),
): AppState {
  let nextState = state;
  for (const entry of entries) {
    try {
      nextState = hydrateEnvironmentStateFromCache(
        nextState,
        entry.cached,
        entry.environmentId,
        entry.options,
      );
    } catch (error) {
      onEntryError(entry.environmentId, error);
    }
  }
  return nextState;
}

/** A stub claims no live activity, and a summary with no session or liveness has none to drop. */
function summaryHasNothingToDemote(summary: SidebarThreadOrStub): boolean {
  return (
    isArchivedThreadStub(summary) ||
    (summary.session === null && summary.backgroundLiveness == null)
  );
}

/**
 * Demote a live environment to last-known state when its connection is
 * disposed without the environment being forgotten (e.g. switching the
 * selected Hub node). Rows stay rendered — the alternative is the
 * blank-then-refill the snapshot cache exists to remove — but sessions and
 * liveness are dropped and the cache-provenance stamp is set.
 */
export function demoteEnvironmentStateToCachedSnapshot(
  state: AppState,
  environmentId: EnvironmentId,
  demotedAt: number,
): AppState {
  const environmentState = state.environmentStateById[environmentId];
  if (!environmentState) {
    return state;
  }

  // Only entries that hold a session or liveness change; a record with none of
  // them keeps its identity, so leaving a node does not re-render every row.
  const threadSessionById = Object.values(environmentState.threadSessionById).every(
    (session) => session === null,
  )
    ? environmentState.threadSessionById
    : (Object.fromEntries(
        Object.keys(environmentState.threadSessionById).map((threadId) => [threadId, null]),
      ) as Record<ThreadId, ThreadSession | null>);
  const sidebarThreadSummaryById = Object.values(environmentState.sidebarThreadSummaryById).every(
    summaryHasNothingToDemote,
  )
    ? environmentState.sidebarThreadSummaryById
    : (Object.fromEntries(
        Object.entries(environmentState.sidebarThreadSummaryById).map(([threadId, summary]) => [
          threadId,
          summaryHasNothingToDemote(summary)
            ? summary
            : { ...summary, session: null, backgroundLiveness: null },
        ]),
      ) as Record<ThreadId, SidebarThreadOrStub>);
  return commitEnvironmentState(state, environmentId, {
    ...environmentState,
    threadSessionById,
    sidebarThreadSummaryById,
    bootstrapComplete: false,
    hydratedFromCacheAt: demotedAt,
    retainedLiveSnapshot:
      environmentState.bootstrapComplete || environmentState.retainedLiveSnapshot,
  });
}

/**
 * Puts the whole text of a message the store holds as a preview
 * (`ChatMessage.textPreview`) in its place, read through
 * `loadWholeMessageText`. A message that is gone, or no longer a preview (a
 * later event replaced it), is left alone.
 */
export function setWholeMessageText(
  state: AppState,
  threadRef: ScopedThreadRef,
  messageId: MessageId,
  text: string,
): AppState {
  const environmentState = getStoredEnvironmentState(state, threadRef.environmentId);
  const messages = environmentState.messageByThreadId[threadRef.threadId];
  const message = messages?.[messageId];
  if (message?.textPreview === undefined) return state;
  const { textPreview: _preview, ...whole } = message;
  return commitEnvironmentState(state, threadRef.environmentId, {
    ...environmentState,
    messageByThreadId: {
      ...environmentState.messageByThreadId,
      [threadRef.threadId]: { ...messages, [messageId]: { ...whole, text } },
    },
  });
}

export function setThreadBranch(
  state: AppState,
  threadRef: ScopedThreadRef,
  branch: string | null,
  worktreePath: string | null,
): AppState {
  const nextEnvironmentState = updateThreadState(
    getStoredEnvironmentState(state, threadRef.environmentId),
    threadRef.threadId,
    (thread) => {
      if (thread.branch === branch && thread.worktreePath === worktreePath) return thread;
      const cwdChanged = thread.worktreePath !== worktreePath;
      return {
        ...thread,
        branch,
        worktreePath,
        ...(cwdChanged ? { session: null } : {}),
      };
    },
  );
  return commitEnvironmentState(state, threadRef.environmentId, nextEnvironmentState);
}

export function setSidebarWorktreeTitle(
  state: AppState,
  environmentId: EnvironmentId,
  worktreeId: WorktreeId,
  title: string | null,
  updatedAt: string,
): AppState {
  const environmentState = getStoredEnvironmentState(state, environmentId);
  const existing = environmentState.worktreeById?.[worktreeId];
  if (!existing) {
    return state;
  }
  return commitEnvironmentState(
    state,
    environmentId,
    upsertWorktreeState(environmentState, {
      ...existing,
      title,
      updatedAt,
    }),
  );
}

// ---------------------------------------------------------------------------
// Shell push coalescing
//
// The shell stream (project / thread / worktree shell upserts) can burst at a
// very high rate while an active turn emits many tool events. The connection
// supervisor batches shell items per environment and animation frame and
// commits each batch at once through `applyShellEvents`. A shell event applied
// on its own (`applyShellEvent`) joins the next frame's commit the same way, so
// many events cost one `set` and one sidebar render.
//
// Turn *content* deltas (message / activity streaming) flow through the
// orchestration and detail streams and are NEVER coalesced here — streaming
// stays immediate. Every other store mutator flushes buffered shell events
// first so cross-stream ordering and synchronous `getState()` reads stay
// correct (e.g. a pending `thread-upserted` can never resurrect a thread that a
// later `removeThread` deleted).
// ---------------------------------------------------------------------------

/**
 * Upper bound on how long buffered shell events wait when no animation frame
 * runs (a hidden document stops `requestAnimationFrame`).
 */
const SHELL_COALESCE_FALLBACK_DELAY_MS = 100;

interface ShellEventCoalescerDeps {
  readonly getState: () => AppState;
  readonly commitState: (next: AppState) => void;
  readonly schedule?: (callback: () => void) => void;
  readonly scheduleFallback?: (callback: () => void, delayMs: number) => void;
}

export interface ShellEventCoalescer {
  readonly enqueue: (event: OrchestrationShellStreamEvent, environmentId: EnvironmentId) => void;
  readonly flush: () => void;
  readonly hasPending: () => boolean;
}

/** Buffers shell updates and commits them together on the next frame (or `flush`). */
export function createShellEventCoalescer(deps: ShellEventCoalescerDeps): ShellEventCoalescer {
  const schedule =
    deps.schedule ??
    ((callback) => getThreadsRuntimeConfiguration().frameScheduler.scheduleFrame(callback));
  const scheduleFallback =
    deps.scheduleFallback ??
    ((callback: () => void, delayMs: number) => void setTimeout(callback, delayMs));

  let queue: Array<{
    event: OrchestrationShellStreamEvent;
    environmentId: EnvironmentId;
  }> = [];
  let scheduledGeneration = 0;
  let scheduled = false;

  function flush(): void {
    scheduled = false;
    scheduledGeneration += 1;
    if (queue.length === 0) {
      return;
    }
    const pending = queue;
    queue = [];
    deps.commitState(
      applyOrchestrationShellStreamEvents(deps.getState(), pending, (item) => ({
        update: item.event,
        environmentId: item.environmentId,
      })),
    );
  }

  function enqueue(event: OrchestrationShellStreamEvent, environmentId: EnvironmentId): void {
    queue.push({ event, environmentId });
    if (scheduled) return;
    scheduled = true;
    const generation = ++scheduledGeneration;
    const run = () => {
      if (generation === scheduledGeneration) flush();
    };
    schedule(run);
    scheduleFallback(run, SHELL_COALESCE_FALLBACK_DELAY_MS);
  }

  return {
    enqueue,
    flush,
    hasPending: () => queue.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Mutation barriers
//
// Stream events may be buffered outside the store (e.g. thread-detail events
// batched per animation frame by the app's connection service). A registered
// barrier is flushed before every store mutation, so buffered events keep
// their arrival order relative to snapshots, removals, shell events and
// synchronous writers. Barriers must be re-entrant: flushing one applies its
// events through store mutators, which run the barriers again.
// ---------------------------------------------------------------------------

const storeMutationBarriers = new Set<() => void>();

export function registerThreadStoreMutationBarrier(flush: () => void): () => void {
  storeMutationBarriers.add(flush);
  return () => {
    storeMutationBarriers.delete(flush);
  };
}

function runStoreMutationBarriers(): void {
  for (const flush of storeMutationBarriers) {
    flush();
  }
}

interface AppStore extends AppState {
  /**
   * Applies a pure transition defined outside this module (a platform's saved
   * thread bodies, `threadBodyCache.ts`) in order with every other write.
   */
  applyStateTransition: (transition: (state: AppState) => AppState) => void;
  setActiveEnvironmentId: (environmentId: EnvironmentId) => void;
  removeEnvironmentState: (environmentId: EnvironmentId) => void;
  hydrateEnvironmentStateFromCache: (
    cached: CachedEnvironmentShellSnapshot,
    environmentId: EnvironmentId,
    options?: { readonly replaceCached?: boolean },
  ) => void;
  /** Several cached environments in one commit; see `hydrateEnvironmentStatesFromCache`. */
  hydrateEnvironmentStatesFromCache: (
    entries: ReadonlyArray<CachedEnvironmentHydration>,
    onEntryError?: (environmentId: EnvironmentId, error: unknown) => void,
  ) => void;
  demoteEnvironmentStateToCachedSnapshot: (environmentId: EnvironmentId, demotedAt: number) => void;
  /** Drops the loaded bodies of the given threads; see `evictThreadBodies`. */
  evictThreadBodies: (threadRefs: ReadonlyArray<ScopedThreadRef>) => void;
  syncServerShellSnapshot: (
    snapshot: OrchestrationStubbedShellSnapshot,
    environmentId: EnvironmentId,
  ) => void;
  /** Full shells loaded on demand for archived stubs; see `applyLoadedThreadShells`. */
  applyLoadedThreadShells: (
    threads: ReadonlyArray<OrchestrationThreadShell>,
    environmentId: EnvironmentId,
  ) => void;
  syncServerThreadDetail: (thread: OrchestrationThread, environmentId: EnvironmentId) => void;
  syncServerThreadWindow: (
    snapshot: OrchestrationThreadWindowSnapshot,
    environmentId: EnvironmentId,
  ) => void;
  syncServerThreadHistoryPage: (
    page: OrchestrationThreadHistoryPage,
    threadId: ThreadId,
    environmentId: EnvironmentId,
  ) => void;
  setServerThreadHistoryLoadState: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly collection: OrchestrationThreadHistoryCollection;
    readonly loadState: ThreadHistoryLoadState;
  }) => void;
  applyOrchestrationEvent: (event: OrchestrationEvent, environmentId: EnvironmentId) => void;
  applyOrchestrationEvents: (
    events: ReadonlyArray<OrchestrationEvent>,
    environmentId: EnvironmentId,
  ) => void;
  /** Joins the next frame's shell commit. */
  applyShellEvent: (event: OrchestrationShellStreamEvent, environmentId: EnvironmentId) => void;
  /**
   * Applies one environment's shell updates in order as a single commit, now.
   * `prepare` sees the state each update applies to (after the ones before it)
   * and its results are returned in order. That state shares records with the
   * rest of the batch, which later updates write in place: read it
   * synchronously and keep neither it nor any record reached through it.
   */
  applyShellEvents: <Context>(
    events: ReadonlyArray<OrchestrationShellStreamEvent>,
    environmentId: EnvironmentId,
    prepare?: (state: AppState, event: OrchestrationShellStreamEvent) => Context,
  ) => ReadonlyArray<Context>;
  removeThread: (threadRef: ScopedThreadRef) => void;
  setThreadError: (threadRef: ScopedThreadRef, error: string | null) => void;
  setThreadBranch: (
    threadRef: ScopedThreadRef,
    branch: string | null,
    worktreePath: string | null,
  ) => void;
  setWholeMessageText: (threadRef: ScopedThreadRef, messageId: MessageId, text: string) => void;
  setSidebarWorktreeTitle: (
    environmentId: EnvironmentId,
    worktreeId: WorktreeId,
    title: string | null,
    updatedAt: string,
  ) => void;
}

export const useStore = create<AppStore>((set, get) => {
  const commitWithRelocations = (next: AppState) => {
    const previous = get();
    const retarget = getThreadsRuntimeConfiguration().onCheckoutRelocated;
    if (retarget)
      for (const [environmentId, environment] of Object.entries(next.environmentStateById)) {
        const old = previous.environmentStateById[environmentId];
        if (old?.relocatedCheckoutPaths === environment.relocatedCheckoutPaths) continue;
        for (const [key, relocation] of Object.entries(environment.relocatedCheckoutPaths ?? {})) {
          if (old?.relocatedCheckoutPaths?.[key]?.destinationPath !== relocation.destinationPath)
            retarget({
              environmentId: environmentId as EnvironmentId,
              ...relocation,
            });
        }
      }
    set(next);
  };
  // Buffers single shell-stream events into the next frame's commit. All
  // non-shell mutators flush it first to preserve ordering.
  const coalescer = createShellEventCoalescer({
    getState: get,
    commitState: commitWithRelocations,
  });
  // Every mutator applies externally buffered events (barriers) and buffered
  // shell events before its own write.
  const shellCoalescer = {
    flush: () => {
      runStoreMutationBarriers();
      coalescer.flush();
    },
    enqueue: (event: OrchestrationShellStreamEvent, environmentId: EnvironmentId) => {
      runStoreMutationBarriers();
      coalescer.enqueue(event, environmentId);
    },
  };

  return {
    ...initialState,
    applyStateTransition: (transition) => {
      shellCoalescer.flush();
      set((state) => transition(state));
    },
    setActiveEnvironmentId: (environmentId) => {
      shellCoalescer.flush();
      set((state) => setActiveEnvironmentId(state, environmentId));
    },
    removeEnvironmentState: (environmentId) => {
      shellCoalescer.flush();
      set((state) => removeEnvironmentState(state, environmentId));
    },
    hydrateEnvironmentStateFromCache: (cached, environmentId, options) => {
      shellCoalescer.flush();
      set((state) => hydrateEnvironmentStateFromCache(state, cached, environmentId, options));
    },
    hydrateEnvironmentStatesFromCache: (entries, onEntryError) => {
      if (entries.length === 0) return;
      shellCoalescer.flush();
      set((state) => hydrateEnvironmentStatesFromCache(state, entries, onEntryError));
    },
    demoteEnvironmentStateToCachedSnapshot: (environmentId, demotedAt) => {
      shellCoalescer.flush();
      set((state) => demoteEnvironmentStateToCachedSnapshot(state, environmentId, demotedAt));
    },
    evictThreadBodies: (threadRefs) => {
      shellCoalescer.flush();
      set((state) => evictThreadBodies(state, threadRefs));
    },
    applyLoadedThreadShells: (threads, environmentId) => {
      shellCoalescer.flush();
      commitWithRelocations(applyLoadedThreadShells(get(), threads, environmentId));
    },
    syncServerShellSnapshot: (snapshot, environmentId) => {
      shellCoalescer.flush();
      commitWithRelocations(syncServerShellSnapshot(get(), snapshot, environmentId));
    },
    syncServerThreadDetail: (thread, environmentId) => {
      shellCoalescer.flush();
      set((state) => syncServerThreadDetail(state, thread, environmentId));
    },
    syncServerThreadWindow: (snapshot, environmentId) => {
      shellCoalescer.flush();
      set((state) => syncServerThreadWindow(state, snapshot, environmentId));
    },
    syncServerThreadHistoryPage: (page, threadId, environmentId) => {
      shellCoalescer.flush();
      set((state) => syncServerThreadHistoryPage(state, page, threadId, environmentId));
    },
    setServerThreadHistoryLoadState: (input) => {
      shellCoalescer.flush();
      set((state) => setServerThreadHistoryLoadState(state, input));
    },
    applyOrchestrationEvent: (event, environmentId) => {
      shellCoalescer.flush();
      commitWithRelocations(applyOrchestrationEvent(get(), event, environmentId));
    },
    applyOrchestrationEvents: (events, environmentId) => {
      shellCoalescer.flush();
      commitWithRelocations(
        applyOrchestrationEventsIsolatingFailures(get(), events, environmentId),
      );
    },
    applyShellEvent: (event, environmentId) => shellCoalescer.enqueue(event, environmentId),
    applyShellEvents: <Context>(
      events: ReadonlyArray<OrchestrationShellStreamEvent>,
      environmentId: EnvironmentId,
      prepare?: (state: AppState, event: OrchestrationShellStreamEvent) => Context,
    ): ReadonlyArray<Context> => {
      shellCoalescer.flush();
      const contexts: Context[] = [];
      const nextState = applyOrchestrationShellStreamEvents(
        get(),
        events,
        (event) => ({ update: event, environmentId }),
        prepare === undefined
          ? undefined
          : (state, event) => {
              contexts.push(prepare(state, event));
            },
      );
      commitWithRelocations(nextState);
      return contexts;
    },
    removeThread: (threadRef) => {
      shellCoalescer.flush();
      set((state) => removeThreadByRef(state, threadRef));
    },
    setThreadError: (threadRef, error) => {
      shellCoalescer.flush();
      set((state) => setThreadError(state, threadRef, error));
    },
    setThreadBranch: (threadRef, branch, worktreePath) => {
      shellCoalescer.flush();
      set((state) => setThreadBranch(state, threadRef, branch, worktreePath));
    },
    setWholeMessageText: (threadRef, messageId, text) => {
      shellCoalescer.flush();
      set((state) => setWholeMessageText(state, threadRef, messageId, text));
    },
    setSidebarWorktreeTitle: (environmentId, worktreeId, title, updatedAt) => {
      shellCoalescer.flush();
      set((state) => setSidebarWorktreeTitle(state, environmentId, worktreeId, title, updatedAt));
    },
  };
});
