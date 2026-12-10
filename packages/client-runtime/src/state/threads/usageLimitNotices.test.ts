import { describe, expect, it } from "vite-plus/test";

import { usageLimitBannerNotice, usageLimitNoticePresentation } from "./usageLimitNotices.ts";

describe("usageLimitNoticePresentation", () => {
  it("shows every notice in full while warnings are on", () => {
    expect(usageLimitNoticePresentation("limit-reached", true)).toBe("full");
    expect(usageLimitNoticePresentation("limit-reset", true)).toBe("full");
    expect(usageLimitNoticePresentation("new-thread-fallback", true)).toBe("full");
  });

  it("hides warnings but still explains a limit that stops the thread", () => {
    expect(usageLimitNoticePresentation("limit-reached", false)).toBe("compact");
    expect(usageLimitNoticePresentation("limit-reset", false)).toBe("hidden");
    expect(usageLimitNoticePresentation("new-thread-fallback", false)).toBe("hidden");
  });

  it("maps a banner's phase to its notice", () => {
    expect(usageLimitBannerNotice("limited")).toBe("limit-reached");
    expect(usageLimitBannerNotice("reset")).toBe("limit-reset");
  });
});
