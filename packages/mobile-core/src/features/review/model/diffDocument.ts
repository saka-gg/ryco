import { withoutWhitespaceChanges } from "./whitespace.ts";

/**
 * One file's patch as the diff viewer shows it: every line's kind and text, where the line numbers
 * start over, and the unchanged stretches Git left out, which open on a tap once the file itself
 * was read.
 *
 * A document crosses the bridge as two strings and a short list, not as thousands of rows: the app
 * splits it away from the main thread.
 */

/** How many lines the viewer takes; more is stated instead of shown. */
export const MAX_DIFF_LINES = 20_000;
/** A patch this long is not even asked for: it would cross the relay and fill the phone. */
export const MAX_DIFF_PATCH_CHARS = 4 * 1024 * 1024;
/** In a quote a longer line is minified or data: its start is enough. */
const MAX_QUOTED_CHARS = 2_000;
/** Git's context: a last hunk with less of it ends where the file ends. */
const CONTEXT_LINES = 3;

/** ` ` unchanged, `+` added, `-` removed, `@` a separator with hidden lines, `!` a remark of Git's. */
export type DiffLineKind = " " | "+" | "-" | "@" | "!";

export interface DiffSection {
  /** The line it stands before, or the separator itself. */
  readonly line: number;
  /** The numbers the next line has. */
  readonly oldLine: number;
  readonly newLine: number;
  /** What Git says the hunk is in, such as a function's first line. */
  readonly heading: string;
  /** How many lines hide here; null at the end of the file, where nobody has counted yet. */
  readonly hidden: number | null;
  /** Names the stretch for `expand`; null when there is nothing to open. */
  readonly gap: string | null;
}

export interface DiffDocument {
  /** One `DiffLineKind` per line. */
  readonly kinds: string;
  /** The lines without their marks, joined by newlines. */
  readonly text: string;
  readonly sections: ReadonlyArray<DiffSection>;
  readonly lineCount: number;
  /** The longest line, for the width of the sideways scrolling code. */
  readonly longestLine: number;
}

export interface PatchLine {
  readonly kind: DiffLineKind;
  readonly text: string;
}

interface Hunk {
  readonly oldStart: number;
  readonly newStart: number;
  readonly heading: string;
  readonly lines: ReadonlyArray<PatchLine>;
  readonly oldEnd: number;
  readonly newEnd: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/u;

export function readHunks(patch: string): ReadonlyArray<Hunk> {
  const hunks: Hunk[] = [];
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (let index = 0; index < lines.length;) {
    const header = HUNK_HEADER.exec(lines[index]!);
    index += 1;
    if (header === null) continue;
    let oldLeft = header[2] === undefined ? 1 : Number(header[2]);
    let newLeft = header[4] === undefined ? 1 : Number(header[4]);
    // "-0,0" and "+12,0" name the line before an empty side.
    const oldStart = Number(header[1]) + (oldLeft === 0 ? 1 : 0);
    const newStart = Number(header[3]) + (newLeft === 0 ? 1 : 0);
    const oldEnd = oldStart + oldLeft;
    const newEnd = newStart + newLeft;
    const body: PatchLine[] = [];
    // Counted, not guessed from the marks: a removed line may itself start with "@@".
    for (; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.startsWith("\\")) {
        body.push({ kind: "!", text: "" });
        continue;
      }
      if (oldLeft <= 0 && newLeft <= 0) break;
      const mark = line[0];
      if (mark === "+") newLeft -= 1;
      else if (mark === "-") oldLeft -= 1;
      else {
        oldLeft -= 1;
        newLeft -= 1;
      }
      body.push({
        kind: mark === "+" || mark === "-" ? mark : " ",
        // An empty context line may have lost its space on the way.
        text: line.slice(1).replace(/\r$/u, ""),
      });
    }
    hunks.push({ oldStart, newStart, heading: header[5]!.trim(), lines: body, oldEnd, newEnd });
  }
  return hunks;
}

/** The hunks as the reader wants them: all of them, or without what only moved in its line. */
const shownHunks = (patch: string, hidesWhitespace: boolean): ReadonlyArray<Hunk> =>
  hidesWhitespace
    ? readHunks(patch)
        .map((hunk) => ({ ...hunk, lines: withoutWhitespaceChanges(hunk.lines) }))
        .filter(({ lines }) => lines.some(({ kind }) => kind === "+" || kind === "-"))
    : readHunks(patch);

