/**
 * Guest link and guest session secrets: how they are made, what the node keeps of them, and how a
 * presented secret is matched (`docs/guest-sharing.md`).
 *
 * - A secret is 32 random bytes, base64url: 256 bits, so a plain SHA-256 is the right digest (a
 *   slow, salted hash protects low-entropy passwords; it adds nothing here).
 * - The node keeps only the digest, in memory and in the database. A database copy, a backup or
 *   a heap dump holds nothing that opens a link.
 * - A presented secret is found by a short prefix of its digest (the selector), then accepted
 *   only if the whole digest matches under `crypto.timingSafeEqual`. A timing difference in the
 *   selector lookup can only tell whether some digest starts that way, and nobody can choose a
 *   secret whose digest starts with a given prefix, so it reveals nothing that helps guess one.
 *
 * @module guestShare/guestShareTokens
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A fresh secret: 32 random bytes, base64url (43 characters). */
export const newGuestSecret = (): string => randomBytes(32).toString("base64url");

/** The digest the node keeps of a secret: SHA-256, lowercase hex. */
export const hashGuestToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** Hex characters of a digest that index it; 64 bits. */
const SELECTOR_LENGTH = 16;

export const guestTokenSelector = (digest: string): string => digest.slice(0, SELECTOR_LENGTH);

const HEX_DIGEST = /^[0-9a-f]{64}$/u;

/** Whether two SHA-256 hex digests are equal, compared in constant time. */
export const guestTokenDigestsEqual = (left: string, right: string): boolean => {
  if (!HEX_DIGEST.test(left) || !HEX_DIGEST.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
};

/**
 * An index of records by the digest of their secret. `find` hashes a presented secret, looks up
 * its selector and accepts a record only on a constant-time match of the whole digest.
 */
export const makeGuestTokenIndex = <A>() => {
  const bySelector = new Map<string, Array<{ readonly digest: string; readonly value: A }>>();
  return {
    add: (digest: string, value: A) => {
      const selector = guestTokenSelector(digest);
      const entries = bySelector.get(selector) ?? [];
      entries.push({ digest, value });
      bySelector.set(selector, entries);
    },
    remove: (digest: string) => {
      const selector = guestTokenSelector(digest);
      const entries = bySelector.get(selector)?.filter((entry) => entry.digest !== digest) ?? [];
      if (entries.length === 0) bySelector.delete(selector);
      else bySelector.set(selector, entries);
    },
    find: (token: string): A | undefined => {
      const digest = hashGuestToken(token);
      let found: A | undefined;
      // Every candidate is compared, so the time does not depend on which one matches.
      for (const entry of bySelector.get(guestTokenSelector(digest)) ?? []) {
        if (guestTokenDigestsEqual(entry.digest, digest)) found = entry.value;
      }
      return found;
    },
  };
};
