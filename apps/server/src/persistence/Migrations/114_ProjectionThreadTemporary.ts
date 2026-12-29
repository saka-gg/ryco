import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Temporary chats: `temporary_json`, the rule their node deletes them by (`ThreadTemporary`). Null
 * for an ordinary thread; no backfill. Only `thread.temporary-updated` writes it (the row upsert
 * leaves it out). A deleted chat keeps it until everything Ryco stored of it is erased.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and parallel branches may claim the same id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'projection_threads'
  `;
  if (tables.length === 0) return;

  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_threads)`;
  if (columns.some((column) => column.name === "temporary_json")) return;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN temporary_json TEXT`;
});
