import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { previewActivityPayload } from "../src/orchestration/activityPayloadPreview.ts";
import { corpusSlice, makeRandom, readFixtureCorpus } from "./reconnectCatchUpFixture.ts";
import {
  planWork,
  WORK_GAPS,
  workGap,
  type WorkActivity,
  type WorkGap,
} from "./reconnectWorkHistory.ts";

const corpus = readFixtureCorpus().text;
const createdAt = "2026-11-01T09:00:00.000Z";
const threadId = "0b7c8d1e-0000-4000-8000-bench0thread";

function plan(gap: WorkGap, seed = 7) {
  const random = makeRandom(seed);
  let serial = 0;
  return planWork(gap, {
    threadId,
    int: random.int,
    text: (length) => corpusSlice(corpus, random, length),
    id: (kind) => `${kind}-${String((serial += 1)).padStart(28, "0")}`,
  });
}

const previewed = (activity: WorkActivity) => ({
  ...activity,
  payload: previewActivityPayload({
    kind: activity.kind,
    payload: activity.payload,
    payloadBytes: Buffer.byteLength(JSON.stringify(activity.payload)),
  }).payload,
  turnId: threadId,
  createdAt,
});

/** The plan as a replay sends it: slim events with previewed payloads. */
const replayEvents = (gap: WorkGap) =>
  plan(gap).map((item, sequence) =>
    JSON.stringify({
      kind: "slim-event",
      event: {
        sequence,
        occurredAt: createdAt,
        type: "thread.activity-appended",
        payload:
          item.type === "activity"
            ? { threadId, activity: previewed(item.activity) }
            : { threadId, ...item, turnId: threadId, createdAt, updatedAt: createdAt },
      },
    }),
  );

const kib = (json: string) => json.length / 1_024;
const deflateRatio = (json: string) => json.length / deflateRawSync(json, { level: 1 }).length;

describe("planWork", () => {
  it.each(WORK_GAPS.map((gap) => [gap.minutes, gap] as const))(
    "replays about as much as the measured gaps of %i minutes, and compresses like them",
    (_minutes, gap) => {
      const replay = replayEvents(gap).join(",");
      expect(kib(replay) / gap.replayKib).toBeGreaterThan(0.85);
      expect(kib(replay) / gap.replayKib).toBeLessThan(1.15);
      // Measured medians: 4.4 (1 minute) to 5.6 (15 minutes).
      expect(deflateRatio(replay)).toBeGreaterThan(4);
      expect(deflateRatio(replay)).toBeLessThan(6);
    },
  );

  it("leaves a window about as large as the measured threads' newest 60 activities", () => {
    const sizes = Array.from({ length: 9 }, (_, seed) => {
      const latest = new Map<string, WorkActivity>();
      for (const item of plan(workGap(60), seed)) {
        if (item.type !== "activity") continue;
        latest.delete(item.activity.id);
        latest.set(item.activity.id, item.activity);
      }
      return kib(JSON.stringify([...latest.values()].slice(-60).map(previewed)));
    }).toSorted((left, right) => left - right);
    // Measured: 103 KiB in the median thread, 156 KiB at the 90th percentile.
    expect(sizes[4]).toBeGreaterThan(85);
    expect(sizes[4]).toBeLessThan(156);
  });

  it("repeats a tool's command in its updates and its completion", () => {
    const commands = new Map<string, Set<string>>();
    for (const item of plan(workGap(5))) {
      if (item.type !== "activity") continue;
      const { kind, payload } = item.activity;
      if (kind !== "tool.updated" && kind !== "tool.completed") continue;
      const data = payload.data as { command?: string; input?: { command: string } };
      const seen = commands.get(String(payload.providerItemId)) ?? new Set();
      commands.set(String(payload.providerItemId), seen.add(data.command ?? data.input!.command));
    }
    expect(commands.size).toBe(8);
    expect([...commands.values()].every((seen) => seen.size === 1)).toBe(true);
  });

  it("refuses a gap nobody measured", () => {
    expect(() => workGap(7)).toThrow("No measured gap of 7 minutes");
  });
});
