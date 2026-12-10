/**
 * React bindings for the shared interface language runtime. Components import from here:
 *
 *   const t = useTranslation(settingsMessages);
 *   t("search.placeholder");
 *
 * Once a file shows no English of its own, list it in `scripts/oxlint-plugin/translatedFiles.ts`
 * so `ryco/no-untranslated-text` keeps it that way. docs/i18n.md walks through converting one.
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

/** The language showing now, as React state. */
export function useI18nSnapshot(): I18nSnapshot {
  return useSyncExternalStore(i18n.subscribe, i18n.getSnapshot, i18n.getSnapshot);
}

/**
 * The namespace's translator for the language showing now. Its identity changes only when the
 * language does, so memoized children re-render exactly then.
 */
export function useTranslation<Source extends SourceCatalog>(
  namespace: MessageNamespace<string, Source>,
): Translator<Source> {
  return i18n.translator(useI18nSnapshot(), namespace);
}

export function useLocaleSelection(): LocaleSelection {
  return useI18nSnapshot().selection;
}

export type { Translator } from "@ryco/client-runtime/i18n";
