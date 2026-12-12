/**
 * Whether a thread was started over a node link (`docs/linked-nodes.md`): another node's agent
 * created it, so its turn start carries the link's `TurnOrigin.linkedNodeLabel`. A thread forked
 * or delegated from such a thread counts too, so a local hop never launders the origin.
 *
 * Agent Control keeps such threads from acting on linked nodes in turn
 * (`agentControl/linkedNodes.ts`): node A's agent may start work on node B, but B's work never
 * starts more work over a link, so two linked nodes cannot bounce tasks back and forth without end.
 *
 * @module threadLinkOriginQueries
 */
import type { ThreadId } from "@ryco/contracts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { MAX_THREAD_LINEAGE_DEPTH } from "../orchestration/threadLineage.ts";

/**
 * Whether `threadId`, or any thread its lineage descends from, had a turn started over a node
 * link. Reads the event log's turn starts (`idx_orch_events_thread_turn_starts`): one seek per
 * thread of the lineage chain, which is almost always the thread alone.
 */
export const readStartedOverLink = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
): Effect.Effect<boolean, SqlError> =>
  sql<{ readonly linked: number }>`
    WITH RECURSIVE chain(thread_id, hops) AS (
      SELECT ${threadId}, 0
      UNION
      SELECT t.lineage_parent_thread_id, chain.hops + 1
      FROM chain JOIN projection_threads t ON t.thread_id = chain.thread_id
      WHERE t.lineage_parent_thread_id IS NOT NULL AND chain.hops < ${MAX_THREAD_LINEAGE_DEPTH}
    )
    SELECT EXISTS (
      SELECT 1 FROM chain JOIN orchestration_events e
        ON e.aggregate_kind = 'thread'
        AND e.stream_id = chain.thread_id
        AND e.event_type = 'thread.turn-start-requested'
      WHERE json_extract(e.payload_json, '$.origin.linkedNodeLabel') IS NOT NULL
    ) AS linked`.pipe(Effect.map((rows) => Number(rows[0]?.linked ?? 0) === 1));
