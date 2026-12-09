import { describe, expect, it } from "vite-plus/test";

import {
  CODE_HIGHLIGHT_SETTLE_MS,
  codeHighlightDelayMs,
  highlightForGrownCode,
  type HighlightedCodeResult,
} from "../src/codeHighlightStream";

const KEYWORD = "#cf222e";

function result(
  code: string,
  overrides: Partial<HighlightedCodeResult> = {},
): HighlightedCodeResult {
  return {
    code,
    language: "ts",
    theme: "dark",
    tokens: code
      .split("\n")
      .map((line) =>
        line.length === 0 ? [] : [{ content: line, color: KEYWORD, fontStyle: null }],
      ),
    ...overrides,
  };
}

describe("codeHighlightDelayMs", () => {
  it("highlights a block's first text at once and waits for changed text to settle", () => {
    expect(codeHighlightDelayMs(false)).toBe(0);
    expect(codeHighlightDelayMs(true)).toBe(CODE_HIGHLIGHT_SETTLE_MS);
  });
});

describe("highlightForGrownCode", () => {
  it("keeps the completed lines' highlight and shows the grown tail plain", () => {
    const previous = result("const a = 1;\nconst b");
    expect(
      highlightForGrownCode(previous, "const a = 1;\nconst b = 2;\n\nlet c", "ts", "dark"),
    ).toEqual([
      [{ content: "const a = 1;", color: KEYWORD, fontStyle: null }],
      [{ content: "const b = 2;", color: null, fontStyle: null }],
      [],
      [{ content: "let c", color: null, fontStyle: null }],
    ]);
  });

  it("covers exactly the new text, line for line", () => {
    const code = "a\nbb\nccc\ndddd";
    const shown = highlightForGrownCode(result("a\nbb\nc"), code, "ts", "dark")!;
    expect(shown.map((line) => line.map((token) => token.content).join("")).join("\n")).toBe(code);
  });

  it("shows nothing stale for other text, language or theme", () => {
    expect(highlightForGrownCode(null, "a", "ts", "dark")).toBeNull();
    expect(highlightForGrownCode(result("const a"), "let a", "ts", "dark")).toBeNull();
    expect(highlightForGrownCode(result("a"), "ab", "js", "dark")).toBeNull();
    expect(highlightForGrownCode(result("a"), "ab", "ts", "light")).toBeNull();
  });
});
