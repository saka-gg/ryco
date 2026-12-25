import { describe, expect, it } from "vitest";

import {
  type CatchUpArm,
  type CatchUpCost,
  type ReconnectMeasurement,
  type WireFrame,
  classifyReconnectOutcome,
  costUntil,
  countFailedReconnects,
  findCrossovers,
  formatCrossoverTable,
  formatSummaryTable,
  median,
  rpcEnvelopes,
  summarize,
  sweepCrossovers,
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

describe("costUntil", () => {
  const frames = [
    // Before the reconnect's start: not its cost.
    frame(5, "down", [chunk("1")]),
    frame(10, "up", [{ tag: "Request", requestId: "1", method: "subscribe" }]),
    frame(100, "down", [chunk("1")]),
    frame(101, "up", [ack("1")]),
    frame(400, "down", [chunk("1")]),
    frame(401, "up", [ack("1")]),
    // Another stream's chunk is not this subscription's.
    frame(500, "down", [chunk("9")]),
    frame(900, "down", [chunk("1")]),
    frame(901, "up", [ack("1")]),
  ];
  const samples = [
    { atMs: 9, read: 1_000, written: 50 },
    { atMs: 90, read: 1_400, written: 80 },
    { atMs: 301, read: 1_500, written: 90 },
    { atMs: 390, read: 3_000, written: 90 },
    { atMs: 499, read: 3_100, written: 99 },
    { atMs: 890, read: 9_000, written: 99 },
  ];
  const at = (untilMs: number) =>
    costUntil({ frames, samples, startedAt: 10, untilMs, subscriptionId: "1" });

  it("counts bytes, chunks and acknowledged waits from the start up to one moment", () => {
    expect(at(450)).toEqual({
      downWireBytes: 2_000,
      upWireBytes: 40,
      downPayloadBytes: 200,
      chunks: 2,
      ackRoundTrips: 1,
      ackWaitMs: 299,
      ackFirstByteMs: 200,
      historyRequests: 0,
      historyPages: 0,
      historyMs: 0,
    });
  });

  it("does not count the acknowledgement of the last chunk as a wait", () => {
    expect(at(2_000)).toMatchObject({
      downWireBytes: 8_000,
      chunks: 3,
      ackRoundTrips: 2,
      ackWaitMs: 299 + 499,
      // The other stream's bytes at 499 are not the awaited chunk's.
      ackFirstByteMs: 200 + 489,
    });
  });

  it("finds the first byte of a chunk that came in one read with another stream's message", () => {
    const cost = costUntil({
      frames: [
        frame(10, "down", [chunk("1")]),
        frame(100, "up", [ack("1")]),
        frame(200, "down", [chunk("9")]),
        frame(201, "down", [chunk("1")]),
        frame(8_001, "down", [chunk("9")]),
      ],
      // The meter samples a read before its messages are handled.
      samples: [
        { atMs: 9, read: 100, written: 10 },
        { atMs: 101, read: 100, written: 20 },
        { atMs: 199, read: 500, written: 20 },
        { atMs: 8_000, read: 900, written: 20 },
      ],
      startedAt: 0,
      untilMs: 9_000,
      subscriptionId: "1",
    });
    expect(cost).toMatchObject({ ackRoundTrips: 1, ackWaitMs: 101, ackFirstByteMs: 99 });
  });

  it("costs nothing before any byte arrived", () => {
    expect(at(50)).toMatchObject({ downWireBytes: 0, chunks: 0, ackRoundTrips: 0 });
  });

  it("tells history pages answered by then from those only asked for", () => {
    const request = (requestId: string) => ({
      tag: "Request",
      requestId,
      method: "orchestration.getThreadHistoryPage",
    });
    const cost = costUntil({
      frames: [
        frame(0, "up", [request("5")]),
        frame(300, "down", [{ tag: "Exit", requestId: "5", method: null }]),
        frame(301, "up", [request("6")]),
      ],
      samples: [],
      startedAt: 0,
      untilMs: 1_000,
      subscriptionId: "1",
    });
    expect(cost).toMatchObject({ historyRequests: 2, historyPages: 1, historyMs: 300 });
  });
});

const cost = (downWireBytes: number): CatchUpCost => ({
  downWireBytes,
  upWireBytes: 0,
  downPayloadBytes: 0,
  chunks: 1,
  ackRoundTrips: 0,
  ackWaitMs: 0,
  ackFirstByteMs: 0,
  historyRequests: 0,
  historyPages: 0,
  historyMs: 0,
});
const measurement = (
  scenario: string,
  arm: CatchUpArm,
  repetition: number,
  currentMs: number | null,
  bytes: number,
): ReconnectMeasurement => ({
  scenario,
  transport: "direct",
  arm,
  repetition,
  cycle: 1,
  appendedEvents: 40,
  appendedPayloadBytes: 1_000,
  head: arm === "replay" ? "resumed" : "snapshot",
  replayedEvents: 0,
  firstContentMs: currentMs,
  currentMs,
  settledMs: currentMs,
  firstContent: currentMs === null ? null : cost(bytes),
  current: currentMs === null ? null : cost(bytes),
  throughWindow: cost(bytes),
  settled: currentMs === null ? null : cost(bytes),
  shellPayloadBytes: 0,
  cutAfterMs: null,
  ...classifyReconnectOutcome({
    error: currentMs === null ? "ping timeout" : null,
    intentionallyInterrupted: false,
    currentMs,
    settledMs: currentMs,
  }),
});

describe("classifyReconnectOutcome", () => {
  const complete = {
    error: null,
    intentionallyInterrupted: false,
    currentMs: 100,
    settledMs: 150,
  };

  it("counts a reconnect only after both required milestones", () => {
    expect(classifyReconnectOutcome(complete)).toEqual({ outcome: "completed", error: null });
    for (const milestones of [
      { currentMs: null, settledMs: null },
      { currentMs: 100, settledMs: null },
      { currentMs: null, settledMs: 150 },
    ]) {
      expect(classifyReconnectOutcome({ ...complete, ...milestones })).toMatchObject({
        outcome: "failed",
        error: expect.stringContaining("before catch-up and backfill completed"),
      });
    }
  });

  it("separates deliberate cuts from unexpected failures", () => {
    const cut = { ...complete, intentionallyInterrupted: true, currentMs: null, settledMs: null };
    expect(classifyReconnectOutcome(cut)).toEqual({ outcome: "interrupted", error: null });
    expect(classifyReconnectOutcome({ ...cut, error: "stream ended early" })).toEqual({
      outcome: "failed",
      error: "stream ended early",
    });
    expect(
      countFailedReconnects([
        classifyReconnectOutcome(complete),
        classifyReconnectOutcome(cut),
        classifyReconnectOutcome({ ...complete, settledMs: null }),
      ]),
    ).toBe(1);
  });
});

describe("summarize", () => {
  it("takes medians over repetitions and keeps failed runs out of the milestones", () => {
    const [summary, ...rest] = summarize(
      [
        measurement("a", "replay", 1, 100, 10),
        measurement("a", "replay", 2, 40_000, 30),
        measurement("a", "replay", 3, null, 20),
      ],
      30_000,
    );
    expect(rest).toEqual([]);
    expect(summary).toMatchObject({
      runs: 3,
      failedRuns: 1,
      error: "ping timeout",
      currentMs: { median: 20_050, min: 100, max: 40_000 },
      windowWireBytes: { median: 20, min: 10, max: 30 },
      currentWithinWindow: 1,
    });
    expect(formatSummaryTable([summary!])).toContain("1 / 3: ping timeout");
  });

  it("reports intentional interruption separately from failure", () => {
    const cut = {
      ...measurement("cut", "replay", 1, null, 20),
      cutAfterMs: 4_000,
      ...classifyReconnectOutcome({
        error: null,
        intentionallyInterrupted: true,
        currentMs: null,
        settledMs: null,
      }),
    };
    const [summary] = summarize([cut], 30_000);
    expect(summary).toMatchObject({ failedRuns: 0, interruptedRuns: 1, currentWithinWindow: 0 });
  });

  it("has no median of nothing", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
  });
});

