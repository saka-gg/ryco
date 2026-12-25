/**
 * The interface language on mobile: the shared runtime and catalogs of
 * `@ryco/client-runtime/i18n` (docs/i18n.md), fed by expo-localization and the app's Language
 * setting, read through these hooks:
 *
 *   const t = useTranslation(settingsMessages);
 *   t("page.title");
 *
 * Only this folder imports expo-localization; the shared runtime stays free of React Native.
 */
import { useSyncExternalStore } from "react";
import {
  i18n,
  type I18nSnapshot,
  type LocaleSelection,
  type MessageNamespace,
  type SourceCatalog,
  type Translator,
} from "@ryco/client-runtime/i18n";
import { localeFormatters, type LocaleFormatters } from "@ryco/client-runtime/i18n/format";

import { subscribeAppInFront } from "../platform/appInFront";
import { getPreferencesSnapshot, subscribePreferences } from "../state/preferencesStore";
import { deviceLanguages } from "./deviceLanguages";
import { startMobileI18n } from "@ryco/mobile-core/i18n/mobileI18n";

let stop: (() => void) | null = null;

/** Call once at startup, before the first render. Later calls do nothing. */
export function startAppI18n(): void {
  if (stop !== null) return;
  stop = startMobileI18n({
    runtime: i18n,
    deviceLanguages,
    languagePreference: () => getPreferencesSnapshot().language,
    subscribePreferences,
    subscribeAppInFront,
  });
}

/** The language showing now, as React state. */
export function useI18nSnapshot(): I18nSnapshot {
  return useSyncExternalStore(i18n.subscribe, i18n.getSnapshot, i18n.getSnapshot);
}

/** The namespace's translator for the language showing now; its identity changes with it. */
export function useTranslation<Source extends SourceCatalog>(
  namespace: MessageNamespace<string, Source>,
): Translator<Source> {
  return i18n.translator(useI18nSnapshot(), namespace);
}

export function useLocaleSelection(): LocaleSelection {
  return useI18nSnapshot().selection;
}

/** Dates, numbers, relative times and lists for the language showing. */
export function useLocaleFormatters(): LocaleFormatters {
  return localeFormatters(useI18nSnapshot().selection);
}

export type { Translator } from "@ryco/client-runtime/i18n";
