import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * A `provider.turn.start.failed` activity for the message. Same expression as the
 * `local_task_start_failures` index (migration 070), so the lookup stays indexed.
 */
export const hasTurnStartFailure = (
  sql: SqlClient.SqlClient,
  input: { readonly threadId: string; readonly messageId: string },
) =>
  sql`SELECT 1 FROM projection_thread_activities
    WHERE thread_id = ${input.threadId} AND kind = 'provider.turn.start.failed'
      AND json_valid(payload_json) AND json_extract(payload_json, '$.messageId') = ${input.messageId}
    LIMIT 1`.pipe(Effect.map((rows) => rows.length > 0));

/**
 * A `provider.turn.start.cancelled` activity for the message: a Stop ended the start
 * before any turn. It is not covered by the migration-070 partial index (the lookup
 * scans the thread's activities), so check it only for a start that never bound.
 */
export const hasTurnStartCancelled = (
  sql: SqlClient.SqlClient,
  input: { readonly threadId: string; readonly messageId: string },
) =>
  sql`SELECT 1 FROM projection_thread_activities
    WHERE thread_id = ${input.threadId} AND kind = 'provider.turn.start.cancelled'
      AND json_valid(payload_json) AND json_extract(payload_json, '$.messageId') = ${input.messageId}
    LIMIT 1`.pipe(Effect.map((rows) => rows.length > 0));

/**
 * The start failed or a Stop cancelled it: it ended without a turn and never binds
 * one. Callers ask only for starts that have not bound a turn.
 */
export const hasTurnStartEnded = (
  sql: SqlClient.SqlClient,
  input: { readonly threadId: string; readonly messageId: string },
) =>
  hasTurnStartFailure(sql, input).pipe(
    Effect.flatMap((failed) => (failed ? Effect.succeed(true) : hasTurnStartCancelled(sql, input))),
  );
