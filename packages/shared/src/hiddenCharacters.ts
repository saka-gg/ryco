/** What of an agent-written text a reader would not see, for titles and messages of HTML renders. */

// Accents a letter can carry before they pile up over the lines around it.
export const MAX_MARKS_PER_CHARACTER = 4;
export const MARK = /\p{M}/u;

// What a reader cannot see in the confirmation but an agent reads: controls
// (tab and line feed aside), line and paragraph separators, the composer's
// terminal placeholder, the Braille blank, and every default-ignorable code
// point (zero-width characters, bidi overrides, tag characters, variation
// selectors, the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0). The emoji
// joiner and the emoji presentation selectors are the exceptions, checked in
// place below.
const HIDDEN_CHARACTER =
  // oxlint-disable-next-line no-control-regex -- control characters are what it finds
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u2800\ufffc]|\p{Default_Ignorable_Code_Point}|\p{Cs}/u;
const EMOJI_BEFORE_JOINER = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]/u;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const KEYCAP_BASE = /^[0-9#*]$/;

/**
 * Whether `characters[index]` (code points) is one a reader would not see. An
 * emoji joiner counts as seen only between two emoji, and a presentation
 * selector only right after a pictograph or as part of a keycap (`1️⃣`), so
 * neither can carry bits between ordinary letters.
 */
export function isHiddenAt(characters: ReadonlyArray<string>, index: number): boolean {
  const character = characters[index]!;
  if (!HIDDEN_CHARACTER.test(character)) return false;
  const before = characters[index - 1];
  const after = characters[index + 1];
  if (character === "\u200d") {
    return !(
      before !== undefined &&
      after !== undefined &&
      EMOJI_BEFORE_JOINER.test(before) &&
      EXTENDED_PICTOGRAPHIC.test(after)
    );
  }
  if (character === "\ufe0e" || character === "\ufe0f") {
    if (before === undefined) return true;
    if (EXTENDED_PICTOGRAPHIC.test(before)) return false;
    return !(character === "\ufe0f" && KEYCAP_BASE.test(before) && after === "\u20e3");
  }
  return true;
}
