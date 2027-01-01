/**
 * What the provider adapters share when they report a context compaction
 * (`RuntimeContextCompaction`): bounded summaries and plain token counts.
 *
 * @module contextCompactionReport
 */

/** Longest summary an activity carries; it is written to the event log and sent to every client. */
export const COMPACTION_SUMMARY_MAX_CHARS = 8_000;

/**
 * A provider's compaction summary as clients show it, or undefined without text. Claude Code's own
 * holds the model's reply as it came: an `<analysis>` scratchpad, then the `<summary>` it keeps.
 */
export function compactionSummaryText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const withoutAnalysis = value.replace(/<analysis>[\s\S]*?<\/analysis>/, "");
  const tagged = /<summary>([\s\S]*?)(?:<\/summary>|$)/.exec(withoutAnalysis);
  const text = (tagged?.[1] ?? withoutAnalysis).trim();
  if (text.length === 0) return undefined;
  if (text.length <= COMPACTION_SUMMARY_MAX_CHARS) return text;
  // Never split a surrogate pair.
  const cut = text.slice(0, COMPACTION_SUMMARY_MAX_CHARS - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${cut.trimEnd()}…`;
}

/** A count or duration a provider reported, as a non-negative integer; undefined for anything else. */
export function compactionAmount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/** The milliseconds between two ISO times, or undefined when either is not one. */
export function compactionDurationMs(startedAt: string, endedAt: string): number | undefined {
  return compactionAmount(Date.parse(endedAt) - Date.parse(startedAt));
}
