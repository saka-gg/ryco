import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { Effect, Layer, Schema, Struct } from "effect";

import { toPersistenceSqlError } from "../Errors.ts";
import {
  DeleteProjectionThreadInput,
  GetProjectionThreadInput,
  ListProjectionThreadsByProjectInput,
  ProjectionThread,
  ProjectionThreadRepository,
  ProjectionTrashedThread,
  AttachProjectionThreadToWorktreeInput,
  SetProjectionThreadManualBucketInput,
  SetProjectionThreadManualPositionInput,
  SetProjectionThreadTagsInput,
  SetProjectionThreadBotMembershipInput,
  SetProjectionThreadTemporaryInput,
  SetProjectionThreadWorkGroupInput,
  TouchProjectionThreadInput,
  type ProjectionThreadRepositoryShape,
} from "../Services/ProjectionThreads.ts";
import {
  DEFAULT_AGENT_TOKEN_MODE,
  ModelSelection,
  ThreadGoal,
  ThreadId,
  ThreadUsageLimit,
  AgentToolOverrides,
} from "@ryco/contracts";

const ProjectionThreadDbRow = ProjectionThread.mapFields(
  Struct.assign({
    modelSelection: Schema.fromJsonString(ModelSelection),
    goal: Schema.NullOr(Schema.fromJsonString(ThreadGoal)),
    usageLimit: Schema.NullOr(Schema.fromJsonString(ThreadUsageLimit)),
    toolOverrides: Schema.NullOr(Schema.fromJsonString(AgentToolOverrides)),
  }),
);

/** Bounds one recovery sweep; the oldest limits are swept first. */
const USAGE_LIMITED_THREAD_SWEEP_LIMIT = 500;
type ProjectionThreadDbRow = typeof ProjectionThreadDbRow.Type;

const makeProjectionThreadRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertProjectionThreadRow = SqlSchema.void({
    Request: ProjectionThread,
    execute: (row) =>
      sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          token_mode,
          branch,
          worktree_path,
          worktree_id,
          manual_status_bucket,
          manual_position,
          latest_turn_id,
          goal_json,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          snoozed_until,
          snoozed_at,
          hidden_at,
          settle_when_idle_at,
          latest_user_message_at,
          pending_approval_count,
          pending_user_input_count,
          has_actionable_proposed_plan,
          usage_limit_json,
          tool_overrides_json,
          deleted_at,
          trashed_at,
          lineage_parent_thread_id,
          lineage_root_thread_id,
          lineage_relationship,
          lineage_source_message_id,
          lineage_source_turn_id
        )
        VALUES (
          ${row.threadId},
          ${row.projectId},
          ${row.title},
          ${JSON.stringify(row.modelSelection)},
          ${row.runtimeMode},
          ${row.interactionMode},
          ${row.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE},
          ${row.branch},
          ${row.worktreePath},
          ${row.worktreeId ?? null},
          ${row.manualStatusBucket ?? null},
          ${row.manualPosition ?? 0},
          ${row.latestTurnId},
          ${row.goal === null ? null : JSON.stringify(row.goal)},
          ${row.createdAt},
          ${row.updatedAt},
          ${row.archivedAt},
          ${row.settledOverride},
          ${row.settledAt},
          ${row.snoozedUntil ?? null},
          ${row.snoozedAt ?? null},
          ${row.hiddenAt ?? null},
          ${row.settleWhenIdleAt ?? null},
          ${row.latestUserMessageAt},
          ${row.pendingApprovalCount},
          ${row.pendingUserInputCount},
          ${row.hasActionableProposedPlan},
          ${row.usageLimit == null ? null : JSON.stringify(row.usageLimit)},
          ${row.toolOverrides == null ? null : JSON.stringify(row.toolOverrides)},
          ${row.deletedAt},
          ${row.trashedAt ?? null},
          ${row.lineageParentThreadId},
          ${row.lineageRootThreadId},
          ${row.lineageRelationship},
          ${row.lineageSourceMessageId},
          ${row.lineageSourceTurnId}
        )
        ON CONFLICT (thread_id)
        DO UPDATE SET
          project_id = excluded.project_id,
          title = excluded.title,
          model_selection_json = excluded.model_selection_json,
          runtime_mode = excluded.runtime_mode,
          interaction_mode = excluded.interaction_mode,
          token_mode = excluded.token_mode,
          branch = excluded.branch,
          worktree_path = excluded.worktree_path,
          worktree_id = excluded.worktree_id,
          manual_status_bucket = excluded.manual_status_bucket,
          manual_position = excluded.manual_position,
          latest_turn_id = excluded.latest_turn_id,
          goal_json = excluded.goal_json,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          archived_at = excluded.archived_at,
          settled_override = excluded.settled_override,
          settled_at = excluded.settled_at,
          snoozed_until = excluded.snoozed_until,
          snoozed_at = excluded.snoozed_at,
          hidden_at = excluded.hidden_at,
          settle_when_idle_at = excluded.settle_when_idle_at,
          latest_user_message_at = excluded.latest_user_message_at,
          pending_approval_count = excluded.pending_approval_count,
          pending_user_input_count = excluded.pending_user_input_count,
          has_actionable_proposed_plan = excluded.has_actionable_proposed_plan,
          usage_limit_json = excluded.usage_limit_json,
          tool_overrides_json = excluded.tool_overrides_json,
          deleted_at = excluded.deleted_at,
          trashed_at = excluded.trashed_at,
          lineage_parent_thread_id = excluded.lineage_parent_thread_id,
          lineage_root_thread_id = excluded.lineage_root_thread_id,
          lineage_relationship = excluded.lineage_relationship,
          lineage_source_message_id = excluded.lineage_source_message_id,
          lineage_source_turn_id = excluded.lineage_source_turn_id
      `,
  });

  const getProjectionThreadRow = SqlSchema.findOneOption({
    Request: GetProjectionThreadInput,
    Result: ProjectionThreadDbRow,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          token_mode AS "tokenMode",
          branch,
          worktree_path AS "worktreePath",
          worktree_id AS "worktreeId",
          manual_status_bucket AS "manualStatusBucket",
          manual_position AS "manualPosition",
          latest_turn_id AS "latestTurnId",
          goal_json AS "goal",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_override AS "settledOverride",
          settled_at AS "settledAt",
          snoozed_until AS "snoozedUntil",
          snoozed_at AS "snoozedAt",
          hidden_at AS "hiddenAt",
          settle_when_idle_at AS "settleWhenIdleAt",
          latest_user_message_at AS "latestUserMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          usage_limit_json AS "usageLimit",
          tool_overrides_json AS "toolOverrides",
          deleted_at AS "deletedAt",
          trashed_at AS "trashedAt",
          lineage_parent_thread_id AS "lineageParentThreadId",
          lineage_root_thread_id AS "lineageRootThreadId",
          lineage_relationship AS "lineageRelationship",
          lineage_source_message_id AS "lineageSourceMessageId",
          lineage_source_turn_id AS "lineageSourceTurnId"
        FROM projection_threads
        WHERE thread_id = ${threadId}
      `,
  });

  const listProjectionThreadRows = SqlSchema.findAll({
    Request: ListProjectionThreadsByProjectInput,
    Result: ProjectionThreadDbRow,
    execute: ({ projectId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          token_mode AS "tokenMode",
          branch,
          worktree_path AS "worktreePath",
          worktree_id AS "worktreeId",
          manual_status_bucket AS "manualStatusBucket",
          manual_position AS "manualPosition",
          latest_turn_id AS "latestTurnId",
          goal_json AS "goal",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          archived_at AS "archivedAt",
          settled_override AS "settledOverride",
          settled_at AS "settledAt",
          snoozed_until AS "snoozedUntil",
          snoozed_at AS "snoozedAt",
          hidden_at AS "hiddenAt",
          settle_when_idle_at AS "settleWhenIdleAt",
          latest_user_message_at AS "latestUserMessageAt",
          pending_approval_count AS "pendingApprovalCount",
          pending_user_input_count AS "pendingUserInputCount",
          has_actionable_proposed_plan AS "hasActionableProposedPlan",
          usage_limit_json AS "usageLimit",
          tool_overrides_json AS "toolOverrides",
          deleted_at AS "deletedAt",
          trashed_at AS "trashedAt",
          lineage_parent_thread_id AS "lineageParentThreadId",
          lineage_root_thread_id AS "lineageRootThreadId",
          lineage_relationship AS "lineageRelationship",
          lineage_source_message_id AS "lineageSourceMessageId",
          lineage_source_turn_id AS "lineageSourceTurnId"
        FROM projection_threads
        WHERE project_id = ${projectId}
        ORDER BY created_at ASC, thread_id ASC
      `,
  });

  const deleteProjectionThreadRow = SqlSchema.void({
    Request: DeleteProjectionThreadInput,
    execute: ({ threadId }) =>
      sql`
        DELETE FROM projection_threads
        WHERE thread_id = ${threadId}
      `,
  });

  const attachProjectionThreadToWorktree = SqlSchema.void({
    Request: AttachProjectionThreadToWorktreeInput,
    execute: ({ threadId, worktreeId }) =>
      sql`
        UPDATE projection_threads
        SET worktree_id = ${worktreeId}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadManualBucket = SqlSchema.void({
    Request: SetProjectionThreadManualBucketInput,
    execute: ({ threadId, bucket }) =>
      sql`
        UPDATE projection_threads
        SET manual_status_bucket = ${bucket}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadManualPosition = SqlSchema.void({
    Request: SetProjectionThreadManualPositionInput,
    execute: ({ threadId, position }) =>
      sql`
        UPDATE projection_threads
        SET manual_position = ${position}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadTags = SqlSchema.void({
    Request: SetProjectionThreadTagsInput,
    execute: ({ threadId, tags }) =>
      sql`
        UPDATE projection_threads
        SET tags_json = ${JSON.stringify(tags)}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadWorkGroup = SqlSchema.void({
    Request: SetProjectionThreadWorkGroupInput,
    execute: ({ threadId, workGroup }) =>
      sql`
        UPDATE projection_threads
        SET work_group_json = ${workGroup === null ? null : JSON.stringify(workGroup)}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadTemporary = SqlSchema.void({
    Request: SetProjectionThreadTemporaryInput,
    execute: ({ threadId, temporary }) =>
      sql`
        UPDATE projection_threads
        SET temporary_json = ${temporary === null ? null : JSON.stringify(temporary)}
        WHERE thread_id = ${threadId}
      `,
  });

  const setProjectionThreadBotMembership = SqlSchema.void({
    Request: SetProjectionThreadBotMembershipInput,
    execute: ({ threadId, withBot }) =>
      sql`
        UPDATE projection_threads
        SET with_bot_json = ${withBot === null ? null : JSON.stringify(withBot)}
        WHERE thread_id = ${threadId}
      `,
  });

  // `touch` is two statements on purpose: listing the counter columns in SET makes SQLite maintain
  // idx_projection_threads_pending_attention (its WHERE reads them) on every write. With zero
  // deltas only the table page and idx_projection_threads_project_updated_at change. The WHERE
  // guards make a touch that changes nothing write nothing.
  const touchProjectionThreadUpdatedAt = SqlSchema.void({
    Request: TouchProjectionThreadInput,
    execute: ({ threadId, updatedAt }) =>
      sql`
        UPDATE projection_threads
        SET updated_at = ${updatedAt}
        WHERE thread_id = ${threadId}
          AND updated_at IS NOT ${updatedAt}
      `,
  });

  const touchProjectionThreadSummary = SqlSchema.void({
    Request: TouchProjectionThreadInput,
    execute: ({ threadId, updatedAt, pendingApprovalDelta, pendingUserInputDelta }) =>
      sql`
        UPDATE projection_threads
        SET
          updated_at = ${updatedAt},
          pending_approval_count = MAX(0, pending_approval_count + ${pendingApprovalDelta}),
          pending_user_input_count = MAX(0, pending_user_input_count + ${pendingUserInputDelta})
        WHERE thread_id = ${threadId}
          AND (
            updated_at IS NOT ${updatedAt}
            OR pending_approval_count IS NOT MAX(0, pending_approval_count + ${pendingApprovalDelta})
            OR pending_user_input_count IS NOT MAX(0, pending_user_input_count + ${pendingUserInputDelta})
          )
      `,
  });

  const listUsageLimitedThreadRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ threadId: ThreadId }),
    execute: () =>
      sql`
        SELECT thread_id AS "threadId"
        FROM projection_threads
        WHERE usage_limit_json IS NOT NULL
          AND deleted_at IS NULL
          AND archived_at IS NULL
        ORDER BY updated_at ASC, thread_id ASC
        LIMIT ${USAGE_LIMITED_THREAD_SWEEP_LIMIT}
      `,
  });

  const listTrashedThreadRows = SqlSchema.findAll({
    Request: Schema.Struct({ limit: Schema.Number, projectId: Schema.optional(Schema.String) }),
    Result: ProjectionTrashedThread,
    execute: ({ limit, projectId }) =>
      sql`
        SELECT
          threads.thread_id AS "threadId",
          threads.project_id AS "projectId",
          projects.title AS "projectTitle",
          projects.kind AS "projectKind",
          projects.deleted_at AS "projectDeletedAt",
          threads.title,
          threads.branch,
          threads.worktree_path AS "worktreePath",
          threads.worktree_id AS "worktreeId",
          threads.archived_at AS "archivedAt",
          threads.trashed_at AS "trashedAt",
          threads.created_at AS "createdAt",
          threads.updated_at AS "updatedAt"
        FROM projection_threads threads
        LEFT JOIN projection_projects projects ON projects.project_id = threads.project_id
        WHERE threads.trashed_at IS NOT NULL
          ${projectId === undefined ? sql`` : sql`AND threads.project_id = ${projectId}`}
        ORDER BY threads.trashed_at DESC, threads.thread_id ASC
        LIMIT ${limit}
      `,
  });

  const upsert: ProjectionThreadRepositoryShape["upsert"] = (row) =>
    upsertProjectionThreadRow(row).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.upsert:query")),
    );

  const getById: ProjectionThreadRepositoryShape["getById"] = (input) =>
    getProjectionThreadRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.getById:query")),
    );

  const listByProjectId: ProjectionThreadRepositoryShape["listByProjectId"] = (input) =>
    listProjectionThreadRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.listByProjectId:query")),
    );

  const deleteById: ProjectionThreadRepositoryShape["deleteById"] = (input) =>
    deleteProjectionThreadRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.deleteById:query")),
    );

  const attachToWorktree: ProjectionThreadRepositoryShape["attachToWorktree"] = (input) =>
    attachProjectionThreadToWorktree(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.attachToWorktree:query")),
    );

  const setManualBucket: ProjectionThreadRepositoryShape["setManualBucket"] = (input) =>
    setProjectionThreadManualBucket(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setManualBucket:query")),
    );

  const setManualPosition: ProjectionThreadRepositoryShape["setManualPosition"] = (input) =>
    setProjectionThreadManualPosition(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setManualPosition:query")),
    );

  const setTags: ProjectionThreadRepositoryShape["setTags"] = (input) =>
    setProjectionThreadTags(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setTags:query")),
    );

  const setTemporary: ProjectionThreadRepositoryShape["setTemporary"] = (input) =>
    setProjectionThreadTemporary(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setTemporary:query")),
    );

  const setBotMembership: ProjectionThreadRepositoryShape["setBotMembership"] = (input) =>
    setProjectionThreadBotMembership(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setBotMembership:query")),
    );

  const setWorkGroup: ProjectionThreadRepositoryShape["setWorkGroup"] = (input) =>
    setProjectionThreadWorkGroup(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.setWorkGroup:query")),
    );

  const touch: ProjectionThreadRepositoryShape["touch"] = (input) =>
    (input.pendingApprovalDelta === 0 && input.pendingUserInputDelta === 0
      ? touchProjectionThreadUpdatedAt(input)
      : touchProjectionThreadSummary(input)
    ).pipe(Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.touch:query")));

  const listUsageLimitedThreadIds: ProjectionThreadRepositoryShape["listUsageLimitedThreadIds"] =
    () =>
      listUsageLimitedThreadRows(undefined).pipe(
        Effect.map((rows) => rows.map((row) => row.threadId)),
        Effect.mapError(
          toPersistenceSqlError("ProjectionThreadRepository.listUsageLimitedThreadIds:query"),
        ),
      );

  const listTrashed: ProjectionThreadRepositoryShape["listTrashed"] = (input) =>
    listTrashedThreadRows(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.listTrashed:query")),
    );

  return {
    listTrashed,
    upsert,
    getById,
    listByProjectId,
    deleteById,
    attachToWorktree,
    setManualBucket,
    setManualPosition,
    setTags,
    setWorkGroup,
    setTemporary,
    setBotMembership,
    touch,
    listUsageLimitedThreadIds,
  } satisfies ProjectionThreadRepositoryShape;
});

export const ProjectionThreadRepositoryLive = Layer.effect(
  ProjectionThreadRepository,
  makeProjectionThreadRepository,
);
