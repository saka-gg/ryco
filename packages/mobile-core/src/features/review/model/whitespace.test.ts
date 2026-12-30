import { expect, it } from "vite-plus/test";

import { pairsOf } from "./whitespace.ts";

/** The most lines two lists can have in common, the slow and plain way. */
function mostPairs(left: ReadonlyArray<string>, right: ReadonlyArray<string>): number {
  const best = Array.from({ length: left.length + 1 }, () => Array(right.length + 1).fill(0));
  for (let x = left.length - 1; x >= 0; x -= 1) {
    for (let y = right.length - 1; y >= 0; y -= 1) {
      best[x]![y] =
        left[x] === right[y] ? best[x + 1]![y + 1] + 1 : Math.max(best[x + 1]![y], best[x]![y + 1]);
    }
  }
  return best[0]![0];
}

it("pairs as many equal lines as there are, in order", () => {
  let seed = 7;
  const next = (below: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) % below;
  const side = () => Array.from({ length: next(14) }, () => "abcdef"[next(6)]!);
  for (let round = 0; round < 400; round += 1) {
    const [left, right] = [side(), side()];
    const pairs = pairsOf(left, right);
    let last = [-1, -1];
    for (const [x, y] of pairs) {
      expect(left[x]).toBe(right[y]);
      expect(x > last[0]! && y > last[1]!).toBe(true);
      last = [x, y];
    }
    expect(pairs).toHaveLength(mostPairs(left, right));
  }
});

it("gives up on lists that have too much apart, and keeps the ends they share", () => {
  const many = Array.from({ length: 2_000 }, (_, at) => String(at));
  const pairs = pairsOf(["start", ...many, "end"], ["start", ...many.toReversed(), "end"]);
  expect(pairs).toEqual([
    [0, 0],
    [2_001, 2_001],
  ]);
});
