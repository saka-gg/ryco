/**
 * Interface localization shared by web, desktop and mobile: the shipped languages, message
 * catalogs and their formatting, and the one runtime that knows which language shows. Dates,
 * relative times and lists are `@ryco/client-runtime/i18n/format`, apart so boot paths that
 * only translate do not carry them. Each app supplies a hook over {@link i18n} and the system's languages.
 * docs/i18n.md describes the design and how to convert a component.
 */
import { LOCALE_BUNDLE_LOADERS } from "./catalogs/loaders.ts";
import { createI18nRuntime } from "./runtime.ts";

export * from "./locales.ts";
export * from "./messages.ts";
export * from "./runtime.ts";

/** The app's language runtime. Tests make their own with {@link createI18nRuntime}. */
export const i18n = createI18nRuntime(LOCALE_BUNDLE_LOADERS);
