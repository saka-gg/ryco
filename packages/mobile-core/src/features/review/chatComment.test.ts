import { expect, it } from "vite-plus/test";

import { appended, chatComment } from "./chatComment.ts";

const comment = (text: string, kinds = " ".repeat(text.split("\n").length)) =>
  chatComment({ path: "src/a.ts", label: "Line 4", quote: { kinds, text }, body: " Why? " });

it("names the place, quotes the lines and says what was said", () => {
  expect(comment("four\n4", "-+")).toBe("`src/a.ts` · Line 4\n\n```diff\n-four\n+4\n```\n\nWhy?");
});

it("fences lines that hold a fence, and cuts what would bury the comment", () => {
  expect(comment("````")).toContain("`````diff\n ````\n`````");
  expect(comment(Array(60).fill("x").join("\n")).match(/^ x$/gmu)).toHaveLength(40);
  expect(comment("x".repeat(20_000)).length).toBeLessThan(8_100);
});

it("goes behind what is written already", () => {
  expect(appended(" ", "new")).toBe("new");
  expect(appended("old\n", "new")).toBe("old\n\nnew");
});