/** The patch has lines, and all that changed in them is whitespace. */
export const isOnlyWhitespace = (patch: string): boolean =>
  readHunks(patch).length > 0 && shownHunks(patch, true).length === 0;

/** `left` is the side before the change, `right` the one after it. */
export type DiffSide = "left" | "right";

export interface DiffAnchor {
  readonly line: number;
  readonly side: DiffSide;
}

/** Which lines of either side a hunk shows; the ends are behind the last one. */
export type DiffRange = Pick<Hunk, "oldStart" | "oldEnd" | "newStart" | "newEnd">;

export const diffRanges = (patch: string, hidesWhitespace = false): ReadonlyArray<DiffRange> =>
  shownHunks(patch, hidesWhitespace).map(({ oldStart, oldEnd, newStart, newEnd }) => ({
    oldStart,
    oldEnd,
    newStart,
    newEnd,
  }));

export const showsLine = (range: DiffRange, { line, side }: DiffAnchor): boolean =>
  side === "left"
    ? range.oldStart <= line && line < range.oldEnd
    : range.newStart <= line && line < range.newEnd;

export interface DiffExcerpt {
  readonly kinds: string;
  readonly text: string;
}

/**
 * The lines from one place to another, whatever side each is on; null unless one hunk shows them
 * all in that order, which is what a comment on them needs.
 */
export function diffExcerpt(
  patch: string,
  from: DiffAnchor,
  to: DiffAnchor,
  hidesWhitespace = false,
): DiffExcerpt | null {
  const hunk = shownHunks(patch, hidesWhitespace).find(
    (entry) => showsLine(entry, from) && showsLine(entry, to),
  );
  if (hunk === undefined) return null;
  const kinds: string[] = [];
  const texts: string[] = [];
  let [left, right] = [hunk.oldStart, hunk.newStart];
  for (const { kind, text } of hunk.lines) {
    if (kind === "!") continue;
    const isAt = ({ line, side }: DiffAnchor) =>
      side === "left" ? kind !== "+" && left === line : kind !== "-" && right === line;
    if (kinds.length > 0 || isAt(from)) {
      kinds.push(kind);
      texts.push(text.slice(0, MAX_QUOTED_CHARS));
    }
    if (isAt(to))
      return kinds.length > 0 ? { kinds: kinds.join(""), text: texts.join("\n") } : null;
    if (kind !== "+") left += 1;
    if (kind !== "-") right += 1;
  }
  return null;
}

/**
 * Where a range starts once it is all on the side it ends on: hosts count its lines on one side,
 * and refuse or shorten one that runs across both. Lines before that are not part of it.
 */
export function onSideOf(
  patch: string,
  from: DiffAnchor,
  to: DiffAnchor,
  hidesWhitespace = false,
): DiffAnchor {
  if (from.side === to.side) return from;
  const hunk = shownHunks(patch, hidesWhitespace).find(
    (entry) => showsLine(entry, from) && showsLine(entry, to),
  );
  const other = to.side === "left" ? "+" : "-";
  let [left, right] = [hunk?.oldStart ?? 0, hunk?.newStart ?? 0];
  let started = false;
  for (const { kind } of hunk?.lines ?? []) {
    if (kind === "!") continue;
    started ||=
      from.side === "left"
        ? kind !== "+" && left === from.line
        : kind !== "-" && right === from.line;
    if (started && kind !== other)
      return { line: to.side === "left" ? left : right, side: to.side };
    if (kind !== "+") left += 1;
    if (kind !== "-") right += 1;
  }
  return to;
}

const END = "end";

/** The file as read now fits the patch's new side, so what lies between the hunks can be shown. */
export function sourceFits(patch: string, source: ReadonlyArray<string>): boolean {
  return readHunks(patch).every((hunk) => {
    let line = hunk.newStart - 1;
    return hunk.lines.every(({ kind, text }) => {
      if (kind !== " " && kind !== "+") return true;
      const fits = source[line] === text;
      line += 1;
      return fits;
    });
  });
}

