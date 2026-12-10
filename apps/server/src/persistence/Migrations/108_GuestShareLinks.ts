import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Guest links and their guests (`apps/server/src/guestShare/GuestShareRepository.ts`). Secrets
 * are kept only as SHA-256 hex (`token_hash`); times are ISO strings. Rows of links that ended a
 * day ago are deleted on a schedule. Idempotent, so it also runs as a repair when a parallel
 * branch recorded this id first.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS guest_share_links (
    share_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_used_at TEXT,
    relay_access INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_guest_share_links_thread ON guest_share_links(thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS guest_share_guests (
    guest_id TEXT PRIMARY KEY,
    share_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    removed_at TEXT
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_guest_share_guests_share ON guest_share_guests(share_id)`;
});
