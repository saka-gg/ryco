import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { TRANSLATED_UI_FILES } from "./translatedFiles.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("the translated UI file list", () => {
  it("names only web source files that exist", () => {
    const missing = TRANSLATED_UI_FILES.filter((file) => !existsSync(`${repoRoot}${file}`));
    expect(missing, "update translatedFiles.ts").toEqual([]);
    for (const file of TRANSLATED_UI_FILES) {
      expect(file).toMatch(/^apps\/(?:web|mobile)\/src\/.+\.tsx?$/u);
      expect(file).not.toMatch(/\.(?:test|spec|browser)\.[cm]?[jt]sx?$/u);
    }
  });

  it("is sorted and has no duplicates, so a change to it is one line", () => {
    expect([...new Set(TRANSLATED_UI_FILES)].toSorted()).toEqual([...TRANSLATED_UI_FILES]);
  });
});
