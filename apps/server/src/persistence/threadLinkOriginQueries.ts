/**
 * Whether a thread received work over a node link (`docs/linked-nodes.md`): another node's agent
 * created it, sent it a message, or steered its running turn, so a turn start or steer of it
 * carries the link's `TurnOrigin.linkedNodeLabel`. A message the other node queued counts too:
 * the queued entry keeps its origin and the turn start or steer that sends it carries it on
 * (`followUpQueue.ts`). A thread forked or delegated from such a thread counts as well, so a
 * local hop never launders the origin.
 *
 * Agent Control keeps such threads from acting on linked nodes in turn
 * (`agentControl/linkedNodes.ts`): node A's agent may start work on node B, but B's work never
 * starts more work over a link, so two linked nodes cannot bounce tasks back and forth without end.
 *
 * The marking events outlive event-log retention: it keeps a live thread's turn starts and
 * steers that carry a link's origin (`EventLogRetention.ts`), so an old link turn never stops
 * counting.
 *
 * @module threadLinkOriginQueries
 */
import type { ThreadId } from "@ryco/contracts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { MAX_THREAD_LINEAGE_DEPTH } from "../orchestration/threadLineage.ts";

/** The events whose `origin.linkedNodeLabel` marks their thread as working for a linked node. */
export const LINK_ORIGIN_EVENT_TYPES = [
  "thread.turn-start-requested",
  "thread.turn-steer-requested",
] as const;

/** Where those events carry the linked node's label. */
export const LINK_ORIGIN_LABEL_JSON_PATH = "$.origin.linkedNodeLabel";

/** The statement `readStartedOverLink` runs (exported for the query-plan guard). */
export const startedOverLinkQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ readonly linked: number }>`
    WITH RECURSIVE chain(thread_id, hops) AS (
      SELECT ${threadId}, 0
      UNION
      SELECT t.lineage_parent_thread_id, chain.hops + 1
      FROM chain JOIN projection_threads t ON t.thread_id = chain.thread_id
      WHERE t.lineage_parent_thread_id IS NOT NULL AND chain.hops < ${MAX_THREAD_LINEAGE_DEPTH}
    )
    SELECT (
      EXISTS (
        SELECT 1 FROM chain JOIN orchestration_events e
          ON e.aggregate_kind = 'thread'
          AND e.stream_id = chain.thread_id
          AND e.event_type = 'thread.turn-start-requested'
        WHERE json_extract(e.payload_json, ${LINK_ORIGIN_LABEL_JSON_PATH}) IS NOT NULL
      )
      OR EXISTS (
        SELECT 1 FROM chain JOIN orchestration_events e
          ON e.aggregate_kind = 'thread'
          AND e.stream_id = chain.thread_id
          AND e.event_type = 'thread.turn-steer-requested'
        WHERE json_extract(e.payload_json, ${LINK_ORIGIN_LABEL_JSON_PATH}) IS NOT NULL
      )
    ) AS linked`;

/**
 * Whether `threadId`, or any thread its lineage descends from, had a turn started or steered
 * over a node link. Reads the event log's turn starts (`idx_orch_events_thread_turn_starts`,
 * migration 103) and steers (`idx_orch_events_thread_turn_steers`, migration 110): one seek each
 * per thread of the lineage chain, which is almost always the thread alone. Each event type stays
 * a literal so the planner can use its partial index (threadLinkOriginQueries.test.ts guards the
 * plan).
 */
export const readStartedOverLink = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
): Effect.Effect<boolean, SqlError> =>
  startedOverLinkQuery(sql, threadId).pipe(
    Effect.map((rows) => Number(rows[0]?.linked ?? 0) === 1),
  );
