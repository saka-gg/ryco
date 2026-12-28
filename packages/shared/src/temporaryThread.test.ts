import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import { describe, expect, it } from "vite-plus/test";

import {
  isManualTemporaryRule,
  temporaryThreadDue,
  temporaryThreadHold,
  type TemporaryThreadState,
} from "./temporaryThread.ts";

const at = (minutes: number, seconds = 0) =>
  new Date(Date.UTC(2026, 11, 28, 12, minutes, seconds)).toISOString();
const ms = (minutes: number, seconds = 0) => Date.parse(at(minutes, seconds));

const NEVER: TemporaryThreadRule = { afterMinutes: null, onClose: false, onSettle: false };

const state = (
  rule: Partial<TemporaryThreadRule>,
  patch: Partial<TemporaryThreadState> & { readonly closesAt?: string } = {},
): TemporaryThreadState => {
  const { closesAt, ...rest } = patch;
  return {
    temporary: {
      rule: { ...NEVER, ...rule },
      since: at(0),
      ...(closesAt === undefined ? {} : { closesAt }),
    },
    sessionStatus: "ready",
    latestTurnState: "completed",
    latestUserMessageAt: at(1),
    latestTurnRequestedAt: at(1),
    latestTurnStartedAt: at(1),
    latestTurnCompletedAt: at(2),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    backgroundLiveness: null,
    hasQueuedFollowUps: false,
    settledAt: null,
    nowMs: ms(3),
    ...rest,
  };
};

describe("temporaryThreadDue", () => {
  it("counts the time without activity from the last word, or from when the rule was set", () => {
    expect(temporaryThreadDue(state({ afterMinutes: 30 }))).toEqual({
      reason: "inactive",
      atMs: ms(32),
    });
    const changed = state({ afterMinutes: 30 });
    expect(
      temporaryThreadDue({ ...changed, temporary: { ...changed.temporary, since: at(20) } })?.atMs,
    ).toBe(ms(50));
  });

  it("deletes nothing by itself without a rule", () => {
    expect(isManualTemporaryRule(NEVER)).toBe(true);
    expect(temporaryThreadDue(state({}, { settledAt: at(2), closesAt: at(4) }))).toBeNull();
  });

  it("takes whichever comes first", () => {
    const rule = { afterMinutes: 30, onClose: true, onSettle: true };
    expect(temporaryThreadDue(state(rule, { closesAt: at(12) }))?.reason).toBe("closed");
    expect(temporaryThreadDue(state(rule, { closesAt: at(40) }))?.reason).toBe("inactive");
    expect(temporaryThreadDue(state(rule, { settledAt: at(3), closesAt: at(12) }))).toEqual({
      reason: "settled",
      atMs: ms(3, 10),
    });
  });

  it.each([
    ["a running turn", { sessionStatus: "running" as const, latestTurnState: "running" as const }],
    ["work in the background", { backgroundLiveness: "working" as const }],
    ["a queued follow-up", { hasQueuedFollowUps: true }],
    ["a message no turn answers yet", { latestUserMessageAt: at(3), nowMs: ms(3, 5) }],
  ])("keeps a chat with %s, whatever its rule", (_name, patch) => {
    const working = state(
      { afterMinutes: 1, onClose: true, onSettle: true },
      { closesAt: at(2), settledAt: at(2), ...patch },
    );
    expect(temporaryThreadHold(working)).toBe("working");
    expect(temporaryThreadDue(working)).toBeNull();
  });

  it("deletes a chat that waits for an answer only for having been closed", () => {
    const waiting = { hasPendingApprovals: true };
    expect(temporaryThreadDue(state({ afterMinutes: 1 }, waiting))).toBeNull();
    expect(
      temporaryThreadDue(
        state({ afterMinutes: 1, onClose: true }, { ...waiting, closesAt: at(9) }),
      ),
    ).toEqual({ reason: "closed", atMs: ms(9) });
  });
});
