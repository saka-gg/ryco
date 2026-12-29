/**
 * Splits text into the characters a reader sees, so an accent or an emoji
 * sequence is never cut in two.
 *
 * @module graphemes
 */

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

let segmenter: Intl.Segmenter | undefined;

/**
 * The graphemes of `value`, or null when they cannot be told apart: the text
 * goes beyond ASCII and the browser has no `Intl.Segmenter`.
 */
export function splitGraphemes(value: string): string[] | null {
  if (PRINTABLE_ASCII.test(value)) return value.split("");
  // Read as optional: the types promise it, older browsers do not.
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (!Segmenter) return null;
  segmenter ??= new Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(value), (part) => part.segment);
}
