import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

/**
 * State of one delegated run, keyed by the exact delegated user message (never the latest
 * turn of a reused chat). Shared by local Tasks (`LocalTaskService.present`) and Agent
 * Control delegation returns, so start failures and Stop-cancelled starts are recognised in
 * one place.
 */
export type DelegatedRunState =
  | "starting"
  | "running"
  | "needs-you"
  | "completed"
  | "failed"
  | "interrupted"
  | "rejected"
  | "unavailable";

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

/** A delegated run's state, and whether a turn ever bound to the delegated message. */
export interface DelegatedRun {
  readonly state: DelegatedRunState;
  /**
   * A turn bound to the message, so the run did start, whatever ended it: an `interrupted` or
   * `failed` run with a bound turn was stopped or broke while it ran, while one without never
   * got going (its start failed, was refused or was cancelled before any turn).
   */
  readonly turnBound: boolean;
}

interface RunReference {
  readonly threadId: string;
  readonly messageId: string;
  readonly commandId?: string;
  readonly dispatched?: boolean;
}

interface RunRow {
  receipt: string | null;
  thread_id: string | null;
  deleted_at: string | null;
  pending_approval_count: number | null;
  pending_user_input_count: number | null;
  start_failed: number;
  start_cancelled: number;
  state: string | null;
  turn_id: string | null;
  active_turn_id: string | null;
}

function classifyRun(row: RunRow, input: RunReference): DelegatedRun {
  const unbound = (state: DelegatedRunState): DelegatedRun => ({ state, turnBound: false });
  if (row.receipt === "rejected") return unbound("rejected");
  if (row.thread_id === null) return unbound(input.dispatched ? "unavailable" : "starting");
  if (row.deleted_at !== null) return unbound("unavailable");
  if (row.start_failed) return unbound("failed");
  const bound = (state: DelegatedRunState): DelegatedRun => ({
    state,
    turnBound: row.turn_id !== null,
  });
  if (row.state === "error") return bound("failed");
  if (row.state === "interrupted") return bound("interrupted");
  const active = row.turn_id !== null && row.active_turn_id === row.turn_id;
  if (active && ((row.pending_approval_count ?? 0) > 0 || (row.pending_user_input_count ?? 0) > 0))
    return bound("needs-you");
  if (active || row.state === "running") return bound("running");
  if (row.state === "completed") return bound("completed");
  if (row.state !== null && row.state !== "pending") return bound("failed");
  return bound(row.start_cancelled ? "interrupted" : "starting");
}

/**
 * One statement per bounded slice, in input order including duplicate references.
 * Keep the exact pending message lookup on projection_turns_user_message, and
 * the failure predicate on local_task_start_failures. A cancelled start can
 * still have its pending row or already have lost it.
 */
export const readDelegatedRuns = (
  sql: SqlClient.SqlClient,
  inputs: ReadonlyArray<RunReference>,
): Effect.Effect<DelegatedRun[], SqlError> =>
  Effect.gen(function* () {
    const results: DelegatedRun[] = [];
    const size = 200;
    for (let offset = 0; offset < inputs.length; offset += size) {
      const chunk = inputs.slice(offset, offset + size);
      const rows = yield* sql<RunRow>`
        WITH requested AS (
          SELECT key AS ordinal, json_extract(value, '$.threadId') AS tid,
            json_extract(value, '$.messageId') AS mid, json_extract(value, '$.commandId') AS cid
          FROM json_each(${JSON.stringify(chunk)})
        )
        SELECT r.status AS receipt, t.thread_id, t.deleted_at, t.pending_approval_count,
          t.pending_user_input_count, turn.state, turn.turn_id, session.active_turn_id,
          EXISTS (SELECT 1 FROM projection_thread_activities a
            WHERE a.thread_id = q.tid AND a.kind = 'provider.turn.start.failed'
              AND json_valid(a.payload_json) AND json_extract(a.payload_json, '$.messageId') = q.mid
          ) AS start_failed,
          CASE WHEN turn.state IS NULL OR turn.state = 'pending' THEN EXISTS (
            SELECT 1 FROM projection_thread_activities a
            WHERE a.thread_id = q.tid AND a.kind = 'provider.turn.start.cancelled'
              AND json_valid(a.payload_json) AND json_extract(a.payload_json, '$.messageId') = q.mid
          ) ELSE 0 END AS start_cancelled
        FROM requested q
        LEFT JOIN orchestration_command_receipts r ON r.command_id = q.cid
        LEFT JOIN projection_threads t ON t.thread_id = q.tid
        LEFT JOIN projection_thread_sessions session ON session.thread_id = q.tid
        LEFT JOIN projection_turns turn ON turn.row_id = (
          SELECT row_id FROM projection_turns
          WHERE thread_id = q.tid AND pending_message_id = q.mid
          ORDER BY row_id DESC LIMIT 1
        )
        ORDER BY q.ordinal`;
      if (rows.length !== chunk.length)
        return yield* Effect.die(new Error("Delegated run lookup lost its input order."));
      for (const [i, row] of rows.entries()) results.push(classifyRun(row, chunk[i]!));
    }
    return results;
  });

export const readDelegatedRun = (sql: SqlClient.SqlClient, input: RunReference) =>
  readDelegatedRuns(sql, [input]).pipe(Effect.map((runs) => runs[0]!));

export const readDelegatedRunState = (
  sql: SqlClient.SqlClient,
  input: Parameters<typeof readDelegatedRun>[1],
): Effect.Effect<DelegatedRunState, SqlError> =>
  readDelegatedRun(sql, input).pipe(Effect.map((run) => run.state));
