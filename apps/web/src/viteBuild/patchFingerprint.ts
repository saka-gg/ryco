import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Bun can apply new patch contents with no change to the lockfile or even
 * the patches directory's mtime. Hash the files themselves, in stable order.
 * Percent-encoded package names are literal filenames, not URL paths. */
export function patchFingerprint(root: string, patches: Readonly<Record<string, string>>) {
  const hash = createHash("sha256");
  for (const name of Object.keys(patches).toSorted()) {
    const file = patches[name]!;
    hash.update(name).update("\0").update(file).update("\0");
    hash.update(readFileSync(resolve(root, file))).update("\0");
  }
  return hash.digest("hex");
}
