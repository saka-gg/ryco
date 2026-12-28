/**
 * Erases what Ryco kept of a temporary chat once it was deleted (docs/temporary-chats.md).
 *
 * An ordinary deletion hides a thread for good and removes its attachments and terminal history;
 * its messages stay in the database. A temporary chat promises more, so this also removes:
 *
 * - the provider's own copy of the conversation, where its driver can (`deleteConversation`),
 * - Ryco's provider event logs of the thread,
 * - its checkpoints: the hidden refs (`refs/ryco/checkpoints/<thread>/…`) and stored diffs,
 * - its events below the deletion, its messages (and with them their search entries), activities,
 *   plans, turns, session records and handoffs, and what its row said (title, goal, tags).
 *
 * What stays: the deletion itself (clients that were away learn of it from there), the ids of
 * accepted commands, and the thread's usage totals, taken as event-log retention takes them for
 * any deleted thread.
 *
 * SQLite only marks the space of what it deletes as free. While the node has a temporary chat it
 * overwrites that space (`overwriteFreedSpace`), its search index really loses the entries, and the
 * write-ahead log, which still has the old pages, is emptied right after (`emptyLog`).
 *
 * The row keeps `temporary_json` until everything is gone, so an erasure that was cut off runs
 * again; every step may run twice. Nothing is erased while the thread is live, in Trash, or
 * created again under the same id.
 *
 * @module temporaryThreadErase
 */
import type { CheckpointRef, ProviderInstanceId, ThreadId } from "@ryco/contracts";
import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";
import { Data, Effect, type Schema } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  globalUpperBound,
  LOG_FLOOR_AGGREGATE_KIND,
  LOG_FLOOR_STREAM_ID,
  raiseFloor,
} from "../persistence/Layers/EventLogRetention.ts";
import type { ThreadUsageReader } from "../persistence/Services/EventLogCompaction.ts";

/** Something outside the database refused; the erasure is tried again. */
export class ThreadErasureError extends Data.TaggedError("ThreadErasureError")<{
  readonly step: "conversation" | "checkpoints" | "cleanup";
  readonly cause: unknown;
}> {}

/** Rows removed per transaction: a long chat never holds the database for long. */
const ERASE_BATCH = 500;

/** A provider's own record of a conversation of the thread. */
export interface ProviderConversation {
  readonly instanceId: ProviderInstanceId;
  readonly resumeCursor: unknown;
  readonly cwd?: string;
}

/** The cursor also counts turns: only another session is another conversation. */
export function conversationKey(conversation: ProviderConversation): string {
  const cursor = conversation.resumeCursor as Readonly<Record<string, unknown>>;
  return JSON.stringify([
    conversation.instanceId,
    cursor["resume"] ?? cursor["threadId"] ?? cursor["sessionId"] ?? cursor,
  ]);
}

/**
 * Which conversations go with a chat: each once, and none that another thread continues. Every
 * thread has a session of its own today; deleting a shared one would take that thread's memory.
 */
export function conversationsToDelete(
  own: ReadonlyArray<ProviderConversation>,
  ofOtherThreads: ReadonlyArray<ProviderConversation>,
): ReadonlyArray<ProviderConversation> {
  const kept = new Set(ofOtherThreads.map(conversationKey));
  return [...new Map(own.map((entry) => [conversationKey(entry), entry] as const)).values()].filter(
    (entry) => !kept.has(conversationKey(entry)),
  );
}

