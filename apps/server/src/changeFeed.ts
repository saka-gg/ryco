import { Effect, Queue, Stream } from "effect";

interface Listener<T> {
  readonly pending: Map<string, T>;
  readonly accepts: (change: T, origin: object | undefined) => boolean;
  resync: boolean;
  readonly wake: Queue.Queue<void>;
}

/**
 * Bounded, process-local invalidation hints. The initial position covers every
 * write up to the first drain. A slow connection keeps one hint per key, then
 * just one full refresh. Publishing a change never waits for a reader.
 */
export function makeChangeFeed<T>(options: {
  readonly backlog: number;
  readonly reset: (position: { feed: string; sequence: number }) => T;
  /** Use recent matching hints to narrow the reset position of filtered streams. */
  readonly scopedPositions?: boolean;
  readonly merge?: (previous: T, next: T) => T;
}) {
  const listeners = new Set<Listener<T>>();
  const feed = crypto.randomUUID();
  let sequence = 0;
  // A bounded index of the last matching write per key. A position older
  // than the floor may have missed an evicted key, so refresh conservatively.
  // Never retain an originating socket.
  const recent = options.scopedPositions
    ? new Map<string, { sequence: number; change: T }>()
    : null;
  let floor = 0;
  const position = Effect.sync(() => ({ feed, sequence }));
  const publish = (key: string, change: T, origin?: object) =>
    Effect.sync(() => {
      sequence += 1;
      if (recent) {
        recent.delete(key);
        recent.set(key, { sequence, change });
        if (recent.size > options.backlog) {
          const oldest = recent.entries().next().value;
          if (oldest) {
            floor = oldest[1].sequence;
            recent.delete(oldest[0]);
          }
        }
      }
      for (const listener of listeners) {
        if (!listener.accepts(change, origin)) continue;
        if (!listener.resync) {
          const previous = listener.pending.get(key);
          listener.pending.set(
            key,
            previous === undefined || !options.merge ? change : options.merge(previous, change),
          );
          if (listener.pending.size > options.backlog) {
            listener.resync = true;
            listener.pending.clear();
          }
        }
        Queue.offerUnsafe(listener.wake, undefined);
      }
    });

  const drain = (listener: Listener<T>): ReadonlyArray<T> => {
    if (listener.resync) {
      listener.resync = false;
      listener.pending.clear();
      if (!recent) return [options.reset({ feed, sequence })];
      let through = floor;
      for (const hint of recent.values()) {
        if (listener.accepts(hint.change, undefined)) through = hint.sequence;
      }
      return [options.reset({ feed, sequence: through })];
    }
    const changes = [...listener.pending.values()];
    listener.pending.clear();
    return changes;
  };
  const changes = (accepts: Listener<T>["accepts"] = () => true) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const wake = yield* Queue.sliding<void>(1);
        const listener: Listener<T> = { pending: new Map(), resync: true, wake, accepts };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            listeners.add(listener);
            Queue.offerUnsafe(wake, undefined);
          }),
          () => Effect.sync(() => listeners.delete(listener)),
        );
        return Stream.fromQueue(wake).pipe(
          Stream.flatMap(() => Stream.fromIterable(drain(listener))),
        );
      }),
    );
  return { publish, position, changes };
}
