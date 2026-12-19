import { describe, expect, it } from "vitest";

import {
  type ReconnectMeasurement,
  type WireFrame,
  compareArms,
  formatComparisonTable,
  formatMeasurementsTable,
  intervalCost,
  rpcEnvelopes,
} from "./reconnectCatchUpModel.ts";

const frame = (
  atMs: number,
  direction: WireFrame["direction"],
  envelopes: WireFrame["envelopes"],
  payloadBytes = 100,
): WireFrame => ({ atMs, direction, payloadBytes, envelopes });
const chunk = (requestId: string) => ({ tag: "Chunk", requestId, method: null });
const ack = (requestId: string) => ({ tag: "Ack", requestId, method: null });

describe("rpcEnvelopes", () => {
  it("reads requests, chunks and acks, one message or a batch", () => {
    expect(
      rpcEnvelopes(
        JSON.stringify({ _tag: "Request", id: "7", tag: "orchestration.getThreadHistoryPage" }),
      ),
    ).toEqual([{ tag: "Request", requestId: "7", method: "orchestration.getThreadHistoryPage" }]);
    expect(
      rpcEnvelopes(
        JSON.stringify([
          { _tag: "Chunk", requestId: "3", values: [] },
          { _tag: "Exit", requestId: "4" },
        ]),
      ),
    ).toEqual([
      { tag: "Chunk", requestId: "3", method: null },
      { tag: "Exit", requestId: "4", method: null },
    ]);
  });

  it("ignores what is not an RPC envelope", () => {
    expect(rpcEnvelopes("not json")).toEqual([]);
    expect(rpcEnvelopes(JSON.stringify([1, { kind: "x" }]))).toEqual([]);
  });
});

describe("intervalCost", () => {
  it("counts the subscription's chunks and the acknowledged round trips between them", () => {
    const frames = [
      frame(0, "up", [{ tag: "Request", requestId: "1", method: "subscribe" }]),
      frame(100, "down", [chunk("1")]),
      frame(101, "up", [ack("1")]),
      frame(400, "down", [chunk("1")]),
      frame(401, "up", [ack("1")]),
      frame(650, "down", [chunk("1")]),
      // Another stream's chunk is not this subscription's.
      frame(700, "down", [chunk("9")]),
      // Outside the interval.
      frame(2_000, "down", [chunk("1")]),
    ];
    const cost = intervalCost({
      frames,
      fromMs: 0,
      toMs: 1_000,
      subscriptionId: "1",
      downWireBytes: 5_000,
      upWireBytes: 300,
    });
    expect(cost).toEqual({
      downWireBytes: 5_000,
      upWireBytes: 300,
      downPayloadBytes: 400,
      chunks: 3,
      ackRoundTrips: 2,
      ackWaitMs: 299 + 249,
      historyRequests: 0,
      historyMs: 0,
    });
  });

  it("times history page requests to their exits", () => {
    const method = "orchestration.getThreadHistoryPage";
    const frames = [
      frame(10, "up", [{ tag: "Request", requestId: "5", method }]),
      frame(12, "up", [{ tag: "Request", requestId: "6", method }]),
      frame(310, "down", [{ tag: "Exit", requestId: "5", method: null }]),
      frame(512, "down", [{ tag: "Exit", requestId: "6", method: null }]),
    ];
    const cost = intervalCost({
      frames,
      fromMs: 0,
      toMs: 1_000,
      subscriptionId: "1",
      downWireBytes: 0,
      upWireBytes: 0,
    });
    expect(cost.historyRequests).toBe(2);
    expect(cost.historyMs).toBe(300 + 500);
  });
});

const zero = intervalCost({
  frames: [],
  fromMs: 0,
  toMs: 0,
  subscriptionId: null,
  downWireBytes: 0,
  upWireBytes: 0,
});
const measurement = (
  arm: ReconnectMeasurement["arm"],
  firstViewBytes: number,
  followBytes: number,
  currentMs: number,
): ReconnectMeasurement => ({
  scenario: "large-messages-40",
  arm,
  cycle: 1,
  appendedEvents: 40,
  appendedPayloadBytes: 1_600_000,
  head: arm === "replay" ? "resumed" : "snapshot",
  replayedEvents: arm === "replay" ? 40 : 0,
  headMs: 200,
  currentMs,
  firstView: { ...zero, downWireBytes: firstViewBytes },
  follow: { ...zero, downWireBytes: followBytes },
  followWindowMs: 3_000,
  followError: null,
});

describe("compareArms", () => {
  it("relates replay to window on first-view and follow-window bytes", () => {
    const rows = [
      measurement("replay", 1_600_000, 0, 26_000),
      measurement("window", 100_000, 60_000, 2_000),
    ];
    expect(compareArms(rows)).toEqual([
      {
        scenario: "large-messages-40",
        cycle: 1,
        firstViewBytesRatio: 16,
        totalBytesRatio: 10,
        replayCurrentMs: 26_000,
        windowCurrentMs: 2_000,
      },
    ]);
    expect(formatComparisonTable(compareArms(rows))).toContain(
      "| large-messages-40 | 1 | 16.00 | 10.00 | 26000 / 2000 |",
    );
    expect(formatMeasurementsTable(rows).split("\n")).toHaveLength(4);
  });
});
