import remarkGfm from "remark-gfm";
import Markdown from "react-markdown";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { rehypeTableColumns } from "./markdownTableColumns";

function fits(markdown: string) {
  const html = renderToStaticMarkup(
    createElement(
      Markdown,
      { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeTableColumns] },
      markdown,
    ),
  );
  const read = (tag: string) =>
    [...html.matchAll(new RegExp(`<${tag}[^>]*data-fit="(\\w+)"`, "g"))].map((match) => match[1]);
  return { th: read("th"), td: read("td"), pinned: html.includes("data-pin") };
}

const SENTENCE =
  "Needs one more round trip per page, which readers on slow connections will notice first.";

describe("rehypeTableColumns", () => {
  it("sizes every cell of a column by the longest one", () => {
    const table = fits(
      `| Option | Why | Cost |\n| --- | --- | --- |\n| Edge cache | Fast | $20 |\n| Origin | ${SENTENCE} | $5 |`,
    );
    expect(table.td).toEqual(["short", "long", "number", "short", "long", "number"]);
    expect(table.th).toEqual(["short", "short", "number"]);
    expect(table.pinned).toBe(true);
  });

  it("lets a long heading wrap over short values", () => {
    const table = fits("| Name | How many milliseconds it took |\n| --- | --- |\n| a | 12 ms |");
    expect(table.th).toEqual(["short", "text"]);
    expect(table.td).toEqual(["short", "number"]);
    expect(table.pinned).toBe(false);
  });

  it("reads figures with signs, units and separators, and not text that has digits", () => {
    const column = (value: string) => fits(`| a | b |\n| --- | --- |\n| x | ${value} |`).td[1];
    for (const value of ["1,204", "~12 ms", "−3.5%", "€ 40", "2.1x"]) {
      expect(column(value), value).toBe("number");
    }
    for (const value of ["3 of 5", "v1.2.3", "12:30 today", "–"]) {
      expect(column(value), value).toBe("short");
    }
  });

  it("counts wide characters twice and ignores missing cells", () => {
    expect(fits(`| a | b |\n| --- | --- |\n| ${"表".repeat(13)} |`).td).toEqual(["text", "short"]);
  });
});
