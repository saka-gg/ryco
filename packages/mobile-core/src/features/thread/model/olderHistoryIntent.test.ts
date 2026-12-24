import { describe, expect, it } from "vite-plus/test";

import { olderHistoryRead } from "./olderHistoryIntent.ts";

describe("olderHistoryRead", () => {
  it("reads a screen's worth in the background when the layout reaches the start before any drag", () => {
    expect(olderHistoryRead("start-reached", false)).toEqual({
      priority: "speculative",
      limit: 30,
    });
  });

  it("serves the reader at once after a drag, or on a tap", () => {
    expect(olderHistoryRead("start-reached", true)).toEqual({ priority: "foreground", limit: 100 });
    expect(olderHistoryRead("tap", false)).toEqual({ priority: "foreground", limit: 100 });
  });
});
