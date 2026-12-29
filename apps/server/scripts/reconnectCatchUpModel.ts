/**
 * Pure accounting for `measure-reconnect-catch-up.ts`: what one reconnect of a phone-shaped
 * thread client cost on the wire up to each milestone (first missed content, caught up, a fixed
 * 30 s, settled), medians over repetitions, where a payload sweep crosses over between replay
 * and window, and the Markdown tables of both.
 *
 * @module reconnectCatchUpModel
 */

/** One WebSocket message as the measuring socket saw it. */
export interface WireFrame {
  readonly atMs: number;
  readonly direction: "down" | "up";
  /** Bytes of the RPC message itself, after decryption and inflation. */
  readonly payloadBytes: number;
  /** RPC envelopes in the message: `Chunk`, `Exit`, `Ack`, `Request`, `Ping`, … */
  readonly envelopes: ReadonlyArray<RpcEnvelope>;
}

export interface RpcEnvelope {
  readonly tag: string;
  /** `requestId` of a response or ack, `id` of a request. */
  readonly requestId: string | null;
  /** The RPC method of a request. */
  readonly method: string | null;
}

/**
 * The envelopes of one JSON-serialized RPC message (`RpcSerialization.layerJson` sends one
 * message or an array of them per WebSocket message). Not JSON, or not an envelope: none.
 */
export function rpcEnvelopes(text: string): ReadonlyArray<RpcEnvelope> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const envelopes: RpcEnvelope[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record._tag !== "string") continue;
    const requestId =
      typeof record.requestId === "string" || typeof record.requestId === "number"
        ? String(record.requestId)
        : record._tag === "Request" &&
            (typeof record.id === "string" || typeof record.id === "number")
          ? String(record.id)
          : null;
    envelopes.push({
      tag: record._tag,
      requestId,
      method: record._tag === "Request" && typeof record.tag === "string" ? record.tag : null,
    });
  }
  return envelopes;
}

/** The client socket's cumulative TCP byte counters at one moment. */
export interface WireSample {
  readonly atMs: number;
  readonly read: number;
  readonly written: number;
}

/** What one reconnect cost from its start (the first subscribe call) up to one moment. */
export interface CatchUpCost {
  /** TCP payload bytes the client read (WebSocket framing, encryption, compression included). */
  readonly downWireBytes: number;
  /** TCP payload bytes the client wrote. */
  readonly upWireBytes: number;
  /** RPC JSON bytes received, after decryption and inflation. */
  readonly downPayloadBytes: number;
  /** Stream chunks received for the measured thread subscription. */
  readonly chunks: number;
  /**
   * Acknowledged round trips the thread subscription waited on: the server sends a stream's
   * next chunk only after the client acknowledged the previous one.
   */
  readonly ackRoundTrips: number;
  /** Acknowledgement sent to the next chunk complete, summed. Includes that chunk's transfer. */
  readonly ackWaitMs: number;
  /**
   * Acknowledgement sent to the first byte of the next chunk, summed: the part of `ackWaitMs`
   * that is the round trip rather than the chunk's own transfer.
   */
  readonly ackFirstByteMs: number;
  /** Older-history page requests sent, answered, and the answered ones' summed latency. */
  readonly historyRequests: number;
  readonly historyPages: number;
  readonly historyMs: number;
}

export const HISTORY_PAGE_METHOD = "orchestration.getThreadHistoryPage";

/**
 * The cost of a reconnect that started at `startedAt`, up to and including `untilMs` (same
 * clock). `subscriptionId` names the measured thread stream's request. Samples and frames are
 * in time order; the first sample at or before the start is the zero point.
 */
