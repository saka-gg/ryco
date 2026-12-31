// FILE: turnFoldMotion.ts
// Purpose: What moves when a turn's work folds away under its header, opens again, or settles.
//          The rows are virtualized and each is its own list item, so the fold keeps its rows
//          until they have closed, and tells each of them which way it is going.
// Layer: Chat timeline
// Exports: advanceTurnFoldMotion, useTurnFoldMotion, TurnFoldMotionCtx, types

import type { TurnId } from "@ryco/contracts";
import { createContext, useEffect, useMemo, useState } from "react";

import { isReducedMotionEffective } from "~/themes/appearancePreferences";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export type TurnFoldMotionKind = "opening" | "closing";

/** The `turn-work` animation in index.css, and a little more. */
const FOLD_MOTION_MS = 340 + 40;
/**
 * A longer turn opens at once: rows that grow from nothing would have the list mount every one
 * of them to fill the view.
 */
const MAX_OPENING_CHAPTERS = 8;
/** Long enough for the results of a settled turn to rise in (420 ms, staggered by 45 ms). */
const SETTLED_ENTRANCE_MS = 1_000;

export interface TurnFoldMotion {
  /** Each turn's header as it last was; null before the first rows. */
  readonly folds: ReadonlyMap<
    TurnId,
    { readonly expanded: boolean; readonly running: boolean }
  > | null;
  readonly moving: ReadonlyMap<TurnId, TurnFoldMotionKind>;
  /** Turns that settled just now, while this timeline was open. */
  readonly settled: ReadonlySet<TurnId>;
}

const NONE_MOVING: ReadonlyMap<TurnId, TurnFoldMotionKind> = new Map();
const NONE_SETTLED: ReadonlySet<TurnId> = new Set();
const AT_REST: TurnFoldMotion = { folds: null, moving: NONE_MOVING, settled: NONE_SETTLED };

export const TurnFoldMotionCtx = createContext<TurnFoldMotion>(AT_REST);

/** The motion after `rows` replaced the rows it last saw; `current` itself when nothing moved. */
export function advanceTurnFoldMotion(
  current: TurnFoldMotion,
  rows: ReadonlyArray<MessagesTimelineRow>,
  animates: boolean,
): TurnFoldMotion {
  const folds = new Map<TurnId, { expanded: boolean; running: boolean }>();
  const moving = new Map(current.moving);
  const settled = new Set(current.settled);
  let changed = current.folds === null;
  const chapterCount = (turnId: TurnId) =>
    rows.filter((row) => row.kind === "chapter" && row.turnId === turnId).length;
  for (const row of rows) {
    if (row.kind !== "turn-fold") continue;
    const next = { expanded: row.expanded, running: row.status === "running" };
    folds.set(row.turnId, next);
    const previous = current.folds?.get(row.turnId);
    if (previous?.expanded === next.expanded && previous.running === next.running) continue;
    changed = true;
    if (!previous || !animates) continue;
    if (previous.expanded && !next.expanded) moving.set(row.turnId, "closing");
    else if (!previous.expanded && next.expanded) {
      if (chapterCount(row.turnId) <= MAX_OPENING_CHAPTERS) moving.set(row.turnId, "opening");
      else moving.delete(row.turnId);
    }
    if (previous.running && !next.running) settled.add(row.turnId);
  }
  if (!changed && folds.size === current.folds?.size) return current;
  return {
    folds,
    moving: moving.size === 0 ? NONE_MOVING : moving,
    settled: settled.size === 0 ? NONE_SETTLED : settled,
  };
}

/** The turns' motion; feed it the rows derived with it, during render. */
export function useTurnFoldMotion() {
  const [motion, setMotion] = useState(AT_REST);
  const { moving, settled } = motion;
  useEffect(() => {
    if (moving === NONE_MOVING) return;
    const timeout = window.setTimeout(
      () => setMotion((current) => ({ ...current, moving: NONE_MOVING })),
      FOLD_MOTION_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [moving]);
  useEffect(() => {
    if (settled === NONE_SETTLED) return;
    const timeout = window.setTimeout(
      () => setMotion((current) => ({ ...current, settled: NONE_SETTLED })),
      SETTLED_ENTRANCE_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [settled]);
  const observeRows = (rows: ReadonlyArray<MessagesTimelineRow>) => {
    const next = advanceTurnFoldMotion(motion, rows, !isReducedMotionEffective());
    if (next !== motion) setMotion(next);
  };
  /** Folds still closing: the timeline keeps their rows. */
  const closingTurnIds = useMemo<ReadonlySet<TurnId>>(
    () => new Set([...moving].flatMap(([turnId, kind]) => (kind === "closing" ? [turnId] : []))),
    [moving],
  );
  return { motion, closingTurnIds, observeRows };
}
