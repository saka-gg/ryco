import type { MessageId, ProjectId, ThreadId, TurnId } from "@ryco/contracts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { hasTurnStartCancelled, hasTurnStartFailure } from "./delegatedRunStatus.ts";
import { toPersistenceSqlError } from "./Errors.ts";

export type ThreadRunInput = {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
} & ({ readonly turnId: TurnId } | { readonly messageId: MessageId });

export type ThreadRun =
  | {
      readonly status: "queued" | "running" | "failed" | "cancelled" | "unknown";
      readonly timestamp?: string;
    }
  | { readonly status: "awaiting_input"; readonly timestamp: string }
  | {
      readonly status: "completed";
      readonly timestamp: string;
      readonly turnId: TurnId;
      readonly replyId: MessageId | null;
    };

/**
 * Read one indexed turn row, including when a later turn owns the session. A pending
 * message can name a queued generation before the provider assigns a turn id.
 * Only an explicit release proves a turn ended. The ordinary state and completed_at
 * fields may also be populated by a progress message or a checkpoint.
 */
export const readThreadRun = (sql: SqlClient.SqlClient, input: ThreadRunInput) =>
  Effect.gen(function* (): Effect.fn.Return<ThreadRun, SqlError> {
    const { threadId, projectId } = input;
    const match =
      "turnId" in input
        ? sql`r.turn_id = ${input.turnId}`
        : sql`r.row_id IN (
            SELECT row_id FROM projection_turns
            WHERE thread_id = ${threadId} AND pending_message_id = ${input.messageId}
            UNION ALL
            -- A steer (including an entry steered from the queue) joins an existing turn.
            -- Only the accepted user message binds it to the provider's actual turn.
            SELECT row_id FROM projection_turns WHERE thread_id = ${threadId} AND turn_id = (
              SELECT turn_id FROM projection_thread_messages
              WHERE thread_id = ${threadId} AND message_id = ${input.messageId}
                AND role = 'user' AND dispatch_mode = 'steer'
            )
          )`;
    const rows = yield* sql<{
      turnId: TurnId | null;
      replyId: MessageId | null;
      releaseState: string | null;
      releasedAt: string | null;
      activeTurnId: TurnId | null;
      pendingApprovalAt: string | null;
      pendingInputAt: string | null;
    }>`
      SELECT r.turn_id AS turnId, r.assistant_message_id AS replyId,
        json_extract(r.release_json, '$.state') AS releaseState,
        json_extract(r.release_json, '$.completedAt') AS releasedAt,
        s.active_turn_id AS activeTurnId,
        CASE WHEN t.pending_approval_count > 0 THEN (
          SELECT a.created_at FROM projection_pending_approvals a
          WHERE a.thread_id = t.thread_id AND a.status = 'pending' AND a.turn_id = r.turn_id
          ORDER BY a.created_at DESC LIMIT 1
        ) END AS pendingApprovalAt,
        CASE WHEN t.pending_user_input_count > 0 THEN (
          SELECT a.created_at FROM projection_thread_activities a
          JOIN projection_thread_user_input_requests q
            ON q.thread_id = a.thread_id AND q.request_id = json_extract(a.payload_json, '$.requestId')
          WHERE a.thread_id = t.thread_id AND a.kind = 'user-input.requested'
            AND a.turn_id = r.turn_id AND q.is_pending = 1 AND q.non_blocking = 0
            AND json_extract(a.payload_json, '$.userInputIdentity.requestEventId')
              IS json_extract(q.identity_json, '$.requestEventId')
          ORDER BY a.sequence DESC LIMIT 1
        ) END AS pendingInputAt
      FROM projection_threads t
      JOIN projection_turns r ON r.thread_id = t.thread_id
      LEFT JOIN projection_thread_sessions s ON s.thread_id = t.thread_id
      WHERE t.thread_id = ${threadId} AND t.project_id = ${projectId}
        AND t.deleted_at IS NULL AND t.temporary_json IS NULL AND ${match}
      LIMIT 2`;
    const [row] = rows;
    // Never choose between two bindings of one message.
    if (rows.length > 1) return { status: "unknown" };
    if (row && row.turnId !== null) {
      if (row.releasedAt !== null) {
        const timestamp = row.releasedAt;
        if (row.releaseState === "completed") {
          return { status: "completed", timestamp, turnId: row.turnId, replyId: row.replyId };
        }
        if (row.releaseState === "error") return { status: "failed", timestamp };
        if (row.releaseState === "interrupted") return { status: "cancelled", timestamp };
      }
      if (row.turnId !== row.activeTurnId) return { status: "unknown" };
      const timestamp = row.pendingApprovalAt ?? row.pendingInputAt;
      return timestamp === null ? { status: "running" } : { status: "awaiting_input", timestamp };
    }
    if ("messageId" in input) {
      // A failure or cancellation can still have a retained pending row.
      if (yield* hasTurnStartFailure(sql, input)) return { status: "failed" };
      if (yield* hasTurnStartCancelled(sql, input)) return { status: "cancelled" };
      if (row) return { status: "queued" };
      const queue = yield* sql<{ status: string }>`
        SELECT status FROM projection_thread_queue_entries
        WHERE thread_id = ${threadId} AND message_id = ${input.messageId}`;
      if (queue[0]) return { status: queue[0].status === "failed" ? "failed" : "queued" };
    }
    return { status: "unknown" };
  }).pipe(Effect.mapError(toPersistenceSqlError("readThreadRun")));
