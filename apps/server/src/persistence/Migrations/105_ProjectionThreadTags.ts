import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Thread tags: `tags_json`, the thread's tags as a JSON array (`thread.tags-updated`). Not null,
 * `[]` for every existing thread; no backfill. Only `thread.tags-updated` writes it (the row
 * upsert leaves it out), so no other projection write can drop a thread's tags.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and parallel branches may claim the same id. Returns whether it added
 * the column.
 */
export const ensureProjectionThreadTagsColumn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'projection_threads'
  `;
  if (tables.length === 0) return false;

  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_threads)`;
  if (columns.some((column) => column.name === "tags_json")) return false;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`;
  return true;
});

export default Effect.asVoid(ensureProjectionThreadTagsColumn);
