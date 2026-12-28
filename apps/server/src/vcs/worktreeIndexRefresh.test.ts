import { describe, expect, it } from "vite-plus/test";

import { indexRefreshDelayMs } from "./worktreeIndexRefresh.ts";

describe("indexRefreshDelayMs", () => {
  it("waits until the second after the index was written", () => {
    expect(indexRefreshDelayMs(5_300, 5_300)).toBe(720);
    expect(indexRefreshDelayMs(5_999, 5_999)).toBe(21);
    expect(indexRefreshDelayMs(5_000, 5_000)).toBe(1_020);
  });

  it("does not wait once that second has passed", () => {
    expect(indexRefreshDelayMs(5_300, 6_020)).toBe(0);
    expect(indexRefreshDelayMs(5_300, 90_000)).toBe(0);
  });

  it("does not wait for a clock that runs ahead", () => {
    expect(indexRefreshDelayMs(900_000, 5_000)).toBe(1_020);
  });
});