export interface ThreadErasureDeps {
  /** Its session is stopped and its terminals are gone, with their history. */
  readonly awaitCleanup: (
    threadId: ThreadId,
    deletionSequence: number,
  ) => Effect.Effect<void, ThreadErasureError>;
  readonly readThreadUsage: ThreadUsageReader;
  /** Every provider conversation the thread had. */
  readonly conversations: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProviderConversation>, ThreadErasureError>;
  /** Fails when the provider could have deleted its copy and did not; it is tried again. */
  readonly deleteConversation: (
    conversation: ProviderConversation,
  ) => Effect.Effect<void, ThreadErasureError>;
  readonly removeProviderLogs: (threadId: ThreadId) => Effect.Effect<void>;
  readonly deleteCheckpointRefs: (input: {
    readonly cwd: string;
    readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
  }) => Effect.Effect<void, ThreadErasureError>;
  readonly checkpointRefs: (threadId: ThreadId, turns: number) => ReadonlyArray<CheckpointRef>;
  /** Removes the folder Ryco made for a chat without a project, if nothing is in it. */
  readonly removeEmptyChatFolder: (chat: {
    readonly projectId: string;
    readonly folder: string;
  }) => Effect.Effect<void>;
}

export type ThreadErasure =
  | "erased"
  /** Live, in Trash or created again: nothing to erase. */
  | "not-deleted"
  /** A projector or a provider handover still reads the events; try again. */
  | "busy";

/** Tables holding a thread's content or state in rows of their own, by its id. */
const THREAD_TABLES = [
  "projection_thread_proposed_plans",
  "projection_thread_sessions",
  "projection_thread_user_input_requests",
  "projection_pending_approvals",
  "projection_thread_queue_entries",
  "projection_thread_queue_holds",
  "projection_thread_pull_request_watches",
  "projection_thread_command_watches",
  "projection_turns",
  "checkpoint_diff_blobs",
  "provider_context_handoffs",
  "provider_session_runtime",
  "restart_continuations",
  "restart_shutdown_hints",
  "statistics_thread_partials",
] as const;

