/**
 * What typecheck cannot see in a translation: a placeholder or rich tag renamed, dropped or
 * invented, a plural missing a form the language needs, a namespace id used twice. Typecheck
 * already requires every key (`LocaleMessages`); this also reports missing and extra keys, so a
 * bundle built outside TypeScript (a JSON import, a translation service) is held to the same bar.
 * `catalogCheck.test.ts` runs it on every shipped locale, and `bun run i18n:check` prints it.
 */
import type { MessageNamespace, PluralCategory, SourceCatalog, SourceMessage } from "./messages.ts";
import type { LocaleBundle } from "./runtime.ts";

export interface CatalogProblem {
  readonly locale: string;
  readonly namespace: string;
  readonly key: string | null;
  readonly problem: string;
}

const PLACEHOLDER_PATTERN = /\{([A-Za-z0-9_]+)\}/gu;
const TAG_PATTERN = /<([A-Za-z][A-Za-z0-9_]*)>/gu;

const names = (pattern: RegExp, text: string) =>
  new Set(Array.from(text.matchAll(pattern), (match) => match[1]!));

const texts = (message: SourceMessage): ReadonlyArray<string> =>
  typeof message === "string" ? [message] : Object.values(message).filter((t) => t !== undefined);

const union = (sets: ReadonlyArray<ReadonlySet<string>>) =>
  new Set(sets.flatMap((set) => [...set]));

const describe = (set: ReadonlySet<string>) =>
  set.size === 0 ? "none" : [...set].toSorted().join(", ");

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((name) => b.has(name));

const isPlural = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The plural forms a language distinguishes, `other` included. */
export function pluralCategoriesOf(locale: string): ReadonlyArray<PluralCategory> {
  return new Intl.PluralRules(locale).resolvedOptions().pluralCategories as PluralCategory[];
}

/** Namespace ids used by more than one namespace; each must be unique across the app. */
export function duplicateNamespaceIds(
  namespaces: ReadonlyArray<MessageNamespace<string, SourceCatalog>>,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of namespaces) (seen.has(id) ? duplicates : seen).add(id);
  return [...duplicates];
}

/** Every problem of one locale's bundle against the English namespaces. */
export function checkLocaleBundle(
  locale: string,
  namespaces: ReadonlyArray<MessageNamespace<string, SourceCatalog>>,
  bundle: LocaleBundle,
): ReadonlyArray<CatalogProblem> {
  const problems: CatalogProblem[] = [];
  const required = pluralCategoriesOf(locale);
  const known = new Set(namespaces.map((namespace) => namespace.id));
  for (const id of Object.keys(bundle)) {
    if (!known.has(id)) {
      problems.push({
        locale,
        namespace: id,
        key: null,
        problem: "no English namespace has this id",
      });
    }
  }
  for (const namespace of namespaces) {
    const report = (key: string | null, problem: string) =>
      problems.push({ locale, namespace: namespace.id, key, problem });
    const translations = bundle[namespace.id];
    if (translations === undefined) {
      report(null, "namespace missing");
      continue;
    }
    for (const key of Object.keys(translations)) {
      if (!(key in namespace.source)) report(key, "not in the English catalog");
    }
    for (const [key, source] of Object.entries(namespace.source)) {
      const translation = translations[key];
      if (translation === undefined) {
        report(key, "missing");
        continue;
      }
      if (typeof source === "string") {
        if (typeof translation !== "string") {
          report(key, "English is a plain message; the translation is not a string");
          continue;
        }
      } else {
        if (!isPlural(translation)) {
          report(key, "English is a plural message; the translation is not");
          continue;
        }
        const forms = Object.keys(translation);
        const lacking = required.filter((category) => !forms.includes(category));
        if (lacking.length > 0) report(key, `plural lacks the form(s) ${lacking.join(", ")}`);
        const unknown = forms.filter(
          (form) => form !== "zero" && !required.includes(form as PluralCategory),
        );
        if (unknown.length > 0)
          report(key, `plural form(s) ${unknown.join(", ")} unused in ${locale}`);
        if (forms.some((form) => typeof translation[form] !== "string")) {
          report(key, "every plural form must be a string");
          continue;
        }
      }
      const sourceTexts = texts(source);
      const translatedTexts = texts(translation as SourceMessage);
      const sourceTags = union(sourceTexts.map((text) => names(TAG_PATTERN, text)));
      const translatedTags = union(translatedTexts.map((text) => names(TAG_PATTERN, text)));
      if (!sameSet(sourceTags, translatedTags)) {
        report(
          key,
          `tags differ: English ${describe(sourceTags)}, ${locale} ${describe(translatedTags)}`,
        );
      }
      const sourcePlaceholders = union(sourceTexts.map((text) => names(PLACEHOLDER_PATTERN, text)));
      if (typeof source === "string") {
        const translated = names(PLACEHOLDER_PATTERN, translatedTexts[0]!);
        if (!sameSet(sourcePlaceholders, translated)) {
          report(
            key,
            `placeholders differ: English ${describe(sourcePlaceholders)}, ${locale} ${describe(translated)}`,
          );
        }
        continue;
      }
      // A plural form may leave `{count}` out ("One chat"), but may not invent a placeholder.
      sourcePlaceholders.add("count");
      const invented = union(translatedTexts.map((text) => names(PLACEHOLDER_PATTERN, text)));
      const extra = [...invented].filter((name) => !sourcePlaceholders.has(name));
      if (extra.length > 0) report(key, `placeholder(s) English lacks: ${extra.join(", ")}`);
    }
  }
  return problems;
}
