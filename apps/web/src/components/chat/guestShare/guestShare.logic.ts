import type {
  GuestShareProposal,
  GuestShareThreadState,
  GuestShareView,
} from "@ryco/contracts/guest-share";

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
