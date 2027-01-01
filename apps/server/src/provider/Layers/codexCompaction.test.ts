import {
  EventId,
  ProviderDriverKind,
  type ProviderRuntimeEvent,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeCodexCompactionTracker } from "./codexCompaction.ts";

const turn = TurnId.make("turn-1");
let sequence = 0;

const base = (seconds: number, turnId: TurnId | undefined = turn) => ({
  eventId: EventId.make(`e${++sequence}`),
  provider: ProviderDriverKind.make("codex"),
  threadId: ThreadId.make("thread-1"),
  createdAt: `2026-12-31T00:00:0${seconds}.000Z`,
  ...(turnId !== undefined ? { turnId } : {}),
});
const usage = (seconds: number, usedTokens: number, turnId = turn): ProviderRuntimeEvent => ({
  ...base(seconds, turnId),
  type: "thread.token-usage.updated",
  payload: { usage: { usedTokens } },
});
const state = (
  seconds: number,
  value: "compacting" | "compacted",
  id?: string,
): ProviderRuntimeEvent => ({
  ...base(seconds),
  type: "thread.state.changed",
  payload: { state: value, ...(id !== undefined ? { compaction: { id } } : {}) },
});
const turnEnd = (seconds: number): ProviderRuntimeEvent => ({
  ...base(seconds),
  type: "turn.completed",
  payload: { state: "completed" },
});

function run(events: ReadonlyArray<ProviderRuntimeEvent>, requested = false) {
  const tracker = makeCodexCompactionTracker(() => requested);
  const out = events.flatMap((event) => tracker.annotate([event]));
  return {
    out,
    reports: out.flatMap((event) =>
      event.type === "thread.state.changed" ? [{ ...event.payload, at: event.createdAt }] : [],
    ),
  };
}

const compactedAt2 = {
  state: "compacted",
  at: "2026-12-31T00:00:02.000Z",
  compaction: {
    id: "i1",
    trigger: "auto",
    tokensBefore: 200_000,
    tokensAfter: 30_000,
    durationMs: 1_000,
  },
};

describe("makeCodexCompactionTracker", () => {
  it("completes a compaction whose new size arrives first, and drops thread/compacted", () => {
    const { reports } = run([
      usage(0, 200_000),
      state(1, "compacting", "i1"),
      // The summary request's own usage is as large as what it read.
      usage(1, 201_000),
      usage(1, 30_000),
      state(2, "compacted", "i1"),
      state(2, "compacted"),
      turnEnd(3),
    ]);
    expect(reports).toEqual([
      {
        state: "compacting",
        at: "2026-12-31T00:00:01.000Z",
        compaction: { id: "i1", tokensBefore: 200_000 },
      },
      compactedAt2,
    ]);
  });

  it("repeats the report in its place when the new size arrives later in the turn", () => {
    const { reports, out } = run([
      usage(0, 200_000),
      state(1, "compacting", "i1"),
      state(2, "compacted", "i1"),
      usage(3, 30_000),
      usage(4, 35_000),
    ]);
    expect(reports).toHaveLength(3);
    expect(reports[1]?.compaction).not.toHaveProperty("tokensAfter");
    expect(reports[2]).toEqual(compactedAt2);
    expect(new Set(out.map((event) => event.eventId)).size).toBe(out.length);
  });

  it("takes no later turn's usage as the size after", () => {
    const { reports } = run([
      usage(0, 200_000),
      state(1, "compacting", "i1"),
      state(2, "compacted", "i1"),
      usage(3, 30_000, TurnId.make("turn-2")),
    ]);
    expect(reports).toHaveLength(2);
  });

  it("names a compaction the user asked for", () => {
    const { reports } = run([state(1, "compacting", "i1"), state(2, "compacted", "i1")], true);
    expect(reports.map((report) => report.compaction?.trigger)).toEqual(["manual", "manual"]);
  });

  it("reports thread/compacted by itself for a Codex without items", () => {
    const only = state(2, "compacted");
    const { reports } = run([usage(0, 200_000), only]);
    expect(reports).toMatchObject([
      { state: "compacted", compaction: { id: only.eventId, tokensBefore: 200_000 } },
    ]);
  });

  it("fails a compaction its turn left open, before the turn ends", () => {
    const { out } = run([state(1, "compacting", "i1"), turnEnd(3), turnEnd(4)]);
    expect(
      out.map((event) =>
        event.type === "thread.state.changed" ? event.payload.state : event.type,
      ),
    ).toEqual(["compacting", "compaction-failed", "turn.completed", "turn.completed"]);
    expect(out[1]).toMatchObject({
      createdAt: "2026-12-31T00:00:03.000Z",
      turnId: turn,
      payload: { compaction: { id: "i1" } },
    });
  });
});
