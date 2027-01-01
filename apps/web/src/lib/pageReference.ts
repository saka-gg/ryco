import { pageCitationTitle, type NumberedQuoteCitation } from "@ryco/shared/quoteCitations";

const LEADING_QUOTE = /^\s*\[Quote (\d+)\]\s*/;
const TRAILING_QUOTE = /\s*\[Quote (\d+)\]\s*$/;

/**
 * The pages a sent message is about, taken off its ends: they head the message ("About Release
 * notes") instead of standing in it. A page named within a sentence stays there.
 */
export function splitPageReferences(
  text: string,
  quotes: ReadonlyArray<NumberedQuoteCitation>,
): {
  readonly about: ReadonlyArray<string>;
  readonly text: string;
  readonly quotes: ReadonlyArray<NumberedQuoteCitation>;
} {
  const titles = new Map<number, string>();
  for (const quote of quotes) {
    const title = pageCitationTitle(quote.citation);
    if (title !== null) titles.set(quote.number, title);
  }
  if (titles.size === 0) return { about: [], text, quotes };
  const about = new Map<number, string>();
  let rest = text;
  for (const pattern of [LEADING_QUOTE, TRAILING_QUOTE]) {
    for (let match = pattern.exec(rest); match !== null; match = pattern.exec(rest)) {
      const number = Number(match[1]);
      const title = titles.get(number);
      if (title === undefined) break;
      about.set(number, title);
      rest = pattern === LEADING_QUOTE ? rest.slice(match[0].length) : rest.slice(0, match.index);
    }
  }
  // Nothing but the page: it stays in the message, which would be empty without it.
  if (rest.trim() === "") return { about: [], text, quotes };
  return {
    about: [...about.values()],
    text: rest,
    quotes: quotes.filter(
      (quote) => !about.has(quote.number) || rest.includes(`[Quote ${quote.number}]`),
    ),
  };
}
