import { expect, it } from "vite-plus/test";

import { createTestClientCache } from "../../test/support/clientCache.ts";
import { createSnapshotDb } from "./snapshotDb.ts";

it("ends a transaction whose BEGIN ran although its caller was told it failed", async () => {
  const cache = createTestClientCache();
  let late = true;
  const db = createSnapshotDb(async () => ({
    ...cache,
    execAsync: async (sql) => {
      await cache.execAsync(sql);
      if (sql === "BEGIN" && late) {
        late = false;
        throw new Error("client-cache.execute did not answer within 30 s.");
      }
    },
  }));
  await expect(db.removeEnvironment("studio")).rejects.toThrow("did not answer");
  await expect(db.removeEnvironment("studio")).resolves.toBeUndefined();
});
