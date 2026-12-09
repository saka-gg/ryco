import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Project organization: `pinned_at` (pinned projects lead the sidebar and project pickers) and
 * `archived_at` (archived projects leave them; threads, settings and files stay). Nullable, no
 * backfill.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and parallel branches may claim the same id. Returns whether it added a
 * column.
 */
export const ensureProjectionProjectOrganizationColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'projection_projects'
  `;
  if (tables.length === 0) return false;

  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
  const columnNames = new Set(columns.map((column) => column.name));
  let added = false;
  if (!columnNames.has("pinned_at")) {
    yield* sql`ALTER TABLE projection_projects ADD COLUMN pinned_at TEXT`;
    added = true;
  }
  if (!columnNames.has("archived_at")) {
    yield* sql`ALTER TABLE projection_projects ADD COLUMN archived_at TEXT`;
    added = true;
  }
  return added;
});

export default Effect.asVoid(ensureProjectionProjectOrganizationColumns);