export const makeThreadErasure = (sql: SqlClient.SqlClient, deps: ThreadErasureDeps) => {
  /**
   * The deletion this erasure belongs to: the thread's last one, unless it was created again since.
   * `newest` is the last event of its stream, which a late record of its session may be.
   */
  const deletionOf = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const [row] = yield* sql<{ readonly head: number | null; readonly newest: number | null }>`
        SELECT
          (
            SELECT MAX(sequence) FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = threads.thread_id
              AND event_type IN ('thread.created', 'thread.deleted')
          ) AS head,
          (
            SELECT MAX(sequence) FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = threads.thread_id
          ) AS newest
        FROM projection_threads AS threads
        WHERE threads.thread_id = ${threadId}
          AND threads.deleted_at IS NOT NULL AND threads.trashed_at IS NULL
      `;
      if (row?.head == null) return null;
      const [last] = yield* sql<{ readonly type: string }>`
        SELECT event_type AS type FROM orchestration_events WHERE sequence = ${row.head}
      `;
      return last?.type === "thread.deleted"
        ? { head: Number(row.head), newest: Number(row.newest) }
        : null;
    });

  /** Runs `change` only while `head` is still the thread's deletion. */
  const whileDeleted = <A, E>(threadId: ThreadId, head: number, change: Effect.Effect<A, E>) =>
    sql.withTransaction(
      Effect.gen(function* () {
        return (yield* deletionOf(threadId))?.head === head ? { value: yield* change } : null;
      }),
    );

  const inBatches = (threadId: ThreadId, head: number, remove: Effect.Effect<number, SqlError>) =>
    Effect.gen(function* () {
      while (true) {
        const removed = yield* whileDeleted(threadId, head, remove);
        if (removed === null) return false;
        if (removed.value < ERASE_BATCH) return true;
        yield* Effect.yieldNow;
      }
    });

  const setSearchErasure = (value: 0 | 1) =>
    sql`
      INSERT INTO projection_message_search(projection_message_search, rank)
      VALUES ('secure-delete', ${value})
    `.pipe(
      // Before SQLite 3.42 the index marks them as deleted and drops them as it is written.
      Effect.ignore,
    );
  /** Entries deleted by `remove` leave the search index at once, instead of being marked. */
  const removingSearchEntries = <A, E>(remove: Effect.Effect<A, E>) =>
    setSearchErasure(1).pipe(Effect.andThen(remove), Effect.tap(setSearchErasure(0)));

  const eraseRecords = (threadId: ThreadId, head: number) =>
    Effect.gen(function* () {
      const nowIso = new Date().toISOString();
      // Its usage first, from everything Statistics would read of it.
      const kept = yield* whileDeleted(
        threadId,
        head,
        Effect.gen(function* () {
          const [existing] = yield* sql`
            SELECT 1 FROM statistics_usage_rollups
            WHERE thread_id = ${threadId} AND deleted_sequence = ${head}
          `;
          if (existing !== undefined) return;
          const partial = yield* deps.readThreadUsage(sql, threadId);
          yield* sql`
            INSERT INTO statistics_usage_rollups
              (thread_id, deleted_sequence, partial_json, rolled_at)
            VALUES (${threadId}, ${head}, ${JSON.stringify(partial)}, ${nowIso})
          `;
        }),
      );
      if (kept === null) return false;

      const events = Effect.gen(function* () {
        const rows = yield* sql<{ readonly sequence: number }>`
          DELETE FROM orchestration_events WHERE sequence IN (
            SELECT sequence FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = ${threadId} AND sequence <> ${head}
            ORDER BY sequence LIMIT ${ERASE_BATCH}
          )
          RETURNING sequence
        `;
        const highest = rows.reduce((max, row) => Math.max(max, Number(row.sequence)), 0);
        if (highest > 0) {
          yield* raiseFloor(sql, "thread", threadId, highest, nowIso);
          yield* raiseFloor(sql, LOG_FLOOR_AGGREGATE_KIND, LOG_FLOOR_STREAM_ID, highest, nowIso);
        }
        return rows.length;
      });
      const messages = Effect.gen(function* () {
        const rows = yield* sql<{ readonly messageId: string }>`
          SELECT message_id AS "messageId" FROM projection_thread_messages
          WHERE thread_id = ${threadId} LIMIT ${ERASE_BATCH}
        `;
        const ids = rows.map((row) => row.messageId);
        if (ids.length === 0) return 0;
        yield* sql`DELETE FROM projection_message_chunks WHERE message_id IN ${sql.in(ids)}`;
        // The delete trigger takes the search entries along.
        yield* removingSearchEntries(
          sql`DELETE FROM projection_thread_messages WHERE message_id IN ${sql.in(ids)}`,
        );
        return ids.length;
      });
      const activities = sql`
        DELETE FROM projection_thread_activities WHERE rowid IN (
          SELECT rowid FROM projection_thread_activities
          WHERE thread_id = ${threadId} LIMIT ${ERASE_BATCH}
        )
        RETURNING activity_id
      `.pipe(Effect.map((rows) => rows.length));
      for (const remove of [events, messages, activities]) {
        if (!(yield* inBatches(threadId, head, remove))) return false;
      }

      const finished = yield* whileDeleted(
        threadId,
        head,
        Effect.gen(function* () {
          for (const table of THREAD_TABLES) {
            yield* sql`DELETE FROM ${sql(table)} WHERE thread_id = ${threadId}`;
          }
          // Returns between a deleted chat and another can no longer be delivered.
          yield* sql`
            DELETE FROM agent_control_completion_returns
            WHERE child_thread_id = ${threadId}
              OR json_extract(record_json, '$.parentThreadId') = ${threadId}
          `;
          yield* sql`DELETE FROM thread_forks WHERE fork_thread_id = ${threadId}`;
          yield* sql`
            DELETE FROM guest_share_guests WHERE share_id IN (
              SELECT share_id FROM guest_share_links WHERE thread_id = ${threadId}
            )
          `;
          yield* sql`DELETE FROM guest_share_links WHERE thread_id = ${threadId}`;
          yield* sql`
            UPDATE projection_threads SET
              title = ${TEMPORARY_THREAD_TITLE}, branch = NULL, worktree_path = NULL,
              goal_json = NULL, tags_json = '[]', work_group_json = NULL, temporary_json = NULL
            WHERE thread_id = ${threadId}
          `;
        }),
      );
      return finished !== null;
    });

  const eraseCheckpoints = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const [place] = yield* sql<{ readonly cwd: string | null; readonly turns: number | null }>`
        SELECT COALESCE(threads.worktree_path, projects.workspace_root) AS cwd,
          (
            SELECT MAX(checkpoint_turn_count) FROM projection_turns
            WHERE thread_id = threads.thread_id
          ) AS turns
        FROM projection_threads AS threads
        LEFT JOIN projection_projects AS projects ON projects.project_id = threads.project_id
        WHERE threads.thread_id = ${threadId}
      `;
      if (place?.cwd == null) return;
      yield* deps.deleteCheckpointRefs({
        cwd: place.cwd,
        checkpointRefs: deps.checkpointRefs(threadId, Number(place.turns ?? 0)),
      });
    });

  const chatFolderOf = (threadId: ThreadId) =>
    sql<{ readonly projectId: string; readonly folder: string }>`
      SELECT projects.project_id AS "projectId", projects.workspace_root AS folder
      FROM projection_threads AS threads
      JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      WHERE threads.thread_id = ${threadId}
        AND projects.kind = 'chat' AND projects.deleted_at IS NOT NULL
    `;

  /**
   * `lastTry`: what a provider or Git still refuses is left where it is, and the rest is erased.
   */
  const erase = (
    threadId: ThreadId,
    options: { readonly lastTry: boolean },
  ): Effect.Effect<ThreadErasure, ThreadErasureError | SqlError | Schema.SchemaError> =>
    Effect.gen(function* () {
      const deletion = yield* deletionOf(threadId);
      if (deletion === null) return "not-deleted";
      yield* deps.awaitCleanup(threadId, deletion.head);
      const readers = yield* globalUpperBound(sql, Number.MAX_SAFE_INTEGER);
      if (readers < Math.max(deletion.newest, deletion.head)) return "busy";
      const attempt = (what: string, effect: Effect.Effect<void, ThreadErasureError | SqlError>) =>
        options.lastTry
          ? effect.pipe(
              Effect.catch((error) =>
                Effect.logWarning(`a deleted temporary chat's ${what} stay`, { threadId, error }),
              ),
            )
          : effect;
      const conversations = yield* deps.conversations(threadId);
      yield* attempt(
        "provider conversations",
        Effect.forEach(conversations, deps.deleteConversation, { discard: true }),
      );
      yield* attempt("checkpoints", eraseCheckpoints(threadId));
      yield* deps.removeProviderLogs(threadId);
      const [chat] = yield* chatFolderOf(threadId);
      if (chat !== undefined) yield* deps.removeEmptyChatFolder(chat);
      return (yield* eraseRecords(threadId, deletion.head)) ? "erased" : "not-deleted";
    });

  /**
   * Empties the write-ahead log; false while something reads the database, to try again later. The
   * main connection waits 25 ms for a lock at most (`sqliteBusy.ts`), and the checkpoint worker
   * has copied most of the log by the time this runs.
   */
  const emptyLog: Effect.Effect<boolean, SqlError> = sql<{ readonly busy: number }>`
    PRAGMA wal_checkpoint(TRUNCATE)
  `.pipe(Effect.map((rows) => Number(rows[0]?.busy ?? 0) === 0));

  /**
   * Whether SQLite overwrites what it deletes. On from the start of a temporary chat: the text
   * passes through rows that go long before the chat does (a streamed answer's pieces).
   */
  const overwriteFreedSpace = (on: boolean): Effect.Effect<void, SqlError> =>
    sql.unsafe(`PRAGMA secure_delete = ${on ? "ON" : "OFF"}`).pipe(Effect.asVoid);

  return { erase, emptyLog, overwriteFreedSpace };
};

export type ThreadErasureRunner = ReturnType<typeof makeThreadErasure>;
