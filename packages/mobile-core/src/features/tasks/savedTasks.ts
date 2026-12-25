import type { EnvironmentId } from "@ryco/contracts";
import { utf8ByteLength } from "@ryco/shared/byteSize";

import { storedSavedQueryVersion } from "../../persistence/savedQueryStore.ts";
import type { SnapshotDb } from "../../persistence/snapshotDb.ts";
import type { TaskCopies } from "./cacheStorage.ts";

const KEY = "tasks.list";
const SCHEMA_VERSION = storedSavedQueryVersion(1);

/**
 * Each machine's last read task list, beside what else the machines answered: it counts into a
 * machine's saved content and goes with it. Written past the saved-query store, whose limit for
 * one answer is smaller than a long task list.
 */
export function createSavedTasks(
  db: Pick<
    SnapshotDb,
    "listSavedQueryStats" | "loadSavedQuery" | "removeSavedQueries" | "saveSavedQuery"
  >,
): TaskCopies {
  return {
    read: async (environmentId: EnvironmentId) => {
      const row = await db.loadSavedQuery(environmentId, KEY);
      return row?.schemaVersion === SCHEMA_VERSION ? row.payload : null;
    },
    write: (environmentId, copy) =>
      copy === null
        ? db.removeSavedQueries([{ environmentId, key: KEY }])
        : db.saveSavedQuery({
            environmentId,
            key: KEY,
            schemaVersion: SCHEMA_VERSION,
            payload: copy,
            payloadBytes: utf8ByteLength(copy),
            updatedAt: Date.now(),
          }),
    removeAll: async () =>
      db.removeSavedQueries(
        (await db.listSavedQueryStats(KEY)).filter((entry) => entry.key === KEY),
      ),
  };
}
