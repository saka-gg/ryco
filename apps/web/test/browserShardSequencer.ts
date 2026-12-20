import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";
import { shuffle } from "vite-plus/test/plugins/utils-helpers";

import { partitionByWeight } from "../../../vitest.sharding.ts";

import committedDurations from "./browserTestDurations.json" with { type: "json" };

export { partitionByWeight, type WeightedEntry } from "../../../vitest.sharding.ts";

/** Seconds each browser test file occupies its CI shard, keyed by path relative to `apps/web`. */
export type BrowserTestDurations = Readonly<Record<string, number>>;

/** Looks up a file's committed duration; files added since the last refresh get the median. */
export function durationWeights(durations: BrowserTestDurations): (file: string) => number {
  const known = Object.entries(durations)
    .map(([file, seconds]) => {
      if (!Number.isFinite(seconds) || seconds < 0) {
        throw new RangeError(`Invalid browser test duration ${String(seconds)} for ${file}.`);
      }
      return seconds;
    })
    .toSorted((left, right) => left - right);
  const middle = Math.floor(known.length / 2);
  const median =
    known.length === 0
      ? 1
      : known.length % 2 === 1
        ? known[middle]!
        : (known[middle - 1]! + known[middle]!) / 2;
  return (file) => (Object.hasOwn(durations, file) ? durations[file]! : median);
}

const committedWeight = durationWeights(committedDurations);

/**
 * Vitest's own `--shard` sorts files by path hash and gives each shard the same
 * number of them, so a shard that draws several ChatView suites finishes
 * minutes after the rest. This one balances measured CI time instead, from
 * `browserTestDurations.json` (refresh it with `scripts/ci/browser-durations.ts`).
 * Stale durations only unbalance the shards; every file still runs exactly once.
 */
export class BrowserShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (!shard) return files;
    const root = this.ctx.config.root;
    const entries = files.map((spec) => {
      const file = relative(root, spec.moduleId).replaceAll("\\", "/");
      // The project name keeps the id unique if a second browser instance
      // ever runs the same file.
      return { id: `${spec.project.name}:${file}`, weight: committedWeight(file), value: spec };
    });
    return partitionByWeight(entries, shard.count)[shard.index - 1] ?? [];
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // Any configured sequencer replaces Vitest's RandomSequencer, so keep
    // `--sequence.shuffle` shuffling the file order the way that one does.
    const { shuffle: shuffled, seed } = this.ctx.config.sequence;
    // eslint-disable-next-line unicorn/no-array-sort -- BaseSequencer#sort, not Array#sort.
    return shuffled ? shuffle([...files], seed) : super.sort(files);
  }
}
