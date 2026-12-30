/**
 * Records what xterm.js makes of terminal output, for the tests of the native app's own engine
 * (`Packages/RycoTerminal`).
 *
 *   bun apps/ios/scripts/terminalFixtures.ts                      # the committed set
 *   bun apps/ios/scripts/terminalFixtures.ts --random 2000 --seed 7 --out /tmp/more.json
 *   bun apps/ios/scripts/terminalFixtures.ts --in /tmp/some.json --out /tmp/more.json
 *
 * The second form writes generated streams, the third records those of a file again: `RYCO_TERMINAL_FIXTURES=/tmp/more.json swift test`
 * in the package compares them too.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";

import type { IBufferCell } from "@xterm/headless";

const root = path.resolve(import.meta.dirname, "../../..");
const { Terminal } = createRequire(path.join(root, "apps/server/package.json"))(
  "@xterm/headless",
) as typeof import("@xterm/headless");

type Step = { readonly write: string } | { readonly columns: number; readonly rows: number };

interface Recording {
  readonly name: string;
  readonly columns: number;
  readonly rows: number;
  readonly scrollback: number;
  readonly steps: ReadonlyArray<Step>;
}

const E = "\u001b";
const CSI = `${E}[`;
const SCROLLBACK = 20;

const recording = (name: string, ...steps: ReadonlyArray<string | readonly [number, number]>) => ({
  name,
  columns: 20,
  rows: 6,
  scrollback: SCROLLBACK,
  steps: steps.map((step) =>
    typeof step === "string" ? { write: step } : { columns: step[0], rows: step[1] },
  ),
});

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}\r\n`).join("");

/** What vim and less printed while a person moved about in a file, cut into pieces. */
const PROGRAMS = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "terminalPrograms.json"), "utf8"),
) as ReadonlyArray<Recording>;

