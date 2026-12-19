/**
 * Pure accounting for `measure-reconnect-catch-up.ts`: what one reconnect of a phone-shaped
 * thread client cost on the wire, split into the part before the thread was current again
 * (first view) and the part after (the follow window: history backfill and anything else),
 * and the Markdown table the docs and the PR carry.
 *
 * @module reconnectCatchUpModel
 */

/** One WebSocket message as the measuring socket saw it. */
export interface WireFrame {
  readonly atMs: number;
  readonly direction: "down" | "up";
  /** Bytes of the decoded message (after permessage-deflate, if negotiated). */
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

/** Wire totals of one interval of a reconnect. */
export interface IntervalCost {
  /** TCP bytes the client read (WebSocket framing and compression included). */
  readonly downWireBytes: number;
  /** TCP bytes the client wrote. */
  readonly upWireBytes: number;
  /** Decoded bytes of the messages received. */
  readonly downPayloadBytes: number;
  /** Stream chunks received for the measured subscription. */
  readonly chunks: number;
  /**
   * Acknowledged round trips the subscription waited on: the server sends a stream's next
   * chunk only after the client acknowledged the previous one.
   */
  readonly ackRoundTrips: number;
  /** Time between an acknowledgement and the next chunk, summed: the server's waits. */
  readonly ackWaitMs: number;
  /** History page requests and their summed latency. */
  readonly historyRequests: number;
  readonly historyMs: number;
}

/**
 * The cost of `frames` within `[fromMs, toMs)`. Wire bytes come from socket counters sampled at
 * the interval's ends; everything else from the frames. `subscriptionId` names the measured
 * stream's request.
 */
export function intervalCost(input: {
  readonly frames: ReadonlyArray<WireFrame>;
  readonly fromMs: number;
  readonly toMs: number;
  readonly subscriptionId: string | null;
  readonly downWireBytes: number;
  readonly upWireBytes: number;
}): IntervalCost {
  let downPayloadBytes = 0;
  let chunks = 0;
  let ackRoundTrips = 0;
  let ackWaitMs = 0;
  let lastAckAtMs: number | null = null;
  const historyRequestAt = new Map<string, number>();
  let historyRequests = 0;
  let historyMs = 0;
  for (const frame of input.frames) {
    if (frame.atMs < input.fromMs || frame.atMs >= input.toMs) continue;
    if (frame.direction === "down") downPayloadBytes += frame.payloadBytes;
    for (const envelope of frame.envelopes) {
      if (frame.direction === "up") {
        if (envelope.tag === "Ack" && envelope.requestId === input.subscriptionId) {
          lastAckAtMs = frame.atMs;
        } else if (
          envelope.tag === "Request" &&
          envelope.method === "orchestration.getThreadHistoryPage" &&
          envelope.requestId !== null
        ) {
          historyRequests += 1;
          historyRequestAt.set(envelope.requestId, frame.atMs);
        }
        continue;
      }
      if (envelope.tag === "Chunk" && envelope.requestId === input.subscriptionId) {
        chunks += 1;
        if (lastAckAtMs !== null) {
          ackRoundTrips += 1;
          ackWaitMs += frame.atMs - lastAckAtMs;
          lastAckAtMs = null;
        }
      } else if (envelope.tag === "Exit" && envelope.requestId !== null) {
        const requestedAt = historyRequestAt.get(envelope.requestId);
        if (requestedAt !== undefined) {
          historyMs += frame.atMs - requestedAt;
          historyRequestAt.delete(envelope.requestId);
        }
      }
    }
  }
  return {
    downWireBytes: input.downWireBytes,
    upWireBytes: input.upWireBytes,
    downPayloadBytes,
    chunks,
    ackRoundTrips,
    ackWaitMs: Math.round(ackWaitMs),
    historyRequests,
    historyMs: Math.round(historyMs),
  };
}

/** How the client caught up: from the event log, or from a fresh bounded window. */
export type CatchUpArm = "replay" | "window";

/** One reconnect of one arm. */
export interface ReconnectMeasurement {
  readonly scenario: string;
  readonly arm: CatchUpArm;
  readonly cycle: number;
  /** Thread events appended while the client was away (this cycle). */
  readonly appendedEvents: number;
  /** Bytes of their stored payloads (`payload_json`), as a sanity check on size classes. */
  readonly appendedPayloadBytes: number;
  /** What the server answered: `resumed` or `snapshot`. */
  readonly head: "resumed" | "snapshot";
  /** Thread events the server replayed. */
  readonly replayedEvents: number;
  /** Subscribe call to the head item. */
  readonly headMs: number;
  /** Subscribe call to the thread being current (first live content). */
  readonly currentMs: number;
  readonly firstView: IntervalCost;
  /** From current to the end of the follow window. */
  readonly follow: IntervalCost;
  readonly followWindowMs: number;
  /** Why the follow window's history backfill failed, or null. */
  readonly followError: string | null;
}

const kib = (bytes: number) => (bytes / 1024).toFixed(1);

/** One Markdown table row per measurement, arms of a scenario side by side. */
export function formatMeasurementsTable(rows: ReadonlyArray<ReconnectMeasurement>): string {
  const header = [
    "Scenario",
    "Cycle",
    "Arm",
    "Head",
    "Events",
    "Stored KiB",
    "Current ms",
    "First view down KiB",
    "Chunks",
    "Ack waits (ms)",
    "Follow down KiB",
    "History pages (ms)",
    "Total down KiB",
  ];
  const lines = [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`];
  for (const row of rows) {
    lines.push(
      `| ${[
        row.scenario,
        String(row.cycle),
        row.arm,
        row.head,
        String(row.appendedEvents),
        kib(row.appendedPayloadBytes),
        String(Math.round(row.currentMs)),
        kib(row.firstView.downWireBytes),
        String(row.firstView.chunks),
        `${row.firstView.ackRoundTrips} (${row.firstView.ackWaitMs})`,
        kib(row.follow.downWireBytes),
        `${row.follow.historyRequests} (${row.follow.historyMs})${row.followError === null ? "" : ` failed: ${row.followError}`}`,
        kib(row.firstView.downWireBytes + row.follow.downWireBytes),
      ].join(" | ")} |`,
    );
  }
  return lines.join("\n");
}

/**
 * Per scenario and cycle: replay against window, as the ratio of first-view bytes and of
 * first-view plus follow bytes (above 1: the replay sent more), and the time to current.
 */
export interface ArmComparison {
  readonly scenario: string;
  readonly cycle: number;
  readonly firstViewBytesRatio: number;
  readonly totalBytesRatio: number;
  readonly replayCurrentMs: number;
  readonly windowCurrentMs: number;
}

export function compareArms(rows: ReadonlyArray<ReconnectMeasurement>): ArmComparison[] {
  const comparisons: ArmComparison[] = [];
  for (const replay of rows) {
    if (replay.arm !== "replay") continue;
    const window = rows.find(
      (row) =>
        row.arm === "window" && row.scenario === replay.scenario && row.cycle === replay.cycle,
    );
    if (window === undefined) continue;
    const ratio = (left: number, right: number) => (right === 0 ? Infinity : left / right);
    comparisons.push({
      scenario: replay.scenario,
      cycle: replay.cycle,
      firstViewBytesRatio: ratio(replay.firstView.downWireBytes, window.firstView.downWireBytes),
      totalBytesRatio: ratio(
        replay.firstView.downWireBytes + replay.follow.downWireBytes,
        window.firstView.downWireBytes + window.follow.downWireBytes,
      ),
      replayCurrentMs: replay.currentMs,
      windowCurrentMs: window.currentMs,
    });
  }
  return comparisons;
}

export function formatComparisonTable(comparisons: ReadonlyArray<ArmComparison>): string {
  const lines = [
    "| Scenario | Cycle | Replay/window first-view bytes | Replay/window 30 s bytes | Current ms (replay / window) |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const comparison of comparisons) {
    lines.push(
      `| ${comparison.scenario} | ${comparison.cycle} | ${comparison.firstViewBytesRatio.toFixed(2)} | ${comparison.totalBytesRatio.toFixed(2)} | ${Math.round(comparison.replayCurrentMs)} / ${Math.round(comparison.windowCurrentMs)} |`,
    );
  }
  return lines.join("\n");
}
