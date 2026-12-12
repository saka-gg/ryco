import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vite-plus/test";

// Resolve through the builders so these checks exercise the patched transitive dependencies.
function requireFrom(...parents: string[]) {
  return parents.reduce(
    (load, parent) => createRequire(load.resolve(parent)),
    createRequire(import.meta.url),
  );
}

describe("desktop packaging globs", () => {
  it("round-trips an ASAR with nested, hidden and unpacked files", async () => {
    const asar = requireFrom("electron-builder", "app-builder-lib")("@electron/asar") as {
      createPackageWithOptions(
        src: string,
        dest: string,
        options: { unpack: string },
      ): Promise<unknown>;
      extractFile(archive: string, file: string): Buffer;
      uncache(archive: string): void;
    };
    const root = mkdtempSync(join(tmpdir(), "ryco asar-"));
    const src = join(root, "app");
    const archive = join(root, "app.asar");
    try {
      mkdirSync(join(src, "dist"), { recursive: true });
      writeFileSync(join(src, "dist", "main.js"), "main");
      writeFileSync(join(src, ".hidden"), "hidden");
      writeFileSync(join(src, "native.node"), "native");

      await asar.createPackageWithOptions(src, archive, { unpack: "*.node" });

      expect(asar.extractFile(archive, join("dist", "main.js")).toString()).toBe("main");
      expect(asar.extractFile(archive, ".hidden").toString()).toBe("hidden");
      expect(existsSync(join(archive + ".unpacked", "native.node"))).toBe(true);
    } finally {
      asar.uncache(archive);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("cleans installer staging files via both callback and synchronous glob expansion", async () => {
    const rimraf = requireFrom(
      "electron-builder-squirrel-windows",
      "electron-winstaller",
      "temp",
    )("rimraf") as {
      (pattern: string, callback: (error?: Error | null) => void): void;
      sync(pattern: string): void;
    };
    const root = mkdtempSync(join(tmpdir(), "ryco installer-"));
    try {
      for (const name of ["a.tmp", "b.tmp", "staged.zip", "keep.txt"]) {
        writeFileSync(join(root, name), "");
      }

      await promisify(rimraf)(join(root, "*.tmp"));
      expect(readdirSync(root).toSorted()).toEqual(["keep.txt", "staged.zip"]);
      rimraf.sync(join(root, "{staged,missing}.zip"));
      expect(readdirSync(root)).toEqual(["keep.txt"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
