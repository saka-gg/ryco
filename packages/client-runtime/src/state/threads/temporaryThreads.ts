import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import {
  TEMPORARY_THREAD_GONE_GRACE_MS,
  TEMPORARY_THREAD_SETTLED_GRACE_MS,
  temporaryThreadDue,
  temporaryThreadHold,
  type TemporaryThreadHold,
  type TemporaryThreadState,
} from "@ryco/shared/temporaryThread";

import type { SidebarThreadSummary } from "./types.ts";

/**
 * What an app says about a temporary chat: when its node deletes it, as far as this device knows.
 * The node decides alone (docs/temporary-chats.md); nothing here deletes anything.
 */
export type TemporaryThreadStatus =
  | { readonly kind: "held"; readonly hold: TemporaryThreadHold }
  /**
   * It goes at `atMs`; `closed`: because nothing shows it. `mostMs` is the time it had at first,
   * which an app whose clock ticks slowly never says more than (`temporaryTimeLeftMs`).
   */
  | {
      readonly kind: "due";
      readonly atMs: number;
      readonly closed: boolean;
      readonly mostMs: number;
    }
  /** Nothing deletes it yet: it waits to be closed, settled or deleted by hand. */
  | { readonly kind: "open"; readonly rule: TemporaryThreadRule };

type TemporaryThreadFacts = Pick<
  SidebarThreadSummary,
  | "temporary"
  | "session"
  | "latestTurn"
  | "latestUserMessageAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "backgroundLiveness"
  | "followUpQueueSummary"
  | "settledOverride"
  | "settledAt"
>;

/** Null for an ordinary thread. */
export function describeTemporaryThread(
  thread: TemporaryThreadFacts,
  nowMs: number,
): TemporaryThreadStatus | null {
  const { temporary, latestTurn } = thread;
  if (temporary === undefined) return null;
  const state: TemporaryThreadState = {
    temporary,
    sessionStatus: thread.session?.orchestrationStatus ?? null,
    latestTurnState: latestTurn?.state ?? null,
    latestTurnRequestedAt: latestTurn?.requestedAt ?? null,
    latestTurnStartedAt: latestTurn?.startedAt ?? null,
    latestTurnCompletedAt: latestTurn?.completedAt ?? null,
    latestUserMessageAt: thread.latestUserMessageAt,
    hasPendingApprovals: thread.hasPendingApprovals,
    hasPendingUserInput: thread.hasPendingUserInput,
    backgroundLiveness: thread.backgroundLiveness ?? null,
    hasQueuedFollowUps: thread.followUpQueueSummary !== undefined,
    settledAt: thread.settledOverride === "settled" ? (thread.settledAt ?? null) : null,
    nowMs,
  };
  const due = temporaryThreadDue(state);
  if (due !== null) {
    const closed = due.reason === "closed";
    const mostMs = closed
      ? TEMPORARY_THREAD_GONE_GRACE_MS
      : due.reason === "settled"
        ? TEMPORARY_THREAD_SETTLED_GRACE_MS
        : (temporary.rule.afterMinutes ?? 0) * 60_000;
    return { kind: "due", atMs: due.atMs, closed, mostMs };
  }
  const hold = temporaryThreadHold(state);
  return hold === null ? { kind: "open", rule: temporary.rule } : { kind: "held", hold };
}

export const temporaryTimeLeftMs = (
  status: Extract<TemporaryThreadStatus, { kind: "due" }>,
  nowMs: number,
): number => Math.min(status.mostMs, status.atMs - nowMs);

/** A span as a person says it, in its largest whole unit, never less than there is. */
export interface TemporarySpan {
  readonly unit: "seconds" | "minutes" | "hours" | "days";
  readonly count: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function temporarySpan(ms: number): TemporarySpan {
  const left = Math.max(0, ms);
  if (left > 2 * DAY_MS) return { unit: "days", count: Math.ceil(left / DAY_MS) };
  if (left > 2 * HOUR_MS) return { unit: "hours", count: Math.ceil(left / HOUR_MS) };
  if (left > 2 * MINUTE_MS) return { unit: "minutes", count: Math.ceil(left / MINUTE_MS) };
  return { unit: "seconds", count: Math.ceil(left / 1_000) };
}

/** The minutes of a rule in the unit they were most likely meant in ("8 hours", "90 minutes"). */
export function temporaryRuleSpan(minutes: number): TemporarySpan {
  if (minutes % (24 * 60) === 0) return { unit: "days", count: minutes / (24 * 60) };
  if (minutes % 60 === 0) return { unit: "hours", count: minutes / 60 };
  return { unit: "minutes", count: minutes };
}

/** How long until the words of a status change: every second only when it is about to go. */
export function temporaryStatusTickMs(status: TemporaryThreadStatus | null, nowMs: number): number {
  return status?.kind === "due" && status.atMs - nowMs <= 2 * MINUTE_MS + 5_000 ? 1_000 : 15_000;
}
