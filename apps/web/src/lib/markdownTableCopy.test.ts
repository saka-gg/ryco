import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vite-plus/test";

import {
  formatAlignedTable,
  formatHtmlTable,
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

  it("pads Markdown columns by display width, wide characters counting two", () => {
    const table = readTable("| 名前 | ok |\n| --- | --- |\n| a | ✅ |");
    expect(formatMarkdownTable(table)).toBe(
      ["| 名前 | ok  |", "| ---- | --- |", "| a    | ✅  |"].join("\n"),
    );
  });

  it("copies a table as aligned monospace text that keeps column alignment", () => {
    const table = readTable(
      "| Name | Size | Note |\n| :--- | ---: | :---: |\n| alpha | 1 | ok |\n| beta | 1200 | |",
    );
    expect(formatAlignedTable(table)).toBe(
      ["Name   Size  Note", "-----  ----  ----", "alpha     1   ok", "beta   1200"].join("\n"),
    );
  });

  it("lines up aligned text with wide characters, combining marks and emoji", () => {
    const table = readTable(
      "| City | Status |\n| --- | --- |\n| 東京 | ✅ done |\n| Zu\u0308rich | 👍🏽 |\n| x | y |",
    );
    expect(formatAlignedTable(table)).toBe(
      [
        "City    Status",
        "------  -------",
        "東京    ✅ done",
        "Zu\u0308rich  👍🏽",
        "x       y",
      ].join("\n"),
    );
  });

  it("copies a table as HTML with escaped cells, alignment and safe links only", () => {
    const table = readTable(
      [
        "| Tag | Value |",
        "| --- | ---: |",
        "| `<b>` & \"q\" 'a' | **1** |",
        "| [web](https://example.com/?a=1&b=2) [file](/repo/a.ts) | ![logo](https://example.com/x.png) |",
        "| [js](javascript:alert(1)) | *em* ~~del~~ |",
      ].join("\n"),
    );
    const html = formatHtmlTable(table);
    expect(html.startsWith('<table style="border-collapse:collapse"><thead><tr><th ')).toBe(true);
    expect(html).toContain("<code>&lt;b&gt;</code> &amp; &quot;q&quot; &#39;a&#39;</td>");
    expect(html).toContain('text-align:right;"><strong>1</strong></td>');
    expect(html).toContain('<a href="https://example.com/?a=1&amp;b=2">web</a> file</td>');
    // Images become their alt text; script links become text.
    expect(html).toContain(">logo</td>");
    expect(html).not.toContain("<img");
    expect(html).toContain(">js</td>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<em>em</em> <del>del</del>");
    expect(html.match(/<tr>/g)).toHaveLength(4);
    expect(html.endsWith("</tr></tbody></table>")).toBe(true);
  });

  it("copies a header-only table as HTML without a body", () => {
    const html = formatHtmlTable(readTable("| a < b | b |\n| :---: | --- |"));
    expect(html).toBe(
      '<table style="border-collapse:collapse"><thead><tr>' +
        '<th style="border:1px solid #d0d7de;padding:4px 8px;vertical-align:top;text-align:center;">a &lt; b</th>' +
        '<th style="border:1px solid #d0d7de;padding:4px 8px;vertical-align:top;text-align:left;">b</th>' +
        "</tr></thead></table>",
    );
  });
});