export function costUntil(input: {
  readonly frames: ReadonlyArray<WireFrame>;
  readonly samples: ReadonlyArray<WireSample>;
  readonly startedAt: number;
  readonly untilMs: number;
  readonly subscriptionId: string | null;
}): CatchUpCost {
  const { startedAt, untilMs, subscriptionId } = input;
  let base: WireSample = { atMs: startedAt, read: 0, written: 0 };
  let last: WireSample | null = null;
  for (const sample of input.samples) {
    if (sample.atMs <= startedAt) base = sample;
    else if (sample.atMs <= untilMs) last = sample;
    else break;
  }
  let downPayloadBytes = 0;
  let chunks = 0;
  let ackRoundTrips = 0;
  let ackWaitMs = 0;
  let pendingAckAt: number | null = null;
  /** Since the pending ack, when the last message that was not the awaited chunk completed. */
  let otherAt = 0;
  const waits: AckWait[] = [];
  const historyRequestAt = new Map<string, number>();
  let historyRequests = 0;
  let historyPages = 0;
  let historyMs = 0;
  for (const frame of input.frames) {
    if (frame.atMs < startedAt) continue;
    if (frame.atMs > untilMs) break;
    if (frame.direction === "down") downPayloadBytes += frame.payloadBytes;
    for (const envelope of frame.envelopes) {
      if (frame.direction === "up") {
        if (envelope.tag === "Ack" && envelope.requestId === subscriptionId) {
          pendingAckAt = frame.atMs;
          otherAt = frame.atMs;
        } else if (envelope.method === HISTORY_PAGE_METHOD && envelope.requestId !== null) {
          historyRequests += 1;
          historyRequestAt.set(envelope.requestId, frame.atMs);
        }
        continue;
      }
      if (envelope.tag === "Chunk" && envelope.requestId === subscriptionId) {
        chunks += 1;
        // The last chunk's acknowledgement is not a wait: nothing was left to send.
        if (pendingAckAt !== null) {
          ackRoundTrips += 1;
          ackWaitMs += frame.atMs - pendingAckAt;
          waits.push({ ackAt: pendingAckAt, otherAt, chunkAt: frame.atMs });
          pendingAckAt = null;
        }
        continue;
      }
      otherAt = frame.atMs;
      if (envelope.tag === "Exit" && envelope.requestId !== null) {
        const requestedAt = historyRequestAt.get(envelope.requestId);
        if (requestedAt !== undefined) {
          historyPages += 1;
          historyMs += frame.atMs - requestedAt;
          historyRequestAt.delete(envelope.requestId);
        }
      }
    }
  }
  return {
    downWireBytes: (last ?? base).read - base.read,
    upWireBytes: (last ?? base).written - base.written,
    downPayloadBytes,
    chunks,
    ackRoundTrips,
    ackWaitMs: Math.round(ackWaitMs),
    ackFirstByteMs: Math.round(firstByteWaits(waits, input.samples)),
    historyRequests,
    historyPages,
    historyMs: Math.round(historyMs),
  };
}

interface AckWait {
  readonly ackAt: number;
  /** The last message before the awaited chunk completed, or the ack. */
  readonly otherAt: number;
  /** The awaited chunk completed. */
  readonly chunkAt: number;
}

/**
 * Per wait, the time from the ack to the first bytes that arrived after `otherAt`, summed. A read
 * is sampled before its messages are handled, so when the other message and the whole chunk came
 * in one read, no read follows `otherAt` before the chunk: that last read was its first byte.
 */
function firstByteWaits(waits: ReadonlyArray<AckWait>, samples: ReadonlyArray<WireSample>): number {
  let total = 0;
  let index = 0;
  let read = 0;
  for (const { ackAt, otherAt, chunkAt } of waits) {
    let firstByteAt: number | null = null;
    for (; index < samples.length && samples[index]!.atMs <= chunkAt; index += 1) {
      const sample = samples[index]!;
      // Only a write moved the other counter.
      if (sample.read <= read) continue;
      read = sample.read;
      if (sample.atMs <= ackAt) continue;
      if (firstByteAt === null || firstByteAt <= otherAt) firstByteAt = sample.atMs;
    }
    total += (firstByteAt ?? chunkAt) - ackAt;
  }
  return total;
}

/** How the client caught up: from the event log, or from a fresh bounded window. */
export type CatchUpArm = "replay" | "window";

/**
 * How RPC messages travelled over the shaped link. `direct`: the phone's plain WebSocket.
 * `direct-deflate`: the same with permessage-deflate, as desktop and browser sockets have it.
 * `relay`: compressed, padded, encrypted and framed by the relay's production modules, with no
 * Hub in between (`reconnectRelayCarrier.ts`).
 */
export type CatchUpTransport = "direct" | "direct-deflate" | "relay";

export type ReconnectOutcome = "completed" | "interrupted" | "failed";

