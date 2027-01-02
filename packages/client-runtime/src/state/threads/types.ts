import type {
  ApprovalRequestId,
  ChatAttachmentHandoff,
  ChatHtmlRenderMetadata,
  ChatMcpAppMetadata,
  EnvironmentId,
  ModelSelection,
  OrchestrationCheckpointStatus,
  OrchestrationLatestTurn,
  OrchestrationProposedPlanId,
  RepositoryIdentity,
  OrchestrationSessionStatus,
  OrchestrationThreadActivity,
  ProjectKind,
  ProjectScript as ContractProjectScript,
  ThreadId,
  ProjectId,
  TurnId,
  TurnDispatchMode,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  CheckpointRef,
  ProviderInteractionMode,
  RuntimeMode,
  AgentTokenMode,
  AgentToolOverrides,
  StatusBucket,
  ThreadSettlementOverride,
  WorktreeCheckoutRemovalReason,
  WorktreeId,
  WorktreeOrigin,
  WorktreePullRequestLink,
  ThreadGoal,
  ThreadLineage,
  ThreadUsageLimit,
  ProjectBot,
  ThreadBotMembership,
  ThreadTemporary,
  ThreadWorkGroup,
  ThreadPullRequestWatchShell,
  ThreadFollowUpQueueShell,
  WorkItemProviderKind,
} from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE as CONTRACT_DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";

export type SessionPhase = "disconnected" | "connecting" | "ready" | "running";
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";

export const DEFAULT_INTERACTION_MODE: ProviderInteractionMode = "default";
export const DEFAULT_AGENT_TOKEN_MODE: AgentTokenMode = CONTRACT_DEFAULT_AGENT_TOKEN_MODE;
export const DEFAULT_THREAD_TERMINAL_HEIGHT = 280;
export const DEFAULT_THREAD_TERMINAL_ID = "default";
export const MAX_TERMINALS_PER_GROUP = 4;
export type ProjectScript = ContractProjectScript;

export interface ThreadTerminalGroup {
  id: string;
  terminalIds: string[];
}

export interface ChatImageAttachment {
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
  /** Advisory intrinsic dimensions probed server-side; absent = unknown. */
  width?: number;
  height?: number;
  /** Present when this is an artifact handed over from another thread. */
  handoff?: ChatAttachmentHandoff;
}

export interface ChatFileAttachment {
  type: "file";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Download URL resolved from the environment attachment endpoint. */
  previewUrl?: string;
  /** Advisory media dimensions probed server-side (video/AV media); absent = unknown. */
  width?: number;
  height?: number;
  /** Present when this `text/html` file is an agent HTML render shown inline in the thread. */
  htmlRender?: ChatHtmlRenderMetadata;
  /** Present when this file is an MCP app snapshot shown inline in the thread. */
  mcpApp?: ChatMcpAppMetadata;
  /** Present when this is an artifact handed over from another thread. */
  handoff?: ChatAttachmentHandoff;
}

export interface ChatUnknownAttachment {
  type: string;
  id?: string | undefined;
  name?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
  /** Never resolved for unknown attachments; optional keeps mapping tolerant. */
  previewUrl?: string;
}

export type ChatAttachment = ChatImageAttachment | ChatFileAttachment | ChatUnknownAttachment;

export function isChatImageAttachment(
  attachment: ChatAttachment,
): attachment is ChatImageAttachment {
  return attachment.type === "image";
}

export function isChatFileAttachment(attachment: ChatAttachment): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

export interface ChatMessage {
  id: MessageId;
  role: "user" | "assistant" | "system";
  text: string;
  attachments?: ChatAttachment[];
  turnId?: TurnId | null;
  dispatchMode?: TurnDispatchMode;
  /** `OrchestrationMessage.modelSelection`: the selection a user message's turn was sent with. */
  modelSelection?: ModelSelection;
  createdAt: string;
  completedAt?: string | undefined;
  streaming: boolean;
  /**
   * Set when `text` is the head of a very long finished message the server
   * sent as a preview (`OrchestrationMessage.textPreview`); the whole text is
   * read on demand (`orchestration.getMessageText`).
   */
  textPreview?: { readonly fullLength: number } | undefined;
}

export interface ProposedPlan {
  id: OrchestrationProposedPlanId;
  turnId: TurnId | null;
  planMarkdown: string;
  implementedAt: string | null;
  implementationThreadId: ThreadId | null;
  createdAt: string;
  updatedAt: string;
}

export interface TurnDiffFileChange {
  path: string;
  kind?: string | undefined;
  additions?: number | undefined;
  deletions?: number | undefined;
}

