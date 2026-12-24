import {
  createSnapshotDb as createSharedSnapshotDb,
  type SnapshotDb,
  type SnapshotDbHandle,
} from "@ryco/mobile-core/persistence/snapshotDb";

export * from "@ryco/mobile-core/persistence/snapshotDb";

const DATABASE_NAME = "ryco-client-cache.db";

/**
 * `expo-sqlite` is imported lazily: it reaches react-native at module scope,
 * which the node test runner cannot parse. Tests inject a handle backed by
 * `node:sqlite` instead.
 */
async function openExpoSqliteHandle(): Promise<SnapshotDbHandle> {
  const SQLite = await import("expo-sqlite");
  return SQLite.openDatabaseAsync(DATABASE_NAME);
}

export function createSnapshotDb(
  open: () => Promise<SnapshotDbHandle> = openExpoSqliteHandle,
): SnapshotDb {
  return createSharedSnapshotDb(open);
}
