import { describe, expect, it } from "vite-plus/test";

import {
  COMPACTION_SUMMARY_MAX_CHARS,
  compactionAmount,
  compactionDurationMs,
  compactionSummaryText,
} from "./contextCompactionReport.ts";

describe("compactionSummaryText", () => {
  it("keeps only the summary of a Claude reply, not its analysis", () => {
    expect(
      compactionSummaryText(
        "<analysis>\nthinking <summary>draft</summary>\n</analysis>\n\n<summary>\n1. Goal\n</summary>",
      ),
    ).toBe("1. Goal");
    // A reply cut off before the closing tag still has a summary.
    expect(compactionSummaryText("<summary>1. Goal")).toBe("1. Goal");
    expect(compactionSummaryText("  plain text ")).toBe("plain text");
  });

  it("is undefined without text", () => {
    for (const value of [undefined, null, 3, "", "  ", "<analysis>only</analysis>"]) {
      expect(compactionSummaryText(value)).toBeUndefined();
    }
  });

  it("bounds a long summary without splitting a surrogate pair", () => {
    const long = compactionSummaryText("a".repeat(COMPACTION_SUMMARY_MAX_CHARS + 1))!;
    expect(long).toHaveLength(COMPACTION_SUMMARY_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
    const emoji = compactionSummaryText(`a${"😀".repeat(COMPACTION_SUMMARY_MAX_CHARS)}`)!;
    expect(emoji.length).toBeLessThanOrEqual(COMPACTION_SUMMARY_MAX_CHARS);
    expect(emoji.isWellFormed()).toBe(true);
  });
});

it("reads amounts and durations only from sane values", () => {
  expect(compactionAmount(12.6)).toBe(13);
  for (const value of [-1, Number.NaN, Infinity, "12", null]) {
    expect(compactionAmount(value)).toBeUndefined();
  }
  expect(compactionDurationMs("2026-12-31T00:00:00.000Z", "2026-12-31T00:00:01.500Z")).toBe(1_500);
  expect(compactionDurationMs("2026-12-31T00:00:01.000Z", "2026-12-31T00:00:00.000Z")).toBe(
    undefined,
  );
  expect(compactionDurationMs("never", "2026-12-31T00:00:00.000Z")).toBeUndefined();
});
