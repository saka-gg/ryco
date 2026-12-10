import { ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  GUEST_SHARE_LIMITS,
  type GuestPrincipal,
  hashGuestToken,
  makeGuestShareStore,
} from "./GuestShareStore.ts";

const THREAD = ThreadId.make("thread-shared");
const OTHER_THREAD = ThreadId.make("thread-other");
const HOUR = 60 * 60_000;
const OWNER = "direct:owner-pairing";

const setup = () => {
  let now = Date.parse("2026-12-09T10:00:00.000Z");
  const store = makeGuestShareStore({ now: () => now });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const joinGuest = (store: ReturnType<typeof makeGuestShareStore>, token: string, name = "Ada") => {
  const joined = store.join(token, name);
  if (!joined.ok) throw new Error(`join refused: ${joined.reason}`);
  return joined;
};

const created = (store: ReturnType<typeof makeGuestShareStore>, threadId = THREAD, ttl = HOUR) => {
  const result = store.create(threadId, ttl, { createdBy: OWNER });
  if (!result.ok) throw new Error(`create refused: ${result.reason}`);
  return result;
};

describe("guest links", () => {
  it("issue unguessable, distinct tokens and keep only their hashes", () => {
    const { store } = setup();
    const first = created(store);
    const second = created(store);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(first.token).not.toBe(second.token);
    const guest = joinGuest(store, first.token);
    expect(guest.guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    // Nothing the store hands out about a link carries a secret.
    const views = JSON.stringify(store.threadState(THREAD));
    expect(views).not.toContain(first.token);
    expect(views).not.toContain(guest.guestToken);
  });

  it("admit only a known link token, and authenticate only a guest token", () => {
    const { store } = setup();
    const share = created(store);
    expect(store.join("not-a-real-token-at-all-xxxxxxxxxxxxxxxxxxx", "Ada")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    const guest = joinGuest(store, share.token);
    // The link token is not a guest credential.
    expect(store.authenticate(share.token)).toMatchObject({ ok: false, reason: "unauthorized" });
    const authenticated = store.authenticate(guest.guestToken);
    expect(authenticated).toMatchObject({ ok: true, principal: { threadId: THREAD } });
  });

  it("scope a guest to exactly the shared thread", () => {
    const { store } = setup();
    const shared = created(store, THREAD);
    created(store, OTHER_THREAD);
    const guest = joinGuest(store, shared.token);
    expect(guest.principal.threadId).toBe(THREAD);
    expect(store.threadState(OTHER_THREAD).shares[0]?.guests).toEqual([]);
  });

  it("expire, and refuse every request after expiry", () => {
    const { store, advance } = setup();
    const share = created(store, THREAD, HOUR);
    const guest = joinGuest(store, share.token);
    advance(HOUR);
    expect(store.authenticate(guest.guestToken)).toMatchObject({ ok: false, reason: "expired" });
    expect(store.check(guest.principal)).toBe("expired");
    expect(store.join(share.token, "Late")).toMatchObject({ ok: false, reason: "expired" });
    expect(store.propose(guest.principal, "hello")).toMatchObject({ ok: false, reason: "expired" });
    expect(store.threadState(THREAD).shares).toEqual([]);
    // The owner's views hear of the expiry once.
    expect([...store.sweep()]).toEqual([THREAD]);
    expect([...store.sweep()]).toEqual([]);
    // For a day the tombstone tells the guest why; then it goes, and the token is unknown.
    advance(GUEST_SHARE_LIMITS.endedRetentionMs - 1);
    store.sweep();
    expect(store.authenticate(guest.guestToken)).toMatchObject({ ok: false, reason: "expired" });
    advance(1);
    store.sweep();
    expect(store.authenticate(guest.guestToken)).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("revoke at any time, ending every guest of the link", () => {
    const { store } = setup();
    const share = created(store);
    const first = joinGuest(store, share.token, "Ada");
    const second = joinGuest(store, share.token, "Grace");
    expect(store.revoke(share.share.shareId)).toBe(THREAD);
    for (const guest of [first, second]) {
      expect(store.authenticate(guest.guestToken)).toMatchObject({ ok: false, reason: "revoked" });
      expect(store.check(guest.principal)).toBe("revoked");
    }
    expect(store.join(share.token, "Lin")).toMatchObject({ ok: false, reason: "revoked" });
    expect(store.revoke(share.share.shareId)).toBeNull();
    expect(store.threadState(THREAD).shares).toEqual([]);
  });

  it("end a thread's links together", () => {
    const { store } = setup();
    const a = created(store);
    const b = created(store);
    const guest = joinGuest(store, b.token);
    expect(store.revokeThread(THREAD)).toBe(2);
    expect(store.check(guest.principal)).toBe("revoked");
    expect(store.join(a.token, "x")).toMatchObject({ ok: false, reason: "revoked" });
  });

  it("remove one guest and reject what they left waiting", () => {
    const { store } = setup();
    const share = created(store);
    const removed = joinGuest(store, share.token, "Ada");
    const kept = joinGuest(store, share.token, "Grace");
    expect(store.propose(removed.principal, "please run the tests").ok).toBe(true);
    expect(store.removeGuest(share.share.shareId, removed.principal.guestId)).toBe(THREAD);
    expect(store.authenticate(removed.guestToken)).toMatchObject({ ok: false, reason: "removed" });
    expect(store.authenticate(kept.guestToken).ok).toBe(true);
    const view = store.threadState(THREAD).shares[0]!;
    expect(view.guests.map((guest) => guest.name)).toEqual(["Grace"]);
    expect(view.proposals[0]).toMatchObject({ status: "rejected", guestName: "Ada" });
  });

  it("show the owner who is connected", () => {
    const { store } = setup();
    const share = created(store);
    const guest = joinGuest(store, share.token, "Ada");
    store.connect(guest.principal);
    store.connect(guest.principal);
    expect(store.threadState(THREAD).shares[0]!.guests[0]).toMatchObject({
      name: "Ada",
      connections: 2,
    });
    store.disconnect(guest.principal);
    store.disconnect(guest.principal);
    store.disconnect(guest.principal);
    expect(store.threadState(THREAD).shares[0]!.guests[0]!.connections).toBe(0);
  });

  it("cap links per thread and guests per link", () => {
    const { store } = setup();
    for (let index = 0; index < GUEST_SHARE_LIMITS.sharesPerThread; index += 1) created(store);
    expect(store.create(THREAD, HOUR, { createdBy: OWNER })).toMatchObject({
      ok: false,
      reason: "too_many",
    });
    const share = created(store, OTHER_THREAD);
    for (let index = 0; index < GUEST_SHARE_LIMITS.guestsPerShare; index += 1) {
      joinGuest(store, share.token, `Guest ${index}`);
    }
    expect(store.join(share.token, "One too many")).toMatchObject({
      ok: false,
      reason: "too_many",
    });
  });

  it("rate-limit refused joins", () => {
    const { store, advance } = setup();
    for (let index = 0; index < GUEST_SHARE_LIMITS.failedJoinsPerWindow; index += 1) {
      expect(store.join(`guess-${index}`, "x")).toMatchObject({ reason: "unauthorized" });
    }
    const limited = store.join("guess-last", "x");
    expect(limited).toMatchObject({ ok: false, reason: "rate_limited" });
    expect((limited as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(0);
    advance(GUEST_SHARE_LIMITS.failedJoinWindowMs);
    expect(store.join("guess-again", "x")).toMatchObject({ reason: "unauthorized" });
  });

  it("clean display names of control and direction-override characters", () => {
    const { store } = setup();
    const share = created(store);
    expect(joinGuest(store, share.token, "  Ada‮\u0000 \n Lovelace​ ").principal.name).toBe(
      "Ada Lovelace",
    );
    expect(store.join(share.token, " ‮​ ")).toMatchObject({
      ok: false,
      reason: "invalid_request",
    });
    expect(joinGuest(store, share.token, "x".repeat(500)).principal.name).toHaveLength(40);
  });
});

describe("guest messages", () => {
  const withGuest = () => {
    const context = setup();
    const share = created(context.store);
    const guest = joinGuest(context.store, share.token);
    return { ...context, share, principal: guest.principal };
  };

  it("are proposals that wait for the owner", () => {
    const { store, share, principal } = withGuest();
    const proposed = store.propose(principal, "Could you add a test?");
    expect(proposed).toMatchObject({ ok: true, proposal: { status: "pending" } });
    expect(store.threadState(THREAD).shares[0]!.proposals).toMatchObject([
      { status: "pending", text: "Could you add a test?", guestName: "Ada" },
    ]);
    expect(share.share.shareId).toBeTruthy();
  });

  it("are decided once: approved, rejected, never both", () => {
    const { store, share, principal } = withGuest();
    const first = store.propose(principal, "one");
    const second = store.propose(principal, "two");
    if (!first.ok || !second.ok) throw new Error("expected proposals");
    const shareId = share.share.shareId;
    expect(store.decide(shareId, first.proposal.proposalId, "approve")).toMatchObject({
      ok: true,
      threadId: THREAD,
      proposal: { status: "approved", text: "one" },
    });
    expect(store.decide(shareId, first.proposal.proposalId, "reject")).toMatchObject({
      ok: false,
      reason: "already_decided",
    });
    expect(store.decide(shareId, second.proposal.proposalId, "reject")).toMatchObject({ ok: true });
    expect(store.decide(shareId, "unknown", "approve")).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(store.ownProposals(principal).map((proposal) => proposal.status)).toEqual([
      "approved",
      "rejected",
    ]);
  });

  it("go back to pending when queueing an approval fails", () => {
    const { store, share, principal } = withGuest();
    const proposed = store.propose(principal, "one");
    if (!proposed.ok) throw new Error("expected a proposal");
    const decided = store.decide(share.share.shareId, proposed.proposal.proposalId, "approve");
    if (!decided.ok) throw new Error("expected a decision");
    decided.undo();
    expect(store.ownProposals(principal)[0]!.status).toBe("pending");
  });

  it("cannot be decided once their link ended", () => {
    const { store, share, principal } = withGuest();
    const proposed = store.propose(principal, "one");
    if (!proposed.ok) throw new Error("expected a proposal");
    store.revoke(share.share.shareId);
    expect(
      store.decide(share.share.shareId, proposed.proposal.proposalId, "approve"),
    ).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });

  it("are rate-limited per guest, and refill over time", () => {
    const { store, advance, principal } = withGuest();
    for (let index = 0; index < GUEST_SHARE_LIMITS.messageBurst; index += 1) {
      expect(store.propose(principal, `message ${index}`).ok).toBe(true);
    }
    const limited = store.propose(principal, "too fast");
    expect(limited).toMatchObject({ ok: false, reason: "rate_limited" });
    expect((limited as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(0);
    advance(GUEST_SHARE_LIMITS.messageRefillMs);
    expect(store.propose(principal, "after a pause").ok).toBe(true);
  });

  it("are capped while they wait", () => {
    const { store, advance, principal } = withGuest();
    for (let index = 0; index < GUEST_SHARE_LIMITS.pendingPerGuest; index += 1) {
      advance(GUEST_SHARE_LIMITS.messageRefillMs);
      expect(store.propose(principal, `message ${index}`).ok).toBe(true);
    }
    advance(GUEST_SHARE_LIMITS.messageRefillMs);
    expect(store.propose(principal, "one more")).toMatchObject({ ok: false, reason: "too_many" });
  });

  it("are bounded and cleaned", () => {
    const { store, principal } = withGuest();
    expect(store.propose(principal, "   ")).toMatchObject({ ok: false, reason: "invalid_request" });
    expect(store.propose(principal, "x".repeat(4_001))).toMatchObject({
      ok: false,
      reason: "invalid_request",
    });
    const cleaned = store.propose(principal, "line one\r\nline‮ two\u0007");
    expect(cleaned).toMatchObject({ ok: true, proposal: { text: "line one\nline two" } });
  });

  it("are visible to their own guest only", () => {
    const { store, share, principal } = withGuest();
    const other: GuestPrincipal = joinGuest(store, share.token, "Grace").principal;
    store.propose(principal, "mine");
    store.propose(other, "theirs");
    expect(store.ownProposals(principal).map((proposal) => proposal.text)).toEqual(["mine"]);
    expect(store.ownProposals(other).map((proposal) => proposal.text)).toEqual(["theirs"]);
  });
});

describe("guest link rows", () => {
  it("are marked changed by every lasting change, and a link's use at most once a minute", () => {
    const { store, advance } = setup();
    const share = created(store);
    expect(store.takeDirty().map((rows) => rows.link.shareId)).toEqual([share.share.shareId]);
    expect(store.takeDirty()).toEqual([]);
    const guest = joinGuest(store, share.token);
    const joined = store.takeDirty();
    expect(joined).toHaveLength(1);
    expect(joined[0]!.guests).toMatchObject([{ guestId: guest.principal.guestId, name: "Ada" }]);
    expect(joined[0]!.link.lastUsedAt).not.toBeNull();
    // Uses within the interval are kept in memory and shown to the owner, not written each time.
    advance(1_000);
    store.authenticate(guest.guestToken);
    expect(store.takeDirty()).toEqual([]);
    expect(store.threadState(THREAD).shares[0]!.lastUsedAt).toBe("2026-12-09T10:00:01.000Z");
    advance(GUEST_SHARE_LIMITS.lastUseWriteIntervalMs);
    store.authenticate(guest.guestToken);
    expect(store.takeDirty()[0]!.link.lastUsedAt).toBe(
      Date.parse("2026-12-09T10:00:01.000Z") + GUEST_SHARE_LIMITS.lastUseWriteIntervalMs,
    );
    store.removeGuest(share.share.shareId, guest.principal.guestId);
    expect(store.takeDirty()[0]!.guests[0]!.removedAt).not.toBeNull();
    store.revoke(share.share.shareId);
    expect(store.takeDirty()[0]!.link.revokedAt).not.toBeNull();
  });

  it("are marked again when writing them failed", () => {
    const { store } = setup();
    const share = created(store);
    const rows = store.takeDirty();
    store.markDirty(rows.map((row) => row.link.shareId));
    expect(store.takeDirty().map((row) => row.link.shareId)).toEqual([share.share.shareId]);
  });

  it("hold digests, never secrets", () => {
    const { store } = setup();
    const share = created(store);
    const guest = joinGuest(store, share.token);
    const rows = store.takeDirty();
    expect(rows[0]!.link.tokenHash).toBe(hashGuestToken(share.token));
    expect(rows[0]!.guests[0]!.tokenHash).toBe(hashGuestToken(guest.guestToken));
    expect(rows[0]!.link.tokenHash).toMatch(/^[0-9a-f]{64}$/u);
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain(share.token);
    expect(serialized).not.toContain(guest.guestToken);
  });

  it("restore links and guests in a new store, so they outlive a restart", () => {
    const first = setup();
    const live = created(first.store);
    const guest = joinGuest(first.store, live.token);
    const revoked = created(first.store);
    first.store.revoke(revoked.share.shareId);
    const old = created(first.store, OTHER_THREAD, HOUR);
    const rows = first.store.takeDirty();

    let now = Date.parse("2026-12-09T10:30:00.000Z");
    const restarted = makeGuestShareStore({ now: () => now });
    restarted.hydrate(
      rows.map((row) => row.link),
      rows.flatMap((row) => row.guests),
    );
    expect(restarted.authenticate(guest.guestToken)).toMatchObject({
      ok: true,
      principal: { threadId: THREAD, name: "Ada" },
    });
    expect(restarted.join(live.token, "Grace").ok).toBe(true);
    expect(restarted.join(revoked.token, "Eve")).toMatchObject({ ok: false, reason: "revoked" });
    expect(restarted.threadState(THREAD).shares.map((share) => share.shareId)).toEqual([
      live.share.shareId,
    ]);
    // Loading changes nothing; the join above did.
    expect(restarted.takeDirty().map((row) => row.link.shareId)).toEqual([live.share.shareId]);

    // A link that ended more than a day before the restart is not loaded.
    now = Date.parse("2026-12-10T12:00:00.000Z");
    const later = makeGuestShareStore({ now: () => now });
    later.hydrate(
      rows.map((row) => row.link),
      rows.flatMap((row) => row.guests),
    );
    expect(later.join(old.token, "Late")).toMatchObject({ ok: false, reason: "unauthorized" });
  });
});
