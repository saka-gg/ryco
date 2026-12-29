export const PROVIDER_STATUS_DEBOUNCE_MS = 200;
export const SOURCE_CONTROL_LINKED_REFRESH_DEBOUNCE_MS = 5_000;
export const ORCHESTRATION_REPLAY_PAGE_MAX_LIMIT = 1_000;
/**
 * How far behind the global event log a thread subscription may resume from.
 * A thread decides resumption on its own backlog (at most one replay page),
 * but its replay still scans global pages, so the scan is bounded too. At the
 * busiest observed rate this covers several minutes; at a typical rate, hours.
 */
export const ORCHESTRATION_THREAD_RESUME_MAX_SCAN_EVENTS = 5_000;
export const ORCHESTRATION_LIVE_QUEUE_MAX_EVENTS = 1_000;
/**
 * Byte ceiling on a subscriber's queued-but-undrained live events. The event
 * count bound above cannot bound memory on its own (payload sizes vary), so a
 * subscriber that cannot drain also trips this budget. Tripping fails the
 * subscription (never silently drops frames) and the client resynchronizes
 * from snapshot + replay, the same recovery path as count overflow.
 */
export const ORCHESTRATION_LIVE_QUEUE_MAX_BYTES = 4 * 1024 * 1024;
/**
 * Burst window for progress-grade live frames (task/tool progress heartbeats,
 * streaming subagent messages, context-window gauges). Frames within a window
 * collapse to the latest per key before enqueue; every other frame passes
 * through immediately. 150ms keeps progress visibly live while collapsing
 * multi-hundred-Hz tick streams to ~7 frames/s per key.
 */
export const ORCHESTRATION_PROGRESS_COALESCE_WINDOW_MS = 150;
/**
 * Burst window for the shell stream's high-frequency thread events (activity
 * appends, streaming message deltas). The shell only sends the re-read thread
 * row, so a burst collapses to the latest event per thread; structural thread
 * events still pass through immediately.
 */
export const ORCHESTRATION_SHELL_THREAD_COALESCE_WINDOW_MS = 250;
/**
 * While a connection's client is in the background (`server.setConnectionVisibility`), its shell
 * and thread streams send at most one live frame per this interval and coalesce over it
 * (`backgroundPacing.ts`). Returning to the foreground sends what is held at once.
 */
export const ORCHESTRATION_BACKGROUND_FRAME_INTERVAL_MS = 2_000;
/**
 * Ceiling on one streamed RPC chunk. Each chunk is one WebSocket frame that the
 * server waits to see acknowledged before sending the next, so batches are the
 * unit of throughput; this keeps a batch far below the 4 MiB relay message cap.
 */
export const ORCHESTRATION_STREAM_CHUNK_MAX_BYTES = 256 * 1024;
/**
 * Shell items are small re-read rows (~2 KiB) that are not measured, so shell
 * chunks are bounded by count instead.
 */
export const ORCHESTRATION_SHELL_STREAM_CHUNK_MAX_ITEMS = 128;
/**
 * Ceiling on one message of a paged shell snapshot. A shell of thousands of
 * threads is megabytes; one message that size exceeds the 4 MiB relay message
 * cap and the relayed client never gets its snapshot. Each page is one
 * acknowledged RPC chunk (a round trip on a relayed connection), so pages are
 * large: a few per thousand threads, still far below the cap.
 */
export const ORCHESTRATION_SHELL_SNAPSHOT_PAGE_MAX_BYTES = 1024 * 1024;

/**
 * Encoded size a thread window may reach. The relay carries 4 MiB per message;
 * a larger window fails with `response-too-large` and costs the client a
 * halved re-subscribe, so the window is trimmed on the server instead.
 */
export const THREAD_WINDOW_MAX_ENCODED_BYTES = 3.5 * 1024 * 1024;

export const encodedJsonBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

/** At least the bytes `value` encodes to as JSON, from string lengths alone. */
const encodedJsonBytesCeiling = (value: unknown): number => {
  // One UTF-16 unit takes at most six bytes (`\u001f`, or a lone surrogate).
  if (typeof value === "string") return value.length * 6 + 2;
  // No JSON number, boolean or null is longer.
  if (value === null || typeof value !== "object") return 25;
  // Encodes to something its own properties do not show: only the real encoding tells.
  if (typeof (value as { readonly toJSON?: unknown }).toJSON === "function") return Infinity;
  let bytes = 2;
  if (Array.isArray(value)) {
    for (const entry of value) bytes += encodedJsonBytesCeiling(entry) + 1;
    return bytes;
  }
  for (const key in value) {
    bytes += key.length * 6 + 4;
    bytes += encodedJsonBytesCeiling((value as Record<string, unknown>)[key]);
  }
  return bytes;
};

/**
 * Whether `value` encodes to at most `maxBytes` of JSON. A thread window is almost always far
 * below its limit, and a walk over its string lengths proves that for about a fiftieth of what
 * encoding it costs the event loop (1 ms for a 550 KB window, which is then encoded again to be
 * sent). Only a value the walk cannot clear is encoded to measure it.
 */
export const encodedJsonFits = (value: unknown, maxBytes: number): boolean =>
  encodedJsonBytesCeiling(value) <= maxBytes || encodedJsonBytes(value) <= maxBytes;
