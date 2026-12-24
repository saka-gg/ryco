import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Project projections are rebuildable. Keep board layouts in their own durable table. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_kanban (
    project_id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    boards_json TEXT NOT NULL
  )`;
});
