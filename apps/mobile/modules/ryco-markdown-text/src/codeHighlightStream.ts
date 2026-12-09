import type { MarkdownHighlightedToken } from "./SelectableMarkdownText.types";

export type HighlightedCode = ReadonlyArray<ReadonlyArray<MarkdownHighlightedToken>>;

/**
 * How long a code block's text must stand still before a changed block is highlighted again.
 * A streaming reply grows its open code block once per frame; highlighting each prefix started a
 * full tokenizer pass per frame, every one of them running to completion after the next had
 * replaced it, so a block of n lines cost on the order of n² tokenized lines while it streamed.
 */
export const CODE_HIGHLIGHT_SETTLE_MS = 120;

/**
 * When to start highlighting: at once for the text a block first shows (a thread opening, a row
 * scrolling in), after `CODE_HIGHLIGHT_SETTLE_MS` once the block's text changed since.
 */
export function codeHighlightDelayMs(changedSinceFirstShown: boolean): number {
  return changedSinceFirstShown ? CODE_HIGHLIGHT_SETTLE_MS : 0;
}

/** A finished highlight of a block's text. */
export interface HighlightedCodeResult {
  readonly code: string;
  readonly language: string | undefined;
  readonly theme: "light" | "dark";
  readonly tokens: HighlightedCode;
}

function plainLine(content: string): ReadonlyArray<MarkdownHighlightedToken> {
  return content.length === 0 ? [] : [{ content, color: null, fontStyle: null }];
}

/**
 * What a block shows while its grown text waits to be highlighted: the earlier highlight for the
 * lines that text already completed, the rest plain. Null when the earlier highlight is of other
 * text, language or theme. The earlier last line may have been partial, so it is plain again.
 */
export function highlightForGrownCode(
  previous: HighlightedCodeResult | null,
  code: string,
  language: string | undefined,
  theme: "light" | "dark",
): HighlightedCode | null {
  if (
    previous === null ||
    previous.language !== language ||
    previous.theme !== theme ||
    !code.startsWith(previous.code)
  ) {
    return null;
  }
  const keptLines = Math.max(0, previous.tokens.length - 1);
  const lines = code.split("\n");
  if (keptLines > lines.length - 1) return null;
  return [...previous.tokens.slice(0, keptLines), ...lines.slice(keptLines).map(plainLine)];
}
