import { DatabaseSync } from "node:sqlite";

import type { SnapshotDbHandle } from "../../src/persistence/snapshotDb.ts";

/** The app's client cache in memory. A core started on the same one finds what was kept. */
export function createTestClientCache(sqlite = new DatabaseSync(":memory:")): SnapshotDbHandle {
  return {
    execAsync: async (sql) => sqlite.exec(sql),
    runAsync: async (sql, params) => sqlite.prepare(sql).run(...params),
    getAllAsync: async <T>(sql: string, params: Array<string | number | null>) =>
      sqlite.prepare(sql).all(...params) as T[],
    getFirstAsync: async <T>(sql: string, params: Array<string | number | null>) =>
      (sqlite.prepare(sql).get(...params) ?? null) as T | null,
  };
}

/** Answers the host's `client-cache` service from it. */
export async function callClientCache(
  cache: SnapshotDbHandle,
  name: string,
  { sql, params }: { readonly sql: string; readonly params: Array<string | number | null> },
): Promise<Record<string, unknown>> {
  switch (name) {
    case "client-cache.execute":
      await cache.execAsync(sql);
      return {};
    case "client-cache.run":
      await cache.runAsync(sql, params);
      return {};
    case "client-cache.all":
      return { rows: await cache.getAllAsync(sql, params) };
    default:
      throw new Error(`No service ${name}.`);
  }
}
