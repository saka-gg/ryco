/**
 * The guest store with its database, opened on the first guest-sharing call
 * (`GuestShareService.ts` loads this module through `import()`): the store starts from the
 * database's rows, and `flush` writes the rows of every link that changed since.
 *
 * Writes are serialized and each one reads the store's state when it runs, so the last write of a
 * link always carries its newest state. A write that fails marks its links changed again, so the
 * next flush retries them.
 *
 * @module guestShare/guestShareRuntime
 */
import { Effect, Semaphore } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { type GuestShareRepository, makeGuestShareRepository } from "./GuestShareRepository.ts";
import { type GuestShareStoreOptions, makeGuestShareStore } from "./GuestShareStore.ts";

export interface GuestShareRuntime {
  readonly store: ReturnType<typeof makeGuestShareStore>;
  /** Writes what changed; fails when the database refused it (the change stays pending). */
  readonly flush: Effect.Effect<void, SqlError>;
}

export const openGuestShareRuntime = (
  options: GuestShareStoreOptions,
  sql: SqlClient.SqlClient | undefined,
): Effect.Effect<GuestShareRuntime, SqlError> =>
  Effect.gen(function* () {
    const repository: GuestShareRepository | null =
      sql === undefined ? null : makeGuestShareRepository(sql);
    const store = makeGuestShareStore(options);
    if (repository !== null) {
      const rows = yield* repository.load;
      store.hydrate(rows.links, rows.guests);
    }
    const writing = yield* Semaphore.make(1);
    const flush = writing.withPermits(1)(
      Effect.suspend(() => {
        const rows = store.takeDirty();
        if (repository === null || rows.length === 0) return Effect.void;
        return repository
          .write(rows)
          .pipe(
            Effect.tapError(() =>
              Effect.sync(() => store.markDirty(rows.map((row) => row.link.shareId))),
            ),
          );
      }),
    );
    return { store, flush };
  });
