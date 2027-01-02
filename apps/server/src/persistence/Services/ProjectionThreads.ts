/**
 * ProjectionThreadRepository - Projection repository interface for threads.
 *
 * Owns persistence operations for projected thread records in the
 * orchestration read model.
 *
 * @module ProjectionThreadRepository
 */
import {
  IsoDateTime,
  AgentTokenMode,
  MessageId,
  ModelSelection,
  NonNegativeInt,
  ProjectId,
  ProjectKind,
  ProviderInteractionMode,
  RuntimeMode,
  StatusBucket,
  ThreadSettlementOverride,
  ThreadId,
  ThreadGoal,
  ThreadUsageLimit,
  ThreadBotMembership,
  ThreadTemporary,
  ThreadWorkGroup,
  TurnId,
  WorktreeId,
  AgentToolOverrides,
} from "@ryco/contracts";
import { Option, Schema, Context } from "effect";
import type { Effect } from "effect";

import type { ProjectionRepositoryError } from "../Errors.ts";

export const ProjectionThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  worktreeId: Schema.optional(Schema.NullOr(WorktreeId)),
  manualStatusBucket: Schema.optional(Schema.NullOr(StatusBucket)),
  manualPosition: Schema.optional(Schema.Number),
  latestTurnId: Schema.NullOr(TurnId),
  goal: Schema.NullOr(ThreadGoal),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  settledOverride: Schema.NullOr(ThreadSettlementOverride),
  settledAt: Schema.NullOr(IsoDateTime),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  hiddenAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  settleWhenIdleAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  pendingApprovalCount: NonNegativeInt,
  pendingUserInputCount: NonNegativeInt,
  hasActionableProposedPlan: NonNegativeInt,
  usageLimit: Schema.optional(Schema.NullOr(ThreadUsageLimit)),
  /** The thread's MCP server and skill switches; null inherits (`agentTools.ts`). */
  toolOverrides: Schema.optional(Schema.NullOr(AgentToolOverrides)),
  deletedAt: Schema.NullOr(IsoDateTime),
  /**
   * Set while the thread is in Trash (`deletedAt` is set too, hiding it everywhere).
   * Required for the same reason as lineage: a SELECT that skipped it would let the
   * next `...existingRow` upsert turn a recoverable thread into a deleted one.
   */
  trashedAt: Schema.NullOr(IsoDateTime),
  /**
   * Lineage columns. Required on purpose: every SELECT must read them, otherwise
   * the next `...existingRow` upsert would silently wipe the lineage.
   */
  lineageParentThreadId: Schema.NullOr(ThreadId),
  lineageRootThreadId: Schema.NullOr(ThreadId),
  lineageRelationship: Schema.NullOr(Schema.String),
  /** Forks only: the parent's message and completed turn the inherited history ends at. */
  lineageSourceMessageId: Schema.NullOr(MessageId),
  lineageSourceTurnId: Schema.NullOr(TurnId),
});
export type ProjectionThread = typeof ProjectionThread.Type;

/**
 * Never used: no turn and no user message. A fork never is: it is created with the history it
 * inherited, whose prompts its recency fields do not count.
 */
export const isNeverUsedThread = (
  thread: Pick<ProjectionThread, "latestTurnId" | "latestUserMessageAt" | "lineageSourceMessageId">,
): boolean =>
  thread.latestTurnId === null &&
  thread.latestUserMessageAt === null &&
  thread.lineageSourceMessageId == null;

/**
 * A creation that was rolled back: deleted permanently without passing Trash, and never used. Only
 * such a thread may skip Trash (a failed first send undoing its `thread.create`), so nothing of it
 * can be restored or shown; the retained row is only a tombstone for its id.
 */
export const isRolledBackThreadCreation = (
  thread: Pick<
    ProjectionThread,
    "deletedAt" | "trashedAt" | "latestTurnId" | "latestUserMessageAt" | "lineageSourceMessageId"
  >,
): boolean => thread.deletedAt !== null && thread.trashedAt === null && isNeverUsedThread(thread);

export const GetProjectionThreadInput = Schema.Struct({
  threadId: ThreadId,
});
export type GetProjectionThreadInput = typeof GetProjectionThreadInput.Type;

export const DeleteProjectionThreadInput = Schema.Struct({
  threadId: ThreadId,
});
export type DeleteProjectionThreadInput = typeof DeleteProjectionThreadInput.Type;

export const ListProjectionThreadsByProjectInput = Schema.Struct({
  projectId: ProjectId,
});
export type ListProjectionThreadsByProjectInput = typeof ListProjectionThreadsByProjectInput.Type;

export const AttachProjectionThreadToWorktreeInput = Schema.Struct({
  threadId: ThreadId,
  worktreeId: Schema.NullOr(WorktreeId),
});
export type AttachProjectionThreadToWorktreeInput =
  typeof AttachProjectionThreadToWorktreeInput.Type;

export const SetProjectionThreadManualBucketInput = Schema.Struct({
  threadId: ThreadId,
  bucket: Schema.NullOr(StatusBucket),
});
export type SetProjectionThreadManualBucketInput = typeof SetProjectionThreadManualBucketInput.Type;

export const SetProjectionThreadManualPositionInput = Schema.Struct({
  threadId: ThreadId,
  position: Schema.Number,
});
export type SetProjectionThreadManualPositionInput =
  typeof SetProjectionThreadManualPositionInput.Type;