const RECORDINGS: ReadonlyArray<Recording> = [
  ...PROGRAMS,
  recording("plain lines", "hello\r\nworld"),
  recording("a line that wraps", "abcdefghijklmnopqrstuvwxyz 0123456789\r\nnext"),
  recording("a full row, then a line feed", `${"x".repeat(20)}\r\ny`),
  recording("history longer than it keeps", numbered(60)),
  recording("bare line feeds", "one\ntwo\nthree"),
  recording("a progress line drawn again", "10%\r50%\r100%", `\r${CSI}Kdone`),
  recording("wide characters", "日本語テキストが折り返す", "\r\na日", `${CSI}D${CSI}Dx`),
  recording("a wide character that does not fit", `${"a".repeat(19)}漢字`),
  recording("marks that join", "e\u0301a\u0308\u0323 n\u0303", "\r\n\u0301x"),
  recording("emoji", "ok 👍 👩‍💻 🇩🇪 ✅ done"),
  recording("a pair of halves in two pieces", "a👍b"),
  recording(
    "sixteen colors",
    ...[30, 31, 37, 90, 97, 40, 44, 100, 107].map((code) => `${CSI}${code}m${code}`),
  ),
  recording("more colors", `${CSI}38;5;196ma${CSI}48;5;21mb${CSI}38;2;1;2;3mc${CSI}0md`),
  recording(
    "colors with colons",
    `${CSI}38:2::10:20:30ma${CSI}38:2:40:50:60mb${CSI}48:5:99mc${CSI}58:2::1:2:3;4:3md`,
  ),
  recording(
    "marks",
    `${CSI}1mb${CSI}2md${CSI}3mi${CSI}4mu${CSI}7mr${CSI}8mh${CSI}9ms${CSI}53mo`,
    `${CSI}22mb${CSI}23mi${CSI}24mu${CSI}27mr${CSI}28mh${CSI}29ms${CSI}55mo${CSI}21mU${CSI}4:4m.`,
  ),
  recording("erasing keeps the background", `${CSI}44mab${CSI}K\r\n${CSI}41m${CSI}Jx${CSI}1K`),
  recording(
    "moving about",
    `${CSI}3;5Hx${CSI}Ay${CSI}2Bz${CSI}5Dw${CSI}10Gv${CSI}2du${CSI}Et${CSI}F1`,
  ),
  recording("inserting and deleting", "abcdef", `${CSI}4D${CSI}2@XY${CSI}3P${CSI}2X`),
  recording("inserting before a wide character", "a日本b", `\r${CSI}2C${CSI}@${CSI}4G${CSI}P`),
  recording("lines in and out", numbered(5), `${CSI}2;1H${CSI}2L${CSI}4;1H${CSI}M`),
  recording(
    "a scroll region",
    numbered(4),
    `${CSI}2;4r${CSI}4;1Ha\nb\nc${E}M${CSI}r${CSI}6;1Hd\ne`,
  ),
  recording("a region from the top keeps history", `${CSI}1;4r${numbered(12)}`),
  recording("scrolling by hand", numbered(5), `${CSI}2S${CSI}1T`),
  recording("clearing the history", numbered(20), `${CSI}3J`, "after"),
  recording("clearing the screen", numbered(20), `${CSI}2J${CSI}Hafter`),
  recording("the other screen and back", "shell$ vi", `${CSI}?1049h${CSI}Hfile${CSI}5;1H~`),
  recording("back from the other screen", "shell$ vi", `${CSI}?1049h${CSI}Hfile`, `${CSI}?1049l!`),
  recording("tabs", "a\tb\tc\td", `\r\n${CSI}3g${CSI}5G${E}H\r\tx${CSI}Zy${CSI}2Iz`),
  recording("line drawing", `${E}(0lqqk\r\nx  x\r\nmqqj${E}(B ok`),
  recording("the other character sets", `${E})0a\u000eb\u000fc${E}(Kd[]${E}(Be`),
  recording("repeating", `ab${CSI}5b\r\n日${CSI}3b`),
  recording("insert mode", "world", `\r${CSI}4hhello ${CSI}4l!`),
  recording("no wrapping", `${CSI}?7l${"0123456789".repeat(3)}日${CSI}?7hxy`),
  recording("origin mode", `${CSI}2;4r${CSI}?6h${CSI}Ha${CSI}9;3Hb${CSI}?6lc`),
  recording("saving the cursor", `${CSI}31mab${E}7${CSI}0m\r\ncd${E}8ef`),
  recording("reverse wraparound", `${"a".repeat(22)}`, `${CSI}?45h\b\b\b\bX`),
  recording("questions", `${CSI}c${CSI}>c${CSI}5n${CSI}3;4H${CSI}6n${CSI}?6n`),
  recording(
    "asking for modes",
    ...[1, 7, 25, 1000, 1006, 1049, 2004, 2026, 9999].map((mode) => `${CSI}?${mode}$p`),
    `${CSI}?1h${CSI}?1$p${CSI}4$p`,
    `${E}P$qm${E}\\${E}P$qr${E}\\${E}P$q"q${E}\\${E}P$qz${E}\\`,
  ),
  recording(
    "a title and a link",
    `${E}]0;the title\u0007a${E}]8;;https://x.y${E}\\link${E}]8;;${E}\\b`,
  ),
  recording("strings nobody reads", `a${E}Pignored${E}\\b${E}_too${E}\\c${E}^and${E}\\d`),
  recording("sequences in pieces", `a${E}`, "[3", "1", "mred", `${E}]0;ti`, `tle${E}`, "\\ok"),
  recording("a sequence cut off", `a${CSI}31\u0018b${CSI}3\u001bcc`),
  recording("unknown sequences", `a${CSI}5;5zb${CSI}?77hc${E}#3d${CSI}<1;2Me`),
  recording("controls in a sequence", `ab${CSI}\r1Cx${CSI}2\n;3Hy`),
  recording("eight-bit controls", "a\u009b31mb\u0085c\u0084d\u009d0;t\u009ce"),
  recording("the alignment pattern", `${E}#8`, `${CSI}2;2Hx`),
  recording("protected characters", `a${CSI}1"qbc${CSI}0"qd`, `${CSI}?2K`),
  recording("a soft reset", `${CSI}31m${CSI}2;3r${CSI}?1h`, `${CSI}!pabc`),
  recording("a full reset", numbered(9), `${CSI}31mx${E}cy`),
  recording("wider", `${"abcdefghij".repeat(6)}\r\nshort\r\n$ `, [34, 6]),
  recording("narrower", `${"abcdefghij".repeat(6)}\r\nshort\r\n$ `, [13, 6]),
  recording(
    "narrower and back",
    numbered(9),
    "日本語の長い行が折り返されます\r\n$ ",
    [7, 6],
    [20, 6],
  ),
  recording("lower and higher", numbered(12), "$ ", [20, 3], [20, 9]),
  recording(
    "the cursor's line stays",
    "$ a command longer than the screen is wide",
    [11, 6],
    [30, 6],
  ),
];

