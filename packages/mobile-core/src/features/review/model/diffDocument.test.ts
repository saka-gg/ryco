import { describe, expect, it } from "vite-plus/test";

import {
  buildDiffDocument,
  diffRanges,
  documentExcerpt,
  isOnlyWhitespace,
  diffExcerpt,
  onSideOf,
  readHunks,
  sourceFits,
  sourceLines,
} from "./diffDocument.ts";

const PATCH = [
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -3,4 +3,5 @@ function one() {",
  " three",
  "--- four",
  "+@@ four",
  "+four and a half",
  " five",
  " six",
  "@@ -12,4 +13,4 @@",
  "-twelve",
  "+TWELVE",
  " thirteen",
  " fourteen",
  " fifteen",
  "",
].join("\n");
const SOURCE = [
  "one",
  "two",
  "three",
  "@@ four",
  "four and a half",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "TWELVE",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
];

describe("a file's diff", () => {
  it("counts a hunk's lines, whatever they start with", () => {
    expect(readHunks(PATCH).map((hunk) => hunk.lines.map(({ kind }) => kind).join(""))).toEqual([
      " -++  ",
      "-+   ",
    ]);
  });

  it("puts a separator where Git left lines out", () => {
    const { kinds, sections, lineCount } = buildDiffDocument(PATCH);
    expect(kinds).toBe("@ -++  @-+   @");
    expect(lineCount).toBe(14);
    expect(sections).toEqual([
      { line: 0, oldLine: 3, newLine: 3, heading: "function one() {", hidden: 2, gap: "1-3" },
      { line: 7, oldLine: 12, newLine: 13, heading: "", hidden: 5, gap: "8-13" },
      { line: 13, oldLine: 16, newLine: 17, heading: "", hidden: null, gap: "end" },
    ]);
  });

  it("shows the hidden lines once the file was read", () => {
    const options = { source: SOURCE, expanded: new Set(["1-3", "8-13", "end"]) };
    const { kinds, text, sections } = buildDiffDocument(PATCH, options);
    expect(kinds).toBe("   -++       -+    ");
    expect(sections).toEqual([
      { line: 0, oldLine: 1, newLine: 1, heading: "", hidden: 0, gap: null },
    ]);
    expect(text.split("\n").filter((_, index) => kinds[index] !== "-")).toEqual(SOURCE);
  });

  it("does not open a file that has changed since", () => {
    expect(sourceFits(PATCH, SOURCE)).toBe(true);
    expect(sourceFits(PATCH, ["", ...SOURCE])).toBe(false);
  });

  it("hides nothing in an added file and names a missing newline", () => {
    const patch = "@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file\n";
    const document = buildDiffDocument(patch, { whole: true, noNewline: "no newline" });
    expect(document).toMatchObject({ kinds: "++!", text: "one\ntwo\nno newline" });
    expect(document.sections).toMatchObject([{ line: 0, oldLine: 1, newLine: 1, gap: null }]);
  });

  it("reads files with either line ending", () => {
    expect(sourceLines("one\r\ntwo\n")).toEqual(["one", "two"]);
  });
});

describe("changes in nothing but whitespace", () => {
  const MOVED = [
    "@@ -1,4 +1,4 @@",
    " if (a) {",
    "-one();",
    "+  one();",
    " }",
    " x",
    "@@ -20,6 +20,7 @@",
    " twenty",
    "-a();",
    "-b();",
    "-c();",
    "+  a();",
    "+  changed();",
    "+  c();",
    "+  d();",
    " end",
    " end 2",
    "@@ -40,2 +41,2 @@",
    " forty",
    "-tab",
    "+\ttab",
    "",
  ].join("\n");
  const hidden = { hidesWhitespace: true };

  it("are left out with their hunk, and their lines hide as unchanged", () => {
    const { kinds, text, sections } = buildDiffDocument(MOVED, hidden);
    expect(kinds).toBe("@  -+ +  @");
    expect(text.split("\n").slice(1, 4)).toEqual(["twenty", "  a();", "b();"]);
    expect(sections).toMatchObject([
      { oldLine: 20, newLine: 20, hidden: 19 },
      // Nobody has counted the rest, but there is one.
      { oldLine: 26, newLine: 27, hidden: null, gap: "end" },
    ]);
    expect(diffRanges(MOVED, true)).toHaveLength(1);
  });

  it("are all there is in some files", () => {
    expect(isOnlyWhitespace("@@ -1 +1 @@\n-a b\n+a  b\n")).toBe(true);
    expect(isOnlyWhitespace(MOVED)).toBe(false);
    expect(isOnlyWhitespace("")).toBe(false);
  });

  it("can be picked for a comment as they stand", () => {
    const from = { line: 21, side: "right" as const };
    const to = { line: 22, side: "left" as const };
    expect(diffExcerpt(MOVED, from, to)).toBeNull();
    expect(diffExcerpt(MOVED, from, to, true)).toEqual({ kinds: " -", text: "  a();\nb();" });
    expect(onSideOf(MOVED, from, to, true)).toEqual({ line: 21, side: "left" });
  });

  it("does not take a line that never had a newline for another one", () => {
    const patch = "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a \n";
    expect(buildDiffDocument(patch, hidden).lineCount).toBe(0);
  });
});

it("keeps a line whole, however long it is", () => {
  const long = `${"x".repeat(9_000)}needle`;
  expect(buildDiffDocument(`@@ -0,0 +1 @@\n+${long}\n`, { whole: true })).toMatchObject({
    text: long,
    longestLine: long.length,
  });
});

it("quotes opened lines with the ones around them, but nothing across a gap", () => {
  const right = (line: number) => ({ line, side: "right" as const });
  const opened = buildDiffDocument(PATCH, { source: SOURCE, expanded: new Set(["1-3"]) });
  expect(documentExcerpt(opened, right(2), right(4))).toEqual({
    kinds: "  -+",
    text: "two\nthree\n-- four\n@@ four",
  });
  expect(documentExcerpt(opened, right(7), right(13))).toBeNull();
  expect(documentExcerpt(opened, right(8), right(8))).toBeNull();
});

describe("the lines a comment is about", () => {
  const right = (line: number) => ({ line, side: "right" as const });
  const left = (line: number) => ({ line, side: "left" as const });
  const kindsOf = (from: Parameters<typeof diffExcerpt>[1], to: typeof from) =>
    diffExcerpt(PATCH, from, to)?.kinds;

  it("runs from one side to the other", () => {
    expect(kindsOf(right(4), right(5))).toBe("++");
    expect(kindsOf(left(4), right(4))).toBe("-+");
    expect(kindsOf(left(3), right(3))).toBe(" ");
  });

  it("is empty backwards, over a gap, and where no hunk shows them", () => {
    expect(kindsOf(right(5), left(4))).toBeUndefined();
    expect(kindsOf(right(4), right(13))).toBeUndefined();
    expect(kindsOf(right(9), right(9))).toBeUndefined();
  });
});

it("starts a range on the side it ends on", () => {
  const old = (line: number) => ({ line, side: "left" as const });
  const now = (line: number) => ({ line, side: "right" as const });
  expect(onSideOf(PATCH, now(3), old(4))).toEqual(old(3));
  expect(onSideOf(PATCH, now(4), now(4))).toEqual(now(4));
  expect(onSideOf(PATCH, now(3), now(5))).toEqual(now(3));
  expect(onSideOf(PATCH, old(4), now(5))).toEqual(now(4));
  expect(onSideOf(PATCH, old(3), now(5))).toEqual(now(3));
});
