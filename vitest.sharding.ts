// Deterministic weighted assignment for isolated CI jobs.

export interface WeightedEntry<T> {
  /** Unique and stable across machines: it breaks weight ties. */
  readonly id: string;
  readonly weight: number;
  readonly value: T;
}

function compareIds(left: string, right: string): number {
  // Code-unit order, not localeCompare: collation depends on the runner's ICU
  // data and locale, and shards that order files differently would skip some
  // and run others twice.
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Greedy longest-processing-time split: heaviest entry first, each onto the
 * lightest shard. Every shard job computes the whole partition and keeps its
 * own part, so the result depends only on the set of entries, never on their
 * input order.
 */
export function partitionByWeight<T>(entries: readonly WeightedEntry<T>[], count: number): T[][] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError(`Invalid shard count ${count}.`);
  const ids = new Set<string>();
  for (const entry of entries) {
    // A NaN weight or a repeated id would leave the order to the input.
    if (!Number.isFinite(entry.weight) || entry.weight < 0) {
      throw new RangeError(`Invalid shard weight ${entry.weight} for ${entry.id}.`);
    }
    if (ids.has(entry.id)) throw new Error(`Duplicate shard entry ${entry.id}.`);
    ids.add(entry.id);
  }
  const ordered = entries.toSorted(
    (left, right) => right.weight - left.weight || compareIds(left.id, right.id),
  );
  const loads = Array.from({ length: count }, () => 0);
  const shards = Array.from({ length: count }, (): T[] => []);
  for (const entry of ordered) {
    let target = 0;
    for (let index = 1; index < count; index++) {
      const load = loads[index]!;
      const targetLoad = loads[target]!;
      // Equal loads go to the shard with fewer files, so zero-weight files
      // still spread out.
      if (
        load < targetLoad ||
        (load === targetLoad && shards[index]!.length < shards[target]!.length)
      ) {
        target = index;
      }
    }
    loads[target]! += entry.weight;
    shards[target]!.push(entry.value);
  }
  return shards;
}
