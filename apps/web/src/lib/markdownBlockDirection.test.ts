import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vite-plus/test";

import { rehypeBlockDirection } from "./markdownBlockDirection";

function render(markdown: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeBlockDirection] },
      markdown,
    ),
  );
}

describe("rehypeBlockDirection", () => {
  it("leaves left-to-right markdown untouched", () => {
    const markdown =
      "# Title\n\nRun `bun run check` first.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |";
    expect(render(markdown)).not.toContain("dir=");
  });

  it("gives a Latin-first Persian paragraph RTL and keeps an English one untouched", () => {
    const markup = render(
      "netkeep وقتی یک rule از نوع `*.github.com` را ارزیابی می‌کند، نام را مقایسه می‌کند.\n\nThis paragraph is English.",
    );
    expect(markup).toContain('<p dir="rtl">netkeep');
    expect(markup).toContain("<p>This paragraph is English.</p>");
    // Code is not prose and gets no direction of its own here (the stylesheet isolates it).
    expect(markup).toContain("<code>*.github.com</code>");
  });

  it("resolves headings and list items on their own and lists by majority", () => {
    const markup = render(
      "## نمونه متن فارسی با English words\n\n- **Stripe، Linear، GitHub:** حالت خالی یک جمله است.\n- **Airbnb:** حالت خالی باید کوتاه باشد.\n- An English item in the list",
    );
    expect(markup).toContain('<h2 dir="rtl">');
    expect(markup).toContain('<ul dir="rtl">');
    expect(markup.match(/<li dir="rtl">/g)).toHaveLength(2);
    expect(markup).toContain('<li dir="ltr">An English item');
  });

  it("follows a blockquote's blocks and ignores autolinks and code in the vote", () => {
    const markup = render(
      "> https://example.com/a/long/english/path سلام\n>\n> `some long english code here` دنیا",
    );
    expect(markup).toContain('<blockquote dir="rtl">');
    expect(markup.match(/<p dir="rtl">/g)).toHaveLength(2);
  });

  it("keeps table columns in source order while cells take their own direction", () => {
    const markup = render("| بررسی | Result |\n| --- | --- |\n| `cargo test` | پاک شد |");
    expect(markup).toMatch(/<table>/);
    expect(markup).toContain('<th dir="rtl">بررسی</th>');
    expect(markup).toContain('<th dir="ltr">Result</th>');
    expect(markup).toContain('<td dir="rtl">پاک شد</td>');
    // A cell holding only code has no prose to decide from.
    expect(markup).toContain("<td><code>cargo test</code></td>");
  });

  it("annotates the same blocks whether a message parses whole or block by block", () => {
    const blocks = ["سلام دنیا، این پاراگراف فارسی است.", "## English heading", "- item یک"];
    expect(blocks.map(render).join("\n")).toBe(render(blocks.join("\n\n")));
  });
});
