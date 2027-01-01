import { TurnId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeClaudeCompactionTracker } from "./ClaudeAdapter.compaction.ts";

const turnId = TurnId.make("turn-1");
const start = { createdAt: "2026-12-31T00:00:00.000Z", turnId };
const end = { createdAt: "2026-12-31T00:00:04.000Z", turnId };
const boundary = {
  type: "system",
  subtype: "compact_boundary",
  compact_metadata: {
    trigger: "auto",
    pre_tokens: 168_012,
    post_tokens: 41_999.6,
    duration_ms: 3_200,
    preserved_messages: { uuids: ["a", "b"] },
  },
};
const details = {
  id: "c1",
  trigger: "auto",
  tokensBefore: 168_012,
  tokensAfter: 42_000,
  durationMs: 3_200,
  keptMessages: 2,
};

describe("makeClaudeCompactionTracker", () => {
  it("reports one compaction under one id, with the hook's summary read before the boundary", () => {
    const tracker = makeClaudeCompactionTracker();
    expect(tracker.started("c1", start)).toEqual({
      ...start,
      payload: { state: "compacting", compaction: { id: "c1" } },
    });
    // The status repeats while it compacts.
    expect(tracker.started("c2", end)).toBeUndefined();
    expect(tracker.summarized("<summary>Goal</summary>")).toBeUndefined();
    expect(tracker.bounded("c3", end, boundary)).toEqual({
      ...end,
      payload: {
        state: "compacted",
        compaction: { ...details, summary: "Goal" },
        detail: boundary,
      },
    });
    expect(tracker.failed(end)).toBeUndefined();
  });

  it("repeats the boundary's report, in its place, when the summary is read after it", () => {
    const tracker = makeClaudeCompactionTracker();
    tracker.started("c1", start);
    tracker.bounded("c3", end, boundary);
    expect(tracker.summarized("Goal")).toEqual({
      ...end,
      payload: {
        state: "compacted",
        compaction: { ...details, summary: "Goal" },
        detail: boundary,
      },
    });
  });

  it("reports a boundary that never said it started, and one without sizes", () => {
    const tracker = makeClaudeCompactionTracker();
    expect(tracker.bounded("c3", end, { subtype: "compact_boundary" }).payload).toMatchObject({
      state: "compacted",
      compaction: { id: "c3" },
    });
  });

  it("measures a compaction Claude gave no duration for", () => {
    const tracker = makeClaudeCompactionTracker();
    tracker.started("c1", start);
    expect(tracker.bounded("c3", end, {}).payload.compaction).toEqual({
      id: "c1",
      durationMs: 4_000,
    });
  });

  it("fails an open compaction once, and never carries its summary into the next one", () => {
    const tracker = makeClaudeCompactionTracker();
    tracker.started("c1", start);
    tracker.summarized("stale");
    expect(tracker.failed(end, "Conversation too long")).toEqual({
      ...end,
      payload: {
        state: "compaction-failed",
        compaction: { id: "c1" },
        detail: { error: "Conversation too long" },
      },
    });
    expect(tracker.failed(end)).toBeUndefined();
    tracker.started("c4", end);
    expect(tracker.bounded("c5", end, boundary).payload.compaction).toEqual({
      ...details,
      id: "c4",
    });
  });
});
