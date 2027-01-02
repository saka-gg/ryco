import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Project bots: `bot_json` on a project, its bot (`ProjectBot`), and `with_bot_json` on a thread,
 * its place with that bot (`ThreadBotMembership`). Null without one; no backfill.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and parallel branches may claim the same id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const [table, column] of [
    ["projection_projects", "bot_json"],
    ["projection_threads", "with_bot_json"],
  ] as const) {
    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`;
    // No columns: a database from before the table.
    if (columns.length === 0 || columns.some(({ name }) => name === column)) continue;
    yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN ${sql(column)} TEXT`;
  }
});
