import {
  GUEST_SHARE_DEFAULT_TTL_MINUTES,
  GUEST_SHARE_MAX_TTL_MINUTES,
  type GuestShareProposal,
  type GuestShareThreadState,
  type GuestShareView,
} from "@ryco/contracts/guest-share";

import { formatExpiresInLabel, formatRelativeTimeLabel } from "~/timestampFormat";

/** The link lifetimes the share dialog offers, in minutes. */
export const GUEST_SHARE_TTL_OPTIONS: ReadonlyArray<{
  readonly minutes: number;
  readonly label: string;
}> = [
  { minutes: 60, label: "1 hour" },
  { minutes: 8 * 60, label: "8 hours" },
  { minutes: GUEST_SHARE_DEFAULT_TTL_MINUTES, label: "1 day" },
  { minutes: 7 * 24 * 60, label: "7 days" },
  { minutes: GUEST_SHARE_MAX_TTL_MINUTES, label: "30 days" },
];

/**
 * One link's line in the owner's list: when it was made, when it expires, and when a guest last
 * used it.
 */
export function guestShareLinkDetail(share: GuestShareView, nowMs: number = Date.now()): string {
  return [
    `Created ${formatRelativeTimeLabel(share.createdAt, nowMs)}`,
    formatExpiresInLabel(share.expiresAt, nowMs),
    share.lastUsedAt === null
      ? "not used yet"
      : `last used ${formatRelativeTimeLabel(share.lastUsedAt, nowMs)}`,
  ].join(" · ");
}

export interface GuestShareSummary {
  readonly linkCount: number;
  readonly guestCount: number;
  /** Guests with an open view of the thread right now. */
  readonly connectedCount: number;
  readonly pending: ReadonlyArray<{
    readonly share: GuestShareView;
    readonly proposal: GuestShareProposal;
  }>;
}

const EMPTY_SUMMARY: GuestShareSummary = {
  linkCount: 0,
  guestCount: 0,
  connectedCount: 0,
  pending: [],
};

/** What the owner's banner says about a thread's sharing; oldest waiting message first. */
export function summarizeGuestShares(state: GuestShareThreadState | null): GuestShareSummary {
  if (state === null || state.shares.length === 0) return EMPTY_SUMMARY;
  let guestCount = 0;
  let connectedCount = 0;
  const pending: Array<{ share: GuestShareView; proposal: GuestShareProposal }> = [];
  for (const share of state.shares) {
    guestCount += share.guests.length;
    for (const guest of share.guests) if (guest.connections > 0) connectedCount += 1;
    for (const proposal of share.proposals)
      if (proposal.status === "pending") pending.push({ share, proposal });
  }
  pending.sort((a, b) => a.proposal.createdAt.localeCompare(b.proposal.createdAt));
  return { linkCount: state.shares.length, guestCount, connectedCount, pending };
}

/**
 * The link a guest opens: the node's own guest page with the secret in the
 * fragment, which browsers never send to a server, proxy or referrer; the page
 * takes it out of the address bar as it loads.
 */
export function guestShareLink(nodeHttpBaseUrl: string, token: string): string {
  const url = new URL(nodeHttpBaseUrl);
  url.pathname = "/guest";
  url.search = "";
  url.hash = token;
  return url.toString();
}

/** The banner's one line, or null when nothing is shared. */
export function guestShareBannerTitle(summary: GuestShareSummary): string | null {
  if (summary.linkCount === 0) return null;
  const waiting = summary.pending.length;
  if (waiting > 0)
    return waiting === 1
      ? `A guest message is waiting for your approval`
      : `${waiting} guest messages are waiting for your approval`;
  if (summary.connectedCount > 0)
    return summary.connectedCount === 1
      ? "1 guest is watching this thread"
      : `${summary.connectedCount} guests are watching this thread`;
  return summary.linkCount === 1
    ? "This thread has a guest link"
    : `This thread has ${summary.linkCount} guest links`;
}
