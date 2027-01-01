/**
 * Draws a chat table onto a canvas as a PNG, in the fonts and colors the
 * rendered table has in the current theme. It draws the table's text itself
 * instead of rasterizing its DOM (SVG `foreignObject`), which some browsers
 * refuse to export from a canvas. Cells keep their text and column alignment;
 * inline formatting such as code spans and links is drawn as plain text.
 *
 * @module markdownTableImage
 */

import type { CopiedMarkdownTable, TableColumnAlignment } from "./markdownTableCopy";

/** Cells wider than this wrap onto more lines, in CSS pixels. */
const MAX_COLUMN_WIDTH = 480;
/** Space around the table, in CSS pixels. */
const MARGIN = 12;
/** Canvas limits that every current browser can export. */
const MAX_CANVAS_SIDE = 16_384;
const MAX_CANVAS_AREA = 40_000_000;

interface CellStyle {
  readonly font: string;
  readonly color: string;
  readonly background: string;
}

interface TableStyle {
  readonly header: CellStyle;
  readonly body: CellStyle;
  readonly borderColor: string;
  readonly borderWidth: number;
  readonly paddingX: number;
  readonly paddingY: number;
  readonly lineHeight: number;
  /** Backgrounds behind the table, outermost first. */
  readonly backdrop: readonly string[];
}

function isTransparent(color: string): boolean {
  return (
    color === "" ||
    color === "transparent" ||
    /^rgba\(.*,\s*0\)$/.test(color) ||
    /\/\s*0%?\s*\)$/.test(color)
  );
}

function cellStyle(style: CSSStyleDeclaration): CellStyle {
  return {
    font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
    color: style.color,
    background: style.backgroundColor,
  };
}

function readTableStyle(element: HTMLTableElement): TableStyle {
  const headerCell = element.querySelector("th") ?? element;
  const bodyCell = element.querySelector("td") ?? headerCell;
  const header = getComputedStyle(headerCell);
  const body = getComputedStyle(bodyCell);
  const fontSize = Number.parseFloat(body.fontSize) || 14;
  const lineHeight = Number.parseFloat(body.lineHeight);
  const backdrop: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const background = getComputedStyle(node).backgroundColor;
    if (!isTransparent(background)) backdrop.unshift(background);
  }
  return {
    header: cellStyle(header),
    body: cellStyle(body),
    // The rule under the header: a table's last row draws none of its own.
    borderColor: header.borderBottomColor,
    borderWidth: Number.parseFloat(header.borderBottomWidth) || 0,
    paddingX: Number.parseFloat(body.paddingLeft) || 0,
    paddingY: Number.parseFloat(body.paddingTop) || 0,
    lineHeight: Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.4,
    backdrop,
  };
}

/** The longest prefix of `characters` that fits `maxWidth`, at least one character. */
function fittingPrefix(
  context: CanvasRenderingContext2D,
  characters: readonly string[],
  maxWidth: number,
): number {
  let low = 1;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (context.measureText(characters.slice(0, middle).join("")).width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Breaks `text` into lines no wider than `maxWidth`, at spaces where it can. */
function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const width = (value: string) => context.measureText(value).width;
  if (width(text) <= maxWidth) return [text];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/(?<=\s)/)) {
    if (line && width((line + word).trimEnd()) > maxWidth) {
      lines.push(line.trimEnd());
      line = word.trimStart();
    } else {
      line += word;
    }
    // A word wider than the column (or text without spaces) breaks between characters.
    while (width(line.trimEnd()) > maxWidth) {
      const characters = Array.from(line);
      const cut = fittingPrefix(context, characters, maxWidth);
      lines.push(characters.slice(0, cut).join(""));
      line = characters.slice(cut).join("");
    }
  }
  if (line.trim() || lines.length === 0) lines.push(line.trimEnd());
  return lines;
}

function toPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The table is too large to copy as an image."));
    }, "image/png");
  });
}

/** Renders `table` as a PNG in the style of its rendered `element`. */
export async function renderMarkdownTableImage(
  table: CopiedMarkdownTable,
  element: HTMLTableElement,
): Promise<Blob> {
  await document.fonts.ready;
  const style = readTableStyle(element);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the table.");

  const rows = [table.header, ...table.body];
  const fontOf = (row: number) => (row === 0 ? style.header : style.body).font;
  const columnCount = table.header.length;
  const columnWidths = Array.from({ length: columnCount }, () => 0);
  rows.forEach((cells, row) => {
    context.font = fontOf(row);
    cells.forEach((cell, column) => {
      const width = Math.min(MAX_COLUMN_WIDTH, Math.ceil(context.measureText(cell.text).width));
      columnWidths[column] = Math.max(columnWidths[column]!, width);
    });
  });
  const lines = rows.map((cells, row) => {
    context.font = fontOf(row);
    return cells.map((cell, column) => wrapText(context, cell.text, columnWidths[column]!));
  });
  const { borderWidth, paddingX, paddingY, lineHeight } = style;
  const cellWidths = columnWidths.map((width) => width + 2 * paddingX + borderWidth);
  const rowHeights = lines.map(
    (cells) =>
      Math.max(...cells.map((cell) => cell.length)) * lineHeight + 2 * paddingY + borderWidth,
  );
  const tableWidth = cellWidths.reduce((sum, width) => sum + width, borderWidth);
  const tableHeight = rowHeights.reduce((sum, height) => sum + height, borderWidth);
  const width = tableWidth + 2 * MARGIN;
  const height = tableHeight + 2 * MARGIN;

  const preferredScale = Math.max(2, window.devicePixelRatio || 1);
  const scale = Math.min(
    preferredScale,
    MAX_CANVAS_SIDE / width,
    MAX_CANVAS_SIDE / height,
    Math.sqrt(MAX_CANVAS_AREA / (width * height)),
  );
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  context.scale(scale, scale);

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  for (const background of style.backdrop) {
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
  }

  context.textBaseline = "middle";
  let top = MARGIN + borderWidth / 2;
  lines.forEach((cells, row) => {
    const cellStyle = row === 0 ? style.header : style.body;
    const rowHeight = rowHeights[row]!;
    let left = MARGIN + borderWidth / 2;
    cells.forEach((cellLines, column) => {
      const cellWidth = cellWidths[column]!;
      if (!isTransparent(cellStyle.background)) {
        context.fillStyle = cellStyle.background;
        context.fillRect(left, top, cellWidth, rowHeight);
      }
      if (borderWidth > 0) {
        context.strokeStyle = style.borderColor;
        context.lineWidth = borderWidth;
        context.strokeRect(left, top, cellWidth, rowHeight);
      }
      const alignment: TableColumnAlignment = table.alignments[column] ?? null;
      const contentLeft = left + borderWidth / 2 + paddingX;
      const contentWidth = columnWidths[column]!;
      context.font = cellStyle.font;
      context.fillStyle = cellStyle.color;
      context.textAlign =
        alignment === "right" ? "right" : alignment === "center" ? "center" : "left";
      const x =
        alignment === "right"
          ? contentLeft + contentWidth
          : alignment === "center"
            ? contentLeft + contentWidth / 2
            : contentLeft;
      cellLines.forEach((line, index) => {
        const y = top + borderWidth / 2 + paddingY + lineHeight * (index + 0.5);
        context.fillText(line, x, y);
      });
      left += cellWidth;
    });
    top += rowHeight;
  });

  return toPngBlob(canvas);
}