export interface TurnDiffSummary {
  turnId: TurnId;
  completedAt: string;
  status?: OrchestrationCheckpointStatus | undefined;
  /**
   * The turn's changed files. Empty when `filesDeferred` is set: the node sent
   * only their count, so read it with `checkpointChangedFileCount`
   * (`@ryco/shared/checkpointFiles`), never as `files.length`.
   */
  files: TurnDiffFileChange[];
  filesDeferred?: { readonly fileCount: number } | undefined;
  checkpointRef?: CheckpointRef | undefined;
  assistantMessageId?: MessageId | undefined;
  checkpointTurnCount?: number | undefined;
}

export interface Project {
  id: ProjectId;
  environmentId: EnvironmentId;
  /** Absent means a regular project; read it with `@ryco/shared/projectKind`. */
  kind?: ProjectKind | undefined;
  name: string;
  cwd: string;
  projectMetadataDir?: string | undefined;
  repositoryIdentity?: RepositoryIdentity | null;
  defaultModelSelection: ModelSelection | null;
  customSystemPrompt?: string | null;
  customAvatarContentHash?: string | null;
  preferredRemoteName?: string | null;
  /** Pinned since; absent or null when not pinned (and from older servers). */
  pinnedAt?: string | null | undefined;
  /** Archived since; absent or null when not archived (and from older servers). */
  archivedAt?: string | null | undefined;
  /** The project's bot; absent or null without one (and from older servers). */
  bot?: ProjectBot | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  scripts: ProjectScript[];
}

export interface Thread {
  id: ThreadId;
  environmentId: EnvironmentId;
  codexThreadId: string | null;
  projectId: ProjectId;
  title: string;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  tokenMode?: AgentTokenMode;
  /** MCP servers and skills this thread switches on or off; absent inherits (and on older servers). */
  toolOverrides?: AgentToolOverrides;
  session: ThreadSession | null;
  messages: ChatMessage[];
  proposedPlans: ProposedPlan[];
  error: string | null;
  createdAt: string;
  archivedAt: string | null;
  /** Absent only for an object retained from a pre-settlement client snapshot. */
  settledOverride?: ThreadSettlementOverride | null | undefined;
  /** Absent only for an object retained from a pre-settlement client snapshot. */
  settledAt?: string | null | undefined;
  snoozedUntil?: string | null | undefined;
  snoozedAt?: string | null | undefined;
  /** On the Hidden shelf since; absent from older servers. */
  hiddenAt?: string | null | undefined;
  /** Settled while working: the node settles it when the work ends. Absent from older servers. */
  settleWhenIdleAt?: string | null | undefined;
  /** The thread's tags; absent while it has none, and from older servers. */
  tags?: ReadonlyArray<string>;
  /** What the thread records about its work group; absent while nothing, and from older servers. */
  workGroup?: ThreadWorkGroup;
  /** Its node deletes the chat by this rule; absent on an ordinary thread and from older servers. */
  temporary?: ThreadTemporary;
  /** Its place with the project's bot; absent on a thread of the person's own. */
  withBot?: ThreadBotMembership;
  /** Provider usage limit that stopped the thread; absent on older servers. */
  usageLimit?: ThreadUsageLimit | null | undefined;
  updatedAt?: string | undefined;
  latestTurn: OrchestrationLatestTurn | null;
  goal?: ThreadGoal | null;
  pendingSourceProposedPlan?: OrchestrationLatestTurn["sourceProposedPlan"];
  branch: string | null;
  worktreePath: string | null;
  worktreeId?: string | null | undefined;
  manualStatusBucket?: StatusBucket | null | undefined;
  manualPosition?: number | undefined;
  /** Server-owned provenance; absent/null on root threads and from older servers. */
  lineage?: ThreadLineage | null | undefined;
  turnDiffSummaries: TurnDiffSummary[];
  activities: OrchestrationThreadActivity[];
}

