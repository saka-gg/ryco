import type { LocalTaskChange, LocalTaskChangePosition } from "@ryco/contracts";
import { Effect, type Stream } from "effect";
import { makeChangeFeed } from "../changeFeed.ts";

/** The most changed tasks a listener holds before it is told to read everything instead. */
export const LOCAL_TASK_CHANGE_BACKLOG = 256;

/**
 * The node's task changes, for the clients showing tasks. A change only says which task to read
 * again, so a listener holds each changed task once (a deletion wins) instead of a queue of
 * events: one that falls behind (a stalled connection) holds at most `backlog` tasks, and past
 * that just the word to read everything. Each listener's first change, sent once it listens, is
 * that word: nothing that changed before can be missed. The word carries the position it covers
 * (`{ position }`), counting every change published before it was sent; a change is published
 * only after its write committed, so a read stamped at or past that position holds them all.
 */
export interface LocalTaskChangeFeed {
  readonly publish: (taskId: string, deleted?: boolean) => Effect.Effect<void>;
  /** Where the changes stand now; read it before reading tasks to stamp the read. */
  readonly position: Effect.Effect<LocalTaskChangePosition>;
  readonly changes: Stream.Stream<LocalTaskChange>;
}

export const makeLocalTaskChangeFeed = (
  backlog = LOCAL_TASK_CHANGE_BACKLOG,
): Effect.Effect<LocalTaskChangeFeed> =>
  Effect.sync(() => {
    const feed = makeChangeFeed<LocalTaskChange>({
      backlog,
      reset: (position) => ({ position }),
      merge: (previous, next) => (previous.deleted ? previous : next),
    });
    return {
      publish: (taskId, deleted = false) =>
        feed.publish(taskId, deleted ? { taskId, deleted } : { taskId }),
      position: feed.position,
      changes: feed.changes(),
    };
  });