/** Unexpected errors take precedence over a planned interruption. */
export function classifyReconnectOutcome(input: {
  readonly error: string | null;
  readonly intentionallyInterrupted: boolean;
  readonly currentMs: number | null;
  readonly settledMs: number | null;
}): { readonly outcome: ReconnectOutcome; readonly error: string | null } {
  if (input.error !== null) return { outcome: "failed", error: input.error };
  if (input.intentionallyInterrupted) return { outcome: "interrupted", error: null };
  if (input.currentMs === null || input.settledMs === null) {
    return { outcome: "failed", error: "Reconnect ended before catch-up and backfill completed" };
  }
  return { outcome: "completed", error: null };
}

export function countFailedReconnects(
  rows: ReadonlyArray<Pick<ReconnectMeasurement, "outcome">>,
): number {
  return rows.filter((row) => row.outcome === "failed").length;
}

/** One reconnect of one arm. Times are from the first subscribe call, null when never reached. */
export interface ReconnectMeasurement {
  readonly scenario: string;
  readonly transport: CatchUpTransport;
  readonly arm: CatchUpArm;
  readonly repetition: number;
  /** 1 for the first disconnect of a run, 2 for the second. */
  readonly cycle: number;
  /** Thread events appended while the client was away, this cycle. */
  readonly appendedEvents: number;
  /** Bytes of their stored payloads (`payload_json`). */
  readonly appendedPayloadBytes: number;
  /** What the server answered; null when the connection ended first. */
  readonly head: "resumed" | "snapshot" | null;
  /** Thread events the server replayed. */
  readonly replayedEvents: number;
  /**
   * First usable content: the first missed content was applied, be it the first replayed events
   * (the oldest missed ones) or the window. When nothing was missed, the server's answer.
   */
  readonly firstContentMs: number | null;
  /** Everything missed was applied, the newest content included. */
  readonly currentMs: number | null;
  /** The history backfill finished too (the same as current when there was none). */
  readonly settledMs: number | null;
  readonly firstContent: CatchUpCost | null;
  readonly current: CatchUpCost | null;
  /** The fixed window from the first subscribe call (30 s), whatever had arrived by then. */
  readonly throughWindow: CatchUpCost;
  readonly settled: CatchUpCost | null;
  /** Decoded bytes of the thread list's own subscription, which runs alongside in both arms. */
  readonly shellPayloadBytes: number;
  /** The harness cut this connection on purpose after this long, or null. */
  readonly cutAfterMs: number | null;
  readonly outcome: ReconnectOutcome;
  /** Why an unexpected error or incomplete catch-up failed the measurement, or null. */
  readonly error: string | null;
}

/** The middle of the sorted values (the mean of the two middle ones), or null without any. */
export function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export interface Spread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

function spread(values: ReadonlyArray<number | null | undefined>): Spread | null {
  const present = values.filter((value) => value !== null && value !== undefined);
  const middle = median(present);
  return middle === null
    ? null
    : { median: middle, min: Math.min(...present), max: Math.max(...present) };
}

/** One scenario, transport, cycle and arm over its repetitions. */
export interface ArmSummary {
  readonly scenario: string;
  readonly transport: CatchUpTransport;
  readonly cycle: number;
  readonly arm: CatchUpArm;
  readonly runs: number;
  /** Unexpected errors or incomplete reconnects; their unreached milestones are not in medians. */
  readonly failedRuns: number;
  /** Reconnects deliberately ended at the scheduled cut rather than allowed to finish. */
  readonly interruptedRuns: number;
  readonly error: string | null;
  readonly cutAfterMs: number | null;
  readonly appendedEvents: number;
  readonly appendedPayloadBytes: number;
  readonly replayedEvents: number;
  readonly firstContentMs: Spread | null;
  readonly firstContentWireBytes: Spread | null;
  readonly currentMs: Spread | null;
  readonly currentWireBytes: Spread | null;
  readonly windowWireBytes: Spread;
  /** Runs that were current by the end of the fixed window. */
  readonly currentWithinWindow: number;
  readonly settledMs: Spread | null;
  readonly settledWireBytes: Spread | null;
  /** Up to current; through the window for runs that never got there. */
  readonly ackRoundTrips: Spread;
  readonly ackWaitMs: Spread;
  readonly ackFirstByteMs: Spread;
  /** Older-history reads through the fixed window. */
  readonly historyRequests: Spread;
  readonly historyPages: Spread;
  readonly historyMs: Spread;
}