// MARK: Generated streams

function generator(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}

function generated(seed: number): Recording {
  const next = generator(seed);
  const pick = <T>(items: ReadonlyArray<T>): T => items[next(items.length)]!;
  const amount = () => (next(3) === 0 ? "" : String(next(next(5) === 0 ? 40 : 8)));
  const WORDS = [
    "a",
    "word",
    "日本",
    "漢",
    "e\u0301",
    "👍",
    " ",
    "  ",
    "0123456789",
    "─│",
    "\u200b",
  ];
  let isAlternate = false;
  const piece = (): string => {
    switch (next(16)) {
      case 0:
      case 1:
      case 2:
      case 3:
        return Array.from({ length: 1 + next(8) }, () => pick(WORDS)).join("");
      case 4:
        return pick(["\r\n", "\r\n", "\n", "\r", "\b", "\t", "\u000e", "\u000f", "\u000b"]);
      case 5:
        return `${CSI}${amount()}${pick([..."ABCDEFGIZ`ade"])}`;
      case 6:
        return `${CSI}${amount()};${amount()}${pick(["H", "f"])}`;
      case 7:
        return `${CSI}${pick(["", "?"])}${pick(["", "0", "1", "2"])}${pick(["J", "K"])}`;
      case 8:
        return `${CSI}${amount()}${pick([..."@LMPSTX"])}`;
      case 9:
        return `${CSI}${Array.from({ length: 1 + next(4) }, () => pick([0, 1, 2, 3, 4, 7, 9, 22, 24, 27, 31, 39, 42, 49, 53, 95, 103])).join(";")}m`;
      case 10:
        return `${CSI}${pick(["38;5;", "48;5;"])}${next(256)}m${CSI}38;2;${next(256)};${next(256)};${next(256)}m`;
      case 11:
        return `${CSI}${1 + next(6)};${1 + next(6)}r`;
      case 12:
        return pick([
          `${E}M`,
          `${E}D`,
          `${E}E`,
          `${E}7`,
          `${E}8`,
          `${E}H`,
          `${E}(0`,
          `${E}(B`,
          `${E})0`,
        ]);
      case 13:
        return `${CSI}${pick(["?6", "?7", "4", "?45", "?25", "?1"])}${pick(["h", "l"])}`;
      case 14:
        if (next(4) > 0) return `${CSI}${amount()}${pick([" @", " A", "'}", "'~", "b", '"q'])}`;
        isAlternate = !isAlternate;
        return `${CSI}?${pick([47, 1047, 1049])}${isAlternate ? "h" : "l"}`;
      default:
        return pick([
          `${CSI}6n`,
          `${CSI}3J`,
          `${CSI}!p`,
          `${CSI}0g`,
          `${CSI}3g`,
          `${CSI}5;${CSI}1m`,
        ]);
    }
  };
  const steps: Array<Step> = [];
  const count = 5 + next(40);
  for (let index = 0; index < count; index += 1) {
    // The other screen is drawn again after a resize; xterm.js keeps what no longer fits in it.
    if (next(12) === 0 && !isAlternate) steps.push({ columns: 2 + next(38), rows: 1 + next(12) });
    else steps.push({ write: piece() + piece() + piece() });
  }
  return {
    name: `seed ${seed}`,
    columns: 2 + next(38),
    rows: 1 + next(12),
    scrollback: SCROLLBACK,
    steps,
  };
}

// MARK: Recording

