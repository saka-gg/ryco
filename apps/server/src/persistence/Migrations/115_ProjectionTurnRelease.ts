import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A finished message can make a turn appear completed before the provider releases it.
 * Leave old turns unconfirmed. Neither a checkpoint nor an idle session can backfill this.
 * Also safe to run as a repair when two branches assigned the same migration number.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_turns)`;
  if (columns.length === 0 || columns.some((column) => column.name === "release_json")) return;
  yield* sql`ALTER TABLE projection_turns ADD COLUMN release_json TEXT`;
});
