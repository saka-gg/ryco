/**
 * The `Intl` pieces every translated message needs: plural rules and number formatting, the
 * locale regional formats follow, and the cache all `Intl` objects share. Kept apart from
 * `format.ts` (dates, relative times, lists) because the runtime and the app's boot path need
 * only these; the rest loads with the surfaces that format dates.
 */
import { type LocaleSelection, sameLanguage } from "./locales.ts";
import type { MessageFormatContext, PluralCategory } from "./messages.ts";

const intlCache = new Map<string, unknown>();

/** One `Intl` object (or anything costly) per kind, locale and options. */
export function cachedIntl<T>(
  kind: string,
  locale: string,
  options: object | undefined,
  make: () => T,
): T {
  const key = `${kind}\u0000${locale}\u0000${options === undefined ? "" : JSON.stringify(options)}`;
  const existing = intlCache.get(key);
  if (existing !== undefined) return existing as T;
  const created = make();
  intlCache.set(key, created);
  return created;
}

/** Hermes (mobile) lacks some `Intl` constructors on older releases. */
export const hasIntl = (name: "PluralRules" | "RelativeTimeFormat" | "ListFormat"): boolean =>
  typeof Intl === "object" && typeof (Intl as Record<string, unknown>)[name] === "function";

type FormatSelection = Pick<LocaleSelection, "locale" | "regionalLocale">;

/**
 * The tag dates and numbers follow: the system's while it speaks the interface's language
 * (`en-GB` dates in English), otherwise the interface language, so German text never carries
 * English month names or `1,234.5`.
 */
export function formatLocaleOf({ locale, regionalLocale }: FormatSelection): string {
  return sameLanguage(regionalLocale, locale) ? regionalLocale : locale;
}

const englishPluralCategory = (count: number): PluralCategory =>
  Math.abs(count) === 1 ? "one" : "other";

/** The plural category of a count in the interface language. */
export function pluralCategoryFor(locale: string): (count: number) => PluralCategory {
  if (!hasIntl("PluralRules")) return englishPluralCategory;
  return (count) =>
    cachedIntl("plural", locale, undefined, () => new Intl.PluralRules(locale)).select(
      count,
    ) as PluralCategory;
}

/** A number for the reader, in {@link formatLocaleOf}'s conventions. */
export function numberFormatFor(
  selection: FormatSelection,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const locale = formatLocaleOf(selection);
  return cachedIntl("number", locale, options, () => new Intl.NumberFormat(locale, options));
}

/** What `formatMessage` needs for a selection. */
export function messageFormatContextFor(selection: FormatSelection): MessageFormatContext {
  return cachedIntl(
    "messageContext",
    selection.locale,
    { regional: selection.regionalLocale },
    () => ({
      pluralCategory: pluralCategoryFor(selection.locale),
      formatNumber: (value: number) => numberFormatFor(selection).format(value),
    }),
  );
}
