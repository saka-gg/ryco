/**
 * The requests a thread still waits on the user for (approvals, questions, secret requests and
 * browser or terminal hand-offs), as the activities their cards are derived from. A thread window
 * holds only its newest activities, so an open request older than those rides along: without it
 * the thread list says the thread waits and the thread shows nothing to answer. So does the newest
 * report of how full its context window is, which a long stretch of subagent work leaves behind.
 *
 * Loaded on demand (`import()`), with the first thread window.
 *
 * @module openThreadRequests
 */
import type {
  EventId,
  OrchestrationActivityPayloadMode,
  OrchestrationThreadActivity,
  ThreadId,
} from "@ryco/contracts";
import {
  compareThreadActivities,
  isUsableContextUsage,
  openRequestActivityIds,
} from "@ryco/shared/threadActivity";
import type { SqlClient } from "effect/sql/SqlClient";

import { threadActivitiesByKind } from "../persistence/threadActivityKindReads.ts";
import { previewActivityPayload } from "./activityPayloadPreview.ts";

/** More open requests than a person could work through; bounds what a window may gain. */
const OPEN_REQUESTS_MAX = 50;

interface ActivityRow {
  readonly activityId: string;
  readonly turnId: string | null;
  readonly tone: OrchestrationThreadActivity["tone"];
  readonly kind: string;
  readonly summary: string;
  readonly payload: string;
  readonly sequence: number | null;
  readonly createdAt: string;
}

/**
 * The activities of each open request: the one that asked, from the ledgers' pending rows (or, for
 * the node's own requests, one without its resolution), and the answers and hints recorded for it
 * since. The cost follows the open requests, not the thread's length.
 */
export function readOpenThreadRequests(sql: SqlClient, threadId: ThreadId) {
  const activities = threadActivitiesByKind(sql, "a");
  return sql<ActivityRow>`
    WITH ledger AS MATERIALIZED (
      SELECT request_id, json_extract(identity_json, '$.requestEventId') AS event_id,
        'approval.requested' AS kind
      FROM projection_pending_approvals
      WHERE thread_id = ${threadId} AND status = 'pending'
      UNION ALL
      SELECT request_id, json_extract(identity_json, '$.requestEventId'), 'user-input.requested'
      FROM projection_thread_user_input_requests
      WHERE thread_id = ${threadId} AND is_pending = 1
    ), asked AS MATERIALIZED (
      SELECT ledger.request_id, a.activity_id, a.kind, a.sequence
      FROM ledger CROSS JOIN projection_thread_activities a
        ON a.activity_id = ledger.event_id AND a.thread_id = ${threadId} AND a.kind = ledger.kind
      UNION ALL
      SELECT json_extract(a.payload_json, '$.requestId'), a.activity_id, a.kind, a.sequence
      FROM ${activities}
      WHERE a.kind IN ('secret.requested', 'user-action.requested') AND a.thread_id = ${threadId}
        AND NOT EXISTS (
          SELECT 1 FROM ${threadActivitiesByKind(sql, "done")}
          WHERE done.kind = replace(a.kind, '.requested', '.resolved')
            AND done.thread_id = a.thread_id
            AND json_extract(done.payload_json, '$.requestId')
              = json_extract(a.payload_json, '$.requestId')
        )
      ORDER BY 4 DESC, 2 DESC
      LIMIT ${OPEN_REQUESTS_MAX}
    ), related AS MATERIALIZED (
      SELECT activity_id FROM asked
      UNION
      SELECT a.activity_id
      FROM asked CROSS JOIN ${activities}
        ON a.kind IN (
          'approval.response.submitted', 'provider.approval.respond.failed',
          'user-input.response.submitted', 'provider.user-input.respond.failed'
        )
        AND a.thread_id = ${threadId}
        AND a.sequence > asked.sequence
        AND json_extract(a.payload_json, '$.requestId') = asked.request_id
      UNION
      SELECT a.activity_id
      FROM asked CROSS JOIN ${activities}
        ON a.kind = 'user-action.hint' AND a.thread_id = ${threadId}
        AND json_extract(a.payload_json, '$.requestId') = asked.request_id
      WHERE asked.kind = 'user-action.requested'
    )
    SELECT a.activity_id AS "activityId", a.turn_id AS "turnId", a.tone, a.kind, a.summary,
      a.payload_json AS "payload", a.sequence, a.created_at AS "createdAt"
    FROM related CROSS JOIN projection_thread_activities a ON a.activity_id = related.activity_id
  `;
}

/** The newest usable one: a seek on the kind index, whose rows of a thread are few. */
export function readLatestContextUsage(sql: SqlClient, threadId: ThreadId) {
  return sql<ActivityRow>`
    SELECT a.activity_id AS "activityId", a.turn_id AS "turnId", a.tone, a.kind, a.summary,
      a.payload_json AS "payload", a.sequence, a.created_at AS "createdAt"
    FROM ${threadActivitiesByKind(sql, "a")}
    WHERE a.kind = 'context-window.updated' AND a.thread_id = ${threadId}
      AND json_extract(a.payload_json, '$.usedTokens') >= 0
    ORDER BY a.sequence DESC, a.created_at DESC, a.activity_id DESC
    LIMIT 1
  `;
}

/**
 * The window with the open requests and the context report it does not hold, in display order.
 * History paging continues from the window's own rows, so it can read one of these again.
 */
export function withOlderThreadState<
  T extends { readonly activities: ReadonlyArray<OrchestrationThreadActivity> },
>(
  thread: T,
  rows: ReadonlyArray<ActivityRow>,
  payloads: OrchestrationActivityPayloadMode | undefined,
): T {
  if (rows.length === 0) return thread;
  const held = new Set<string>(thread.activities.map((activity) => activity.id));
  const older = rows
    .map((row): OrchestrationThreadActivity => {
      const payload = JSON.parse(row.payload) as unknown;
      const payloadBytes = Buffer.byteLength(row.payload, "utf8");
      const preview =
        payloads === "preview"
          ? previewActivityPayload({ kind: row.kind, payload, payloadBytes })
          : undefined;
      return {
        id: row.activityId as EventId,
        tone: row.tone,
        kind: row.kind,
        summary: row.summary,
        payload: preview?.truncated ? preview.payload : payload,
        turnId: row.turnId as OrchestrationThreadActivity["turnId"],
        createdAt: row.createdAt,
        ...(row.sequence === null ? {} : { sequence: row.sequence }),
        ...(preview?.truncated ? { payloadPreview: { fullBytes: payloadBytes } } : {}),
      };
    })
    .toSorted(compareThreadActivities);
  const open = openRequestActivityIds(older);
  // A report in the window is newer than any before it.
  const reported = thread.activities.some(isUsableContextUsage);
  const missing = older.filter(
    (activity) =>
      !held.has(activity.id) &&
      (open.has(activity.id) || (!reported && isUsableContextUsage(activity))),
  );
  if (missing.length === 0) return thread;
  return {
    ...thread,
    activities: [...thread.activities, ...missing].toSorted(compareThreadActivities),
  };
}
