/**
 * What a terminal shows, as lines of plain text: colours are gone, and what a program writes over
 * (a progress line, a spinner) replaces what stood there instead of piling up. It covers what
 * scripts print; a full-screen program needs a real terminal.
 */

/** Older lines leave first. */
export const TERMINAL_TEXT_MAX_LINES = 2_000;
/** A line longer than this is cut: nobody reads it on a phone. */
const MAX_COLUMNS = 2_000;
/** An unfinished escape sequence longer than this is not one. */
const MAX_PENDING = 4_096;

export interface TerminalTextLine {
  /** Counts from the first line ever printed, so a line keeps its id while older ones leave. */
  readonly id: string;
  readonly text: string;
}

const ESC = "\u001b";
// oxlint-disable-next-line no-control-regex -- terminal escape sequences
const CSI = /^\u001b\[([0-?]*)[ -/]*([@-~])/;
// oxlint-disable-next-line no-control-regex -- terminal escape sequences
const STRING_SEQUENCE = /^\u001b[\]P^_X][^\u0007\u001b]*(?:\u0007|\u001b\\)/;
// oxlint-disable-next-line no-control-regex -- terminal escape sequences
const SHORT_SEQUENCE = /^\u001b(?:[()*+#%][ -~]|[0-9<-OQ-WYZ`-~])/;
// oxlint-disable-next-line no-control-regex -- everything up to the next control character
const PLAIN = /[^\u0000-\u001f\u007f]+/y;

export function createTerminalText(
  /** The shell's line editor starts or stops reading a command. */
  onLineEditor: (reading: boolean) => void = () => {},
) {
  let lines: string[] = [""];
  /** How many lines left at the top. */
  let dropped = 0;
  let row = 0;
  let column = 0;
  let pending = "";
  /** What arrives is read, but not kept. */
  let muted = false;
  const rows = new Map<number, TerminalTextLine>();

  const put = (text: string) => {
    if (muted) return;
    const kept = text.slice(0, Math.max(0, MAX_COLUMNS - column));
    const line = lines[row]!;
    lines[row] =
      column >= line.length
        ? line.padEnd(column) + kept
        : line.slice(0, column) + kept + line.slice(column + kept.length);
    column += kept.length;
  };
  const moveTo = (next: number) => {
    if (muted) return;
    row = Math.max(0, next);
    while (lines.length <= row) lines.push("");
    const over = lines.length - TERMINAL_TEXT_MAX_LINES;
    if (over <= 0) return;
    lines.splice(0, over);
    for (let index = 0; index < over; index += 1) rows.delete(dropped + index);
    dropped += over;
    row = Math.max(0, row - over);
  };
  const clear = () => {
    // The ids go on, so no row of before is taken for one of now.
    dropped += lines.length;
    lines = [""];
    rows.clear();
    row = 0;
    column = 0;
  };

  const control = (parameters: string, final: string) => {
    if (parameters === "?2004" && (final === "h" || final === "l")) {
      onLineEditor(final === "h");
      return;
    }
    if (muted) return;
    const count = Math.max(1, Number.parseInt(parameters, 10) || 1);
    const line = lines[row]!;
    switch (final) {
      case "A":
        return moveTo(row - count);
      case "B":
        return moveTo(Math.min(row + count, lines.length - 1));
      case "C":
        column = Math.min(column + count, MAX_COLUMNS);
        return;
      case "D":
        column = Math.max(0, column - count);
        return;
      case "E":
        column = 0;
        return moveTo(Math.min(row + count, lines.length - 1));
      case "F":
        column = 0;
        return moveTo(row - count);
      case "G":
        column = Math.min(count - 1, MAX_COLUMNS);
        return;
      case "K":
        if (parameters === "2") lines[row] = "";
        else if (parameters === "1") lines[row] = " ".repeat(column) + line.slice(column);
        else lines[row] = line.slice(0, column);
        return;
      case "J":
        if (parameters === "2" || parameters === "3") clear();
        else if (parameters === "" || parameters === "0") {
          lines[row] = line.slice(0, column);
          for (let index = row + 1; index < lines.length; index += 1) rows.delete(dropped + index);
          lines.length = row + 1;
        }
        return;
      default:
    }
  };

  return {
    clear,
    /** Leaves out what comes next: the shell's own line, not what the command prints. */
    mute: () => {
      muted = true;
    },
    unmute: () => {
      muted = false;
      column = 0;
    },
    /** Takes back the line being printed. */
    dropLine: () => {
      lines[row] = "";
      column = 0;
    },
    write: (data: string) => {
      const input = pending + data;
      pending = "";
      let at = 0;
      while (at < input.length) {
        PLAIN.lastIndex = at;
        const plain = PLAIN.exec(input);
        if (plain !== null) {
          put(plain[0]);
          at += plain[0].length;
          continue;
        }
        const character = input[at]!;
        if (character !== ESC) {
          at += 1;
          if (character === "\n") moveTo(row + 1);
          else if (character === "\r") column = 0;
          else if (character === "\b") column = Math.max(0, column - 1);
          else if (character === "\t") column = Math.min(column + 8 - (column % 8), MAX_COLUMNS);
          continue;
        }
        const rest = input.slice(at, at + MAX_PENDING);
        const sequence = CSI.exec(rest);
        if (sequence !== null) {
          control(sequence[1]!, sequence[2]!);
          at += sequence[0].length;
          continue;
        }
        const other = STRING_SEQUENCE.exec(rest) ?? SHORT_SEQUENCE.exec(rest);
        if (other !== null) {
          at += other[0].length;
          continue;
        }
        if (rest.length < MAX_PENDING) {
          // The rest of it comes with the next output.
          pending = input.slice(at);
          return;
        }
        at += 1;
      }
    },
    /** The lines without the empty ones at the end. Unchanged lines are the same objects. */
    read: (): ReadonlyArray<TerminalTextLine> => {
      let end = lines.length;
      while (end > 0 && lines[end - 1]!.trimEnd() === "") end -= 1;
      return lines.slice(0, end).map((line, index) => {
        const text = line.trimEnd();
        const known = rows.get(dropped + index);
        if (known?.text === text) return known;
        const next = { id: String(dropped + index), text };
        rows.set(dropped + index, next);
        return next;
      });
    },
    /** Whether older lines left at the top since it was cleared. */
    isCut: () => lines.length === TERMINAL_TEXT_MAX_LINES,
  };
}

export type TerminalText = ReturnType<typeof createTerminalText>;
