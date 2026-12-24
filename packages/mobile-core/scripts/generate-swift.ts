/**
 * Writes the Swift side of the bridge contract.
 *
 *   node scripts/generate-swift.ts           write the files
 *   node scripts/generate-swift.ts --check   fail when they are out of date
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { generatedDirectory, generateCurrentSwift } from "./currentContract.ts";

const check = process.argv.includes("--check");
const { files } = generateCurrentSwift();
const names = new Set(files.map((file) => file.name));

const existing = fs.existsSync(generatedDirectory) ? fs.readdirSync(generatedDirectory) : [];
const stale = existing.filter((name) => !names.has(name));
const changed = files.filter((file) => {
  const target = path.join(generatedDirectory, file.name);
  return !fs.existsSync(target) || fs.readFileSync(target, "utf8") !== file.content;
});

if (check) {
  if (stale.length + changed.length > 0) {
    console.error(
      `Out of date: ${[...stale, ...changed.map((file) => file.name)].join(", ")}.\nRun bun run --cwd packages/mobile-core generate:swift.`,
    );
    process.exit(1);
  }
} else {
  fs.mkdirSync(generatedDirectory, { recursive: true });
  for (const name of stale) fs.rmSync(path.join(generatedDirectory, name));
  for (const file of changed) {
    fs.writeFileSync(path.join(generatedDirectory, file.name), file.content);
  }
  console.log(`${files.length} files, ${changed.length} written, ${stale.length} removed.`);
}
