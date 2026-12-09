import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { openFolderInFileManager } from "./openFolder.ts";

describe("openFolderInFileManager", () => {
  let root = "";
  let file = "";

  beforeAll(async () => {
    root = await FS.mkdtemp(Path.join(OS.tmpdir(), "ryco-open-folder-"));
    file = Path.join(root, "notes.txt");
    await FS.writeFile(file, "notes");
  });

  afterAll(async () => {
    await FS.rm(root, { recursive: true, force: true });
  });

  it("opens an absolute folder in the file manager", async () => {
    const openPath = vi.fn(async () => "");
    await expect(openFolderInFileManager(`${root}${Path.sep}`, { openPath })).resolves.toBe(true);
    expect(openPath).toHaveBeenCalledWith(Path.normalize(`${root}${Path.sep}`));
  });

  it("never opens a file, a missing path, a relative path or a non-string", async () => {
    const openPath = vi.fn(async () => "");
    for (const path of [file, Path.join(root, "missing"), "relative/folder", "", 42, null]) {
      await expect(openFolderInFileManager(path, { openPath })).resolves.toBe(false);
    }
    expect(openPath).not.toHaveBeenCalled();
  });

  it("reports a file manager that failed to open the folder", async () => {
    await expect(
      openFolderInFileManager(root, { openPath: async () => "Failed to open path" }),
    ).resolves.toBe(false);
  });
});
