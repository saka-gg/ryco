import { OrchestrationThreadHistoryCursor, ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import {
  ACTIVITY_HISTORY_START,
  activityCursorOrder,
  activityHistoryPositions,
  advanceActivityHistoryPositions,
  decodeThreadHistoryCursor,
  encodeThreadHistoryCursor,
  type ActivityCursorOrder,
} from "./threadHistoryCursor.ts";

describe("thread history cursor", () => {
  it("round-trips a versioned cursor for its owning thread and collection", () => {
    const threadId = ThreadId.make("thread-1");
    const cursor = encodeThreadHistoryCursor({
      threadId,
      collection: "messages",
      order: { createdAt: "2026-08-12T00:00:00.000Z", id: "message-1" },
    });
    expect(decodeThreadHistoryCursor(cursor, { threadId, collection: "messages" })).toEqual({
      ok: true,
      order: { createdAt: "2026-08-12T00:00:00.000Z", id: "message-1" },
    });
  });

  describe("activity positions", () => {
    const work = { sequence: null, createdAt: "2026-08-12T00:00:01.000Z", id: "work" };
    const request = { sequence: 7, createdAt: "2026-08-12T00:00:02.000Z", id: "request" };
    const roundTrip = (order: ActivityCursorOrder) => {
      const threadId = ThreadId.make("thread-1");
      const cursor = encodeThreadHistoryCursor({ threadId, collection: "activities", order });
      return decodeThreadHistoryCursor(cursor, { threadId, collection: "activities" });
    };

    it.each([
      { work, sequenced: request },
      { work, sequenced: null },
      { work, sequenced: "exhausted" as const },
      { work: null, sequenced: request },
    ])("keeps how far each list was read: %j", (positions) => {
      const decoded = roundTrip(activityCursorOrder(positions)!);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;
      expect(activityHistoryPositions(decoded.order as ActivityCursorOrder)).toEqual(positions);
    });

    it("continues a cursor from before both lists were read together", () => {
      expect(activityHistoryPositions(request)).toEqual({ work: null, sequenced: request });
      expect(activityHistoryPositions(work)).toEqual({ work, sequenced: "exhausted" });
    });

    it("names no row while none was read", () => {
      expect(activityCursorOrder(ACTIVITY_HISTORY_START)).toBeNull();
      expect(advanceActivityHistoryPositions(ACTIVITY_HISTORY_START, [request, work])).toEqual({
        work,
        sequenced: request,
      });
    });

    it("rejects a second position in the same list or nested further", () => {
      expect(roundTrip({ ...request, other: request }).ok).toBe(false);
      const nested = { ...work, other: request };
      expect(roundTrip({ ...request, other: nested }).ok).toBe(false);
    });
  });

  it("rejects cross-thread, cross-collection, malformed, and future-version cursors", () => {
    const cursor = encodeThreadHistoryCursor({
      threadId: ThreadId.make("thread-1"),
      collection: "activities",
      order: {
        sequence: 2,
        createdAt: "2026-08-12T00:00:00.000Z",
        id: "activity-1",
      },
    });
    expect(
      decodeThreadHistoryCursor(cursor, {
        threadId: ThreadId.make("thread-2"),
        collection: "activities",
      }),
    ).toEqual({ ok: false, reason: "invalid-cursor" });
    expect(
      decodeThreadHistoryCursor(cursor, {
        threadId: ThreadId.make("thread-1"),
        collection: "messages",
      }),
    ).toEqual({ ok: false, reason: "invalid-cursor" });
    expect(
      decodeThreadHistoryCursor(OrchestrationThreadHistoryCursor.make("invalid"), {
        threadId: ThreadId.make("thread-1"),
        collection: "messages",
      }),
    ).toEqual({ ok: false, reason: "invalid-cursor" });
    expect(
      decodeThreadHistoryCursor(OrchestrationThreadHistoryCursor.make("v2.e30"), {
        threadId: ThreadId.make("thread-1"),
        collection: "messages",
      }),
    ).toEqual({ ok: false, reason: "unsupported-version" });
    const malformedOrder = encodeThreadHistoryCursor({
      threadId: ThreadId.make("thread-1"),
      collection: "messages",
      order: { createdAt: "not-a-date", id: "message-1" },
    });
    expect(
      decodeThreadHistoryCursor(malformedOrder, {
        threadId: ThreadId.make("thread-1"),
        collection: "messages",
      }),
    ).toEqual({ ok: false, reason: "invalid-cursor" });
  });
});
