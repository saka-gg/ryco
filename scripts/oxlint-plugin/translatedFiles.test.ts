import { existsSync, globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { TRANSLATED_UI_FILES } from "./translatedFiles.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("the translated UI file list", () => {
  it("names only source files of the apps and the phone core, and they exist", () => {
    const missing = TRANSLATED_UI_FILES.filter((file) => !existsSync(`${repoRoot}${file}`));
    expect(missing, "update translatedFiles.ts").toEqual([]);
    for (const file of TRANSLATED_UI_FILES) {
      expect(file).toMatch(/^(?:apps\/(?:web|mobile)|packages\/mobile-core)\/src\/.+\.tsx?$/u);
      expect(file).not.toMatch(/\.(?:test|spec|browser)\.[cm]?[jt]sx?$/u);
    }
  });

  // The core has few translated files yet, so all of them can be asked for: a model that moves
  // here from an app cannot leave the list on its way.
  it("has every file of the phone core that reads a message catalog", () => {
    const readers = globSync("packages/mobile-core/src/**/*.ts", { cwd: repoRoot })
      .filter((file) => !file.endsWith(".test.ts"))
      .filter((file) => readFileSync(`${repoRoot}${file}`, "utf8").includes("runtime/i18n"));
    expect(readers).not.toEqual([]);
    expect(readers.filter((file) => !TRANSLATED_UI_FILES.includes(file))).toEqual([]);
  });

  it("is sorted and has no duplicates, so a change to it is one line", () => {
    expect([...new Set(TRANSLATED_UI_FILES)].toSorted()).toEqual([...TRANSLATED_UI_FILES]);
  });
});
