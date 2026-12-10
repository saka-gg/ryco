import * as crypto from "node:crypto";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  guestTokenDigestsEqual,
  guestTokenSelector,
  hashGuestToken,
  makeGuestTokenIndex,
  newGuestSecret,
} from "./guestShareTokens.ts";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

describe("guest secrets", () => {
  it("are 256 random bits, kept as their SHA-256", () => {
    const token = newGuestSecret();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(hashGuestToken(token)).toBe(crypto.createHash("sha256").update(token).digest("hex"));
    expect(newGuestSecret()).not.toBe(token);
  });

  it("compare digests in constant time, and only well-formed ones", () => {
    const digest = hashGuestToken("a");
    vi.mocked(crypto.timingSafeEqual).mockClear();
    expect(guestTokenDigestsEqual(digest, hashGuestToken("a"))).toBe(true);
    expect(guestTokenDigestsEqual(digest, hashGuestToken("b"))).toBe(false);
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(2);
    vi.mocked(crypto.timingSafeEqual).mockClear();
    // A wrong length or a non-hex string never reaches the comparison (it would throw).
    expect(guestTokenDigestsEqual(digest, digest.slice(1))).toBe(false);
    expect(guestTokenDigestsEqual(digest, digest.toUpperCase())).toBe(false);
    expect(guestTokenDigestsEqual(digest, "z".repeat(64))).toBe(false);
    expect(crypto.timingSafeEqual).not.toHaveBeenCalled();
  });

  it("are found through their selector and a constant-time match of the whole digest", () => {
    const index = makeGuestTokenIndex<string>();
    const token = newGuestSecret();
    const digest = hashGuestToken(token);
    index.add(digest, "share-1");
    // A record whose digest shares the selector but differs after it is a different secret.
    const sameSelector = `${guestTokenSelector(digest)}${"0".repeat(48)}`;
    index.add(sameSelector, "share-2");
    vi.mocked(crypto.timingSafeEqual).mockClear();
    expect(index.find(token)).toBe("share-1");
    // Both candidates were compared, whichever matched.
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(2);
    expect(index.find(newGuestSecret())).toBeUndefined();
    // The digest itself is not a secret that opens anything.
    expect(index.find(digest)).toBeUndefined();
    index.remove(digest);
    expect(index.find(token)).toBeUndefined();
  });
});