export function summarize(
  rows: ReadonlyArray<ReconnectMeasurement>,
  windowMs: number,
): ReadonlyArray<ArmSummary> {
  const groups = new Map<string, ReconnectMeasurement[]>();
  for (const row of rows) {
    const key = [row.scenario, row.transport, row.cycle, row.arm].join("|");
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const of = (pick: (row: ReconnectMeasurement) => number | null | undefined) =>
      spread(group.map(pick));
    const untilCurrent = (key: keyof CatchUpCost) =>
      of((row) => (row.current ?? row.throughWindow)[key])!;
    const inWindow = (key: keyof CatchUpCost) => of((row) => row.throughWindow[key])!;
    return {
      scenario: first.scenario,
      transport: first.transport,
      cycle: first.cycle,
      arm: first.arm,
      runs: group.length,
      failedRuns: countFailedReconnects(group),
      interruptedRuns: group.filter((row) => row.outcome === "interrupted").length,
      error: group.find((row) => row.error !== null)?.error ?? null,
      cutAfterMs: first.cutAfterMs,
      appendedEvents: first.appendedEvents,
      appendedPayloadBytes: first.appendedPayloadBytes,
      replayedEvents: of((row) => row.replayedEvents)!.median,
      firstContentMs: of((row) => row.firstContentMs),
      firstContentWireBytes: of((row) => row.firstContent?.downWireBytes),
      currentMs: of((row) => row.currentMs),
      currentWireBytes: of((row) => row.current?.downWireBytes),
      windowWireBytes: inWindow("downWireBytes"),
      currentWithinWindow: group.filter(
        (row) => row.currentMs !== null && row.currentMs <= windowMs,
      ).length,
      settledMs: of((row) => row.settledMs),
      settledWireBytes: of((row) => row.settled?.downWireBytes),
      ackRoundTrips: untilCurrent("ackRoundTrips"),
      ackWaitMs: untilCurrent("ackWaitMs"),
      ackFirstByteMs: untilCurrent("ackFirstByteMs"),
      historyRequests: inWindow("historyRequests"),
      historyPages: inWindow("historyPages"),
      historyMs: inWindow("historyMs"),
    };
  });
}

/** What a crossover is looked for in. Lower is better for each. */
export const CROSSOVER_METRICS = {
  firstContentMs: "time to first usable content",
  firstContentWireBytes: "wire bytes to first usable content",
  currentMs: "time to caught up",
  currentWireBytes: "wire bytes to caught up",
  windowWireBytes: "wire bytes through 30 s",
  settledWireBytes: "wire bytes until settled",
} as const satisfies { readonly [Key in keyof ArmSummary]?: string };
export type CrossoverMetric = keyof typeof CROSSOVER_METRICS;

export interface SweepPoint {
  /** The swept quantity: characters per event, or events. */
  readonly x: number;
  readonly replay: number;
  readonly window: number;
}

/** Replay stops (or starts) being the cheaper arm between two neighbouring measured points. */
export interface Crossover {
  readonly cheaperAbove: CatchUpArm;
  /** The last point one arm clearly won and the first point the other clearly won. */
  readonly lower: number;
  readonly upper: number;
  /** Where straight lines through those two points meet: an interpolation, not a measurement. */
  readonly estimate: number;
}

/**
 * Where the cheaper arm changes along a sweep. Two arms within `tolerance` of each other
 * (relative to the larger) are a tie, and a tie never makes a crossover: it needs a clear win
 * on both sides. No crossover in the measured range is an empty list.
 */
export function findCrossovers(
  points: ReadonlyArray<SweepPoint>,
  tolerance = 0.05,
): ReadonlyArray<Crossover> {
  const crossovers: Crossover[] = [];
  let previous: SweepPoint | null = null;
  for (const point of points.toSorted((left, right) => left.x - right.x)) {
    const difference = point.replay - point.window;
    if (Math.abs(difference) <= tolerance * Math.max(point.replay, point.window)) continue;
    const before = previous === null ? 0 : previous.replay - previous.window;
    if (previous !== null && Math.sign(before) !== Math.sign(difference)) {
      crossovers.push({
        cheaperAbove: difference > 0 ? "window" : "replay",
        lower: previous.x,
        upper: point.x,
        estimate: Math.round(
          previous.x + ((point.x - previous.x) * before) / (before - difference),
        ),
      });
    }
    previous = point;
  }
  return crossovers;
}

