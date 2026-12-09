import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * `projection_thread_messages.model_selection_json`: the model selection a user message's turn
 * was sent with (`OrchestrationMessage.modelSelection`), so clients can mark where the model or
 * effort changed. Messages projected before it stay NULL; nothing is backfilled.
 *
 * Idempotent: it also runs as a post-migrator repair, because the migrator skips ids at or
 * below the latest applied one and parallel branches may claim the same id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(projection_thread_messages)
  `;
  if (!columns.some((column) => column.name === "model_selection_json")) {
    yield* sql`
      ALTER TABLE projection_thread_messages
      ADD COLUMN model_selection_json TEXT
    `;
  }
});
