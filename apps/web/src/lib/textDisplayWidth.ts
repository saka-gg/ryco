/**
 * How many monospace columns a string takes, the way terminals and code editors
 * lay it out: East Asian wide and fullwidth characters and emoji take two,
 * combining marks, format characters and other zero-width code points none.
 * A small stand-in for the `string-width` package, for aligning copied text.
 *
 * @module textDisplayWidth
 */

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}ᅠ-ᇿힰ-퟿]$/u;
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️|⃣/u;

/** Code point ranges of East Asian Wide (W) and Fullwidth (F) characters. */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], // Hangul Jamo leading consonants
  [0x2329, 0x232a],
  [0x2e80, 0x303e], // CJK radicals, Kangxi, ideographic description, CJK symbols
  [0x3041, 0x33ff], // Kana, Bopomofo, Hangul compatibility Jamo, CJK compatibility
  [0x3400, 0x4dbf], // CJK extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa000, 0xa4cf], // Yi
  [0xa960, 0xa97f], // Hangul Jamo extended A
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe10, 0xfe19], // vertical forms
  [0xfe30, 0xfe6f], // CJK compatibility forms, small form variants
  [0xff00, 0xff60], // fullwidth forms
  [0xffe0, 0xffe6], // fullwidth signs
  [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff], // Tangut
  [0x1b000, 0x1b2ff], // Kana supplement and extensions, Nushu
  [0x1f200, 0x1f2ff], // enclosed ideographic supplement
  [0x20000, 0x2fffd], // CJK extensions B to F
  [0x30000, 0x3fffd], // CJK extension G and later
];

function isWide(codePoint: number): boolean {
  for (const [start, end] of WIDE_RANGES) {
    if (codePoint < start) return false;
    if (codePoint <= end) return true;
  }
  return false;
}

/** The columns one grapheme takes: emoji 2, otherwise its first code point's width. */
function graphemeWidth(grapheme: string): number {
  if (EMOJI.test(grapheme)) return 2;
  const first = grapheme.codePointAt(0) ?? 0;
  if (ZERO_WIDTH.test(String.fromCodePoint(first))) return 0;
  return isWide(first) ? 2 : 1;
}

let segmenter: Intl.Segmenter | null | undefined;

function graphemes(value: string): Iterable<string> {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
        : null;
  }
  if (segmenter === null) return Array.from(value);
  return Array.from(segmenter.segment(value), (segment) => segment.segment);
}

/** The number of monospace columns `value` takes. */
export function textDisplayWidth(value: string): number {
  // ASCII printable text is the common case: one column per character.
  if (/^[\x20-\x7e]*$/.test(value)) return value.length;
  let width = 0;
  for (const grapheme of graphemes(value)) width += graphemeWidth(grapheme);
  return width;
}
