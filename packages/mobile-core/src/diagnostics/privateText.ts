import { redactCrashText } from "./crashTextRedaction.ts";

/** A single-quoted name such as 'undefined' or 'x.y' helps; a sentence may be somebody's words. */
const LONGEST_QUOTED_NAME = 40;

/** What names of machines end in, public and at home. A property such as `a.b.c` ends in others. */
const HOST_ENDS =
  "ai|app|arpa|at|ch|cloud|co|com|de|dev|eu|home|internal|invalid|io|lan|local|localdomain|me|net|org|sh|uk|us|xyz";

/** In this order: what one takes out, the later ones no longer see. */
const PRIVATE: ReadonlyArray<readonly [RegExp, string]> = [
  // Whose machine a URL names.
  [/\b([a-z][a-z\d+.-]*:\/\/)[^\s/?#"'`<>()]+/giu, "$1…"],
  [/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>():]+/gu, "…"],
  // A credential after what names it.
  [/\b(bearer|basic|dpop)\s+[^\s,;"'`]{6,}/giu, "$1 …"],
  [
    /\b(\w*(?:token|password|passphrase|secret|credential|api[_-]?key))\s*[:=]\s*[^\s,;"'`]+/giu,
    "$1: …",
  ],
  // Addresses: IPv4, IPv6 and the names of machines, each with its port.
  [/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\w.]*\w)/gu, "…"],
  [/(?<![\w:])(?=[\w:]*[\da-f])(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}(?![\w:])/giu, "…"],
  [
    new RegExp(`(?<![\\w.-])(?:[\\w-]+\\.)+(?:${HOST_ENDS})(?::\\d+)?(?![\\w-]|\\.\\w)`, "giu"),
    "…",
  ],
  // Any other name with a port; a source position has a column too.
  [/(?<![\w.:-])[a-z][\w.-]*:\d{4,5}(?![\w:])/giu, "…"],
  // What a message calls a code or a token, if it can be one: capitals or digits.
  [/\b(codes?|tokens?|keys?)(:?\s+)(?=[A-Z\d]*[A-Z\d]{6}|\w*\d)\w{6,}/gu, "$1$2…"],
  // Codes in groups, such as those that pair or sign in.
  [/(?<![\w-])[A-Z\d]{4,}(?:-[A-Z\d]{4,})+(?![\w-])/gu, "…"],
  // Safety numbers and other long numbers, also in groups. An offset in a binary is written `0x…`.
  [/(?<![\p{L}\p{N}.:])\d(?:[ -]?\d){7,}(?![\p{L}\p{N}])/gu, "…"],
];

/**
 * `redactCrashText` for a report a person may send on: on top of paths and addresses it takes out
 * what an error message may quote or carry. A message such as `Unexpected token in "…"` repeats
 * its input, which can be a chat, a reply of the Hub or a credential.
 *
 * It takes out too much rather than too little. Applying it twice changes nothing.
 */
export function withoutPrivateText(text: string): string {
  const unquoted = redactCrashText(text)
    // A quote nobody closed goes on to the end: the message was cut.
    .replace(/"[^"]*(?:"|$)|“[^”]*(?:”|$)|`[^`]*(?:`|$)/gu, (quoted) =>
      quoted.length <= 2 ? quoted : '"…"',
    )
    .replace(/(?<![\p{L}\p{N}])'([^']*)(?:'|$)/gu, (quoted: string, inner: string) =>
      inner.length > LONGEST_QUOTED_NAME || /\s/u.test(inner) ? "'…'" : quoted,
    );
  return (
    PRIVATE.reduce((result, [pattern, instead]) => result.replace(pattern, instead), unquoted)
      // Pairing tokens: capitals and digits.
      .replace(/(?<![\w-])(?=[A-Z]*\d)[A-Z\d]{10,}(?![\w-])/gu, "…")
      // Keys, tokens and hashes: a long word of letters and digits.
      .replace(/(?<![\p{L}\p{N}_-])[\w+=-]{20,}(?![\p{L}\p{N}_-])/gu, (word) =>
        /\d/u.test(word) && /[a-z]/iu.test(word) ? "…" : word,
      )
  );
}