/** A file's text as lines, without the empty one after the last newline. */
export function sourceLines(contents: string): ReadonlyArray<string> {
  const lines = contents.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function buildDiffDocument(
  patch: string,
  options: {
    /** The whole new side, once it was read and fits. */
    readonly source?: ReadonlyArray<string> | null;
    readonly expanded?: ReadonlySet<string>;
    /** Nothing lies outside the patch of an added or deleted file. */
    readonly whole?: boolean;
    readonly noNewline?: string;
    /** Lines that differ in nothing but whitespace count as unchanged. */
    readonly hidesWhitespace?: boolean;
  } = {},
): DiffDocument {
  const {
    source = null,
    expanded,
    whole = false,
    noNewline = "",
    hidesWhitespace = false,
  } = options;
  const kinds: string[] = [];
  const texts: string[] = [];
  const sections: DiffSection[] = [];
  let longestLine = 0;
  const add = (kind: DiffLineKind, value: string) => {
    kinds.push(kind);
    // The whole line, however long: a search has to find what its end says.
    texts.push(value);
    if (value.length > longestLine) longestLine = value.length;
  };

  let oldLine = 1;
  let newLine = 1;
  const hunks = shownHunks(patch, hidesWhitespace);
  hunks.forEach((hunk, index) => {
    const hidden = hunk.newStart - newLine;
    const gap = `${newLine}-${hunk.newStart}`;
    if (!whole && hidden > 0 && source !== null && expanded?.has(gap)) {
      if (index === 0)
        sections.push({ line: 0, oldLine, newLine, heading: "", hidden: 0, gap: null });
      for (let line = newLine; line < hunk.newStart; line += 1) add(" ", source[line - 1] ?? "");
    } else {
      sections.push({
        line: kinds.length,
        oldLine: hunk.oldStart,
        newLine: hunk.newStart,
        heading: hunk.heading,
        hidden: whole ? 0 : Math.max(0, hidden),
        gap: !whole && hidden > 0 ? gap : null,
      });
      if (!whole && hidden > 0) add("@", hunk.heading);
    }
    for (const { kind, text } of hunk.lines) add(kind, kind === "!" ? noNewline : text);
    oldLine = hunk.oldEnd;
    newLine = hunk.newEnd;
  });

  const last = hunks.at(-1);
  if (!whole && last !== undefined) {
    if (source !== null) {
      const hidden = source.length - (newLine - 1);
      if (hidden > 0 && expanded?.has(END)) {
        for (let line = newLine; line <= source.length; line += 1) add(" ", source[line - 1]!);
      } else if (hidden > 0) {
        sections.push({ line: kinds.length, oldLine, newLine, heading: "", hidden, gap: END });
        add("@", "");
      }
    } else if (endsWithContext(last) || last.newEnd !== readHunks(patch).at(-1)!.newEnd) {
      sections.push({ line: kinds.length, oldLine, newLine, heading: "", hidden: null, gap: END });
      add("@", "");
    }
  }
  return {
    kinds: kinds.join(""),
    text: texts.join("\n"),
    sections,
    lineCount: kinds.length,
    longestLine,
  };
}

/**
 * As `diffExcerpt`, of what is on screen: opened lines count as well. Null across a separator,
 * where nobody sees what lies between.
 */
export function documentExcerpt(
  { kinds, text, sections }: DiffDocument,
  from: DiffAnchor,
  to: DiffAnchor,
): DiffExcerpt | null {
  const lines = text.split("\n");
  let section = 0;
  let start: number | null = null;
  let [left, right] = [1, 1];
  for (let at = 0; at < kinds.length; at += 1) {
    for (; sections[section] !== undefined && sections[section]!.line <= at; section += 1) {
      [left, right] = [sections[section]!.oldLine, sections[section]!.newLine];
    }
    const kind = kinds[at];
    if (kind === "@") start = null;
    if (kind === "@" || kind === "!") continue;
    const isAt = ({ line, side }: DiffAnchor) =>
      side === "left" ? kind !== "+" && left === line : kind !== "-" && right === line;
    if (start === null && isAt(from)) start = at;
    if (start !== null && isAt(to)) {
      const shown = Array.from({ length: at + 1 - start }, (_, index) => start! + index).filter(
        (index) => kinds[index] !== "!",
      );
      return {
        kinds: shown.map((index) => kinds[index]).join(""),
        text: shown.map((index) => lines[index]!.slice(0, MAX_QUOTED_CHARS)).join("\n"),
      };
    }
    if (kind !== "+") left += 1;
    if (kind !== "-") right += 1;
  }
  return null;
}

function endsWithContext(hunk: Hunk): boolean {
  const tail = hunk.lines.slice(-CONTEXT_LINES);
  return tail.length === CONTEXT_LINES && tail.every(({ kind }) => kind === " ");
}

/** The name the app's highlighter looks a file's language up by. */
export function diffLanguage(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (name === "dockerfile" || name === "makefile") return name;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}
