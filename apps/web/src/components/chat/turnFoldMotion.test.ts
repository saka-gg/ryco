import { TurnId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { advanceTurnFoldMotion, type TurnFoldMotion } from "./turnFoldMotion";

const turnId = TurnId.make("turn-1");
const AT = "2026-01-01T00:00:00Z";
const AT_REST: TurnFoldMotion = { folds: null, moving: new Map(), settled: new Set() };

function rows(status: "running" | "settled", expanded: boolean, chapters = 1) {
  const fold: MessagesTimelineRow = {
    kind: "turn-fold",
    id: `turn-fold:${status}`,
    createdAt: AT,
    turnId,
    foldId: `turn-fold:${status}`,
    status,
    durationStart: AT,
    label: null,
    expanded,
    entries: [],
    diffSummary: undefined,
    results: { agents: 0, images: 0, pages: 0 },
  };
  const listed = Array.from(
    { length: expanded ? chapters : 0 },
    (_, index): MessagesTimelineRow => ({
      kind: "chapter",
      id: `chapter:${index}`,
      createdAt: AT,
      turnId,
      message: null,
      entries: [],
      status: "done",
      stepsExpanded: false,
      turnSettled: status === "settled",
    }),
  );
  return [fold, ...listed];
}

describe("advanceTurnFoldMotion", () => {
  it("shows a turn as it is when the timeline first sees it", () => {
    const first = advanceTurnFoldMotion(AT_REST, rows("settled", true), true);
    expect(first.moving.size).toBe(0);
    expect(first.settled.size).toBe(0);
    // Nothing moved since: the same motion, so nothing re-renders.
    expect(advanceTurnFoldMotion(first, rows("settled", true), true)).toBe(first);
  });

  it("closes a turn that settles, and lets its results rise", () => {
    const running = advanceTurnFoldMotion(AT_REST, rows("running", true), true);
    const settled = advanceTurnFoldMotion(running, rows("settled", false), true);
    expect(settled.moving.get(turnId)).toBe("closing");
    expect(settled.settled.has(turnId)).toBe(true);
  });

  it("settles a turn that stays open without moving its work", () => {
    const running = advanceTurnFoldMotion(AT_REST, rows("running", true), true);
    const settled = advanceTurnFoldMotion(running, rows("settled", true), true);
    expect(settled.moving.size).toBe(0);
    expect(settled.settled.has(turnId)).toBe(true);
  });

  it("opens a turn, at once when it is long", () => {
    const folded = advanceTurnFoldMotion(AT_REST, rows("settled", false), true);
    const opened = advanceTurnFoldMotion(folded, rows("settled", true, 3), true);
    expect(opened.moving.get(turnId)).toBe("opening");
    const long = advanceTurnFoldMotion(folded, rows("settled", true, 30), true);
    expect(long.moving.size).toBe(0);
  });

  it("moves nothing under reduced motion", () => {
    const running = advanceTurnFoldMotion(AT_REST, rows("running", true), true);
    const settled = advanceTurnFoldMotion(running, rows("settled", false), false);
    expect(settled.moving.size).toBe(0);
    expect(settled.settled.size).toBe(0);
    expect(settled.folds?.get(turnId)).toEqual({ expanded: false, running: false });
  });
});
