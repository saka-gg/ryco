/**
 * Serializes a rendered chat table (its hast node) for the clipboard: as a GFM
 * pipe table that pastes back into Markdown, as tab-separated values that paste
 * into a spreadsheet as cells, as monospace text whose columns line up, as an
 * HTML table that pastes as a table into mail and documents, or as a PNG image.
 * The chat loads this module only when the reader copies a table, so none of it
 * is in the chat's own bundle.
 *
 * @module markdownTableCopy
 */

import { renderMarkdownTableImage } from "./markdownTableImage";
import { textDisplayWidth } from "./textDisplayWidth";

/** The part of a hast node the serializer reads. */
export interface TableHastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: TableHastNode[];
}

export type TableColumnAlignment = "left" | "center" | "right" | null;

/** The formats the chat's "Copy table" menu offers. */
export type MarkdownTableCopyFormat = "markdown" | "tsv" | "text" | "html" | "png";

interface TableCell {
  /** The cell's inline Markdown, pipes escaped. */
  readonly markdown: string;
  /** The cell's text as a reader sees it. */
  readonly text: string;
  /** The cell's inline HTML, escaped, with only basic formatting and web links kept. */
  readonly html: string;
}

export interface CopiedMarkdownTable {
  readonly header: readonly TableCell[];
  readonly body: readonly (readonly TableCell[])[];
  readonly alignments: readonly TableColumnAlignment[];
}

function isElement(node: TableHastNode, tagName: string): boolean {
  return node.type === "element" && node.tagName === tagName;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ");
}

function escapePipes(value: string): string {
  return value.replaceAll("|", "\\|");
}

