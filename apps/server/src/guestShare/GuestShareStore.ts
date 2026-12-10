/**
 * The node's guest links, their guests and the messages guests proposed: a
 * synchronous in-memory store, so every check and change is one step with no
 * interleaving. `GuestShareService` wraps it for the rest of the server and
 * writes what changed to the database (`GuestShareRepository.ts`).
 *
 * - Secrets are 256-bit random tokens. The store keeps only their SHA-256
 *   (`guestShareTokens.ts`), so a heap dump, a database copy or a log of the
 *   store holds nothing that opens a link.
 * - Links and guests are persisted: the store starts from the database's rows
 *   (`hydrate`) and marks every link whose row changed (`takeDirty`). Waiting
 *   proposals and rate-limit buckets live in memory only.
 * - A revoked or expired link stays as a tombstone for a day after it ended so
 *   a guest learns why it ended; a tombstone authenticates nothing.
 *
 * @module guestShare/GuestShareStore
 */
import { randomUUID } from "node:crypto";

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

import { GUEST_SHARE_ENDED_RETENTION_MS } from "./GuestShareRepository.ts";
import { cleanGuestMessage, cleanGuestName } from "./guestRedaction.ts";
import { hashGuestToken, makeGuestTokenIndex, newGuestSecret } from "./guestShareTokens.ts";

export { hashGuestToken } from "./guestShareTokens.ts";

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
  /** How long a revoked or expired link is kept, so its guests are told why it ended. */
  endedRetentionMs: GUEST_SHARE_ENDED_RETENTION_MS,
  /** A link's last use is written to the database at most this often. */
  lastUseWriteIntervalMs: 60_000,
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

/** A link as the database keeps it; times in epoch milliseconds. */
export interface GuestShareLinkRow {
  readonly shareId: string;
  readonly threadId: ThreadId;
  readonly tokenHash: string;
  /** Who created it (`rpcPrincipalOwnerKey`): never a secret. */
  readonly createdBy: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly lastUsedAt: number | null;
  /** Whether the link may be used through a relay (`guestRelay.ts`); off unless asked for. */
  readonly relayAccess: boolean;
}

/** A guest as the database keeps them; times in epoch milliseconds. */
export interface GuestShareGuestRow {
  readonly guestId: string;
  readonly shareId: string;
  readonly tokenHash: string;
  readonly name: string;
  readonly joinedAt: number;
  readonly lastSeenAt: number;
  readonly removedAt: number | null;
}

/** One link's rows, written together. */
export interface GuestShareRows {
  readonly link: GuestShareLinkRow;
  readonly guests: ReadonlyArray<GuestShareGuestRow>;
}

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
  readonly createdBy: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly relayAccess: boolean;
  revokedAt: number | null;
  lastUsedAt: number | null;
  /** The last use the database holds. */
  lastUsedWrittenAt: number | null;
  /** Its expiry was announced to the owner's views. */
  expiryAnnounced: boolean;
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
  /** The link may be used through a relay. */
  readonly relayAccess: boolean;
}

export interface GuestJoinOptions {
  /** The request came through a relay: only a link with relay access admits it. */
  readonly relay?: boolean;
  /** Admit only this link (a relay channel already bound to it). */
  readonly shareId?: string;
}

export interface GuestShareCreateOptions {
  readonly createdBy: string;
  readonly relayAccess?: boolean;
}

export interface GuestShareStoreOptions {
  readonly now?: () => number;
  /** A fresh secret; 32 random bytes, base64url, by default. */
  readonly newToken?: () => string;
  readonly newId?: () => string;
}

const iso = (ms: number) => new Date(ms).toISOString();

export type GuestShareStore = ReturnType<typeof makeGuestShareStore>;

