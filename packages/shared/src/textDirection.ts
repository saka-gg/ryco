/**
 * The writing direction of a run of prose, from its dominant script rather
 * than its first strong character. The Unicode first-strong rule (`dir="auto"`)
 * fails on technical right-to-left prose, which routinely opens with a Latin
 * product name, a path or a bold English label (`netkeep وقتی یک rule ...`):
 * the whole paragraph then lays out left to right. Counting words per script
 * decides from the whole run instead, and one vote per word keeps a sentence's
 * Latin identifiers (`src/app/layout.tsx`, `useEffect`) from outvoting the
 * Persian, Arabic or Hebrew around them. Pure and DOM-free, so web and mobile
 * agree.
 *
 * @module textDirection
 */

export type TextDirection = "ltr" | "rtl";

/**
 * Hebrew, Arabic, Syriac, Thaana, NKo, Samaritan, Mandaic and their
 * presentation forms: the right-to-left scripts of the Basic Multilingual Plane.
 */
const RTL_CHARACTER_PATTERN = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LETTER_PATTERN = /\p{L}/u;

function isRtlCodeUnit(code: number): boolean {
  return (
    (code >= 0x0590 && code <= 0x08ff) ||
    (code >= 0xfb1d && code <= 0xfdff) ||
    (code >= 0xfe70 && code <= 0xfeff)
  );
}

function isWhitespaceCodeUnit(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/**
 * Whether the text holds any right-to-left character. One native scan, so
 * callers use it to leave the (overwhelmingly common) left-to-right text alone.
 */
export function containsRtlText(text: string): boolean {
  return RTL_CHARACTER_PATTERN.test(text);
}

/**
 * The direction of the script most words of `text` are written in; a tie
 * goes to the script with more letters. `null` when the text has no letters,
 * so the caller can leave the direction to inheritance. A word votes for the
 * script that holds most of its letters. Linear in the text, with no work
 * beyond a comparison for ASCII.
 */
export function dominantTextDirection(text: string): TextDirection | null {
  let rtlWords = 0;
  let ltrWords = 0;
  let rtlLetters = 0;
  let ltrLetters = 0;
  let wordRtl = 0;
  let wordLtr = 0;

  const endWord = () => {
    if (wordRtl === 0 && wordLtr === 0) return;
    if (wordRtl > wordLtr) rtlWords += 1;
    else ltrWords += 1;
    rtlLetters += wordRtl;
    ltrLetters += wordLtr;
    wordRtl = 0;
    wordLtr = 0;
  };

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) wordLtr += 1;
      else if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) endWord();
      continue;
    }
    if (isWhitespaceCodeUnit(code)) {
      endWord();
      continue;
    }
    // A surrogate pair is one character: test it whole, and skip its second half.
    const isHighSurrogate = code >= 0xd800 && code <= 0xdbff && index + 1 < text.length;
    const character = isHighSurrogate ? text.slice(index, index + 2) : text[index]!;
    if (isHighSurrogate) index += 1;
    if (!LETTER_PATTERN.test(character)) continue;
    if (!isHighSurrogate && isRtlCodeUnit(code)) wordRtl += 1;
    else wordLtr += 1;
  }
  endWord();

  if (rtlWords + ltrWords === 0) return null;
  if (rtlWords !== ltrWords) return rtlWords > ltrWords ? "rtl" : "ltr";
  return rtlLetters > ltrLetters ? "rtl" : "ltr";
}

/**
 * The `dir` a block of prose should carry: its dominant direction when it
 * holds right-to-left text, and `undefined` otherwise, so left-to-right text
 * keeps inheriting the page's direction and pays for a single scan.
 */
export function proseDirection(text: string): TextDirection | undefined {
  if (!containsRtlText(text)) return undefined;
  return dominantTextDirection(text) ?? undefined;
}
