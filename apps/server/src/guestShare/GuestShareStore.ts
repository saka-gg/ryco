/**
 * The node's guest links, their guests and the messages guests proposed: a
 * synchronous in-memory store, so every check and change is one step with no
 * interleaving. `GuestShareService` wraps it for the rest of the server.
 *
 * - Secrets are 256-bit random tokens. The store keeps only their SHA-256, so
 *   a heap dump or a log of the store holds nothing that opens a link.
 * - Links live in memory only: a restart ends every link and every guest
 *   session, failing closed.
 * - A revoked or expired link stays as a tombstone until its expiry so a guest
 *   learns why it ended; a tombstone authenticates nothing.
 *
 * @module guestShare/GuestShareStore
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  GUEST_MESSAGE_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  type GuestOwnProposal,
  type GuestRefusalReason,
  type GuestShareProposal,
  type GuestShareThreadState,
  type GuestShareView,
} from "@ryco/contracts/guest-share";
import type { ThreadId } from "@ryco/contracts";

import { cleanGuestMessage, cleanGuestName } from "./guestRedaction.ts";

export const GUEST_SHARE_LIMITS = {
  /** Live links per thread and per node. */
  sharesPerThread: 5,
  sharesTotal: 100,
  /** Guests one link admits over its life. */
  guestsPerShare: 10,
  /** Proposals waiting for the owner, per link and per guest. */
  pendingPerShare: 20,
  pendingPerGuest: 5,
  /** Decided proposals each link remembers for the owner's view. */
  decidedHistoryPerShare: 20,
  /** A guest's message bucket: `burst` messages, one more every `refillMs`. */
  messageBurst: 3,
  messageRefillMs: 20_000,
  /** Refused joins (unknown or ended links) the node answers per window before it refuses all. */
  failedJoinsPerWindow: 30,
  failedJoinWindowMs: 60_000,
} as const;

export type GuestRefusal = {
  readonly ok: false;
  readonly reason: GuestRefusalReason;
  readonly retryAfterSeconds?: number;
};

const refuse = (reason: GuestRefusalReason, retryAfterSeconds?: number): GuestRefusal =>
  retryAfterSeconds === undefined
    ? { ok: false, reason }
    : { ok: false, reason, retryAfterSeconds };

interface GuestRecord {
  readonly guestId: string;
  readonly name: string;
  readonly tokenHash: string;
  readonly joinedAt: number;
  lastSeenAt: number;
  removedAt: number | null;
  connections: number;
  bucketTokens: number;
  bucketUpdatedAt: number;
}

interface ProposalRecord {
  readonly proposalId: string;
  readonly guestId: string;
  readonly guestName: string;
  readonly text: string;
  readonly createdAt: number;
  status: "pending" | "approved" | "rejected";
  decidedAt: number | null;
}

interface ShareRecord {
  readonly shareId: string;
  readonly threadId: ThreadId;
  readonly tokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  revokedAt: number | null;
  readonly guests: Map<string, GuestRecord>;
  proposals: Array<ProposalRecord>;
}

/** An authenticated guest: one guest of one live link of one thread. */
export interface GuestPrincipal {
  readonly shareId: string;
  readonly guestId: string;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly expiresAt: number;
}

export interface GuestShareStoreOptions {
  readonly now?: () => number;
  /** A fresh secret; 32 random bytes, base64url, by default. */
  readonly newToken?: () => string;
  readonly newId?: () => string;
}

export const hashGuestToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

const iso = (ms: number) => new Date(ms).toISOString();

export type GuestShareStore = ReturnType<typeof makeGuestShareStore>;

