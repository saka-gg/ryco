import { globSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type FileResult = {
  readonly name: string;
  readonly startTime: number;
  readonly endTime: number;
  readonly assertionResults: readonly { readonly status: string }[];
};
type TestReport = { readonly success: boolean; readonly testResults: readonly FileResult[] };

const OUTPUT = fileURLToPath(
  new URL("../../apps/server/test/serverTestDurations.json", import.meta.url),
);

/** Generate from three complete, successful CI server legs per run, e.g.
 * gh run download RUN_ID --pattern 'unit-test-results-server-*' --dir RUN_ID
 * bun scripts/ci/server-durations.ts RUN_ID_1 RUN_ID_2 RUN_ID_3
 *
 * JSON reports describe concurrent files; inter-file gaps cannot be attributed
 * to any one file. Record the median execution span across successful runs.
 * Startup costs and effects of different worker counts are not measured here.
 */
export function serverTestDurations(
  runs: readonly (readonly TestReport[])[],
): Record<string, number> {
  if (runs.length < 2) throw new Error("Provide at least two separate successful CI runs.");
  const times = new Map<string, number[]>();
  for (const reports of runs) {
    if (reports.length !== 3)
      throw new Error("Each run must have all three CI server shard reports.");
    const seen = new Set<string>();
    for (const report of reports) {
      if (
        report.success !== true ||
        !Array.isArray(report.testResults) ||
        report.testResults.length === 0
      ) {
        throw new Error("Each server shard must have non-empty successful Vitest results.");
      }
      const results: readonly FileResult[] = report.testResults;
      for (const result of results) {
        const path = result.name.replaceAll("\\", "/");
        const marker = path.lastIndexOf("/apps/server/");
        if (marker === -1) throw new Error(`Unexpected server suite path: ${path}`);
        const file = path.slice(marker + "/apps/server/".length);
        if (seen.has(file)) throw new Error(`Duplicate server test in one run: ${file}`);
        seen.add(file);
        if (!result.assertionResults.some(({ status }) => status === "passed")) continue;
        const ms = result.endTime - result.startTime;
        if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid duration for ${file}`);
        const samples = times.get(file);
        if (samples) samples.push(ms);
        else times.set(file, [ms]);
      }
    }
  }
  return Object.fromEntries(
    [...times]
      .filter(([, values]) => values.length >= 2)
      .map(([file, values]) => {
        const sorted = values.toSorted((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        const ms =
          sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
        return [file, Math.round(ms)] as const;
      })
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function main(): void {
  const directories = process.argv.slice(2).map((dir) => resolve(dir));
  if (new Set(directories).size !== directories.length)
    throw new Error("Each run directory must be distinct.");
  const profile = serverTestDurations(
    directories.map((directory) =>
      globSync("unit-test-results-server-*/apps/server/test-results/results.json", {
        cwd: directory,
      }).map((file) => JSON.parse(readFileSync(resolve(directory, file), "utf8")) as TestReport),
    ),
  );
  if (Object.keys(profile).length === 0) throw new Error("No usable server duration samples.");
  writeFileSync(OUTPUT, `${JSON.stringify(profile, null, 2)}\n`);
  console.log(
    `Wrote ${Object.keys(profile).length} server test durations to ${relative(process.cwd(), OUTPUT)}.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
