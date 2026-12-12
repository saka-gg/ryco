import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { patchFingerprint } from "./patchFingerprint";

it("invalidates prebundled dependencies for an in-place patch edit with unchanged names and lengths", async () => {
  const root = await mkdtemp(join(tmpdir(), "ryco-deps-"));
  const file = "@example%2Flist@1.2.3.patch";
  const patches = { "@example/list@1.2.3": file, "second@2": "second.patch" };
  try {
    await writeFile(join(root, file), "old");
    await writeFile(join(root, "second.patch"), "same");
    const previous = patchFingerprint(root, patches);
    expect(
      patchFingerprint(root, { "second@2": "second.patch", "@example/list@1.2.3": file }),
    ).toBe(previous);
    await writeFile(join(root, file), "new");
    expect(patchFingerprint(root, patches)).not.toBe(previous);
    await writeFile(join(root, file), "old");
    expect(patchFingerprint(root, patches)).toBe(previous);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
