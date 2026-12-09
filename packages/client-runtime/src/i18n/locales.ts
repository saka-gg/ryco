/**
 * The interface languages Ryco ships, and how a person's choice and their system's languages
 * resolve to one of them.
 *
 * Two locales come out of a resolution, on purpose. `locale` picks the catalog: the words. The
 * `regionalLocale` is the system's own first language tag and decides regional conventions
 * (decimal separators, the 12- or 24-hour clock), because a person who reads the interface in
 * English on an Italian system still expects an Italian clock. Formatting reads both
 * (`format.ts`).
 *
 * Pure data and functions, shared by web, desktop and mobile: no DOM or React Native.
 */

/** The language every catalog is written in first, and the fallback for any missing message. */
export const SOURCE_LOCALE = "en";

/** The language preference that follows the system's languages. */
export const SYSTEM_LANGUAGE = "system";

/**
 * How far a locale's catalogs have been checked by a person.
 *
 * - `source`: the language the strings are written in.
 * - `reviewed`: a fluent reader has checked every message.
 * - `machine`: machine-translated and not yet reviewed; the switcher says so.
 */
export type LocaleReview = "source" | "reviewed" | "machine";

export interface LocaleDefinition {
  /** BCP 47 language tag, as short as it can be (`de`, not `de-DE`). */
  readonly code: string;
  /** The language's name in itself, as the switcher lists it. */
  readonly endonym: string;
  /** The English name, for docs, tooling and search. */
  readonly englishName: string;
  readonly direction: "ltr" | "rtl";
  readonly review: LocaleReview;
}

/** Every interface language, the source first. Adding one: see docs/i18n.md. */
export const SUPPORTED_LOCALES = [
  { code: "en", endonym: "English", englishName: "English", direction: "ltr", review: "source" },
  { code: "de", endonym: "Deutsch", englishName: "German", direction: "ltr", review: "machine" },
] as const satisfies ReadonlyArray<LocaleDefinition>;

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number]["code"];
/** Locales whose catalogs load on demand: every one but the source. */
export type TranslatedLocaleCode = Exclude<LocaleCode, typeof SOURCE_LOCALE>;

const LOCALES_BY_CODE: ReadonlyMap<string, LocaleDefinition & { readonly code: LocaleCode }> =
  new Map(SUPPORTED_LOCALES.map((definition) => [definition.code, definition]));

export function isLocaleCode(value: string): value is LocaleCode {
  return LOCALES_BY_CODE.has(value);
}

export function localeDefinition(code: LocaleCode): LocaleDefinition {
  return LOCALES_BY_CODE.get(code)!;
}

/** The language subtag of a tag, lowercased: `de` for `de-AT`, `zh` for `zh-Hant-TW`. */
function languageSubtag(tag: string): string {
  return (tag.split(/[-_]/u)[0] ?? "").toLowerCase();
}

/** A tag in canonical case (`pt-BR`), or `null` when it is not a usable tag. */
export function canonicalLocaleTag(tag: string): string | null {
  const trimmed = tag.trim().replaceAll("_", "-");
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * The supported locale a tag asks for: an exact code first, then its language (`de-CH` reads
 * German). Unicode extensions such as `-u-hc-h23` do not change the match.
 */
export function matchSupportedLocale(tag: string): LocaleCode | null {
  const canonical = canonicalLocaleTag(tag);
  if (canonical === null) return null;
  const withoutExtensions = canonical.split(/-[a-wyz]-/iu)[0] ?? canonical;
  if (isLocaleCode(withoutExtensions)) return withoutExtensions;
  const language = languageSubtag(withoutExtensions);
  return isLocaleCode(language) ? language : null;
}

/** What the interface shows, from a language preference and the system's languages. */
export interface LocaleSelection {
  /** The stored preference: {@link SYSTEM_LANGUAGE} or a locale code, possibly one this build lacks. */
  readonly preference: string;
  /** The catalog the interface reads. */
  readonly locale: LocaleCode;
  /** The tag regional formats follow: the system's first language, else {@link locale}. */
  readonly regionalLocale: string;
  readonly direction: "ltr" | "rtl";
}

/**
 * Resolves a stored language preference. An explicit choice this build supports wins; anything
 * else ({@link SYSTEM_LANGUAGE}, or a code from a newer build) follows the first system language
 * Ryco has, and falls back to the source language.
 */
export function resolveLocaleSelection(
  preference: string,
  systemLanguages: ReadonlyArray<string>,
): LocaleSelection {
  const explicit = preference === SYSTEM_LANGUAGE ? null : matchSupportedLocale(preference);
  let locale: LocaleCode = explicit ?? SOURCE_LOCALE;
  if (explicit === null) {
    for (const tag of systemLanguages) {
      const match = matchSupportedLocale(tag);
      if (match !== null) {
        locale = match;
        break;
      }
    }
  }
  let regionalLocale: string = locale;
  for (const tag of systemLanguages) {
    const canonical = canonicalLocaleTag(tag);
    if (canonical !== null) {
      regionalLocale = canonical;
      break;
    }
  }
  return {
    preference,
    locale,
    regionalLocale,
    direction: localeDefinition(locale).direction,
  };
}

/** Whether two tags name the same language (`en-GB` and `en`). */
export function sameLanguage(left: string, right: string): boolean {
  return languageSubtag(left) === languageSubtag(right);
}
