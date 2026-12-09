import { MessageId } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ChatMessage } from "../threads/types.ts";
import { createTimelineEntryIndex, type TimelineEntrySources } from "./timeline-index.ts";

// Isolated (not in test/pureTests.ts): it spies on String.prototype.localeCompare.

const NONE = {
  proposedPlans: [],
  workEntries: [],
  contextCompactionEntries: [],
  contextHandoffEntries: [],
  forkOriginEntries: [],
  userInputExchangeEntries: [],
} satisfies Omit<TimelineEntrySources, "messages">;

function message(index: number, text = `text ${index}`): ChatMessage {
  return {
    id: MessageId.make(`m${index}`),
    role: index % 2 === 0 ? "user" : "assistant",
    text,
    streaming: false,
    createdAt: new Date(Date.UTC(2026, 11, 9, 10, 0, 0, index * 250)).toISOString(),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("timeline index comparisons", () => {
  it("places a streamed delta without a collator call, in time order", () => {
    const messages = Array.from({ length: 300 }, (_, index) => message(index));
    const index = createTimelineEntryIndex();
    index.update({ messages, ...NONE });
    const localeCompare = vi.spyOn(String.prototype, "localeCompare");

    let current = messages;
    for (let delta = 0; delta < 10; delta += 1) {
      current = [...current];
      current[current.length - 1] = message(current.length - 1, `streaming ${delta}`);
      const timeline = index.update({ messages: current, ...NONE });
      expect(index.inspect().mode).toBe("incremental");
      expect(timeline.map((entry) => entry.id)).toEqual(current.map((entry) => entry.id));
    }
    // Before: two full `isSorted` passes comparing `createdAt` with localeCompare, 605 per delta.
    expect(localeCompare).not.toHaveBeenCalled();
  });

  it("orders ISO timestamps by time across seconds, minutes and days", () => {
    const at = (iso: string, id: string): ChatMessage => ({
      id: MessageId.make(id),
      role: "user",
      text: id,
      streaming: false,
      createdAt: iso,
    });
    const timeline = createTimelineEntryIndex().update({
      messages: [
        at("2026-12-10T00:00:00.000Z", "next-day"),
        at("2026-12-09T23:59:59.999Z", "last-ms"),
        at("2026-12-09T09:05:00.000Z", "nine"),
        at("2026-12-09T10:00:00.000Z", "ten"),
      ],
      ...NONE,
    });
    expect(timeline.map((entry) => entry.id)).toEqual(["nine", "ten", "last-ms", "next-day"]);
  });
});