export interface ThreadShell {
  id: ThreadId;
  environmentId: EnvironmentId;
  codexThreadId: string | null;
  projectId: ProjectId;
  title: string;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  tokenMode?: AgentTokenMode;
  /** MCP servers and skills this thread switches on or off; absent inherits (and on older servers). */
  toolOverrides?: AgentToolOverrides;
  error: string | null;
  createdAt: string;
  archivedAt: string | null;
  /** Optional at the runtime boundary for mixed-version shell snapshots. */
  settledOverride?: ThreadSettlementOverride | null | undefined;
  /** Optional at the runtime boundary for mixed-version shell snapshots. */
  settledAt?: string | null | undefined;
  snoozedUntil?: string | null | undefined;
  snoozedAt?: string | null | undefined;
  /** On the Hidden shelf since; absent from older servers. */
  hiddenAt?: string | null | undefined;
  /** Settled while working: the node settles it when the work ends. Absent from older servers. */
  settleWhenIdleAt?: string | null | undefined;
  /** The thread's tags; absent while it has none, and from older servers. */
  tags?: ReadonlyArray<string>;
  /** What the thread records about its work group; absent while nothing, and from older servers. */
  workGroup?: ThreadWorkGroup;
  /** Its node deletes the chat by this rule; absent on an ordinary thread and from older servers. */
  temporary?: ThreadTemporary;
  /** Its place with the project's bot; absent on a thread of the person's own. */
  withBot?: ThreadBotMembership;
  /** Provider usage limit that stopped the thread; absent on older servers. */
  usageLimit?: ThreadUsageLimit | null | undefined;
  updatedAt?: string | undefined;
  branch: string | null;
  worktreePath: string | null;
  worktreeId?: string | null | undefined;
  manualStatusBucket?: StatusBucket | null | undefined;
  manualPosition?: number | undefined;
  goal?: ThreadGoal | null;
  /** Server-owned provenance; absent/null on root threads and from older servers. */
  lineage?: ThreadLineage | null | undefined;
}

/**
 * An archived thread the shell listed as a stub (`archivedThreads: "stub"`):
 * enough to list, count, link to, search and relate it, but none of the
 * fields only a full shell has (model selection, session, latest turn, goal,
 * pending flags). It sits in `threadShellById` and `sidebarThreadSummaryById`
 * in place of the full entries, so a consumer that needs those fields must
 * narrow (`isArchivedThreadStub`, or `archivedAt === null`, which a stub
 * never has) and load the full shell on demand instead of reading defaults.
 * A full shell (a live upsert, opening the thread, an on-demand load)
 * replaces it.
 */
export interface ArchivedThreadStub {
  readonly shellDetail: "archived-stub";
  id: ThreadId;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string;
  branch: string | null;
  worktreePath: string | null;
  worktreeId: string | null;
  latestUserMessageAt: string | null;
  /** Server-owned provenance; null on root threads. */
  lineage: ThreadLineage | null;
  workGroup?: ThreadWorkGroup;
  /** Its node deletes the chat by this rule; absent on an ordinary thread and from older servers. */
  temporary?: ThreadTemporary;
  /** Its place with the project's bot; absent on a thread of the person's own. */
  withBot?: ThreadBotMembership;
}

/** A `threadShellById` entry: a full shell, or an archived thread's stub. */
export type ThreadShellOrStub = ThreadShell | ArchivedThreadStub;
/** A `sidebarThreadSummaryById` entry: a full summary, or an archived thread's stub. */
export type SidebarThreadOrStub = SidebarThreadSummary | ArchivedThreadStub;

export function isArchivedThreadStub(
  thread: object | null | undefined,
): thread is ArchivedThreadStub {
  return (
    thread != null &&
    "shellDetail" in thread &&
    (thread as { readonly shellDetail?: unknown }).shellDetail === "archived-stub"
  );
}

/** The entry when it is full; `undefined` for a stub, as for a thread with no entry. */
export function fullThreadEntry<T extends object>(
  thread: T | ArchivedThreadStub | null | undefined,
): Exclude<T, ArchivedThreadStub> | undefined {
  return thread == null || isArchivedThreadStub(thread)
    ? undefined
    : (thread as Exclude<T, ArchivedThreadStub>);
}

/** An unarchived thread's entry, which is always full: `false` for any archived one. */
export function isUnarchivedThreadEntry<T extends { readonly archivedAt: string | null }>(
  thread: T | ArchivedThreadStub,
): thread is Exclude<T, ArchivedThreadStub> {
  return !isArchivedThreadStub(thread) && thread.archivedAt === null;
}

/** Narrows an entry to its full form: `false` for a stub. */
export function isFullThreadEntry<T extends object>(
  thread: T | ArchivedThreadStub,
): thread is Exclude<T, ArchivedThreadStub> {
  return !isArchivedThreadStub(thread);
}

export interface ThreadTurnState {
  latestTurn: OrchestrationLatestTurn | null;
  pendingSourceProposedPlan?: OrchestrationLatestTurn["sourceProposedPlan"];
}

