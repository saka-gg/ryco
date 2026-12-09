import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A thread's own MCP server and skill switches (`AgentToolOverrides` JSON; null inherits).
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and a database may have recorded a later migration first.
 */
export const ensureProjectionThreadToolOverridesColumn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projection_threads'
  `;
  if (tables.length === 0) return false;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_threads)`;
  if (columns.some((column) => column.name === "tool_overrides_json")) return false;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN tool_overrides_json TEXT`;
  return true;
});

export default Effect.asVoid(ensureProjectionThreadToolOverridesColumn);