export const SetProjectionThreadTagsInput = Schema.Struct({
  threadId: ThreadId,
  tags: Schema.Array(Schema.String),
});
export type SetProjectionThreadTagsInput = typeof SetProjectionThreadTagsInput.Type;

export const SetProjectionThreadWorkGroupInput = Schema.Struct({
  threadId: ThreadId,
  workGroup: Schema.NullOr(ThreadWorkGroup),
});
export type SetProjectionThreadWorkGroupInput = typeof SetProjectionThreadWorkGroupInput.Type;

export const SetProjectionThreadTemporaryInput = Schema.Struct({
  threadId: ThreadId,
  temporary: Schema.NullOr(ThreadTemporary),
});
export type SetProjectionThreadTemporaryInput = typeof SetProjectionThreadTemporaryInput.Type;

export const SetProjectionThreadBotMembershipInput = Schema.Struct({
  threadId: ThreadId,
  withBot: Schema.NullOr(ThreadBotMembership),
});
export type SetProjectionThreadBotMembershipInput =
  typeof SetProjectionThreadBotMembershipInput.Type;

export const TouchProjectionThreadInput = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
  pendingApprovalDelta: Schema.Int,
  pendingUserInputDelta: Schema.Int,
});
export type TouchProjectionThreadInput = typeof TouchProjectionThreadInput.Type;

export const ProjectionTrashedThread = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.NullOr(Schema.String),
  /** Null when the project record is gone. */
  projectKind: Schema.NullOr(ProjectKind),
  projectDeletedAt: Schema.NullOr(IsoDateTime),
  title: Schema.String,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  worktreeId: Schema.NullOr(WorktreeId),
  archivedAt: Schema.NullOr(IsoDateTime),
  trashedAt: IsoDateTime,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProjectionTrashedThread = typeof ProjectionTrashedThread.Type;

/**
 * ProjectionThreadRepositoryShape - Service API for projected thread records.
 */
export interface ProjectionThreadRepositoryShape {
  /**
   * Insert or replace a projected thread row.
   *
   * Upserts by `threadId`.
   */
  readonly upsert: (thread: ProjectionThread) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Read a projected thread row by id.
   */
  readonly getById: (
    input: GetProjectionThreadInput,
  ) => Effect.Effect<Option.Option<ProjectionThread>, ProjectionRepositoryError>;

  /**
   * List projected threads for a project.
   *
   * Returned in deterministic creation order.
   */
  readonly listByProjectId: (
    input: ListProjectionThreadsByProjectInput,
  ) => Effect.Effect<ReadonlyArray<ProjectionThread>, ProjectionRepositoryError>;

  /**
   * Soft-delete a projected thread row by id.
   */
  readonly deleteById: (
    input: DeleteProjectionThreadInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly attachToWorktree: (
    input: AttachProjectionThreadToWorktreeInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly setManualBucket: (
    input: SetProjectionThreadManualBucketInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  readonly setManualPosition: (
    input: SetProjectionThreadManualPositionInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Replaces one thread's tags (`tags_json`), touching no other column: tags are not activity.
   * The only writer of the column; `upsert` leaves it out, so no other write can drop them.
   */
  readonly setTags: (
    input: SetProjectionThreadTagsInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Replaces what one thread records about its work group (`work_group_json`), touching no other
   * column. Null clears the record when a thread id is reused. The only writer of the column.
   */
  readonly setWorkGroup: (
    input: SetProjectionThreadWorkGroupInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Replaces what makes one thread temporary (`temporary_json`), touching no other column. Null
   * for an ordinary thread. Besides the erasure of a deleted one, the only writer of the column.
   */
  readonly setTemporary: (
    input: SetProjectionThreadTemporaryInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Replaces one thread's place with its project's bot (`with_bot_json`), touching no other
   * column. Null for a thread of the person's own. The only writer of the column.
   */
  readonly setBotMembership: (
    input: SetProjectionThreadBotMembershipInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Sets one thread's `updated_at` and moves its pending counters by the deltas, never below 0,
   * touching no other column. It is the narrow form of `getById` +
   * `applyThreadShellSummaryTransition({ pendingApprovalDelta, pendingUserInputDelta })` +
   * `upsert` with `updatedAt`, for the frequent events (activities, streamed replies) that change
   * nothing else. A missing row stays missing. It writes nothing when the row already holds the
   * result: an unchanged row rewrite still dirties the table page and every index it lists.
   */
  readonly touch: (
    input: TouchProjectionThreadInput,
  ) => Effect.Effect<void, ProjectionRepositoryError>;

  /**
   * Live (not archived, not deleted) threads with a recorded usage limit, oldest first.
   * Bounded; the usage-limit recovery worker sweeps them.
   */
  readonly listUsageLimitedThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionRepositoryError
  >;

  /** Threads in Trash, most recently trashed first. Bounded by `limit`; optionally one project's. */
  readonly listTrashed: (input: {
    readonly limit: number;
    readonly projectId?: ProjectId;
  }) => Effect.Effect<ReadonlyArray<ProjectionTrashedThread>, ProjectionRepositoryError>;
}

/**
 * ProjectionThreadRepository - Service tag for thread projection persistence.
 */
export class ProjectionThreadRepository extends Context.Service<
  ProjectionThreadRepository,
  ProjectionThreadRepositoryShape
>()("ryco/persistence/Services/ProjectionThreads/ProjectionThreadRepository") {}