/** The parts of a cell xterm.js does not publish. */
interface InternalCell {
  readonly fg: number;
  getUnderlineStyle(): number;
}

/** Waiting for a timer after each write would take minutes. */
interface InternalTerminal {
  readonly _core: { writeSync(data: string): void };
}

/**
 * Throws where xterm.js 6 does: it stops at erasing up to the end of the last row when there is no
 * history. There is nothing to compare then.
 */
function record(input: Recording) {
  const terminal = new Terminal({
    allowProposedApi: true,
    cols: input.columns,
    rows: input.rows,
    scrollback: input.scrollback,
  });
  let replies = "";
  let title = "";
  terminal.onData((data) => (replies += data));
  terminal.onTitleChange((value) => (title = value));
  for (const step of input.steps) {
    if ("write" in step) (terminal as unknown as InternalTerminal)._core.writeSync(step.write);
    else terminal.resize(step.columns, step.rows);
  }
  const buffer = terminal.buffer.active;
  /**
   * A link counts as underlined there. A restored cursor gets its underline back without its kind;
   * that is a plain one here.
   */
  const underline = (cell: IBufferCell) => {
    const { fg, getUnderlineStyle } = cell as unknown as InternalCell;
    return (fg & 0x10000000) !== 0 && `u${getUnderlineStyle.call(cell) || 1}`;
  };
  const lines = Array.from({ length: buffer.length }, (_, index) => {
    const line = buffer.getLine(index)!;
    const cells: Array<string> = [];
    let characters = "";
    for (let column = 0; column < terminal.cols; column += 1) {
      const cell = line.getCell(column)!;
      characters += `${cell.getChars()}${cell.getWidth() === 1 ? "|" : cell.getWidth()}`;
      const color = (isDefault: boolean, isRgb: boolean, value: number) =>
        isDefault ? "" : `${isRgb ? "#" : ""}${value}`;
      const flags = [
        cell.isBold() && "b",
        cell.isDim() && "d",
        cell.isItalic() && "i",
        cell.isInverse() && "r",
        cell.isInvisible() && "h",
        cell.isStrikethrough() && "s",
        cell.isOverline() && "o",
        underline(cell),
      ];
      cells.push(
        [
          color(cell.isFgDefault(), cell.isFgRGB(), cell.getFgColor()),
          color(cell.isBgDefault(), cell.isBgRGB(), cell.getBgColor()),
          flags.filter(Boolean).join(""),
        ].join(","),
      );
    }
    // The same look over several cells is written once.
    const styles: Array<string> = [];
    for (let start = 0; start < cells.length;) {
      let end = start;
      while (end < cells.length && cells[end] === cells[start]) end += 1;
      if (cells[start] !== ",,") styles.push(`${start}-${end}:${cells[start]}`);
      start = end;
    }
    return { characters, isWrapped: line.isWrapped, styles: styles.join(" ") };
  });
  const result = {
    ...input,
    expected: {
      lines,
      base: buffer.baseY,
      x: buffer.cursorX,
      y: buffer.cursorY,
      isAlternate: buffer.type === "alternate",
      replies,
      title,
    },
  };
  terminal.dispose();
  return result;
}

const option = (name: string) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};

const random = Number(option("--random") ?? 0);
const seed = Number(option("--seed") ?? 1);
const out =
  option("--out") ??
  path.join(root, "apps/ios/Packages/RycoTerminal/Tests/RycoTerminalTests/Fixtures/xterm.json");
const inputs: ReadonlyArray<Recording> = option("--in")
  ? JSON.parse(fs.readFileSync(option("--in")!, "utf8"))
  : random > 0
    ? Array.from({ length: random }, (_, index) => generated(seed + index))
    : [...RECORDINGS, ...Array.from({ length: 40 }, (_, index) => generated(1 + index))];
const results = [];
for (const input of inputs) {
  try {
    results.push(record(input));
  } catch (cause) {
    console.log(`${input.name} left out: ${String(cause)}`);
  }
}
fs.writeFileSync(out, `${JSON.stringify(results, null, random > 0 ? 0 : 1)}\n`);
console.log(`${results.length} recordings in ${out}`);
