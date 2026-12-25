import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Work groups: `work_group_json`, what a thread records about its work group
 * (`ThreadWorkGroup`). Null while it records nothing; no backfill, so threads started over a link
 * before this column stay ungrouped. Only `thread.work-group-updated` writes it (the row upsert
 * leaves it out), so no other projection write can drop it.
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
  if (columns.some((column) => column.name === "work_group_json")) return;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN work_group_json TEXT`;
});
