import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The worktree a moved thread's files are being laid into (`threads.forkCarriedArrive`), as JSON
 * (`ThreadForkArrivalRecord`): written before Git creates anything and cleared once the thread
 * moved into it. A row that still has one after a crash or restart names the only folder and
 * branch the arrival may have left behind, so the next attempt or startup removes exactly those
 * (docs/thread-forks.md#crashes-during-arrival). NULL on every other row. No new table, so the
 * dev-home seed policy of `thread_forks` stays as it is.
 *
 * Idempotent, so it also runs as a repair after the ledger pass when another branch recorded
 * this migration id.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('thread_forks')
  `;
  if (columns.length > 0 && !columns.some((column) => column.name === "arrival_json")) {
    yield* sql`ALTER TABLE thread_forks ADD COLUMN arrival_json TEXT`;
  }
});
