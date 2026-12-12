/**
 * One thread-window load for every subscriber asking for the same window at
 * the same time.
 *
 * Two clients (a Mac and a phone, or two tabs) opening the same thread, or a
 * reconnect that re-subscribes every retained window on several connections
 * at once, each ran the same window read: a few hundred rows, decoded and
 * measured, on the main database connection. Loads are keyed by everything
 * that shapes the window (thread, limits, payload mode, budgets); a request
 * that arrives while an equal load runs waits for it instead of reading again.
 * A window read before a subscriber arrived is still correct for it: the
 * subscription replays every event after the window's `snapshotSequence`.
 *
 * Only in-flight loads are shared; a finished window is never served again.
 * The load runs on its own fiber, so one subscriber leaving does not cancel it
 * for the others; it is interrupted once every waiter has left.
 *
 * @module sharedThreadWindowLoads
 */
import { Effect } from "effect";

import { makeSharedReads } from "../../sharedReads.ts";

const tables = new WeakMap<object, ReturnType<typeof makeSharedReads>>();

/** Loads started per owner (tests and diagnostics). */
export const sharedThreadWindowLoadCount = (owner: object): number =>
  tables.get(owner)?.started ?? 0;

/**
 * Runs `load`, or joins the in-flight load of `owner` (the projection query
 * the windows are read from) under the same `key`.
 */
export const loadSharedThreadWindow = <A, E>(
  owner: object,
  key: string,
  load: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    let table = tables.get(owner);
    if (table === undefined) {
      table = makeSharedReads({ capacity: Infinity, maxKeyLength: Infinity });
      tables.set(owner, table);
    }
    return table.read(key, load);
  });
