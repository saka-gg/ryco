import type { PatchLine } from "./diffDocument.ts";

/**
 * Hides the changes that are none but for whitespace, as `git diff --ignore-all-space` does. Done
 * here and not asked of a machine or a host, so that it works for every diff, a kept one as well.
 */

/** Two sides that have more than this many lines apart are not lined up any further. */
const MAX_APART = 600;

const keyOf = ({ text }: PatchLine) => text.replace(/\s+/gu, "");

/**
 * Pairs of equal entries in the order of both lists, as many as there are (Myers). Past
 * `MAX_APART` only what the start has in common.
 */
export function pairsOf(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): ReadonlyArray<readonly [number, number]> {
  const pairs: Array<readonly [number, number]> = [];
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) {
    pairs.push([start, start]);
    start += 1;
  }
  const tail: Array<readonly [number, number]> = [];
  let [leftEnd, rightEnd] = [left.length, right.length];
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd -= 1;
    rightEnd -= 1;
    tail.push([leftEnd, rightEnd]);
  }
  // A line the other side does not have at all only makes the search longer.
  const known = (own: ReadonlyArray<string>, end: number, others: ReadonlySet<string>) => {
    const found: number[] = [];
    for (let at = start; at < end; at += 1) if (others.has(own[at]!)) found.push(at);
    return found;
  };
  const a = known(left, leftEnd, new Set(right.slice(start, rightEnd)));
  const b = known(right, rightEnd, new Set(left.slice(start, leftEnd)));
  const isEqual = (x: number, y: number) => left[a[x]!] === right[b[y]!];
  const furthest = new Map<number, number>([[1, 0]]);
  const trail: Array<ReadonlyMap<number, number>> = [];
  const limit = Math.min(MAX_APART, a.length + b.length);
  search: for (let apart = 0; apart <= limit; apart += 1) {
    trail.push(new Map(furthest));
    for (let k = -apart; k <= apart; k += 2) {
      const isDown =
        k === -apart || (k !== apart && (furthest.get(k - 1) ?? -1) < (furthest.get(k + 1) ?? -1));
      let x = isDown ? furthest.get(k + 1)! : furthest.get(k - 1)! + 1;
      let y = x - k;
      while (x < a.length && y < b.length && isEqual(x, y)) {
        x += 1;
        y += 1;
      }
      furthest.set(k, x);
      if (x < a.length || y < b.length) continue;
      const middle: Array<readonly [number, number]> = [];
      [x, y] = [a.length, b.length];
      for (let step = apart; step >= 0; step -= 1) {
        const before = trail[step]!;
        const at = x - y;
        const cameDown =
          at === -step || (at !== step && (before.get(at - 1) ?? -1) < (before.get(at + 1) ?? -1));
        const from = cameDown ? at + 1 : at - 1;
        const [oldX, oldY] = step === 0 ? [0, 0] : [before.get(from)!, before.get(from)! - from];
        while (x > oldX && y > oldY) {
          x -= 1;
          y -= 1;
          middle.push([a[x]!, b[y]!]);
        }
        [x, y] = [oldX, oldY];
      }
      pairs.push(...middle.toReversed());
      break search;
    }
  }
  return [...pairs, ...tail.toReversed()];
}

/** A hunk's lines, where one that only lost or gained whitespace is unchanged and as it is now. */
export function withoutWhitespaceChanges(
  lines: ReadonlyArray<PatchLine>,
): ReadonlyArray<PatchLine> {
  const shown: PatchLine[] = [];
  for (let index = 0; index < lines.length;) {
    if (lines[index]!.kind !== "-" && lines[index]!.kind !== "+") {
      shown.push(lines[index]!);
      index += 1;
      continue;
    }
    // Each line with the remark that follows it.
    const sides = { "-": [] as PatchLine[][], "+": [] as PatchLine[][] };
    let last: PatchLine[] | undefined;
    for (; index < lines.length && lines[index]!.kind !== " "; index += 1) {
      const line = lines[index]!;
      if (line.kind === "-" || line.kind === "+") sides[line.kind].push((last = [line]));
      else last?.push(line);
    }
    let [deleted, added] = [0, 0];
    const pairs = pairsOf(
      sides["-"].map(([line]) => keyOf(line!)),
      sides["+"].map(([line]) => keyOf(line!)),
    );
    for (const [left, right] of [...pairs, [sides["-"].length, sides["+"].length] as const]) {
      shown.push(
        ...sides["-"].slice(deleted, left).flat(),
        ...sides["+"].slice(added, right).flat(),
      );
      const [line, ...remarks] = sides["+"][right] ?? [];
      if (line !== undefined) shown.push({ kind: " ", text: line.text }, ...remarks);
      [deleted, added] = [left + 1, right + 1];
    }
  }
  return shown;
}
