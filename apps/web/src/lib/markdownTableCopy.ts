/**
 * Serializes a rendered chat table (its hast node) for the clipboard: as a GFM
 * pipe table that pastes back into Markdown, or as tab-separated values that
 * paste into a spreadsheet as cells. Pure, and run only when the reader copies.
 *
 * @module markdownTableCopy
 */

/** The part of a hast node the serializer reads. */
export interface TableHastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: TableHastNode[];
}

export type TableColumnAlignment = "left" | "center" | "right" | null;

interface TableCell {
  /** The cell's inline Markdown, pipes escaped. */
  readonly markdown: string;
  /** The cell's text as a reader sees it. */
  readonly text: string;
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

function readCell(node: TableHastNode): TableCell {
  return {
    markdown: collapseWhitespace(inlineMarkdown(node)).trim(),
    text: collapseWhitespace(plainText(node)).trim(),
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
  const emptyCell: TableCell = { markdown: "", text: "" };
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

/** The table as a GFM pipe table, columns padded to line up in plain text. */
export function formatMarkdownTable(table: CopiedMarkdownTable): string {
  const rows = [table.header, ...table.body].map((row) => row.map((cell) => cell.markdown));
  const widths = table.header.map((_, column) =>
    Math.max(3, ...rows.map((row) => row[column]!.length)),
  );
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column]!)).join(" | ")} |`;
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
