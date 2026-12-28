/**
 * When a temporary chat is deleted (docs/temporary-chats.md): one rule for the node, which
 * deletes it, and for every app, which says when.
 */
import type {
  TemporaryThreadDeletionReason,
  TemporaryThreadRule,
  ThreadTemporary,
} from "@ryco/contracts/temporary-thread";

import { queuedTurnIdleBlocker, type QueuedTurnIdleInput } from "./threadSettlement.ts";

/** What a temporary chat is called wherever its own title would outlive it. */
export const TEMPORARY_THREAD_TITLE = "Temporary chat";

/** What a person can start with; the node takes any number of minutes up to 30 days. */
export const TEMPORARY_THREAD_MINUTE_CHOICES = [5, 30, 60, 8 * 60, 24 * 60, 7 * 24 * 60] as const;

/** A temporary chat as Ryco offers it first: gone an hour after the last word. */
export const DEFAULT_TEMPORARY_THREAD_RULE: TemporaryThreadRule = {
  afterMinutes: 60,
  onClose: false,
  onSettle: false,
};

/** Leaving a chat deletes it this much later, so coming straight back finds it. */
export const TEMPORARY_THREAD_LEFT_GRACE_MS = 2 * 60_000;
/**
 * The app that showed the chat went without saying so (its window or tab closed, it crashed, the
 * network dropped, the phone slept), or the chat went on working after it was left.
 */
export const TEMPORARY_THREAD_GONE_GRACE_MS = 10 * 60_000;
/** Settling a chat can be undone for this long. */
export const TEMPORARY_THREAD_SETTLED_GRACE_MS = 10_000;

export interface TemporaryThreadState extends Omit<QueuedTurnIdleInput, "archivedAt"> {
  readonly temporary: ThreadTemporary;
  readonly latestTurnStartedAt: string | null;
  readonly latestTurnCompletedAt: string | null;
  /** Follow-ups wait in the chat's queue. */
  readonly hasQueuedFollowUps: boolean;
  /** When the chat counts as settled, by hand or by the node's own rule; null while active. */
  readonly settledAt: string | null;
}

/** What keeps the chat: its agent works, or it waits for the person's answer. */
export type TemporaryThreadHold = "working" | "waiting";

export function temporaryThreadHold(state: TemporaryThreadState): TemporaryThreadHold | null {
  if (state.hasQueuedFollowUps) return "working";
  switch (queuedTurnIdleBlocker({ ...state, archivedAt: null })) {
    case null:
    case "thread-archived":
      return null;
    case "pending-approval":
    case "pending-user-input":
      return "waiting";
    default:
      return "working";
  }
}

export interface TemporaryThreadDue {
  readonly reason: Exclude<TemporaryThreadDeletionReason, "parent">;
  readonly atMs: number;
}

const newestMs = (timestamps: ReadonlyArray<string | null>): number =>
  Math.max(
    ...timestamps.map((value) => {
      const ms = value === null ? Number.NaN : Date.parse(value);
      return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
    }),
  );

/**
 * What deletes the chat next and when, by its facts as they are now; null while nothing does.
 *
 * Nothing deletes a chat whose agent works. A chat waiting for the person is only deleted for
 * having been closed: the person left it with its question open.
 */
export function temporaryThreadDue(state: TemporaryThreadState): TemporaryThreadDue | null {
  const { rule, since, closesAt } = state.temporary;
  const hold = temporaryThreadHold(state);
  if (hold === "working") return null;
  const due: TemporaryThreadDue[] = [];
  if (rule.onClose && closesAt !== undefined) {
    due.push({ reason: "closed", atMs: Date.parse(closesAt) });
  }
  if (hold === null && rule.onSettle && state.settledAt !== null) {
    // A rule that is changed on a settled chat gives the same time to think again.
    due.push({
      reason: "settled",
      atMs: newestMs([state.settledAt, since]) + TEMPORARY_THREAD_SETTLED_GRACE_MS,
    });
  }
  if (hold === null && rule.afterMinutes !== null) {
    const lastActivityMs = newestMs([
      since,
      state.latestUserMessageAt,
      state.latestTurnRequestedAt,
      state.latestTurnStartedAt,
      state.latestTurnCompletedAt,
    ]);
    due.push({ reason: "inactive", atMs: lastActivityMs + rule.afterMinutes * 60_000 });
  }
  return (
    due
      .filter((entry) => Number.isFinite(entry.atMs))
      .toSorted((left, right) => left.atMs - right.atMs)[0] ?? null
  );
}

/** Whether nothing but the person deletes the chat. */
export const isManualTemporaryRule = (rule: TemporaryThreadRule): boolean =>
  rule.afterMinutes === null && !rule.onClose && !rule.onSettle;

export const sameTemporaryRule = (left: TemporaryThreadRule, right: TemporaryThreadRule): boolean =>
  left.afterMinutes === right.afterMinutes &&
  left.onClose === right.onClose &&
  left.onSettle === right.onSettle;