/** One swept quantity at a fixed value of the other: which scenarios, at which x. */
export interface Sweep {
  readonly name: string;
  readonly unit: string;
  readonly points: ReadonlyArray<{ readonly scenario: string; readonly x: number }>;
}

export interface SweepCrossovers {
  readonly sweep: string;
  readonly unit: string;
  readonly transport: CatchUpTransport;
  readonly metric: CrossoverMetric;
  /** Points where both arms reached the metric. */
  readonly points: ReadonlyArray<SweepPoint>;
  readonly crossovers: ReadonlyArray<Crossover>;
}

/** Every metric's crossovers of a sweep, on medians. Points an arm never reached are left out. */
export function sweepCrossovers(
  sweep: Sweep,
  summaries: ReadonlyArray<ArmSummary>,
): ReadonlyArray<SweepCrossovers> {
  const transports = [...new Set(summaries.map((summary) => summary.transport))];
  return transports.flatMap((transport) =>
    (Object.keys(CROSSOVER_METRICS) as CrossoverMetric[]).flatMap((metric) => {
      const value = (scenario: string, arm: CatchUpArm) =>
        summaries.find(
          (summary) =>
            summary.scenario === scenario &&
            summary.transport === transport &&
            summary.arm === arm &&
            summary.cycle === 1,
        )?.[metric]?.median;
      const points = sweep.points.flatMap(({ scenario, x }) => {
        const replay = value(scenario, "replay");
        const window = value(scenario, "window");
        return replay === undefined || window === undefined ? [] : [{ x, replay, window }];
      });
      return points.length < 2
        ? []
        : [
            {
              sweep: sweep.name,
              unit: sweep.unit,
              transport,
              metric,
              points,
              crossovers: findCrossovers(points),
            },
          ];
    }),
  );
}

const kib = (bytes: Spread | null) => (bytes === null ? "–" : (bytes.median / 1024).toFixed(1));
const seconds = (ms: Spread | null) => (ms === null ? "–" : (ms.median / 1000).toFixed(2));

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  [header, header.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

/** One Markdown row per scenario, cycle and arm; medians. */
export function formatSummaryTable(summaries: ReadonlyArray<ArmSummary>): string {
  return table(
    [
      "Scenario",
      "Disconnect",
      "Arm",
      "First usable content s",
      "KiB to it",
      "Caught up s",
      "KiB to it",
      "KiB through 30 s",
      "ACK waits: to first byte / to whole chunk, ms",
      "Older-history pages (ms)",
      "Failed runs",
      "Intentional cuts",
    ],
    summaries.map((row) => [
      row.scenario,
      row.cutAfterMs === null ? String(row.cycle) : `${row.cycle}, cut at ${row.cutAfterMs} ms`,
      row.arm,
      seconds(row.firstContentMs),
      kib(row.firstContentWireBytes),
      seconds(row.currentMs),
      kib(row.currentWireBytes),
      kib(row.windowWireBytes),
      `${row.ackRoundTrips.median}: ${row.ackFirstByteMs.median} / ${row.ackWaitMs.median}`,
      `${row.historyPages.median} (${row.historyMs.median})`,
      row.failedRuns === 0 ? `0 / ${row.runs}` : `${row.failedRuns} / ${row.runs}: ${row.error}`,
      String(row.interruptedRuns),
    ]),
  );
}

/** One Markdown row per transport and metric of the sweeps. */
export function formatCrossoverTable(results: ReadonlyArray<SweepCrossovers>): string {
  return table(
    ["Sweep", "Transport", "Metric", "Crossover"],
    results.map((result) => {
      const last = result.points.at(-1)!;
      return [
        result.sweep,
        result.transport,
        CROSSOVER_METRICS[result.metric],
        result.crossovers.length === 0
          ? `none measured; ${last.replay < last.window ? "replay" : "window"} lower at ${last.x}`
          : result.crossovers
              .map(
                (crossover) =>
                  `${crossover.cheaperAbove} cheaper above ~${crossover.estimate} ${result.unit} (measured at ${crossover.lower} and ${crossover.upper})`,
              )
              .join("; "),
      ];
    }),
  );
}
