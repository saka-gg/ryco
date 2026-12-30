import { readFileSync } from "node:fs";

import { expect, it } from "vite-plus/test";

import { STORAGE_SENTENCES } from "../src/features/settings/model/storageText.ts";

it("translates sentences a machine still says about its storage, word for word", () => {
  const service = readFileSync(
    new URL("../../../apps/server/src/storage/StorageService.ts", import.meta.url),
    "utf8",
  );
  expect(STORAGE_SENTENCES.length).toBeGreaterThan(50);
  expect(STORAGE_SENTENCES.filter(({ english }) => !service.includes(english))).toEqual([]);
});
