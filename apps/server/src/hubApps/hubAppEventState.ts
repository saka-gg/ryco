/**
 * What happened in a watch since its cursor (`events.wait`, `docs/hub-apps.md`). Pure.
 *
 * The cursor holds which threads worked, which ones waited for their person and why, and which
 * finished just before it was made. Comparing that with where the threads stand now finds every
 * change, whatever ended the last wait: the node keeps nothing and a lost connection loses nothing.
 * Several changes of one thread between two looks are one: how it stands now.
 *
 * @module hubApps/hubAppEventState
 */
import { createHash } from "node:crypto";

import type { OrchestrationThreadShell } from "@ryco/contracts";
import { HUB_APP_WATCH_EVENTS_MAX, type HubAppFinishedAs } from "@ryco/contracts/hub-app-calls";

import { threadStatus } from "./hubAppViews.ts";

/** How far before a look a finish may lie that the look did not see yet. */
const LOOK_MARGIN_MS = 5_000;
/** The most entries a cursor holds; a test keeps it within `HUB_APP_WATCH_CURSOR_MAX_CHARS`. */
export const CURSOR_ENTRIES_MAX = 500;
const MARK_CHARS = 8;

const digest = (...parts: ReadonlyArray<string>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
export const eventIdOf = (...parts: ReadonlyArray<string>): string =>
  `evt_${digest(...parts).slice(0, 22)}`;
/** Short, for cursors: two of the few in one cursor are not the same by chance. */
export const markOf = (...parts: ReadonlyArray<string>): string =>
  digest(...parts).slice(0, MARK_CHARS);

export interface WatchPosition {
  readonly at: number;
  readonly working: ReadonlySet<string>;
  /** What waits for a person, and for requests: the ones told. */
  readonly waiting: ReadonlySet<string>;
  readonly finished: ReadonlySet<string>;
}

export const encodePosition = (position: WatchPosition): string =>
  Buffer.from(
    JSON.stringify([
      1,
      position.at,
      [...position.working],
      [...position.waiting],
      [...position.finished],
    ]),
  ).toString("base64url");

const isMarks = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((mark) => typeof mark === "string");

/** `null` for one this node cannot read. */
export const decodePosition = (cursor: string): WatchPosition | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(value)) return null;
    const [version, at, working, waiting, finished] = value as ReadonlyArray<unknown>;
    return version === 1 &&
      typeof at === "number" &&
      Number.isFinite(at) &&
      isMarks(working) &&
      isMarks(waiting) &&
      isMarks(finished)
      ? {
          at,
          working: new Set(working),
          waiting: new Set(waiting),
          finished: new Set(finished),
        }
      : null;
  } catch {
    return null;
  }
};

/** Whether its cursor still fits into what the Hub and the next request take. */
export const fitsCursor = (position: WatchPosition): boolean =>
  position.working.size + position.waiting.size + position.finished.size <= CURSOR_ENTRIES_MAX;

export interface ThreadChange {
  readonly eventId: string;
  readonly event: "thread.finished" | "thread.needs_you";
  readonly at: string;
  readonly thread: OrchestrationThreadShell;
  readonly finishedAs?: HubAppFinishedAs;
}

const finishedAs = ({ latestTurn, session }: OrchestrationThreadShell): HubAppFinishedAs => {
  if (latestTurn?.state === "completed") return "completed";
  if (latestTurn?.state === "error" || session?.status === "error") return "failed";
  if (
    latestTurn?.state === "interrupted" ||
    session?.status === "interrupted" ||
    session?.status === "stopped"
  ) {
    return "stopped";
  }
  return "unknown";
};

/**
 * The changes of `threads` since `from`, oldest first, and the position after them. Without a
 * position, `tellCurrent` tells how threads that do not work stand now; otherwise only what comes
 * next counts.
 */
export const threadChangesSince = (input: {
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
  /** The newest question of each thread that waits for an answer, by its id. */
  readonly questions: ReadonlyMap<string, string>;
  readonly from: WatchPosition | null;
  readonly tellCurrent: boolean;
  /** Absent: every change. What is not wanted still counts as seen. */
  readonly wanted?: (event: ThreadChange["event"]) => boolean;
  readonly now: number;
}): {
  readonly changes: ReadonlyArray<ThreadChange>;
  readonly position: WatchPosition;
  readonly truncated: boolean;
} => {
  const { from, now } = input;
  const working = new Set<string>();
  const waiting = new Set<string>();
  const finished = new Set<string>();
  const changes: Array<ThreadChange> = [];
  for (const thread of input.threads) {
    const { status, waitingFor } = threadStatus(thread, now);
    const turnId = thread.latestTurn?.turnId ?? "";
    const threadMark = markOf(thread.id);
    if (status === "working") {
      working.add(threadMark);
      continue;
    }
    if (status === "waiting") {
      // What tells this reason to wait from the one before it, in the same turn and words.
      const asked =
        thread.pendingApprovalRequestId ??
        (thread.hasPendingUserInput ? input.questions.get(thread.id) : undefined) ??
        thread.followUpQueueSummary?.hold?.heldAt ??
        "";
      const why = [thread.id, turnId, waitingFor ?? "", asked];
      const mark = markOf(...why);
      waiting.add(mark);
      if (from === null ? input.tellCurrent : !from.waiting.has(mark)) {
        changes.push({
          eventId: eventIdOf("needs_you", ...why),
          event: "thread.needs_you",
          at: thread.updatedAt,
          thread,
        });
      }
      continue;
    }
    // Idle, or failed: it finished something, or never began.
    const didWork = from?.working.has(threadMark) === true;
    if (thread.latestTurn === null && status !== "failed" && !didWork) continue;
    const at = thread.latestTurn?.completedAt ?? thread.session?.updatedAt ?? thread.updatedAt;
    const finishedAt = Date.parse(at);
    const mark = markOf(thread.id, turnId);
    if (finishedAt >= now - LOOK_MARGIN_MS) finished.add(mark);
    const isNew =
      from === null
        ? input.tellCurrent
        : !from.finished.has(mark) && (didWork || finishedAt >= from.at - LOOK_MARGIN_MS);
    if (!isNew) continue;
    changes.push({
      eventId: eventIdOf("finished", thread.id, turnId, turnId === "" ? at : ""),
      event: "thread.finished",
      at,
      thread,
      finishedAs: finishedAs(thread),
    });
  }
  const oldestFirst = changes
    .filter(({ event }) => input.wanted?.(event) !== false)
    .toSorted((left, right) => Date.parse(left.at) - Date.parse(right.at));
  return {
    changes: oldestFirst.slice(-HUB_APP_WATCH_EVENTS_MAX),
    position: { at: now, working, waiting, finished },
    truncated: oldestFirst.length > HUB_APP_WATCH_EVENTS_MAX,
  };
};
