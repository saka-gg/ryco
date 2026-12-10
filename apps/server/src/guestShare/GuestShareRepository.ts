/**
 * Guest links and guests in the database (`guest_share_links`, `guest_share_guests`, migration
 * 108). Secrets are stored as their SHA-256 only. Loaded with the guest store on first use
 * (`guestShareRuntime.ts`), never at boot.
 *
 * @module guestShare/GuestShareRepository
 */
import { ThreadId } from "@ryco/contracts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { GuestShareGuestRow, GuestShareLinkRow, GuestShareRows } from "./GuestShareStore.ts";

/**
 * How long a revoked or expired link is kept after it ended, in memory and in the database, so
 * its guests are told why it ended rather than that it never existed.
 */
export const GUEST_SHARE_ENDED_RETENTION_MS = 24 * 60 * 60_000;

interface LinkDbRow {
  readonly shareId: string;
  readonly threadId: string;
  readonly tokenHash: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly lastUsedAt: string | null;
  readonly relayAccess: number;
}

interface GuestDbRow {
  readonly guestId: string;
  readonly shareId: string;
  readonly tokenHash: string;
  readonly name: string;
  readonly joinedAt: string;
  readonly lastSeenAt: string;
  readonly removedAt: string | null;
}

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));
const ms = (value: string) => Date.parse(value);
const msOrNull = (value: string | null) => (value === null ? null : Date.parse(value));

export interface GuestShareRepository {
  readonly load: Effect.Effect<
    {
      readonly links: ReadonlyArray<GuestShareLinkRow>;
      readonly guests: ReadonlyArray<GuestShareGuestRow>;
    },
    SqlError
  >;
  /** Writes each link's and its guests' rows, in one transaction. */
  readonly write: (rows: ReadonlyArray<GuestShareRows>) => Effect.Effect<void, SqlError>;
  /** Deletes links that ended at or before `cutoffMs`, and their guests; returns how many links. */
  readonly deleteEndedBefore: (cutoffMs: number) => Effect.Effect<number, SqlError>;
  /** Revokes a thread's live links in the database alone, for a node whose store is not loaded. */
  readonly revokeThread: (threadId: ThreadId, atMs: number) => Effect.Effect<number, SqlError>;
}

export const makeGuestShareRepository = (sql: SqlClient.SqlClient): GuestShareRepository => ({
  load: Effect.gen(function* () {
    const links = yield* sql<LinkDbRow>`
      SELECT share_id AS "shareId", thread_id AS "threadId", token_hash AS "tokenHash",
        created_by AS "createdBy", created_at AS "createdAt", expires_at AS "expiresAt",
        revoked_at AS "revokedAt", last_used_at AS "lastUsedAt", relay_access AS "relayAccess"
      FROM guest_share_links
    `;
    const guests = yield* sql<GuestDbRow>`
      SELECT guest_id AS "guestId", share_id AS "shareId", token_hash AS "tokenHash", name,
        joined_at AS "joinedAt", last_seen_at AS "lastSeenAt", removed_at AS "removedAt"
      FROM guest_share_guests
    `;
    return {
      links: links.map((row): GuestShareLinkRow => ({
        shareId: row.shareId,
        threadId: ThreadId.make(row.threadId),
        tokenHash: row.tokenHash,
        createdBy: row.createdBy,
        createdAt: ms(row.createdAt),
        expiresAt: ms(row.expiresAt),
        revokedAt: msOrNull(row.revokedAt),
        lastUsedAt: msOrNull(row.lastUsedAt),
        relayAccess: row.relayAccess === 1,
      })),
      guests: guests.map((row): GuestShareGuestRow => ({
        guestId: row.guestId,
        shareId: row.shareId,
        tokenHash: row.tokenHash,
        name: row.name,
        joinedAt: ms(row.joinedAt),
        lastSeenAt: ms(row.lastSeenAt),
        removedAt: msOrNull(row.removedAt),
      })),
    };
  }),

  write: (rows) =>
    Effect.forEach(
      rows,
      ({ link, guests }) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO guest_share_links (share_id, thread_id, token_hash, created_by,
              created_at, expires_at, revoked_at, last_used_at, relay_access)
            VALUES (${link.shareId}, ${link.threadId}, ${link.tokenHash}, ${link.createdBy},
              ${iso(link.createdAt)}, ${iso(link.expiresAt)}, ${isoOrNull(link.revokedAt)},
              ${isoOrNull(link.lastUsedAt)}, ${link.relayAccess ? 1 : 0})
            ON CONFLICT (share_id) DO UPDATE SET
              revoked_at = excluded.revoked_at, last_used_at = excluded.last_used_at
          `;
          for (const guest of guests) {
            yield* sql`
              INSERT INTO guest_share_guests (guest_id, share_id, token_hash, name, joined_at,
                last_seen_at, removed_at)
              VALUES (${guest.guestId}, ${guest.shareId}, ${guest.tokenHash}, ${guest.name},
                ${iso(guest.joinedAt)}, ${iso(guest.lastSeenAt)}, ${isoOrNull(guest.removedAt)})
              ON CONFLICT (guest_id) DO UPDATE SET
                last_seen_at = excluded.last_seen_at, removed_at = excluded.removed_at
            `;
          }
        }),
      { discard: true },
    ).pipe(sql.withTransaction),

  deleteEndedBefore: (cutoffMs) =>
    Effect.gen(function* () {
      const cutoff = iso(cutoffMs);
      const deleted = yield* sql<{ readonly shareId: string }>`
        DELETE FROM guest_share_links
        WHERE expires_at <= ${cutoff} OR (revoked_at IS NOT NULL AND revoked_at <= ${cutoff})
        RETURNING share_id AS "shareId"
      `;
      yield* sql`
        DELETE FROM guest_share_guests
        WHERE share_id NOT IN (SELECT share_id FROM guest_share_links)
      `;
      return deleted.length;
    }).pipe(sql.withTransaction),

  revokeThread: (threadId, atMs) =>
    sql<{ readonly shareId: string }>`
      UPDATE guest_share_links SET revoked_at = ${iso(atMs)}
      WHERE thread_id = ${threadId} AND revoked_at IS NULL AND expires_at > ${iso(atMs)}
      RETURNING share_id AS "shareId"
    `.pipe(Effect.map((rows) => rows.length)),
});
