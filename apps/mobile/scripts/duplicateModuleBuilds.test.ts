/// <reference types="node" />
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { findDuplicateModuleBuilds } from "./duplicateModuleBuilds.mts";

const LIST = "/repo/node_modules/.bun/@legendapp+list@3.3.10+abc/node_modules/@legendapp/list";

describe("findDuplicateModuleBuilds", () => {
  it("pairs the ESM and CommonJS builds of one module", () => {
    expect(
      findDuplicateModuleBuilds([
        `${LIST}/react-native.mjs`,
        `${LIST}/react-native.js`,
        `${LIST}/keyboard.mjs`,
        "/repo/apps/mobile/src/App.tsx",
      ]),
    ).toEqual([[`${LIST}/react-native.js`, `${LIST}/react-native.mjs`]]);
  });

  it("pairs esm/ and cjs/ build directories", () => {
    const root = "/repo/node_modules/pkg";
    expect(findDuplicateModuleBuilds([`${root}/dist/esm/a.js`, `${root}/dist/cjs/a.js`])).toEqual([
      [`${root}/dist/cjs/a.js`, `${root}/dist/esm/a.js`],
    ]);
  });

  it("leaves two installed versions and same-named modules of different packages alone", () => {
    expect(
      findDuplicateModuleBuilds([
        "/repo/node_modules/.bun/react-is@16.13.1/node_modules/react-is/index.js",
        "/repo/node_modules/.bun/react-is@19.2.8/node_modules/react-is/index.js",
        "/repo/node_modules/a/index.js",
        "/repo/node_modules/b/index.mjs",
        "/repo/node_modules/a/index.d.ts",
        // hast-util-to-html: a root entry re-exporting its implementation.
        "/repo/node_modules/c/index.js",
        "/repo/node_modules/c/lib/index.js",
      ]),
    ).toEqual([]);
  });

  it("keeps app-source requires on the import condition and checks release bundles (metro.config.js)", () => {
    // A `require()` in app source is a deferred import (inline requires, lazy screens, the thread
    // prewarm). Resolved under `require`, `require("@legendapp/list/react-native")` bundled the
    // list a second time, and the prewarm warmed the copy no screen renders.
    const metroConfig = readFileSync(new URL("../metro.config.js", import.meta.url), "utf8");
    expect(metroConfig).toContain("context.originModulePath.startsWith(mobileSourceRoot)");
    expect(metroConfig).toContain("findDuplicateModuleBuilds(");
  });
});
