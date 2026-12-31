import { MessageId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { StreamRevealLedger } from "./streamReveal";

const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, "0")}Z`;

function reply(id: string, second: number, role: "assistant" | "user" = "assistant") {
  const createdAt = at(second);
  return {
    id: `${id}-entry`,
    kind: "message",
    createdAt,
    message: { id: MessageId.make(id), role, text: "Hello there.", createdAt, streaming: false },
  } as TimelineEntry;
}

const openAt = (ledger: StreamRevealLedger, id: string, second: number) =>
  ledger.revealOf(MessageId.make(id), at(second)).openAt(12);

describe("StreamRevealLedger", () => {
  it("shows what a thread opens with as it is, and reveals what arrives after", () => {
    const ledger = new StreamRevealLedger();
    // The thread's cached content first, its live content after it.
    ledger.observe([reply("a", 1)], false);
    ledger.observe([reply("a", 1), reply("b", 2)], true);
    expect(openAt(ledger, "a", 1)).toBe(12);
    expect(openAt(ledger, "b", 2)).toBe(12);

    // Its row mounts before the ledger has seen it.
    expect(openAt(ledger, "c", 3)).toBe(0);
    ledger.observe([reply("a", 1), reply("b", 2), reply("c", 3)], true);
    expect(ledger.isRevealing(MessageId.make("c"))).toBe(true);
  });

  it("does not take loaded history for new replies", () => {
    const ledger = new StreamRevealLedger();
    ledger.observe([reply("late", 20)], true);
    expect(openAt(ledger, "early", 5)).toBe(12);
    ledger.observe([reply("early", 5), reply("late", 20)], true);
    expect(openAt(ledger, "early", 5)).toBe(12);
  });

  it("ignores the clock of the user's own messages", () => {
    const ledger = new StreamRevealLedger();
    ledger.observe([reply("a", 1)], true);
    ledger.observe([reply("a", 1), reply("sent", 50, "user")], true);
    expect(openAt(ledger, "b", 10)).toBe(0);
  });

  it("does not replay a reply that arrived out of view", () => {
    const ledger = new StreamRevealLedger();
    ledger.observe([], true);
    ledger.observe([reply("a", 1)], true, Date.now() - 5_000);
    expect(openAt(ledger, "a", 1)).toBe(12);
  });

  it("picks a reveal up where it was, and tells who waits for its end once", () => {
    const ledger = new StreamRevealLedger();
    ledger.observe([], true);
    const id = MessageId.make("a");
    const reveal = ledger.revealOf(id, at(1));
    let ended = 0;
    const unsubscribe = ledger.subscribe(() => {
      ended += 1;
    });
    expect(reveal.openAt(12)).toBe(0);
    reveal.onShown(5);
    expect(openAt(ledger, "a", 1)).toBe(5);

    reveal.onDone();
    reveal.onDone();
    expect(ended).toBe(1);
    expect(ledger.isRevealing(id)).toBe(false);
    // Seen in full: mounting again does not start over.
    expect(openAt(ledger, "a", 1)).toBe(12);
    unsubscribe();
  });
});
