/**
 * Sizes a Markdown table's columns by what they hold, so a comparison stays readable however
 * many columns it has: short values and numbers never wrap, prose keeps a readable width, and
 * a table that needs more room than its message scrolls instead of splitting words.
 *
 * @module markdownTableColumns
 */

import type { TableHastNode } from "./markdownTableCopy";

/** What a cell needs: one line, one line of figures, or room for a phrase or for sentences. */
export type TableCellFit = "short" | "number" | "text" | "long";

const SHORT_CHARS = 24;
const TEXT_CHARS = 64;
const NUMBER = /^[~≈≤≥<>±+\-−]?\s*[$€£¥]?\s*\d[\d.,\s]*(?:[%×x°]|\s?[\p{L}/µ]{1,5})?$/u;
const WIDE = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-｠]/gu;

function cellText(node: TableHastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(cellText).join("");
}

function measure(node: TableHastNode): { readonly text: string; readonly chars: number } {
  const text = cellText(node).trim();
  return { text, chars: text.length + (text.match(WIDE)?.length ?? 0) };
}

const byLength = (chars: number): TableCellFit =>
  chars <= SHORT_CHARS ? "short" : chars <= TEXT_CHARS ? "text" : "long";

function elements(node: TableHastNode | undefined, ...tagNames: string[]): TableHastNode[] {
  return (node?.children ?? []).filter(
    (child) => child.type === "element" && tagNames.includes(child.tagName ?? ""),
  );
}

function sizeColumns(table: TableHastNode): void {
  const headerRow = elements(elements(table, "thead")[0], "tr")[0];
  const rows = elements(table, "tbody").flatMap((section) => elements(section, "tr"));
  const columns: TableHastNode[][] = [];
  for (const row of rows) {
    elements(row, "td").forEach((cell, index) => (columns[index] ??= []).push(cell));
  }
  const fits = columns.map((cells): TableCellFit => {
    const measured = cells.map(measure).filter((cell) => cell.chars > 0);
    if (measured.length > 0 && measured.every((cell) => NUMBER.test(cell.text))) return "number";
    return byLength(Math.max(0, ...measured.map((cell) => cell.chars)));
  });
  columns.forEach((cells, index) => {
    for (const cell of cells) cell.properties = { ...cell.properties, dataFit: fits[index] };
  });
  elements(headerRow, "th").forEach((cell, index) => {
    const own = byLength(measure(cell).chars);
    // Figures and their heading share an edge; a long heading wraps over any column.
    const fit = own === "short" && fits[index] === "number" ? "number" : own;
    cell.properties = { ...cell.properties, dataFit: fit };
  });
  // What a row is about stays in view while the rest of a wide table scrolls past it.
  if (fits[0] === "short" && fits.length > 2) {
    table.properties = { ...table.properties, dataPin: "" };
  }
}

function visit(node: TableHastNode): void {
  if (node.type === "element" && node.tagName === "table") sizeColumns(node);
  else for (const child of node.children ?? []) visit(child);
}

export function rehypeTableColumns() {
  return (tree: TableHastNode, file: { value?: unknown }) => {
    if (typeof file.value === "string" && !file.value.includes("|")) return;
    visit(tree);
  };
}