export const makeGuestShareStore = (options: GuestShareStoreOptions = {}) => {
  const now = options.now ?? Date.now;
  const newToken = options.newToken ?? newGuestSecret;
  const newId = options.newId ?? randomUUID;

  const shares = new Map<string, ShareRecord>();
  const shareByToken = makeGuestTokenIndex<string>();
  /** guest token → [shareId, guestId] */
  const guestByToken = makeGuestTokenIndex<readonly [string, string]>();
  /** Links whose rows changed since the last `takeDirty`. */
  const dirty = new Set<string>();
  let failedJoins: Array<number> = [];

  const isLive = (share: ShareRecord, at: number) =>
    share.revokedAt === null && share.expiresAt > at;

  const endedAt = (share: ShareRecord) => Math.min(share.revokedAt ?? Infinity, share.expiresAt);

  const addShare = (share: ShareRecord) => {
    shares.set(share.shareId, share);
    shareByToken.add(share.tokenHash, share.shareId);
  };

  const addGuest = (share: ShareRecord, guest: GuestRecord) => {
    share.guests.set(guest.guestId, guest);
    guestByToken.add(guest.tokenHash, [share.shareId, guest.guestId]);
  };

  const dropShare = (share: ShareRecord) => {
    shares.delete(share.shareId);
    dirty.delete(share.shareId);
    shareByToken.remove(share.tokenHash);
    for (const guest of share.guests.values()) guestByToken.remove(guest.tokenHash);
  };

  /** Records a use of a link; its row is rewritten at most once per interval for it. */
  const touch = (share: ShareRecord, at: number) => {
    share.lastUsedAt = at;
    if (
      share.lastUsedWrittenAt === null ||
      at - share.lastUsedWrittenAt >= GUEST_SHARE_LIMITS.lastUseWriteIntervalMs
    ) {
      dirty.add(share.shareId);
    }
  };

  /**
   * Announces links that expired since the last sweep and drops tombstones past their retention
   * (the database drops the same rows on its own schedule); returns the threads whose live links
   * changed.
   */
  const sweep = (): ReadonlySet<ThreadId> => {
    const at = now();
    const changed = new Set<ThreadId>();
    for (const share of shares.values()) {
      if (!share.expiryAnnounced && share.revokedAt === null && share.expiresAt <= at) {
        share.expiryAnnounced = true;
        changed.add(share.threadId);
      }
      if (endedAt(share) + GUEST_SHARE_LIMITS.endedRetentionMs <= at) dropShare(share);
    }
    return changed;
  };

  const linkRow = (share: ShareRecord): GuestShareLinkRow => ({
    shareId: share.shareId,
    threadId: share.threadId,
    tokenHash: share.tokenHash,
    createdBy: share.createdBy,
    createdAt: share.createdAt,
    expiresAt: share.expiresAt,
    revokedAt: share.revokedAt,
    lastUsedAt: share.lastUsedAt,
    relayAccess: share.relayAccess,
  });

  const guestRow = (shareId: string, guest: GuestRecord): GuestShareGuestRow => ({
    guestId: guest.guestId,
    shareId,
    tokenHash: guest.tokenHash,
    name: guest.name,
    joinedAt: guest.joinedAt,
    lastSeenAt: guest.lastSeenAt,
    removedAt: guest.removedAt,
  });

  const principalOf = (share: ShareRecord, guest: GuestRecord): GuestPrincipal => ({
    shareId: share.shareId,
    guestId: guest.guestId,
    threadId: share.threadId,
    name: guest.name,
    expiresAt: share.expiresAt,
    relayAccess: share.relayAccess,
  });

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
    lastUsedAt: share.lastUsedAt === null ? null : iso(share.lastUsedAt),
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
    /**
     * Loads the database's rows into a store that has none yet. Rows past their retention are
     * skipped; guests of an unknown link are ignored.
     */
    hydrate: (
      links: ReadonlyArray<GuestShareLinkRow>,
      guests: ReadonlyArray<GuestShareGuestRow>,
    ) => {
      const at = now();
      for (const link of links) {
        if (shares.has(link.shareId)) continue;
        const share: ShareRecord = {
          ...link,
          lastUsedWrittenAt: link.lastUsedAt,
          expiryAnnounced: link.expiresAt <= at,
          guests: new Map(),
          proposals: [],
        };
        if (endedAt(share) + GUEST_SHARE_LIMITS.endedRetentionMs <= at) continue;
        addShare(share);
      }
      for (const row of guests) {
        const share = shares.get(row.shareId);
        if (share === undefined || share.guests.has(row.guestId)) continue;
        addGuest(share, {
          guestId: row.guestId,
          name: row.name,
          tokenHash: row.tokenHash,
          joinedAt: row.joinedAt,
          lastSeenAt: row.lastSeenAt,
          removedAt: row.removedAt,
          connections: 0,
          bucketTokens: GUEST_SHARE_LIMITS.messageBurst,
          bucketUpdatedAt: at,
        });
      }
    },

    /** The rows of every link changed since the last call, and forgets that they changed. */
    takeDirty: (): ReadonlyArray<GuestShareRows> => {
      const taken: Array<GuestShareRows> = [];
      for (const shareId of dirty) {
        const share = shares.get(shareId);
        if (share === undefined) continue;
        share.lastUsedWrittenAt = share.lastUsedAt;
        taken.push({
          link: linkRow(share),
          guests: [...share.guests.values()].map((guest) => guestRow(share.shareId, guest)),
        });
      }
      dirty.clear();
      return taken;
    },

    /** Marks links changed again, after writing their rows failed. */
    markDirty: (shareIds: ReadonlyArray<string>) => {
      for (const shareId of shareIds) if (shares.has(shareId)) dirty.add(shareId);
    },

    /** Drops a link created moments ago whose row could not be written. */
    forget: (shareId: string) => {
      const share = shares.get(shareId);
      if (share !== undefined) dropShare(share);
    },

    create: (
      threadId: ThreadId,
      ttlMs: number,
      createOptions: GuestShareCreateOptions,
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
        createdBy: createOptions.createdBy,
        createdAt: at,
        expiresAt: at + ttlMs,
        relayAccess: createOptions.relayAccess ?? false,
        revokedAt: null,
        lastUsedAt: null,
        lastUsedWrittenAt: null,
        expiryAnnounced: false,
        guests: new Map(),
        proposals: [],
      };
      addShare(share);
      dirty.add(share.shareId);
      return { ok: true, share: shareView(share), token };
    },

    /** Ends a link and its guest sessions; its thread, or null without a live link. */
    revoke: (shareId: string): ThreadId | null => {
      const share = shares.get(shareId);
      if (share === undefined || !isLive(share, now())) return null;
      share.revokedAt = now();
      dirty.add(share.shareId);
      return share.threadId;
    },

    /** Ends every live link of a thread (archived, trashed, deleted). */
    revokeThread: (threadId: ThreadId): number => {
      const at = now();
      const live = liveSharesOf(threadId, at);
      for (const share of live) {
        share.revokedAt = at;
        dirty.add(share.shareId);
      }
      return live.length;
    },

    join: (
      token: string,
      rawName: string,
      joinOptions: GuestJoinOptions = {},
    ):
      | {
          readonly ok: true;
          readonly guestToken: string;
          readonly principal: GuestPrincipal;
        }
      | GuestRefusal => {
      const at = now();
      const shareId = shareByToken.find(token);
      const share = shareId === undefined ? undefined : shares.get(shareId);
      if (share === undefined) return recordFailedJoin(at) ?? refuse("unauthorized");
      const ended = endedReason(share, at);
      if (ended !== null) return recordFailedJoin(at) ?? refuse(ended);
      // Over a relay only a link made for it, and on a channel already bound, only its link.
      if (
        (joinOptions.relay === true && !share.relayAccess) ||
        (joinOptions.shareId !== undefined && joinOptions.shareId !== share.shareId)
      ) {
        return recordFailedJoin(at) ?? refuse("unauthorized");
      }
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
      addGuest(share, guest);
      dirty.add(share.shareId);
      touch(share, at);
      return { ok: true, guestToken, principal: principalOf(share, guest) };
    },

    /** The guest a guest token names, while its link is live and the guest not removed. */
    authenticate: (
      guestToken: string,
    ): { readonly ok: true; readonly principal: GuestPrincipal } | GuestRefusal => {
      const entry = guestByToken.find(guestToken);
      if (entry === undefined) return refuse("unauthorized");
      const share = shares.get(entry[0]);
      const guest = share?.guests.get(entry[1]);
      if (share === undefined || guest === undefined) return refuse("unauthorized");
      const at = now();
      const ended = endedReason(share, at);
      if (ended !== null) return refuse(ended);
      if (guest.removedAt !== null) return refuse("removed");
      guest.lastSeenAt = at;
      touch(share, at);
      return { ok: true, principal: principalOf(share, guest) };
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
      dirty.add(share.shareId);
      for (const proposal of share.proposals) {
        if (proposal.guestId === guestId && proposal.status === "pending") {
          proposal.status = "rejected";
          proposal.decidedAt = at;
        }
      }
      return share.threadId;
    },

    connect: (principal: GuestPrincipal) => {
      const share = shares.get(principal.shareId);
      const guest = share?.guests.get(principal.guestId);
      if (share === undefined || guest === undefined) return;
      guest.connections += 1;
      guest.lastSeenAt = now();
      touch(share, guest.lastSeenAt);
    },

    disconnect: (principal: GuestPrincipal) => {
      const share = shares.get(principal.shareId);
      const guest = share?.guests.get(principal.guestId);
      if (share === undefined || guest === undefined) return;
      guest.connections = Math.max(0, guest.connections - 1);
      guest.lastSeenAt = now();
      touch(share, guest.lastSeenAt);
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
