/**
 * Share only overlapping reads. The owner chooses a key that includes every input
 * affecting access and the result, including the operation when sharing a table.
 * Complete each caller separately so a disconnect only stops the underlying work
 * when the last caller leaves. Completed results and failures are never retained.
 */
import { createHash } from "node:crypto";

import { Deferred, Effect, Fiber } from "effect";

/** Keep credentials, remote URLs and query text out of the table, with a fixed key size. */
export function credentialReadKey(credential: string, ...inputs: ReadonlyArray<unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify(inputs))
    .update("\0")
    .update(credential)
    .digest("hex");
}

interface Entry {
  readonly result: Deferred.Deferred<unknown, unknown>;
  waiters: number;
  fiber: Fiber.Fiber<void> | undefined;
}

export function makeSharedReads(options?: {
  readonly capacity?: number;
  readonly maxKeyLength?: number;
}) {
  const capacity = options?.capacity ?? 64;
  const maxKeyLength = options?.maxKeyLength ?? 4096;
  const entries = new Map<string, Entry>();
  let started = 0;

  const read = <A, E, R>(
    key: string,
    load: Effect.Effect<A, E, R>,
    // Optional fresh access check only for a caller joining existing work.
    verifyJoin?: Effect.Effect<boolean>,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const existing = entries.get(key);
        if (!existing) {
          started++;
          // Avoid evicting a live read. Excess or oversized keys run independently.
          if (entries.size >= capacity || key.length > maxKeyLength) return yield* restore(load);
        }
        const entry: Entry = existing ?? {
          result: Deferred.makeUnsafe<unknown, unknown>(),
          waiters: 0,
          fiber: undefined,
        };
        const remove = () => {
          if (entries.get(key) === entry) entries.delete(key);
        };
        entry.waiters++;
        if (!existing) {
          entries.set(key, entry);
          entry.fiber = yield* load.pipe(
            Effect.exit,
            Effect.map((exit) => {
              remove();
              Deferred.doneUnsafe(entry.result, exit);
            }),
            Effect.forkDetach({ uninterruptible: false }),
          );
        }
        const leave = Effect.suspend(() => {
          entry.waiters--;
          if (entry.waiters > 0 || Deferred.isDoneUnsafe(entry.result)) return Effect.void;
          remove();
          return entry.fiber ? Fiber.interrupt(entry.fiber) : Effect.void;
        });
        // The key identifies one operation, with one result and error type.
        const result = Deferred.await(entry.result as Deferred.Deferred<A, E>);
        if (existing && verifyJoin) {
          // Keep the first read alive during verification, including when its
          // initiating client disconnects. Never pass along even its failure
          // if the joining caller no longer has the same access.
          const verified = yield* restore(
            Effect.flatMap(verifyJoin, (allowed) =>
              allowed ? Effect.exit(result) : Effect.succeed(null),
            ),
          ).pipe(Effect.ensuring(leave));
          if (verified !== null) return yield* verified;
          started++;
          return yield* restore(load);
        }
        return yield* restore(result).pipe(Effect.ensuring(leave));
      }),
    );

  return {
    read,
    /** After a write, existing callers may finish but no new read can join them. */
    clear: Effect.sync(() => entries.clear()),
    get started() {
      return started;
    },
  };
}
