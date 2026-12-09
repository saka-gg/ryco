/**
 * Where a growing markdown text's finished blocks end.
 *
 * A streaming reply grows by a few characters per frame, and parsing the whole text on every
 * frame costs O(length) each time, O(length²) over the reply. CommonMark parses blocks in order:
 * once a blank line is followed by a line that starts a new top-level block, nothing appended
 * later can change how the text before that line parses. So the text splits there into a
 * finished prefix, parsed once, and a tail, parsed per frame; the prefix's blocks followed by the
 * tail's (offsets shifted) are the blocks of the whole text.
 *
 * The boundary is conservative. It is the start of a complete line (one a line break follows),
 * outside any fenced code block and not after a line that may open an HTML block (some of those
 * run across blank lines), that follows either a top-level block nothing can continue (an ATX
 * heading, a fenced code block opened in column 0) or a blank line, when it begins in column 0
 * and does not continue an open list. A link reference or footnote definition anywhere applies
 * to the whole text, so anything that may be one disables the split.
 */

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM_INDENTED = /^ {0,3}(?:[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;
const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/;
const HTML_BLOCK_START = /^ {0,3}</;
// A definition may sit inside a block quote or list item and its label may span lines, so any
// "]:" counts.
const DEFINITION = /\]:/;

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

/** Whether `line` closes the fence `marker` opened (same character, at least as long, nothing after). */
function closesFence(line: string, marker: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match !== null && match[1]![0] === marker[0] && match[1]!.length >= marker.length;
}

/**
 * The offset of the last boundary in `markdown` (0 when there is none): everything before it is
 * finished blocks that parse the same alone as within the whole text. `from` is a boundary an
 * earlier call returned for a prefix of `markdown`; scanning resumes there, since what a boundary
 * leaves open for the lines after it does not depend on the lines before it.
 */
export function markdownStablePrefixEnd(markdown: string, from = 0): number {
  if (DEFINITION.test(markdown)) {
    return 0;
  }
  let boundary = from;
  let openFence: { readonly marker: string; readonly topLevel: boolean } | null = null;
  // What the previous line leaves open for the next one.
  let previous: "blank" | "closed" | "other" = "closed";
  // Whether a list may still be open: a list item continues across blank lines.
  let listOpen = false;
  let lineStart = from;
  while (lineStart < markdown.length) {
    const lineBreak = markdown.indexOf("\n", lineStart);
    // The last line may still grow, so it cannot be judged yet.
    if (lineBreak === -1) {
      break;
    }
    const line = markdown.slice(lineStart, lineBreak).replace(/\r$/, "");
    if (openFence !== null) {
      if (closesFence(line, openFence.marker)) {
        // A fence opened in column 0 is a top-level block: once closed, the next line starts anew.
        previous = openFence.topLevel ? "closed" : "other";
        openFence = null;
      } else {
        previous = "other";
      }
      lineStart = lineBreak + 1;
      continue;
    }
    const first = line[0];
    const startsInColumnZero = first !== undefined && first !== " " && first !== "\t";
    const listItem = LIST_ITEM_INDENTED.test(line);
    // Nothing is open after a closed top-level block; after a blank line, only a list (or the
    // indented content of one) continues, and an indented line may continue anything.
    if (
      previous === "closed" ||
      (previous === "blank" && startsInColumnZero && !(listOpen && listItem))
    ) {
      boundary = lineStart;
      listOpen = false;
    }
    // Some HTML blocks run across blank lines to an end marker, so nothing after one is judged.
    if (HTML_BLOCK_START.test(line)) {
      break;
    }
    if (listItem) {
      listOpen = true;
    }
    const fence = FENCE_OPEN.exec(line);
    // A backtick fence's info string may not contain a backtick; such a line is a paragraph.
    if (fence && !(fence[1]![0] === "`" && line.slice(fence[0].length).includes("`"))) {
      openFence = { marker: fence[1]!, topLevel: first === fence[1]![0] };
      previous = "other";
    } else if (isBlank(line)) {
      previous = "blank";
    } else if (ATX_HEADING.test(line)) {
      // An ATX heading in column 0 closes every open block and is a single line.
      previous = "closed";
      listOpen = false;
    } else {
      previous = "other";
    }
    lineStart = lineBreak + 1;
  }
  return boundary;
}