/** A code span whose fence is longer than any backtick run inside it. */
function codeSpan(code: string): string {
  let longestRun = 0;
  for (const run of code.match(/`+/g) ?? []) longestRun = Math.max(longestRun, run.length);
  const fence = "`".repeat(longestRun + 1);
  const padding = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${fence}${padding}${code}${padding}${fence}`;
}

function plainText(node: TableHastNode): string {
  if (node.type === "text") return node.value ?? "";
  if (isElement(node, "br")) return " ";
  if (isElement(node, "img")) {
    const alt = node.properties?.alt;
    return typeof alt === "string" ? alt : "";
  }
  return (node.children ?? []).map(plainText).join("");
}

const INLINE_MARKERS: Readonly<Record<string, string>> = {
  strong: "**",
  em: "*",
  del: "~~",
};

function inlineMarkdown(node: TableHastNode): string {
  if (node.type === "text") return escapePipes(node.value ?? "");
  if (node.type !== "element") return "";
  const tagName = node.tagName ?? "";
  if (tagName === "br") return " ";
  if (tagName === "code") return escapePipes(codeSpan(collapseWhitespace(plainText(node))));
  if (tagName === "img") {
    const src = node.properties?.src;
    return typeof src === "string" ? `![${escapePipes(plainText(node))}](${escapePipes(src)})` : "";
  }
  const content = (node.children ?? []).map(inlineMarkdown).join("");
  const marker = INLINE_MARKERS[tagName];
  if (marker !== undefined) return content.trim() ? `${marker}${content}${marker}` : content;
  if (tagName === "a") {
    const href = node.properties?.href;
    if (typeof href !== "string" || href.length === 0) return content;
    // An autolink renders its address as its label: the bare address round-trips.
    if (plainText(node) === href) return escapePipes(href);
    return `[${content}](${escapePipes(href)})`;
  }
  return content;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]!);
}

const HTML_INLINE_TAGS = new Set(["strong", "em", "del", "code"]);
/** Only links a mail or document reader can follow survive; file paths become text. */
const HTML_LINK_HREF = /^(?:https?:|mailto:)/i;

function inlineHtml(node: TableHastNode): string {
  if (node.type === "text") return escapeHtml(node.value ?? "");
  if (node.type !== "element") return "";
  const tagName = node.tagName ?? "";
  if (tagName === "br") return "<br>";
  // Images become their alt text: a pasted table never loads remote images.
  if (tagName === "img") return escapeHtml(plainText(node));
  const content = (node.children ?? []).map(inlineHtml).join("");
  if (HTML_INLINE_TAGS.has(tagName)) return `<${tagName}>${content}</${tagName}>`;
  const href = node.properties?.href;
  if (tagName === "a" && typeof href === "string" && HTML_LINK_HREF.test(href)) {
    return `<a href="${escapeHtml(href)}">${content}</a>`;
  }
  return content;
}

function readCell(node: TableHastNode): TableCell {
  return {
    markdown: collapseWhitespace(inlineMarkdown(node)).trim(),
    text: collapseWhitespace(plainText(node)).trim(),
    html: collapseWhitespace(inlineHtml(node)).trim(),
  };
}

function cellAlignment(node: TableHastNode): TableColumnAlignment {
  const align = node.properties?.align;
  return align === "left" || align === "center" || align === "right" ? align : null;
}

function rowCells(row: TableHastNode): TableHastNode[] {
  return (row.children ?? []).filter((cell) => isElement(cell, "th") || isElement(cell, "td"));
}

/** Reads a GFM table's header row, body rows and column alignments from its hast node. */
export function readMarkdownTable(table: TableHastNode): CopiedMarkdownTable | null {
  const rows: TableHastNode[] = [];
  for (const section of table.children ?? []) {
    if (isElement(section, "tr")) rows.push(section);
    else if (section.type === "element") {
      for (const row of section.children ?? []) if (isElement(row, "tr")) rows.push(row);
    }
  }
  const [headerRow, ...bodyRows] = rows;
  if (headerRow === undefined) return null;
  const headerCells = rowCells(headerRow);
  if (headerCells.length === 0) return null;
  const columns = headerCells.length;
  const emptyCell: TableCell = { markdown: "", text: "", html: "" };
  return {
    header: headerCells.map(readCell),
    // GFM drops cells past the header's width and fills missing ones with empty cells.
    body: bodyRows.map((row) => {
      const cells = rowCells(row).slice(0, columns).map(readCell);
      while (cells.length < columns) cells.push(emptyCell);
      return cells;
    }),
    alignments: headerCells.map(cellAlignment),
  };
}

function delimiter(alignment: TableColumnAlignment, width: number): string {
  const dashes = (count: number) => "-".repeat(Math.max(count, 1));
  switch (alignment) {
    case "left":
      return `:${dashes(width - 1)}`;
    case "right":
      return `${dashes(width - 1)}:`;
    case "center":
      return `:${dashes(width - 2)}:`;
    default:
      return dashes(width);
  }
}

/** Pads `text` to `width` monospace columns, wide characters counting two. */
function padText(text: string, width: number, alignment: TableColumnAlignment): string {
  const gap = Math.max(0, width - textDisplayWidth(text));
  if (alignment === "right") return " ".repeat(gap) + text;
  if (alignment === "center") {
    const before = Math.floor(gap / 2);
    return " ".repeat(before) + text + " ".repeat(gap - before);
  }
  return text + " ".repeat(gap);
}

function columnWidths(rows: readonly (readonly string[])[], minimum: number): number[] {
  return rows[0]!.map((_, column) =>
    Math.max(minimum, ...rows.map((row) => textDisplayWidth(row[column]!))),
  );
}

/** The table as a GFM pipe table, columns padded to line up in plain text. */
export function formatMarkdownTable(table: CopiedMarkdownTable): string {
  const rows = [table.header, ...table.body].map((row) => row.map((cell) => cell.markdown));
  const widths = columnWidths(rows, 3);
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell, column) => padText(cell, widths[column]!, null)).join(" | ")} |`;
  return [
    line(rows[0]!),
    line(table.alignments.map((alignment, column) => delimiter(alignment, widths[column]!))),
    ...rows.slice(1).map(line),
  ].join("\n");
}

/** The table as tab-separated values: one line per row, the header first. */
export function formatTsvTable(table: CopiedMarkdownTable): string {
  return [table.header, ...table.body]
    .map((row) => row.map((cell) => cell.text.replaceAll("\t", " ")).join("\t"))
    .join("\n");
}

/**
 * The table as monospace text: columns two spaces apart, padded and aligned the
 * way the table aligns them, and a dashed rule under the header.
 */
export function formatAlignedTable(table: CopiedMarkdownTable): string {
  const rows = [table.header, ...table.body].map((row) => row.map((cell) => cell.text));
  const widths = columnWidths(rows, 1);
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => padText(cell, widths[column]!, table.alignments[column] ?? null))
      .join("  ")
      .trimEnd();
  return [
    line(rows[0]!),
    widths.map((width) => "-".repeat(width)).join("  "),
    ...rows.slice(1).map(line),
  ].join("\n");
}

// Inline styles: mail clients drop style sheets but keep a table's own styles.
const HTML_CELL_STYLE = "border:1px solid #d0d7de;padding:4px 8px;vertical-align:top;";

/** The table as an HTML `<table>` that pastes as a table into mail and documents. */
export function formatHtmlTable(table: CopiedMarkdownTable): string {
  const row = (cells: readonly TableCell[], tagName: "th" | "td") =>
    `<tr>${cells
      .map((cell, column) => {
        const alignment = table.alignments[column] ?? (tagName === "th" ? "left" : null);
        const align = alignment === null ? "" : `text-align:${alignment};`;
        return `<${tagName} style="${HTML_CELL_STYLE}${align}">${cell.html}</${tagName}>`;
      })
      .join("")}</tr>`;
  const body =
    table.body.length === 0
      ? ""
      : `<tbody>${table.body.map((cells) => row(cells, "td")).join("")}</tbody>`;
  return `<table style="border-collapse:collapse"><thead>${row(table.header, "th")}</thead>${body}</table>`;
}

function textBlob(text: string, type = "text/plain"): Blob {
  return new Blob([text], { type });
}

/**
 * What the chat writes to the clipboard for `format`, by MIME type: the HTML
 * table carries the aligned text as its plain-text fallback, and the image is
 * drawn from the rendered `element` in the current theme.
 */
export async function markdownTableClipboardData(
  format: MarkdownTableCopyFormat,
  node: TableHastNode,
  element: HTMLTableElement | null,
): Promise<Record<string, Blob>> {
  const table = readMarkdownTable(node);
  if (!table) throw new Error("The table has no rows.");
  switch (format) {
    case "markdown":
      return { "text/plain": textBlob(formatMarkdownTable(table)) };
    case "tsv":
      return { "text/plain": textBlob(formatTsvTable(table)) };
    case "text":
      return { "text/plain": textBlob(formatAlignedTable(table)) };
    case "html":
      return {
        "text/html": textBlob(formatHtmlTable(table), "text/html"),
        "text/plain": textBlob(formatAlignedTable(table)),
      };
    case "png": {
      if (!element) throw new Error("The table is not on screen.");
      return { "image/png": await renderMarkdownTableImage(table, element) };
    }
  }
}
