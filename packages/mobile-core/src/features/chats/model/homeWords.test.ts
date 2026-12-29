import { describe, expect, it } from "vite-plus/test";

import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileHomeMessages } from "@ryco/client-runtime/i18n/messages/mobileHome";

import { agoLabel, durationLabel, resetLabel, spokenDuration, untilLabel } from "./homeWords.ts";

const t = sourceTranslator(mobileHomeMessages);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Local time, so the calendar days are the reader's on any machine. A Thursday.
const NOW = new Date(2026, 9, 15, 14, 0).getTime();
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).getTime();
/** The clock follows the device: 18:42 or 6:42 PM. */
const EVENING = "(18:42|6:42 PM)";

describe("the times of the list", () => {
  it("says how long something takes, to the second in its first minute", () => {
    expect([40_000, 14 * MINUTE, 125 * MINUTE, -5].map((ms) => durationLabel(ms, t))).toEqual([
      "40 s",
      "14 min",
      "2 h 5 min",
      "0 s",
    ]);
    expect([10_000, MINUTE, 125 * MINUTE, 2 * HOUR].map((ms) => spokenDuration(ms, t))).toEqual([
      "less than a minute",
      "1 minute",
      "2 hours 5 minutes",
      "2 hours",
    ]);
  });

  it("says when something was", () => {
    expect(agoLabel(NOW - 10_000, NOW, t)).toBe("Just now");
    expect(agoLabel(NOW - 10_000, NOW, t, true)).toBe("just now");
    expect(agoLabel(NOW - 3 * MINUTE, NOW, t)).toBe("3 min ago");
    expect(agoLabel(NOW - 3 * HOUR, NOW, t)).toBe("3 h ago");
    expect(agoLabel(at(10, 14, 18, 42), NOW, t)).toMatch(new RegExp(`^Yesterday ${EVENING}$`, "u"));
    // By the calendar, not by 24 hours.
    expect(agoLabel(at(10, 14, 23), at(10, 15, 1), t)).toMatch(/^Yesterday/u);
    expect(agoLabel(at(10, 13, 9), NOW, t)).toBe("Tue");
    expect(agoLabel(at(10, 1, 9), NOW, t)).toBe("Oct 1");
    expect(agoLabel(new Date(2025, 11, 24, 9).getTime(), NOW, t)).toBe("Dec 24, 2025");
  });

  it("says when something will be", () => {
    expect(untilLabel(at(10, 15, 18, 42), NOW, t)).toMatch(new RegExp(`^${EVENING}$`, "u"));
    expect(untilLabel(at(10, 16, 9), NOW, t)).toBe("tomorrow");
    expect(untilLabel(at(10, 19, 9), NOW, t)).toBe("Mon");
    expect(untilLabel(at(11, 4, 9), NOW, t)).toBe("Nov 4");
    expect(resetLabel(at(10, 17, 18, 42), NOW, t)).toMatch(new RegExp(`^Sat ${EVENING}$`, "u"));
  });
});