export const makeGuestShareStore = (options: GuestShareStoreOptions = {}) => {
  const now = options.now ?? Date.now;
  const newToken = options.newToken ?? (() => randomBytes(32).toString("base64url"));
  const newId = options.newId ?? randomUUID;

  const shares = new Map<string, ShareRecord>();
  const shareByTokenHash = new Map<string, string>();
  /** guest token hash → [shareId, guestId] */
  const guestByTokenHash = new Map<string, readonly [string, string]>();
  let failedJoins: Array<number> = [];

  const isLive = (share: ShareRecord, at: number) =>
    share.revokedAt === null && share.expiresAt > at;

  const dropShare = (share: ShareRecord) => {
    shares.delete(share.shareId);
    shareByTokenHash.delete(share.tokenHash);
    for (const guest of share.guests.values()) guestByTokenHash.delete(guest.tokenHash);
  };

  /** Drops tombstones past their expiry; returns the threads whose links changed. */
  const sweep = (): ReadonlySet<ThreadId> => {
    const at = now();
    const changed = new Set<ThreadId>();
    for (const share of shares.values()) {
      if (share.expiresAt <= at) {
        dropShare(share);
        changed.add(share.threadId);
      }
    }
    return changed;
  };

  const liveSharesOf = (threadId: ThreadId, at: number) =>
    [...shares.values()].filter((share) => share.threadId === threadId && isLive(share, at));

  const proposalView = (proposal: ProposalRecord): GuestShareProposal => ({
    proposalId: proposal.proposalId,
    guestId: proposal.guestId,
    guestName: proposal.guestName,
    text: proposal.text,
    createdAt: iso(proposal.createdAt),
    status: proposal.status,
    decidedAt: proposal.decidedAt === null ? null : iso(proposal.decidedAt),
  });

  const shareView = (share: ShareRecord): GuestShareView => ({
    shareId: share.shareId,
    threadId: share.threadId,
    createdAt: iso(share.createdAt),
    expiresAt: iso(share.expiresAt),
    guests: [...share.guests.values()]
      .filter((guest) => guest.removedAt === null)
      .map((guest) => ({
        guestId: guest.guestId,
        name: guest.name,
        joinedAt: iso(guest.joinedAt),
        lastSeenAt: iso(guest.lastSeenAt),
        connections: guest.connections,
      })),
    proposals: [
      ...share.proposals.filter((proposal) => proposal.status === "pending"),
      ...share.proposals
        .filter((proposal) => proposal.status !== "pending")
        .toSorted((left, right) => (right.decidedAt ?? 0) - (left.decidedAt ?? 0)),
    ].map(proposalView),
  });

  const recordFailedJoin = (at: number): GuestRefusal | null => {
    failedJoins = failedJoins.filter((time) => time > at - GUEST_SHARE_LIMITS.failedJoinWindowMs);
    if (failedJoins.length >= GUEST_SHARE_LIMITS.failedJoinsPerWindow) {
      const retryAfterMs = failedJoins[0]! + GUEST_SHARE_LIMITS.failedJoinWindowMs - at;
      return refuse("rate_limited", Math.max(1, Math.ceil(retryAfterMs / 1000)));
    }
    failedJoins.push(at);
    return null;
  };

  /** Why a link no longer admits anyone, for a known link. */
  const endedReason = (share: ShareRecord, at: number): GuestRefusalReason | null =>
    share.revokedAt !== null ? "revoked" : share.expiresAt <= at ? "expired" : null;

  return {
    create: (
      threadId: ThreadId,
      ttlMs: number,
    ):
      | { readonly ok: true; readonly share: GuestShareView; readonly token: string }
      | GuestRefusal => {
      sweep();
      const at = now();
      if (liveSharesOf(threadId, at).length >= GUEST_SHARE_LIMITS.sharesPerThread) {
        return refuse("too_many");
      }
      if (
        [...shares.values()].filter((share) => isLive(share, at)).length >=
        GUEST_SHARE_LIMITS.sharesTotal
      ) {
        return refuse("too_many");
      }
      const token = newToken();
      const share: ShareRecord = {
        shareId: newId(),
        threadId,
        tokenHash: hashGuestToken(token),
        createdAt: at,
        expiresAt: at + ttlMs,
        revokedAt: null,
        guests: new Map(),
        proposals: [],
      };
      shares.set(share.shareId, share);
      shareByTokenHash.set(share.tokenHash, share.shareId);
      return { ok: true, share: shareView(share), token };
    },

    /** Ends a link and its guest sessions; its thread, or null without a live link. */
    revoke: (shareId: string): ThreadId | null => {
      const share = shares.get(shareId);
      if (share === undefined || !isLive(share, now())) return null;
      share.revokedAt = now();
      return share.threadId;
    },

    /** Ends every live link of a thread (archived, trashed, deleted). */
    revokeThread: (threadId: ThreadId): number => {
      const at = now();
      const live = liveSharesOf(threadId, at);
      for (const share of live) share.revokedAt = at;
      return live.length;
    },

    join: (
      token: string,
      rawName: string,
    ):
      | {
          readonly ok: true;
          readonly guestToken: string;
          readonly principal: GuestPrincipal;
        }
      | GuestRefusal => {
      const at = now();
      const shareId = shareByTokenHash.get(hashGuestToken(token));
      const share = shareId === undefined ? undefined : shares.get(shareId);
      if (share === undefined) return recordFailedJoin(at) ?? refuse("unauthorized");
      const ended = endedReason(share, at);
      if (ended !== null) return recordFailedJoin(at) ?? refuse(ended);
      const name = cleanGuestName(rawName, GUEST_NAME_MAX_LENGTH);
      if (name === null) return refuse("invalid_request");
      if (share.guests.size >= GUEST_SHARE_LIMITS.guestsPerShare) return refuse("too_many");
      const guestToken = newToken();
      const guest: GuestRecord = {
        guestId: newId(),
        name,
        tokenHash: hashGuestToken(guestToken),
        joinedAt: at,
        lastSeenAt: at,
        removedAt: null,
        connections: 0,
        bucketTokens: GUEST_SHARE_LIMITS.messageBurst,
        bucketUpdatedAt: at,
      };
      share.guests.set(guest.guestId, guest);
      guestByTokenHash.set(guest.tokenHash, [share.shareId, guest.guestId]);
      return {
        ok: true,
        guestToken,
        principal: {
          shareId: share.shareId,
          guestId: guest.guestId,
          threadId: share.threadId,
          name,
          expiresAt: share.expiresAt,
        },
      };
    },

    /** The guest a guest token names, while its link is live and the guest not removed. */
    authenticate: (
      guestToken: string,
    ): { readonly ok: true; readonly principal: GuestPrincipal } | GuestRefusal => {
      const entry = guestByTokenHash.get(hashGuestToken(guestToken));
      if (entry === undefined) return refuse("unauthorized");
      const share = shares.get(entry[0]);
      const guest = share?.guests.get(entry[1]);
      if (share === undefined || guest === undefined) return refuse("unauthorized");
      const at = now();
      const ended = endedReason(share, at);
      if (ended !== null) return refuse(ended);
      if (guest.removedAt !== null) return refuse("removed");
      guest.lastSeenAt = at;
      return {
        ok: true,
        principal: {
          shareId: share.shareId,
          guestId: guest.guestId,
          threadId: share.threadId,
          name: guest.name,
          expiresAt: share.expiresAt,
        },
      };
    },

    /** Re-checks a principal already authenticated, as a live stream does. */
    check: (principal: GuestPrincipal): GuestRefusalReason | null => {
      const share = shares.get(principal.shareId);
      const guest = share?.guests.get(principal.guestId);
      if (share === undefined || guest === undefined) return "revoked";
      return endedReason(share, now()) ?? (guest.removedAt !== null ? "removed" : null);
    },

    propose: (
      principal: GuestPrincipal,
      rawText: string,
    ): { readonly ok: true; readonly proposal: GuestOwnProposal } | GuestRefusal => {
      const share = shares.get(principal.shareId);
      const guest = share?.guests.get(principal.guestId);
      if (share === undefined || guest === undefined) return refuse("unauthorized");
      const at = now();
      const ended = endedReason(share, at);
      if (ended !== null) return refuse(ended);
      if (guest.removedAt !== null) return refuse("removed");
      const text = cleanGuestMessage(rawText);
      if (text.length === 0 || text.length > GUEST_MESSAGE_MAX_LENGTH) {
        return refuse("invalid_request");
      }
      const pending = share.proposals.filter((proposal) => proposal.status === "pending");
      if (
        pending.length >= GUEST_SHARE_LIMITS.pendingPerShare ||
        pending.filter((proposal) => proposal.guestId === guest.guestId).length >=
          GUEST_SHARE_LIMITS.pendingPerGuest
      ) {
        return refuse("too_many");
      }
      const refilled = Math.min(
        GUEST_SHARE_LIMITS.messageBurst,
        guest.bucketTokens + (at - guest.bucketUpdatedAt) / GUEST_SHARE_LIMITS.messageRefillMs,
      );
      if (refilled < 1) {
        guest.bucketTokens = refilled;
        guest.bucketUpdatedAt = at;
        const retryAfterMs = (1 - refilled) * GUEST_SHARE_LIMITS.messageRefillMs;
        return refuse("rate_limited", Math.max(1, Math.ceil(retryAfterMs / 1000)));
      }
      guest.bucketTokens = refilled - 1;
      guest.bucketUpdatedAt = at;
      guest.lastSeenAt = at;
      const proposal: ProposalRecord = {
        proposalId: newId(),
        guestId: guest.guestId,
        guestName: guest.name,
        text,
        createdAt: at,
        status: "pending",
        decidedAt: null,
      };
      share.proposals.push(proposal);
      return {
        ok: true,
        proposal: {
          proposalId: proposal.proposalId,
          text,
          createdAt: iso(at),
          status: "pending",
        },
      };
    },

    /**
     * Decides a pending proposal of a live link. Approving returns what to
     * queue; `undo` puts an approved proposal back to pending when queueing it
     * failed.
     */
    decide: (
      shareId: string,
      proposalId: string,
      decision: "approve" | "reject",
    ):
      | {
          readonly ok: true;
          readonly threadId: ThreadId;
          readonly proposal: GuestShareProposal;
          readonly undo: () => void;
        }
      | { readonly ok: false; readonly reason: "not_found" | "already_decided" } => {
      const share = shares.get(shareId);
      if (share === undefined || !isLive(share, now())) return { ok: false, reason: "not_found" };
      const proposal = share.proposals.find((entry) => entry.proposalId === proposalId);
      if (proposal === undefined) return { ok: false, reason: "not_found" };
      if (proposal.status !== "pending") return { ok: false, reason: "already_decided" };
      proposal.status = decision === "approve" ? "approved" : "rejected";
      proposal.decidedAt = now();
      const decided = share.proposals.filter((entry) => entry.status !== "pending");
      if (decided.length > GUEST_SHARE_LIMITS.decidedHistoryPerShare) {
        const oldest = decided
          .toSorted((left, right) => (left.decidedAt ?? 0) - (right.decidedAt ?? 0))
          .slice(0, decided.length - GUEST_SHARE_LIMITS.decidedHistoryPerShare);
        share.proposals = share.proposals.filter((entry) => !oldest.includes(entry));
      }
      return {
        ok: true,
        threadId: share.threadId,
        proposal: proposalView(proposal),
        undo: () => {
          proposal.status = "pending";
          proposal.decidedAt = null;
          if (!share.proposals.includes(proposal)) share.proposals.push(proposal);
        },
      };
    },

    /** Ends one guest's session; their pending proposals are rejected. */
    removeGuest: (shareId: string, guestId: string): ThreadId | null => {
      const share = shares.get(shareId);
      const guest = share?.guests.get(guestId);
      if (share === undefined || guest === undefined || guest.removedAt !== null) return null;
      const at = now();
      guest.removedAt = at;
      for (const proposal of share.proposals) {
        if (proposal.guestId === guestId && proposal.status === "pending") {
          proposal.status = "rejected";
          proposal.decidedAt = at;
        }
      }
      return share.threadId;
    },

    connect: (principal: GuestPrincipal) => {
      const guest = shares.get(principal.shareId)?.guests.get(principal.guestId);
      if (guest === undefined) return;
      guest.connections += 1;
      guest.lastSeenAt = now();
    },

    disconnect: (principal: GuestPrincipal) => {
      const guest = shares.get(principal.shareId)?.guests.get(principal.guestId);
      if (guest === undefined) return;
      guest.connections = Math.max(0, guest.connections - 1);
      guest.lastSeenAt = now();
    },

    /** A guest's own proposals, newest last. Never another guest's. */
    ownProposals: (principal: GuestPrincipal): ReadonlyArray<GuestOwnProposal> =>
      (shares.get(principal.shareId)?.proposals ?? [])
        .filter((proposal) => proposal.guestId === principal.guestId)
        .toSorted((left, right) => left.createdAt - right.createdAt)
        .map((proposal) => ({
          proposalId: proposal.proposalId,
          text: proposal.text,
          createdAt: iso(proposal.createdAt),
          status: proposal.status,
        })),

    threadState: (threadId: ThreadId): GuestShareThreadState => {
      const at = now();
      return {
        threadId,
        shares: liveSharesOf(threadId, at)
          .toSorted((left, right) => left.createdAt - right.createdAt)
          .map(shareView),
      };
    },

    /** The thread of a live link, for the owner's RPCs. */
    threadOfShare: (shareId: string): ThreadId | null => {
      const share = shares.get(shareId);
      return share === undefined || !isLive(share, now()) ? null : share.threadId;
    },

    sweep,
  };
};