describe("findCrossovers", () => {
  it("interpolates between the last clear win of one arm and the first of the other", () => {
    expect(
      findCrossovers([
        { x: 100, replay: 10, window: 50 },
        { x: 200, replay: 90, window: 50 },
        { x: 300, replay: 200, window: 60 },
      ]),
    ).toEqual([{ cheaperAbove: "window", lower: 100, upper: 200, estimate: 150 }]);
  });

  it("does not call a tie, or a tie on one side only, a crossover", () => {
    expect(
      findCrossovers([
        { x: 1, replay: 10, window: 20 },
        { x: 2, replay: 100, window: 99 },
      ]),
    ).toEqual([]);
    // The bracket skips the tie: it names the points where an arm clearly won.
    expect(
      findCrossovers([
        { x: 1, replay: 10, window: 20 },
        { x: 2, replay: 100, window: 99 },
        { x: 3, replay: 40, window: 30 },
      ]),
    ).toEqual([{ cheaperAbove: "window", lower: 1, upper: 3, estimate: 2 }]);
  });

  it("reports every change of the cheaper arm", () => {
    const arms = findCrossovers([
      { x: 1, replay: 10, window: 20 },
      { x: 2, replay: 30, window: 20 },
      { x: 3, replay: 10, window: 20 },
    ]).map((crossover) => crossover.cheaperAbove);
    expect(arms).toEqual(["window", "replay"]);
  });
});

describe("sweepCrossovers", () => {
  it("pairs the arms per scenario and leaves out points an arm never reached", () => {
    const summaries = summarize(
      [
        measurement("small", "replay", 1, 100, 10),
        measurement("small", "window", 1, 200, 50),
        measurement("large", "replay", 1, 900, 500),
        measurement("large", "window", 1, 400, 90),
        measurement("huge", "replay", 1, 9_000, 5_000),
        measurement("huge", "window", 1, null, 90),
      ],
      30_000,
    );
    const results = sweepCrossovers(
      {
        name: "size",
        unit: "characters",
        points: [
          { scenario: "small", x: 10 },
          { scenario: "large", x: 100 },
          { scenario: "huge", x: 1_000 },
        ],
      },
      summaries,
    );
    const current = results.find((result) => result.metric === "currentMs");
    expect(current?.points.map((point) => point.x)).toEqual([10, 100]);
    expect(current?.crossovers).toMatchObject([{ cheaperAbove: "window", lower: 10, upper: 100 }]);
    // Bytes through the window exist for failed runs too.
    expect(results.find((result) => result.metric === "windowWireBytes")?.points).toHaveLength(3);
    expect(formatCrossoverTable(results)).toContain("window cheaper above ~");
  });
});