export interface SidebarThreadSummary {
  id: ThreadId;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title: string;
  interactionMode: ProviderInteractionMode;
  /** Current routing target, retained in cached rows for provider identity. */
  modelSelection?: ModelSelection | undefined;
  /** Last projected driver metadata; safe to retain when live session state is stripped. */
  providerDriver?: ProviderDriverKind | null | undefined;
  tokenMode?: AgentTokenMode;
  session: ThreadSession | null;
  createdAt: string;
  archivedAt: string | null;
  /** Optional at the runtime boundary for mixed-version shell snapshots. */
  settledOverride?: ThreadSettlementOverride | null | undefined;
  /** Optional at the runtime boundary for mixed-version shell snapshots. */
  settledAt?: string | null | undefined;
  snoozedUntil?: string | null | undefined;
  snoozedAt?: string | null | undefined;
  /** On the Hidden shelf since; absent from older servers. */
  hiddenAt?: string | null | undefined;
  /** Settled while working: the node settles it when the work ends. Absent from older servers. */
  settleWhenIdleAt?: string | null | undefined;
  /** The thread's tags; absent while it has none, and from older servers. */
  tags?: ReadonlyArray<string>;
  /** What the thread records about its work group; absent while nothing, and from older servers. */
  workGroup?: ThreadWorkGroup;
  /** Its node deletes the chat by this rule; absent on an ordinary thread and from older servers. */
  temporary?: ThreadTemporary;
  /** Its place with the project's bot; absent on a thread of the person's own. */
  withBot?: ThreadBotMembership;
  /** Provider usage limit that stopped the thread; absent on older servers. */
  usageLimit?: ThreadUsageLimit | null | undefined;
  updatedAt?: string | undefined;
  latestTurn: OrchestrationLatestTurn | null;
  branch: string | null;
  worktreePath: string | null;
  worktreeId?: string | null | undefined;
  manualStatusBucket?: StatusBucket | null | undefined;
  manualPosition?: number | undefined;
  latestUserMessageAt: string | null;
  /** Stable inbox recency across streaming updates and subsequent turns. */
  latestCompletedTurnAt?: string | null | undefined;
  hasPendingApprovals: boolean;
  /** The newest approval still waiting; absent while none does, and from older servers. */
  pendingApprovalRequestId?: ApprovalRequestId;
  /**
   * Native background work alive after the turn settles: "working" while
   * subagents/workflows run, "monitoring" when watch loops are the only
   * live work. Absent/null = none (older servers omit the field).
   */
  backgroundLiveness?: "working" | "monitoring" | null | undefined;
  hasPendingUserInput: boolean;
  hasActionableProposedPlan: boolean;
  /** Server-owned provenance; absent/null on root threads and from older servers. */
  lineage?: ThreadLineage | null | undefined;
  /**
   * The node's pull request watches for this thread (active, and ended within a day). Absent
   * when it has none, and from older servers.
   */
  pullRequestWatches?: ThreadPullRequestWatchShell;
  /** How many command watches the node runs for this thread; absent while none, and from older servers. */
  commandWatchCount?: number;
  /**
   * The node's follow-up queue for this thread (count, hold, head preview) while it holds an
   * entry. Absent when empty, and from older servers.
   */
  followUpQueueSummary?: ThreadFollowUpQueueShell;
}

export interface SidebarWorktreeSummary {
  id: WorktreeId;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title?: string | null | undefined;
  branch: string;
  worktreePath: string | null;
  origin: WorktreeOrigin;
  prNumber: number | null;
  issueNumber: number | null;
  prTitle: string | null;
  issueTitle: string | null;
  prState: "open" | "closed" | "merged" | null;
  prIsDraft: boolean | null;
  /**
   * When the PR reached its current merged/closed state. Absent (`undefined`)
   * when the server predates the field, which keeps the legacy settlement rule;
   * `null` while the PR is open, unknown, or absent.
   */
  prTerminalAt?: string | null | undefined;
  issueState: "open" | "closed" | null;
  workItemProvider: WorkItemProviderKind | null;
  workItemKey: string | null;
  workItemTitle: string | null;
  workItemState: "open" | "in_progress" | "done" | "closed" | "unknown" | null;
  workItemStateName: string | null;
  workItemUrl: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** Set once the physical checkout is gone; the record keeps path and branch as provenance. */
  checkoutRemovedAt?: string | null | undefined;
  /** `deleted`: a hidden tombstone kept only as provenance for its conversations. */
  checkoutRemovalReason?: WorktreeCheckoutRemovalReason | null | undefined;
  manualPosition: number;
  /**
   * Every pull request the workspace has carried, current one included (the
   * `pr*` fields mirror the current one). Absent when the server predates
   * links; read through `readWorktreePullRequestLinks` either way.
   */
  pullRequests?: ReadonlyArray<WorktreePullRequestLink> | undefined;
}

export interface ThreadSession {
  runtimeSessionId?: string | undefined;
  provider: ProviderDriverKind;
  providerInstanceId?: ProviderInstanceId | undefined;
  status: SessionPhase | "error" | "closed";
  activeTurnId?: TurnId | undefined;
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  orchestrationStatus: OrchestrationSessionStatus;
}
