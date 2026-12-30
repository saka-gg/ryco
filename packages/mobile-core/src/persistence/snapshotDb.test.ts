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

it("goes on with a file that was damaged and started over while it was in use", async () => {
  let cache = createTestClientCache();
  const db = createSnapshotDb(async () => ({
    execAsync: (sql) => cache.execAsync(sql),
    runAsync: (sql, params) => cache.runAsync(sql, params),
    getAllAsync: (sql, params) => cache.getAllAsync(sql, params),
    getFirstAsync: (sql, params) => cache.getFirstAsync(sql, params),
  }));
  expect(await db.loadEnvironmentEnvelopes()).toEqual([]);
  cache = createTestClientCache();
  await expect(db.loadEnvironmentEnvelopes()).rejects.toThrow("no such table");
  expect(await db.loadEnvironmentEnvelopes()).toEqual([]);
  expect(db.startedOver?.()).toBe(1);
});
