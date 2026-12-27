import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Connected apps (`docs/hub-apps.md`): `hub_connection_id`, the Hub's id for the app an external
 * integration stands for, one row per app. Null for a standalone integration.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or below
 * the latest applied one and parallel branches may claim the same id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name = 'agent_control_external_integrations'
  `;
  if (tables.length === 0) return;

  const columns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(agent_control_external_integrations)`;
  if (!columns.some((column) => column.name === "hub_connection_id")) {
    yield* sql`ALTER TABLE agent_control_external_integrations ADD COLUMN hub_connection_id TEXT`;
  }
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_control_external_hub_connection
    ON agent_control_external_integrations(hub_connection_id)
    WHERE hub_connection_id IS NOT NULL
  `;
});
