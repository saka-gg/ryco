import { describe, expect, it } from "vite-plus/test";

import { applyListDelta } from "../../test/support/fakeHost.ts";
import { diffList, duplicateId, jsonEqual } from "./delta.ts";

const row = (id: string, text = "", extra: Record<string, unknown> = {}) => ({
  id,
  text,
  ...extra,
});
const plain = { appendable: [] };
const streamed = { appendable: ["text"] };

describe("diffList", () => {
  it("sends nothing when nothing changed, whatever the objects", () => {
    expect(diffList([row("a", "x")], [row("a", "x")], plain)).toBeNull();
  });

  it("sends only the added text of a growing field", () => {
    expect(diffList([row("a", "Hel")], [row("a", "Hello")], streamed)).toEqual({
      append: [{ id: "a", field: "text", text: "lo" }],
    });
  });

  it("sends the row when streamed text changes any other way", () => {
    const rewritten = [row("a", "Bye")];
    expect(diffList([row("a", "Hello")], rewritten, streamed)).toEqual({ upsert: rewritten });
    const finished = [row("a", "Hello", { streaming: false })];
    expect(diffList([row("a", "Hel", { streaming: true })], finished, streamed)).toEqual({
      upsert: finished,
    });
  });

  it("moves a row without sending it again", () => {
    const [a, b, c] = [row("a"), row("b"), row("c")];
    expect(diffList([a, b, c], [c, a, b], plain)).toEqual({
      splice: { at: 0, remove: 3, insert: ["c", "a", "b"] },
    });
  });

  it("takes two spellings of one text for two texts, in ids and in values", () => {
    const [composed, decomposed] = ["caf\u00e9", "cafe\u0301"];
    expect(composed.normalize()).toBe(decomposed.normalize());
    const changed = [row("a", decomposed)];
    expect(diffList([row("a", composed)], changed, plain)).toEqual({ upsert: changed });
    expect(diffList([row("a", composed)], changed, streamed)).toEqual({ upsert: changed });
    expect(jsonEqual({ [composed]: 1 }, { [decomposed]: 1 })).toBe(false);
    expect(duplicateId([row(composed), row(decomposed)])).toBeNull();
    expect(diffList([row(composed)], [row(decomposed)], plain)).toEqual({
      upsert: [row(decomposed)],
      splice: { at: 0, remove: 1, insert: [decomposed] },
    });
  });

  it("always leads to the next list", () => {
    // A small deterministic generator: the same lists on every run.
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    let list: ReadonlyArray<{ readonly id: string }> = [];
    for (let step = 0; step < 500; step += 1) {
      const next = list
        .filter(() => random(6) > 0)
        .map((item) =>
          random(4) === 0
            ? { ...item, text: `${(item as { text?: string }).text ?? ""}${"xy".slice(random(3))}` }
            : item,
        );
      for (let count = random(3); count > 0; count -= 1) {
        next.splice(random(next.length + 1), 0, row(`${step}-${count}`, "new"));
      }
      if (random(5) === 0) next.reverse();
      const delta = diffList(list, next, streamed);
      expect(delta === null ? list : applyListDelta(list, delta)).toEqual(next);
      list = next;
    }
  });
});

describe("jsonEqual", () => {
  it("reads an undefined key as an absent one, as JSON does", () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual([1, { b: [2] }], [1, { b: [2] }])).toBe(true);
    expect(jsonEqual([], {})).toBe(false);
  });
});

it("finds a repeated id", () => {
  expect(duplicateId([row("a"), row("b"), row("a")])).toBe("a");
  expect(duplicateId([row("a"), row("b")])).toBeNull();
});
