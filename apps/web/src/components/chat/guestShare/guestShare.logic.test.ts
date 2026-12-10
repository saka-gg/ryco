import { ThreadId } from "@ryco/contracts";
import {
  GUEST_SHARE_DEFAULT_TTL_MINUTES,
  GUEST_SHARE_MAX_TTL_MINUTES,
  GUEST_SHARE_MIN_TTL_MINUTES,
  type GuestShareThreadState,
  type GuestShareView,
} from "@ryco/contracts/guest-share";
import { describe, expect, it } from "vitest";

import { formatExpiresInLabel } from "~/timestampFormat";

import { guestShareBannerTitle, summarizeGuestShares } from "./guestShare.logic";
import {
  GUEST_SHARE_TTL_OPTIONS,
  guestShareLink,
  guestShareLinkDetail,
} from "./guestShareDialog.logic";

const THREAD = ThreadId.make("thread-1");

function share(overrides: Partial<GuestShareView> = {}): GuestShareView {
  return {
    shareId: "share-1",
    threadId: THREAD,
    createdAt: "2026-12-09T10:00:00.000Z",
    expiresAt: "2026-12-10T10:00:00.000Z",
    lastUsedAt: null,
    guests: [],
    proposals: [],
    ...overrides,
  };
}

const state = (shares: ReadonlyArray<GuestShareView>): GuestShareThreadState => ({
  threadId: THREAD,
  shares,
});

describe("guestShareLink", () => {
  it("puts the secret only in the fragment of the node's guest page", () => {
    const link = new URL(guestShareLink("https://node.example:3773/some/path?x=1", "tok_en-1"));
    expect(link.origin).toBe("https://node.example:3773");
    expect(link.pathname).toBe("/guest");
    expect(link.search).toBe("");
    expect(link.hash).toBe("#tok_en-1");
  });
});

describe("summarizeGuestShares", () => {
  it("says nothing without links", () => {
    expect(guestShareBannerTitle(summarizeGuestShares(null))).toBeNull();
    expect(guestShareBannerTitle(summarizeGuestShares(state([])))).toBeNull();
  });

  it("counts guests and watchers, and lists waiting messages oldest first", () => {
    const summary = summarizeGuestShares(
      state([
        share({
          guests: [
            {
              guestId: "g1",
              name: "Ada",
              joinedAt: "2026-12-09T10:01:00.000Z",
              lastSeenAt: "2026-12-09T10:05:00.000Z",
              connections: 2,
            },
            {
              guestId: "g2",
              name: "Bob",
              joinedAt: "2026-12-09T10:02:00.000Z",
              lastSeenAt: "2026-12-09T10:03:00.000Z",
              connections: 0,
            },
          ],
          proposals: [
            {
              proposalId: "p2",
              guestId: "g1",
              guestName: "Ada",
              text: "later",
              createdAt: "2026-12-09T10:04:00.000Z",
              status: "pending",
              decidedAt: null,
            },
            {
              proposalId: "p1",
              guestId: "g2",
              guestName: "Bob",
              text: "earlier",
              createdAt: "2026-12-09T10:03:00.000Z",
              status: "pending",
              decidedAt: null,
            },
            {
              proposalId: "p0",
              guestId: "g2",
              guestName: "Bob",
              text: "done",
              createdAt: "2026-12-09T10:02:30.000Z",
              status: "rejected",
              decidedAt: "2026-12-09T10:02:40.000Z",
            },
          ],
        }),
      ]),
    );
    expect(summary.guestCount).toBe(2);
    expect(summary.connectedCount).toBe(1);
    expect(summary.pending.map((entry) => entry.proposal.proposalId)).toEqual(["p1", "p2"]);
    expect(guestShareBannerTitle(summary)).toBe("2 guest messages are waiting for your approval");
  });

  it("names watchers, then links, when nothing waits", () => {
    expect(guestShareBannerTitle(summarizeGuestShares(state([share()])))).toBe(
      "This thread has a guest link",
    );
    expect(
      guestShareBannerTitle(
        summarizeGuestShares(
          state([
            share({
              guests: [
                {
                  guestId: "g1",
                  name: "Ada",
                  joinedAt: "2026-12-09T10:01:00.000Z",
                  lastSeenAt: "2026-12-09T10:05:00.000Z",
                  connections: 1,
                },
              ],
            }),
          ]),
        ),
      ),
    ).toBe("1 guest is watching this thread");
  });
});

describe("guestShareLinkDetail", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");

  it("says when a link was made, when it expires and that nobody used it yet", () => {
    expect(guestShareLinkDetail(share(), now)).toBe(
      `Created 2h ago · ${formatExpiresInLabel("2026-12-10T10:00:00.000Z", now)} · not used yet`,
    );
  });

  it("says when a guest last used it", () => {
    expect(guestShareLinkDetail(share({ lastUsedAt: "2026-12-09T11:55:00.000Z" }), now)).toMatch(
      / · last used 5m ago$/u,
    );
  });
});

describe("GUEST_SHARE_TTL_OPTIONS", () => {
  it("offers only lifetimes the node accepts, the default among them, and no 'never'", () => {
    for (const option of GUEST_SHARE_TTL_OPTIONS) {
      expect(option.minutes).toBeGreaterThanOrEqual(GUEST_SHARE_MIN_TTL_MINUTES);
      expect(option.minutes).toBeLessThanOrEqual(GUEST_SHARE_MAX_TTL_MINUTES);
    }
    expect(GUEST_SHARE_TTL_OPTIONS.map((option) => option.minutes)).toContain(
      GUEST_SHARE_DEFAULT_TTL_MINUTES,
    );
  });
});
