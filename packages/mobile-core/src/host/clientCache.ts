import type { SnapshotDbHandle } from "../persistence/snapshotDb.ts";
import type { HostServices } from "./services.ts";

/** Opens the host's `client-cache` database for `createSnapshotDb`. */
export function createHostClientCache(
  host: HostServices["client-cache"],
): () => Promise<SnapshotDbHandle> {
  const all = async <Row>(sql: string, params: Array<string | number | null>) =>
    (await host.all({ sql, params })).rows as Row[];
  return async () => {
    // The connection outlives a core: one that stopped inside a transaction left it open.
    await host.execute({ sql: "ROLLBACK" }).catch(() => {
      // It had not.
    });
    return {
      execAsync: async (sql) => void (await host.execute({ sql })),
      runAsync: (sql, params) => host.run({ sql, params }),
      getAllAsync: all,
      getFirstAsync: async <Row>(sql: string, params: Array<string | number | null>) =>
        (await all<Row>(sql, params))[0] ?? null,
    };
  };
}
