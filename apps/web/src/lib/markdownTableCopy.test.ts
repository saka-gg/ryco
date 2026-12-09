import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vite-plus/test";

import {
  formatMarkdownTable,
  formatTsvTable,
  readMarkdownTable,
  type CopiedMarkdownTable,
  type TableHastNode,
} from "./markdownTableCopy";

/** The tables of `markdown` as the chat renderer's `table` component receives them. */
function readTables(markdown: string): Array<CopiedMarkdownTable | null> {
  const tables: Array<CopiedMarkdownTable | null> = [];
  const components: Components = {
    table({ node }) {
      tables.push(readMarkdownTable(node as TableHastNode));
      return null;
    },
  };
  renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], components }, markdown),
  );
  return tables;
}

function readTable(markdown: string): CopiedMarkdownTable {
  const [table] = readTables(markdown);
  if (!table) throw new Error("no table");
  return table;
}

describe("markdownTableCopy", () => {
  it("copies a table as an aligned GFM pipe table that keeps column alignment", () => {
    const table = readTable(
      "| Name | Size | Note |\n| :--- | ---: | :---: |\n| alpha | 1 | ok |\n| beta | 1200 | |",
    );
    expect(formatMarkdownTable(table)).toBe(
      [
        "| Name  | Size | Note |",
        "| :---- | ---: | :--: |",
        "| alpha | 1    | ok   |",
        "| beta  | 1200 |      |",
      ].join("\n"),
    );
  });

  it("keeps inline formatting and escapes pipes, also inside code", () => {
    const table = readTable(
      "| Command | What |\n| --- | --- |\n| `a \\| b` | **bold** *em* ~~old~~ [docs](https://example.com) x \\| y |\n| ``a`b`` | https://example.com |",
    );
    const markdown = formatMarkdownTable(table);
    expect(markdown).toContain("`a \\| b`");
    expect(markdown).toContain("**bold** *em* ~~old~~ [docs](https://example.com) x \\| y");
    expect(markdown).toContain("``a`b``");
    // An autolink stays a bare address.
    expect(markdown).toContain("| https://example.com");
    // What was copied parses back to the same table.
    expect(formatMarkdownTable(readTable(markdown))).toBe(markdown);
  });

  it("copies a table as tab-separated text", () => {
    const table = readTable(
      "| Check | Result |\n| --- | --- |\n| `cargo test` | **passed** |\n| lint | a \\| b |",
    );
    expect(formatTsvTable(table)).toBe("Check\tResult\ncargo test\tpassed\nlint\ta | b");
  });

  it("evens out rows to the header's width the way GFM renders them", () => {
    const table = readTable("| a | b |\n| - | - |\n| 1 |\n| 2 | 3 | 4 |");
    expect(formatTsvTable(table)).toBe("a\tb\n1\t\n2\t3");
  });

  it("copies a header-only table", () => {
    expect(formatTsvTable(readTable("| only | header |\n| --- | --- |"))).toBe("only\theader");
  });

  it("returns null for a table without rows", () => {
    expect(readMarkdownTable({ type: "element", tagName: "table", children: [] })).toBeNull();
  });
});
