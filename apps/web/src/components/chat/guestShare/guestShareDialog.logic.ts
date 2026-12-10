/**
 * What only the share dialog needs. It loads with the dialog, not with the chat view that holds
 * the banner (`guestShare.logic.ts`).
 */
import {
  GUEST_SHARE_DEFAULT_TTL_MINUTES,
  GUEST_SHARE_MAX_TTL_MINUTES,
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
