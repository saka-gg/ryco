import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";
import { shuffle } from "vite-plus/test/plugins/utils-helpers";

import { partitionByWeight } from "../../../vitest.sharding.ts";

type File = { readonly file: string; readonly project: string };
type Durations = Readonly<Record<string, number>>;

function readDurations(): Durations | undefined {
  try {
    const data: unknown = JSON.parse(
      readFileSync(new URL("./serverTestDurations.json", import.meta.url), "utf8"),
    );
    if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
    const entries = Object.entries(data);
    if (
      !entries.every(
        ([file, ms]) =>
          typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0 && file.includes("/"),
      )
    ) {
      return undefined;
    }
    return Object.fromEntries(entries);
  } catch {
    // An absent or unreadable profile changes performance, never coverage.
    return undefined;
  }
}

/** Return undefined if the dataset no longer describes the discovered suite.
 * No TTL/local clock: every runner must make the same fallback decision.
 */
export function serverShardWeights(
  files: readonly File[],
  durations: Durations | undefined,
): number[] | undefined {
  if (
    !durations ||
    files.length === 0 ||
    !files.every(({ project }) => ["isolated", "pure", "timing"].includes(project))
  ) {
    return undefined;
  }
  const known = files.filter(({ file }) => Object.hasOwn(durations, file));
  if (known.length < 0.9 * Math.max(files.length, Object.keys(durations).length)) return undefined;
  if (files.some(({ project, file }) => project === "timing" && !Object.hasOwn(durations, file)))
    return undefined;

  const typical = Object.fromEntries(
    ["isolated", "pure", "timing"].map((project) => {
      const sorted = known
        .filter((file) => file.project === project)
        .map(({ file }) => durations[file]!)
        .toSorted((left, right) => left - right);
      return [project, sorted[Math.floor(sorted.length / 2)] ?? 100];
    }),
  );
  return files.map(({ file, project }) => {
    const run = Object.hasOwn(durations, file) ? durations[file]! : typical[project]!;
    // The JSON span does not measure import/collection. Approximate that fixed
    // cost per file, reduced for the shared module graph in the pure project.
    // A CI server runner can run four parallel files, but timing files count
    // in full because their group runs isolated and serial after both others.
    return project === "timing" ? (run + 850) * 4 : run + (project === "pure" ? 100 : 850);
  });
}

export class ServerShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (!shard) return files;
    const root = this.ctx.config.root;
    const ids = files.map((spec) => ({
      file: relative(root, spec.moduleId).replaceAll("\\", "/"),
      project: spec.project.name,
    }));
    const weights = serverShardWeights(ids, readDurations());
    if (!weights || files.length < shard.count) return super.shard(files);
    return (
      partitionByWeight(
        files.map((value, index) => {
          const { file, project } = ids[index]!;
          return { id: `${project}:${file}`, weight: weights[index]!, value };
        }),
        shard.count,
      )[shard.index - 1] ?? []
    );
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shuffle: shuffled, seed } = this.ctx.config.sequence;
    // eslint-disable-next-line unicorn/no-array-sort -- BaseSequencer#sort, not Array#sort.
    return shuffled ? shuffle([...files], seed) : super.sort(files);
  }
}
