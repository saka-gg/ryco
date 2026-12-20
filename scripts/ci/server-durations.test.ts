import { describe, expect, it } from "vite-plus/test";

import { serverTestDurations } from "./server-durations.ts";

function report(test: string, duration: number, skipped = false) {
  return {
    success: true,
    testResults: [
      {
        name: `/abc/xyz/apps/server/src/${test}.test.ts`,
        startTime: 50,
        endTime: 50 + duration,
        assertionResults: [{ status: skipped ? "pending" : "passed" }],
      },
    ],
  };
}

describe("serverTestDurations", () => {
  const first = [report("x", 10), report("y", 20), report("z", 200, true)];
  const second = [report("x", 20), report("y", 10), report("z", 300, true)];
  const third = [report("x", 900), report("y", 30), report("z", 500)];

  it("uses repeated median spans and ignores suites that never ran or ran only once", () => {
    expect(serverTestDurations([first, second, third])).toEqual({
      "src/x.test.ts": 20,
      "src/y.test.ts": 20,
    });
  });

  it("rejects incomplete shard groups, failures and duplicate execution", () => {
    expect(() => serverTestDurations([first])).toThrow("two separate");
    expect(() => serverTestDurations([first.slice(1), second])).toThrow("all three");
    expect(() =>
      serverTestDurations([[{ ...first[0]!, success: false }, ...first.slice(1)], second]),
    ).toThrow("successful");
    expect(() => serverTestDurations([[first[0]!, first[0]!, first[1]!], second])).toThrow(
      "Duplicate",
    );
  });
});
