import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, describe, it } from "@effect/vitest";

import { createMobileLabRunDirectory, variantHome, writeMobileLabManifest } from "./mobileLab.ts";

describe("mobile lab run isolation", () => {
  it("never reuses a previous control or a partially generated home under the same base", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "ryco-mobile-lab-test-"));
    try {
      // Legacy layout with interrupted generation: userdata by itself proves nothing.
      const legacy = path.join(variantHome(base, 0), "userdata");
      mkdirSync(legacy, { recursive: true });
      const sentinel = path.join(legacy, "legacy.txt");
      writeFileSync(sentinel, "untouched");
      const first = createMobileLabRunDirectory(base);
      mkdirSync(path.join(variantHome(first, 0), "userdata"), { recursive: true });

      const second = createMobileLabRunDirectory(base);
      assert.notEqual(first, second);
      assert.notEqual(second, base);
      assert.isTrue(statSync(second).isDirectory());
      assert.isFalse(existsSync(variantHome(second, 0)));
      assert.isFalse(existsSync(variantHome(second, 50)));
      assert.equal(readFileSync(sentinel, "utf8"), "untouched");
      if (process.platform !== "win32") assert.equal(statSync(second).mode & 0o777, 0o700);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("creates an owner-only manifest and never overwrites it", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "ryco-mobile-lab-test-"));
    try {
      const dir = createMobileLabRunDirectory(base);
      const opts = { delayMs: 1, downKbps: null, upKbps: null, pairRole: "client" } as const;
      const manifest = writeMobileLabManifest(dir, opts, []);
      if (process.platform !== "win32") assert.equal(statSync(manifest).mode & 0o777, 0o600);
      const original = readFileSync(manifest, "utf8");
      assert.throws(
        () => writeMobileLabManifest(dir, { ...opts, pairRole: "owner" }, []),
        /EEXIST/u,
      );
      assert.equal(readFileSync(manifest, "utf8"), original);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
