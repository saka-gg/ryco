/**
 * Matches what a person says ("ryco", "fable 5.2", "gpt 5.6 codex") to the projects, agents and
 * models of this node.
 *
 * Case, accents, punctuation and spacing never matter. A version is one word: "5" is not "5.2",
 * and `claude-fable-5-2` says the same as "Claude Fable 5.2". The best kind of match wins: an
 * exact id, then an exact name, then every word said, then every word begun. Within a kind, one
 * candidate has to stand out; the caller answers with the choices otherwise.
 *
 * @module hubApps/nameMatching
 */

export interface NameCandidate<T> {
  readonly value: T;
  /** Matched as it is, before anything else. */
  readonly id: string;
  /** Every name it goes by: a title, a folder, a slug. */
  readonly names: ReadonlyArray<string>;
  /** Words that may be said with a name without being part of it: the agent that offers a model. */
  readonly context?: ReadonlyArray<string>;
}

/** Lower is better. */
export type NameMatchTier = 0 | 1 | 2 | 3;

export type NameMatch<T> =
  | { readonly kind: "match"; readonly value: T; readonly tier: NameMatchTier }
  | { readonly kind: "ambiguous"; readonly choices: ReadonlyArray<T>; readonly tier: NameMatchTier }
  /** `close`: what shares a word with it, the nearest first. */
  | { readonly kind: "none"; readonly close: ReadonlyArray<T> };

/** Letters begun with this many characters say enough: "doc" is "docs", "do" is not. */
const PREFIX_MIN_CHARS = 3;

/**
 * The words of a name. Short numbers in a row are one version (`5-2`, "5.2"); longer ones, such as
 * a date in a model id or a year, stand alone. A number keeps the letters that follow it (`4o`).
 */
export const nameWords = (name: string): ReadonlyArray<string> => {
  const plain = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/(^|[^\p{L}\p{N}])v(?=\p{N})/gu, "$1");
  const words: Array<string> = [];
  let versionOpen = false;
  for (const word of plain.match(/\p{N}+\p{L}+|\p{L}+|\p{N}+/gu) ?? []) {
    const versionPart = /^\p{N}{1,2}$/u.test(word);
    if (versionPart && versionOpen) words[words.length - 1] += `.${word}`;
    else words.push(word);
    versionOpen = versionPart;
  }
  return words;
};

/** "RycoHub" is said "ryco hub" as well as "rycohub". */
const nameForms = (name: string): ReadonlyArray<ReadonlyArray<string>> => {
  const split = name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
  return (split === name ? [name] : [name, split])
    .map(nameWords)
    .filter((words) => words.length > 0);
};

const compact = (words: ReadonlyArray<string>): string => words.join("");

const isNumber = (word: string): boolean => /^\p{N}/u.test(word);

const isPrefix = (said: string, word: string): boolean =>
  said === word || (said.length >= PREFIX_MIN_CHARS && !isNumber(said) && word.startsWith(said));

interface Prepared<T> {
  readonly candidate: NameCandidate<T>;
  readonly names: ReadonlyArray<ReadonlyArray<string>>;
  readonly context: ReadonlySet<string>;
}

const prepare = <T>(candidate: NameCandidate<T>): Prepared<T> => ({
  candidate,
  names: candidate.names.flatMap(nameForms),
  context: new Set((candidate.context ?? []).flatMap(nameWords)),
});

/** The name words that hold everything said (its context may hold some of it), or null. */
const wordsHolding = <T>(
  forms: ReadonlyArray<ReadonlyArray<string>>,
  { names, context }: Prepared<T>,
  same: (said: string, word: string) => boolean,
): ReadonlyArray<string> | null =>
  names.find((words) =>
    forms.some((said) => {
      const own = said.filter((word) => words.some((candidate) => same(word, candidate)));
      return own.length > 0 && said.every((word) => own.includes(word) || context.has(word));
    }),
  ) ?? null;

const isStrictSubset = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length < right.length && left.every((word) => right.includes(word));

/**
 * The best kind of match among `candidates`. `exactOnly` leaves out the two loose kinds: "high" is
 * never "extra high".
 */
export const matchName = <T>(
  query: string,
  candidates: ReadonlyArray<NameCandidate<T>>,
  options?: { readonly exactOnly?: boolean },
): NameMatch<T> => {
  const trimmed = query.trim();
  const byId = candidates.find((candidate) => candidate.id === trimmed);
  if (byId !== undefined) return { kind: "match", value: byId.value, tier: 0 };

  const prepared = candidates.map(prepare);
  const settle = (
    found: ReadonlyArray<Prepared<T>>,
    tier: NameMatchTier,
  ): NameMatch<T> | undefined =>
    found.length === 0
      ? undefined
      : found.length === 1
        ? { kind: "match", value: found[0]!.candidate.value, tier }
        : { kind: "ambiguous", choices: found.map((entry) => entry.candidate.value), tier };

  const forms = nameForms(trimmed);
  if (forms.length === 0) {
    // Nothing but symbols: only the same symbols match.
    const same = prepared.filter(({ candidate }) =>
      candidate.names.some((name) => name.trim() === trimmed),
    );
    return settle(same, 1) ?? { kind: "none", close: [] };
  }

  const whole = prepared.filter(({ names }) =>
    names.some((words) => forms.some((said) => compact(said) === compact(words))),
  );
  // "Fable 5.2" is all of "Claude Fable 5.2" where the agent is Claude.
  const withoutContext = ({ names, context }: Prepared<T>) => {
    const own = (words: ReadonlyArray<string>) =>
      compact(words.filter((word) => !context.has(word)));
    return names.some(
      (words) => own(words) !== "" && forms.some((said) => own(said) === own(words)),
    );
  };
  const exact = settle(whole, 1) ?? settle(prepared.filter(withoutContext), 1);
  if (exact !== undefined) return exact;

  if (options?.exactOnly !== true) {
    for (const [tier, same] of [
      [2, (word: string, own: string) => word === own],
      [3, isPrefix],
    ] as const) {
      const found = prepared.flatMap((entry) => {
        const words = wordsHolding(forms, entry, same);
        return words === null ? [] : [{ entry, words }];
      });
      // The plain one stands for itself, not for its variants: "hub" is "Ryco Hub", not
      // "Ryco Hub Mobile".
      const plain = found.filter(
        ({ words }) => !found.some((other) => isStrictSubset(other.words, words)),
      );
      const match = settle(
        plain.map(({ entry }) => entry),
        tier,
      );
      if (match !== undefined) return match;
    }
  }

  const said = [...new Set(forms.flat())];
  const close = prepared
    .map((entry) => ({
      entry,
      shared: said.filter((word) =>
        entry.names.some((words) =>
          words.some((own) => isPrefix(word, own) || isPrefix(own, word)),
        ),
      ).length,
    }))
    .filter(({ shared }) => shared > 0)
    .toSorted((left, right) => right.shared - left.shared)
    .map(({ entry }) => entry.candidate.value);
  return { kind: "none", close };
};
