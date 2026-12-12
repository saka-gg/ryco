import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

export const TURN_STEER_INDEX = "idx_orch_events_thread_turn_steers";

/**
 * A partial index of the steers in the event log: `(aggregate_kind, stream_id, sequence)` of
 * every `thread.turn-steer-requested` event, rarer still than the turn starts of migration 103.
 *
 * Whether a chat received work over a node link (`threadLinkOriginQueries.ts`) reads its turn
 * starts through migration 103's index and its steers through this one: one seek per thread of
 * its lineage each, never a walk of the thread's whole stream.
 *
 * Building it reads the event table once. Each later steer adds one small index entry.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or
 * below the latest applied one and parallel branches may claim the same id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS ${TURN_STEER_INDEX}
    ON orchestration_events(aggregate_kind, stream_id, sequence)
    WHERE event_type = 'thread.turn-steer-requested'
  `);
});
