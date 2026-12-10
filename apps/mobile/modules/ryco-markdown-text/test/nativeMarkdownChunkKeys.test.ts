import type { MarkdownNode } from "react-native-nitro-markdown/headless";
import { describe, expect, it } from "vite-plus/test";

import { nativeMarkdownDocumentChunks } from "../src/nativeMarkdownText";

function paragraph(beg: number, end: number): MarkdownNode {
  return { type: "paragraph", beg, end, children: [{ type: "text", beg, end, content: "x" }] };
}

function codeBlock(beg: number, end: number): MarkdownNode {
  return { type: "code_block", beg, end, content: "x" };
}

function keysOf(children: MarkdownNode[]): string[] {
  return nativeMarkdownDocumentChunks({ type: "document", children }).map((chunk) => chunk.key);
}

describe("nativeMarkdownDocumentChunks keys", () => {
  // A chunk's key is its view's React key. With the end offset in it, the growing last chunk of
  // a streaming reply got a new key, and so a new native view, on every delta.
  it("keep a growing last chunk's key", () => {
    expect(keysOf([paragraph(0, 10), paragraph(12, 20)])).toEqual(
      keysOf([paragraph(0, 10), paragraph(12, 400)]),
    );
    expect(keysOf([paragraph(0, 10), codeBlock(12, 20)])).toEqual(
      keysOf([paragraph(0, 10), codeBlock(12, 400)]),
    );
  });

  it("keep earlier chunks' keys when a block is added after them", () => {
    const before = keysOf([paragraph(0, 10), codeBlock(12, 20)]);
    const after = keysOf([paragraph(0, 10), codeBlock(12, 20), paragraph(22, 30)]);
    expect(after.slice(0, before.length)).toEqual(before);
  });
});
