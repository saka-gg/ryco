import { describe, expect, it } from "vite-plus/test";

import { markdownStablePrefixEnd } from "../src/markdownStablePrefix";

/** The text after the boundary, which is what still parses per delta. */
function tail(markdown: string): string {
  return markdown.slice(markdownStablePrefixEnd(markdown));
}

describe("markdownStablePrefixEnd", () => {
  it("ends finished paragraphs at the blank line before the next block", () => {
    expect(tail("One.\n\nTwo.\n\nThree is still gro")).toBe("Two.\n\nThree is still gro");
    expect(tail("One.\n\nTwo.\n\nThree.\n")).toBe("Three.\n");
  });

  it("does not judge a line that may still grow", () => {
    // "1" may become "1. item", which continues nothing here but must be seen whole first.
    expect(markdownStablePrefixEnd("One.\n\n1")).toBe(0);
  });

  it("keeps a list open across blank lines between its items", () => {
    const list = "- a\n- b\n\n- c\n\n  continued\n";
    expect(tail(list)).toBe(list);
    expect(tail(`${list}\nAfter.\n`)).toBe("After.\n");
  });

  it("starts a new list after a paragraph and a blank line", () => {
    expect(tail("Intro.\n\n- a\n- b\n")).toBe("- a\n- b\n");
  });

  it("ends at the line after an ATX heading", () => {
    expect(tail("## Changes\n- a\n- b\n")).toBe("- a\n- b\n");
  });

  it("never splits a fenced code block, blank lines inside included", () => {
    const fenced = "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n";
    expect(tail(fenced)).toBe("```ts\nconst a = 1;\n\nconst b = 2;\n");
    expect(tail(`${fenced}\`\`\`\nAfter.\n`)).toBe("After.\n");
  });

  it("does not take a closing fence inside a list item for a top-level end", () => {
    const nested = "- item\n  ```\n  code\n  ```\n  more\n";
    expect(tail(nested)).toBe(nested);
  });

  it("stops before a line that may open an HTML block", () => {
    const html = "Intro.\n\n<details>\n\nhidden\n\n</details>\n\nAfter.\n";
    expect(tail(html)).toBe("<details>\n\nhidden\n\n</details>\n\nAfter.\n");
  });

  it("does not split a text that may hold a definition", () => {
    expect(markdownStablePrefixEnd("See [docs].\n\nMore.\n\n[docs]: https://x.test\n")).toBe(0);
  });

  it("resumes from an earlier boundary with the same result", () => {
    const text = "One.\n\n## Two\n- a\n\nThree.\n\n```\nx\n```\nFour.\n\nFive";
    let from = 0;
    for (let end = 1; end <= text.length; end += 1) {
      const prefix = text.slice(0, end);
      const resumed = markdownStablePrefixEnd(prefix, from);
      expect(resumed).toBe(markdownStablePrefixEnd(prefix));
      from = resumed;
    }
  });
});
