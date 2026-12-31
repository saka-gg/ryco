import type { ContextCompactionTimelineEntry } from "./session-logic.ts";

// Read only where a compaction is drawn, so it stays out of `session-logic`, which clients load at
// boot.

/**
 * Whether a compaction runs now: it said so, and its turn still works. A session that died in the
 * middle never says how it ended.
 */
export function isLiveContextCompaction(
  marker: Pick<ContextCompactionTimelineEntry, "state" | "turnId">,
  runningTurnId: string | null,
): boolean {
  return (
    marker.state === "compacting" &&
    runningTurnId !== null &&
    (marker.turnId === null || marker.turnId === runningTurnId)
  );
}

/** What a provider reported about a compaction, each part null when it did not. */
export interface ContextCompactionDetails {
  readonly trigger: "manual" | "auto" | null;
  readonly tokensBefore: number | null;
  readonly tokensAfter: number | null;
  readonly durationMs: number | null;
  readonly keptMessages: number | null;
  readonly summary: string | null;
}

/** Checks each field: a preview or a newer node's row may carry anything inside `compaction`. */
export function readContextCompactionDetails(
  compaction: ContextCompactionTimelineEntry["compaction"],
): ContextCompactionDetails | null {
  if (compaction === null) return null;
  const amount = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const { trigger, summary } = compaction;
  return {
    trigger: trigger === "manual" || trigger === "auto" ? trigger : null,
    tokensBefore: amount(compaction.tokensBefore),
    tokensAfter: amount(compaction.tokensAfter),
    durationMs: amount(compaction.durationMs),
    keptMessages: amount(compaction.keptMessages),
    summary: typeof summary === "string" && summary.length > 0 ? summary : null,
  };
}
