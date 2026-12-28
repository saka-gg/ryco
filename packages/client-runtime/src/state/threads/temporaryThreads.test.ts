import { ThreadId, TurnId } from "@ryco/contracts";
import type { ThreadTemporary } from "@ryco/contracts/temporary-thread";
import { describe, expect, it } from "vite-plus/test";

import { temporaryChatMessages } from "../../i18n/catalogs/en/temporaryChat.ts";
import { sourceTranslator } from "../../i18n/runtime.ts";
import {
  describeTemporaryThread,
  temporaryRuleSpan,
  temporarySpan,
  temporaryStatusTickMs,
} from "./temporaryThreads.ts";
import { ruleText, statusText } from "./temporaryThreadWords.ts";

const START = Date.parse("2026-10-02T10:00:00.000Z");
const minutes = (count: number) => START + count * 60_000;
const at = (count: number) => new Date(minutes(count)).toISOString();
const t = sourceTranslator(temporaryChatMessages);

type Facts = Parameters<typeof describeTemporaryThread>[0];
function chat(rule: Partial<ThreadTemporary["rule"]>, patch: Partial<Facts> = {}): Facts {
  return {
    temporary: {
      rule: { afterMinutes: null, onClose: false, onSettle: false, ...rule },
      since: at(0),
    },
    session: null,
    latestTurn: {
      turnId: TurnId.make("turn"),
      state: "completed",
      requestedAt: at(1),
      startedAt: at(1),
      completedAt: at(5),
      assistantMessageId: null,
    },
    latestUserMessageAt: at(1),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...patch,
  };
}
const say = (facts: Facts, nowMs: number) =>
  statusText(t, describeTemporaryThread(facts, nowMs)!, nowMs);

describe("what an app says about a temporary chat", () => {
  it("says nothing about an ordinary thread", () => {
    const { temporary: _temporary, ...ordinary } = chat({});
    expect(describeTemporaryThread(ordinary, START)).toBeNull();
  });

  it("counts from the last answer", () => {
    const facts = chat({ afterMinutes: 30 });
    expect(describeTemporaryThread(facts, minutes(6))).toEqual({
      kind: "due",
      atMs: minutes(35),
      closed: false,
      mostMs: 30 * 60_000,
    });
    // An app that looks at its clock every 15 seconds never says 31 minutes.
    expect(say(facts, minutes(5) - 14_000)).toBe("Deleted in 30 minutes");
    expect(say(facts, minutes(6))).toBe("Deleted in 29 minutes");
    expect(say(facts, minutes(40))).toBe("Being deleted…");
  });

  it("says that it was closed, and what holds it", () => {
    const closing = chat({ onClose: true });
    closing.temporary = { ...closing.temporary!, closesAt: at(8) };
    expect(say(closing, minutes(7))).toBe("Closed. Deleted in 60 seconds");
    expect(say(chat({ onClose: true }), minutes(7))).toBe("Deleted when closed");
    const working = chat(
      { afterMinutes: 1 },
      { latestTurn: { ...chat({}).latestTurn!, state: "running", completedAt: null } },
    );
    expect(say(working, minutes(90))).toBe("Stays while the agent works");
    expect(say(chat({ afterMinutes: 1 }, { hasPendingUserInput: true }), minutes(90))).toBe(
      "Stays while it waits for your answer",
    );
  });

  it("puts a rule into one sentence", () => {
    const rule = { afterMinutes: 480, onClose: true, onSettle: true };
    expect(ruleText(t, rule)).toBe(
      "Deleted after 8 hours without activity or when closed or when settled",
    );
    expect(ruleText(t, { afterMinutes: null, onClose: false, onSettle: false })).toBe(
      "Deleted only by you",
    );
  });

  it("rounds the time up, and a rule's to the unit it was meant in", () => {
    expect(temporarySpan(45_200)).toEqual({ unit: "seconds", count: 46 });
    expect(temporarySpan(120_001)).toEqual({ unit: "minutes", count: 3 });
    expect(temporarySpan(3 * 3_600_000)).toEqual({ unit: "hours", count: 3 });
    expect(temporarySpan(-5)).toEqual({ unit: "seconds", count: 0 });
    expect(temporaryRuleSpan(90)).toEqual({ unit: "minutes", count: 90 });
    expect(temporaryRuleSpan(1_440)).toEqual({ unit: "days", count: 1 });
  });

  it("ticks every second only when it is about to go", () => {
    const facts = chat({ afterMinutes: 30 });
    const tick = (nowMs: number) =>
      temporaryStatusTickMs(describeTemporaryThread(facts, nowMs), nowMs);
    expect(tick(minutes(10))).toBe(15_000);
    expect(tick(minutes(34))).toBe(1_000);
    expect(temporaryStatusTickMs(null, START)).toBe(15_000);
  });

  it("knows a chat that belongs to another", () => {
    const facts = chat({});
    facts.temporary = { ...facts.temporary!, parentThreadId: ThreadId.make("parent") };
    expect(describeTemporaryThread(facts, START)?.kind).toBe("open");
  });
});
