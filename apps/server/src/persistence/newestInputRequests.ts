/**
 * Which question each thread asked last: its `user-input.requested`, `secret.requested` or
 * `user-action.requested` activity. A thread's shell only says that one waits, so this is what tells
 * a new question from the one before it.
 *
 * @module persistence/newestInputRequests
 */
import type { ThreadId } from "@ryco/contracts";
import { SECRET_REQUESTED_ACTIVITY_KIND } from "@ryco/contracts/secret-request";
import { USER_ACTION_REQUESTED_ACTIVITY_KIND } from "@ryco/contracts/user-action-request";
import { USER_INPUT_REQUESTED_ACTIVITY_KIND } from "@ryco/shared/userInputExchange";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { toPersistenceSqlError } from "./Errors.ts";

const KINDS = [
  USER_INPUT_REQUESTED_ACTIVITY_KIND,
  SECRET_REQUESTED_ACTIVITY_KIND,
  USER_ACTION_REQUESTED_ACTIVITY_KIND,
];

/** One look into the kind-leading index per thread and kind. A thread that never asked is absent. */
export const readNewestInputRequests = (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
) =>
  Effect.forEach(threadIds, (threadId) =>
    Effect.forEach(
      KINDS,
      (kind) => sql<{ readonly id: string; readonly sequence: number | null }>`
        SELECT activity_id AS id, sequence FROM projection_thread_activities
        WHERE kind = ${kind} AND thread_id = ${threadId}
        ORDER BY sequence DESC LIMIT 1`,
    ).pipe(
      Effect.map((rows) => {
        const newest = rows
          .flat()
          .toSorted((left, right) => (right.sequence ?? 0) - (left.sequence ?? 0))[0];
        return newest === undefined ? [] : [[threadId, newest.id] as const];
      }),
    ),
  ).pipe(
    Effect.map((entries): ReadonlyMap<ThreadId, string> => new Map(entries.flat())),
    Effect.mapError(toPersistenceSqlError("readNewestInputRequests")),
  );
