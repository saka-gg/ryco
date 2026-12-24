/**
 * Interface-language tooling (docs/i18n.md).
 *
 *   node scripts/i18n.ts check    Every shipped locale has every key, with the English
 *                                 placeholders, tags and plural forms. Exits 1 on a problem.
 *   node scripts/i18n.ts report   Messages in the catalogs, and the untranslated text left in
 *                                 the web app and the phone core by area:
 *                                 `ryco/no-untranslated-text` run on every source file of
 *                                 theirs, not only the translated ones.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

import {
  checkLocaleBundle,
  duplicateNamespaceIds,
} from "../packages/client-runtime/src/i18n/catalogCheck.ts";
import { SOURCE_NAMESPACES } from "../packages/client-runtime/src/i18n/catalogs/en/index.ts";
import { LOCALE_BUNDLE_LOADERS } from "../packages/client-runtime/src/i18n/catalogs/loaders.ts";
import { SUPPORTED_LOCALES } from "../packages/client-runtime/src/i18n/locales.ts";
import { TRANSLATED_UI_FILES } from "./oxlint-plugin/translatedFiles.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");

async function check(): Promise<number> {
  let failures = 0;
  for (const id of duplicateNamespaceIds(SOURCE_NAMESPACES)) {
    console.error(`namespace id "${id}" is used more than once`);
    failures++;
  }
  for (const [code, load] of Object.entries(LOCALE_BUNDLE_LOADERS)) {
    const problems = checkLocaleBundle(code, SOURCE_NAMESPACES, await load());
    for (const { namespace, key, problem } of problems) {
      console.error(`${code} ${namespace}${key === null ? "" : `/${key}`}: ${problem}`);
    }
    failures += problems.length;
    const review = SUPPORTED_LOCALES.find((locale) => locale.code === code)?.review;
    console.log(
      `${code}: ${problems.length === 0 ? "complete" : `${problems.length} problem(s)`} (${review})`,
    );
  }
  return failures === 0 ? 0 : 1;
}

/** Untranslated text the lint rule finds in the given paths, as `file:line` entries. */
function untranslatedText(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const dir = mkdtempSync(path.join(tmpdir(), "ryco-i18n-report-"));
  try {
    const config = path.join(dir, "oxlintrc.json");
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [path.join(repoRoot, "scripts/oxlint-plugin/index.ts")],
        plugins: [],
        categories: Object.fromEntries(
          ["correctness", "suspicious", "perf", "style", "pedantic", "restriction", "nursery"].map(
            (category) => [category, "off"],
          ),
        ),
        rules: { "ryco/no-untranslated-text": "error" },
      }),
    );
    const result = spawnSync(
      path.join(repoRoot, "node_modules/.bin/oxlint"),
      ["-c", config, "--format=unix", ...paths],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return result.stdout
      .split("\n")
      .filter((line) => line.includes("ryco(no-untranslated-text)"))
      .map((line) => line.split(":").slice(0, 2).join(":"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Where the report looks. */
const REPORTED_ROOTS = ["apps/web/src", "packages/mobile-core/src"];

/** The area a file belongs to, for the report: `components/settings`, `features/chats`... */
function areaOf(root: string, file: string): string {
  const parts = path.relative(root, file).split(path.sep);
  if ((parts[0] === "components" || parts[0] === "features") && parts.length > 2)
    return `${parts[0]}/${parts[1]}`;
  return parts.length > 1 ? parts[0]! : "(root)";
}

function report(): number {
  const messages = SOURCE_NAMESPACES.map((namespace) => ({
    id: namespace.id,
    count: Object.keys(namespace.source).length,
  }));
  const total = messages.reduce((sum, { count }) => sum + count, 0);
  console.log(
    `Catalog messages: ${total} (${messages.map(({ id, count }) => `${id} ${count}`).join(", ")})`,
  );
  console.log(`Translated files (lint-enforced): ${TRANSLATED_UI_FILES.length}`);

  for (const root of REPORTED_ROOTS) {
    const hits = untranslatedText([root]);
    const byArea = new Map<string, number>();
    for (const hit of hits) {
      const area = areaOf(root, hit.split(":")[0]!);
      byArea.set(area, (byArea.get(area) ?? 0) + 1);
    }
    console.log(`\nUntranslated text left in ${root}: ${hits.length}`);
    for (const [area, count] of [...byArea].toSorted((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(5)}  ${area}`);
    }
  }
  return 0;
}

const command = process.argv[2];
if (command === "check") process.exitCode = await check();
else if (command === "report") process.exitCode = report();
else {
  console.error("Usage: node scripts/i18n.ts check|report");
  process.exitCode = 2;
}
