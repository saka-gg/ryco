/**
 * The background tasks a thread's newest activities still speak of, read independently of the
 * paginated transcript a thread window holds.
 *
 * Loaded on demand (`import()`), with the first thread window.
 *
 * @module backgroundTaskEvidence
 */
import { EventId, IsoDateTime, NonNegativeInt, ThreadId } from "@ryco/contracts";
import { Effect, Option, Schema } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  TASK_ACTIVITY_KINDS,
  threadActivitiesByKind,
} from "../persistence/threadActivityKindReads.ts";
import type { ProjectionThreadActivityDbRowSchema } from "./Layers/ProjectionSnapshotQuery.ts";

type ActivityRowSchema = typeof ProjectionThreadActivityDbRowSchema;

/** The activity kinds background-task evidence is read from. */
const BACKGROUND_EVIDENCE_KINDS = [
  ...TASK_ACTIVITY_KINDS,
  "background-work.session-boundary",
] as const;
/** How many of a thread's newest activities the evidence covers. */
const BACKGROUND_EVIDENCE_SCAN_ROWS = 1024;
export type BackgroundTaskEvidenceReader = ReturnType<typeof makeBackgroundTaskEvidenceReader>;

/** The reader on one connection. `rowSchema` is passed in: importing it would split boot modules. */
export function makeBackgroundTaskEvidenceReader(sql: SqlClient, rowSchema: ActivityRowSchema) {
  // Whether a thread has any row the evidence below is read from. Most threads have none, and the
  // evidence query costs over a millisecond even then: its window functions open about twenty
  // temporary b-trees. Index-only, so no activity row or payload is read.
  const getBackgroundEvidenceScope = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: ThreadId }),
    Result: Schema.Struct({
      runtimeSessionId: Schema.NullOr(Schema.String),
      hasRecords: Schema.Number,
      scanTruncated: Schema.Number,
      newestSequence: Schema.NullOr(NonNegativeInt),
      newestCreatedAt: Schema.NullOr(IsoDateTime),
    }),
    execute: ({ threadId }) => {
      const newestFirst = sql`
        FROM projection_thread_activities INDEXED BY idx_projection_thread_activities_thread_sequence_created_id
        WHERE thread_id = ${threadId}
        ORDER BY sequence DESC, created_at DESC, activity_id DESC`;
      return sql`
        SELECT s.runtime_session_id AS "runtimeSessionId",
          EXISTS (
            SELECT 1 FROM ${threadActivitiesByKind(sql)}
            WHERE kind IN ${sql.in(BACKGROUND_EVIDENCE_KINDS)} AND thread_id = ${threadId}
          ) AS "hasRecords",
          EXISTS (
            SELECT 1 ${newestFirst} LIMIT 1 OFFSET ${BACKGROUND_EVIDENCE_SCAN_ROWS}
          ) AS "scanTruncated",
          (SELECT sequence ${newestFirst} LIMIT 1) AS "newestSequence",
          (SELECT created_at ${newestFirst} LIMIT 1) AS "newestCreatedAt"
        FROM projection_thread_sessions s
        WHERE s.thread_id = ${threadId}
      `;
    },
  });

  /**
   * The evidence rows of `listBackgroundTaskEvidence`, without running it for a thread that
   * holds no task record. Such a thread's only possible row says that the scan bound cut its
   * history, as the full query reports it.
   */
  const readBackgroundTaskEvidence = (threadId: ThreadId) =>
    getBackgroundEvidenceScope({ threadId }).pipe(
      Effect.flatMap((scope) => {
        if (Option.isNone(scope)) return Effect.succeed([]);
        const { hasRecords, scanTruncated, runtimeSessionId, newestSequence, newestCreatedAt } =
          scope.value;
        if (hasRecords) return listBackgroundTaskEvidence({ threadId });
        if (!scanTruncated || newestCreatedAt === null) return Effect.succeed([]);
        return Effect.succeed([
          {
            activityId: EventId.make("background-work:evidence-omitted"),
            threadId,
            turnId: null,
            tone: "info",
            kind: "background-work.omitted",
            summary: "Older background task details unavailable",
            payload: { runtimeSessionId },
            sequence: newestSequence,
            createdAt: newestCreatedAt,
          } satisfies Schema.Schema.Type<ActivityRowSchema>,
        ]);
      }),
    );

  // Recover bounded lifecycle evidence independently of the paginated transcript.
  // Only the current runtime epoch participates. Rank each independent field:
  // sparse progress must not erase a prior pause or foreground transition.
  const listBackgroundTaskEvidence = SqlSchema.findAll({
    Request: Schema.Struct({ threadId: ThreadId }),
    Result: rowSchema,
    execute: ({ threadId }) => sql`
      WITH sampled AS MATERIALIZED (
        -- Index range scan, bounded BEFORE any JSON parsing or window ranking.
        -- At most 1025 index entries and 4 KiB per payload (4 MiB + sentinel). Only the kinds
        -- evidence is read from load their payload, and octet_length sizes it from the record
        -- header: tool outputs are most of a thread's bytes and never read here.
        SELECT activity_id, thread_id, turn_id, tone, kind, substr(summary, 1, 180) AS summary,
          CASE WHEN kind IN ${sql.in(BACKGROUND_EVIDENCE_KINDS)} AND octet_length(payload_json) <= 4096
            THEN payload_json ELSE '{}' END AS payload_json,
          octet_length(payload_json) > 4096 AS oversized, sequence, created_at
        FROM projection_thread_activities INDEXED BY idx_projection_thread_activities_thread_sequence_created_id
        WHERE thread_id = ${threadId}
        ORDER BY sequence DESC, created_at DESC, activity_id DESC
        LIMIT ${BACKGROUND_EVIDENCE_SCAN_ROWS + 1}
      ), bounded AS MATERIALIZED (
        SELECT * FROM sampled ORDER BY sequence DESC, created_at DESC, activity_id DESC
        LIMIT ${BACKGROUND_EVIDENCE_SCAN_ROWS}
      ), scoped AS (
        SELECT a.*, json_extract(a.payload_json, '$.taskId') AS task_id,
          ROW_NUMBER() OVER (ORDER BY a.sequence DESC, a.created_at DESC, a.activity_id DESC) AS rank
        FROM bounded a
        JOIN projection_thread_sessions s ON s.thread_id = a.thread_id
        WHERE a.kind IN ('task.started', 'task.updated', 'task.progress', 'task.completed')
          AND json_extract(a.payload_json, '$.runtimeSessionId') = s.runtime_session_id
      ), fields AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY
            CASE WHEN kind = 'task.started' THEN 0 ELSE 1 END, rank) AS start_rank,
          ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY
            CASE WHEN json_type(payload_json, '$.status') = 'text' THEN 0 ELSE 1 END, rank) AS status_rank,
          ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY
            CASE WHEN json_type(payload_json, '$.isBackgrounded') IN ('true', 'false') THEN 0 ELSE 1 END, rank) AS background_rank,
          ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY
            CASE WHEN json_type(payload_json, '$.detail') = 'text' THEN 0 ELSE 1 END, rank) AS detail_rank
        FROM scoped WHERE task_id IS NOT NULL
      ), candidates AS (
        SELECT bg.task_id FROM fields bg
        JOIN fields status ON status.task_id = bg.task_id AND status.status_rank = 1
        JOIN fields started ON started.task_id = bg.task_id AND started.start_rank = 1
        WHERE bg.background_rank = 1
          AND json_extract(bg.payload_json, '$.isBackgrounded') = 1
          AND COALESCE(json_extract(bg.payload_json, '$.agentKind'), '') != 'agent'
          AND COALESCE(trim(json_extract(bg.payload_json, '$.agentId')), '') = ''
          AND COALESCE(json_extract(bg.payload_json, '$.taskType'), '') NOT IN ('plan', 'dream')
          AND (started.kind = 'task.started' OR json_extract(status.payload_json, '$.status') IN ('pending', 'running', 'waiting', 'idle'))
          AND (COALESCE(json_extract(status.payload_json, '$.status'), '') NOT IN
            ('completed', 'failed', 'stopped', 'cancelled', 'interrupted')
            OR COALESCE(json_extract(started.payload_json, '$.attempt'), 0) >
               COALESCE(json_extract(status.payload_json, '$.attempt'), 0))
        ORDER BY started.rank DESC LIMIT 101
      ), evidence AS (
      SELECT activity_id AS "activityId", thread_id AS "threadId", turn_id AS "turnId",
        tone, kind, substr(summary, 1, 180) AS summary,
        json_object('taskId', task_id,
          'runtimeSessionId', json_extract(payload_json, '$.runtimeSessionId'),
          'agentKind', json_extract(payload_json, '$.agentKind'),
          'agentId', json_extract(payload_json, '$.agentId'),
          'taskType', json_extract(payload_json, '$.taskType'),
          'attempt', json_extract(payload_json, '$.attempt'),
          'isBackgrounded', json(CASE json_extract(payload_json, '$.isBackgrounded') WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
          'canStop', json(CASE json_extract(payload_json, '$.canStop') WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
          'canMessage', json(CASE json_extract(payload_json, '$.canMessage') WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
          'status', json_extract(payload_json, '$.status'),
          'detail', substr(COALESCE(json_extract(payload_json, '$.detail'), json_extract(payload_json, '$.title')), 1, 180)
        ) AS payload,
        sequence, created_at AS "createdAt", rank AS evidence_rank
      FROM fields WHERE (task_id IN (SELECT task_id FROM candidates)
        AND (start_rank = 1 OR status_rank = 1 OR background_rank = 1 OR detail_rank = 1))
        OR rank IN (
          -- Bounded terminal evidence also protects a recent delayed start
          -- whose completion was just outside the transcript page.
          SELECT rank FROM fields WHERE status_rank = 1
            AND json_extract(payload_json, '$.status') IN ('completed', 'failed', 'stopped', 'cancelled', 'interrupted')
            AND json_extract(payload_json, '$.agentKind') = 'background'
          ORDER BY rank LIMIT 100
        )
      UNION ALL
      SELECT 'background-work:evidence-omitted', ${threadId}, NULL, 'info', 'background-work.omitted',
        'Older background task details unavailable',
        json_object('runtimeSessionId', s.runtime_session_id),
        (SELECT sequence FROM sampled ORDER BY sequence DESC, created_at DESC, activity_id DESC LIMIT 1),
        (SELECT created_at FROM sampled ORDER BY sequence DESC, created_at DESC, activity_id DESC LIMIT 1), 0
      FROM projection_thread_sessions s WHERE s.thread_id = ${threadId} AND (
        EXISTS (SELECT 1 FROM bounded WHERE oversized = 1 AND kind LIKE 'task.%') OR (
          (SELECT count(*) FROM sampled) > ${BACKGROUND_EVIDENCE_SCAN_ROWS} AND NOT EXISTS (
            SELECT 1 FROM bounded WHERE kind = 'background-work.session-boundary'
              AND json_extract(payload_json, '$.runtimeSessionId') = s.runtime_session_id
          )
        )
      )) SELECT * FROM evidence ORDER BY evidence_rank DESC
    `,
  });

  return readBackgroundTaskEvidence;
}
