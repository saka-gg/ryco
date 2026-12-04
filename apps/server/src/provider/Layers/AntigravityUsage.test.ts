import { describe, expect, it } from "vite-plus/test";

import { parseAntigravityUsage } from "./AntigravityUsage.ts";

/** `agy usage --json` from CLI 1.5.23, trimmed to the fields Ryco reads. */
const OUTPUT = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.75,
              reset_time: "2026-12-11T01:43:15Z",
            },
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: "2026-12-04T06:43:15Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

describe("parseAntigravityUsage", () => {
  it("reads every window, scoped by model group, with Gemini's in the legacy slots", () => {
    const limits = parseAntigravityUsage(OUTPUT, Date.parse("2026-12-04T02:00:00Z"));
    const weeklyReset = Date.parse("2026-12-11T01:43:15Z") / 1000;
    const fiveHourReset = Date.parse("2026-12-04T06:43:15Z") / 1000;
    expect(limits).toEqual({
      limitId: "antigravity",
      primary: { usedPercent: 50, resetsAt: fiveHourReset, windowDurationMins: 300 },
      secondary: { usedPercent: 25, resetsAt: weeklyReset, windowDurationMins: 10080 },
      windows: [
        {
          id: "gemini-weekly",
          scope: "Gemini Models",
          usedPercent: 25,
          resetsAt: weeklyReset,
          windowDurationMins: 10080,
        },
        {
          id: "gemini-5h",
          scope: "Gemini Models",
          usedPercent: 50,
          resetsAt: fiveHourReset,
          windowDurationMins: 300,
        },
        // An unused window's epoch reset time is no reset time.
        {
          id: "3p-weekly",
          scope: "Claude and GPT models",
          usedPercent: 0,
          windowDurationMins: 10080,
        },
      ],
      observedAt: "2026-12-04T02:00:00.000Z",
    });
  });

  it("reads nothing from output that is not the usage report", () => {
    expect(parseAntigravityUsage("Not signed in")).toBeUndefined();
    expect(
      parseAntigravityUsage(JSON.stringify({ command: { data: { groups: [] } } })),
    ).toBeUndefined();
  });
});
