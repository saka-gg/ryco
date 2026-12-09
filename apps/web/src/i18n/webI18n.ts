/**
 * Starts the interface language on the web and desktop: resolves the `language` client setting
 * against the browser's languages, keeps the shared runtime (`@ryco/client-runtime/i18n`) on that
 * selection, and stamps the document's `lang` and `dir`.
 *
 * Client settings hydrate asynchronously (desktop reads them over IPC), so the last chosen
 * preference is also kept in `appLocalStorage` as a boot hint (memory in hosted builds, which
 * persist nothing): a German reader's translations start loading with the first module instead
 * of after hydration. The setting stays authoritative; the hint only decides what to load first.
 */
import { i18n, resolveLocaleSelection, SYSTEM_LANGUAGE } from "@ryco/client-runtime/i18n";

import {
  addClientSettingsHydrationListener,
  addClientSettingsListener,
  getClientSettingsHydratedSnapshot,
  getClientSettingsSnapshot,
} from "../hooks/clientSettingsStore";
import { appLocalStorage } from "../hooks/useLocalStorage";

const LANGUAGE_HINT_STORAGE_KEY = "ryco:ui-language";

function readLanguageHint(): string | null {
  try {
    return appLocalStorage.getItem(LANGUAGE_HINT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeLanguageHint(preference: string): void {
  try {
    if (preference === SYSTEM_LANGUAGE) appLocalStorage.removeItem(LANGUAGE_HINT_STORAGE_KEY);
    else appLocalStorage.setItem(LANGUAGE_HINT_STORAGE_KEY, preference);
  } catch {
    // Storage may be unavailable (private mode); the setting still applies after hydration.
  }
}

/** The browser's languages, most preferred first. */
export function systemLanguages(): ReadonlyArray<string> {
  if (typeof navigator === "undefined") return [];
  if (navigator.languages && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

function syncDocumentLanguage(): void {
  const { selection } = i18n.getSnapshot();
  const root = document.documentElement;
  if (root.lang !== selection.locale) root.lang = selection.locale;
  if (root.dir !== selection.direction) root.dir = selection.direction;
}

let started = false;

/** Call once, before the first render. Later calls do nothing. */
export function startWebI18n(): void {
  if (started) return;
  started = true;
  let preference = readLanguageHint() ?? SYSTEM_LANGUAGE;
  const apply = () => {
    void i18n.select(resolveLocaleSelection(preference, systemLanguages()));
  };
  // Before hydration the snapshot holds defaults, so only the hint counts; from hydration on the
  // setting does, even when hydrating emits no change (a stored value equal to the default).
  const syncFromSettings = () => {
    if (!getClientSettingsHydratedSnapshot()) return;
    const next = getClientSettingsSnapshot().language;
    if (next === preference) return;
    preference = next;
    writeLanguageHint(next);
    apply();
  };
  addClientSettingsListener(syncFromSettings);
  addClientSettingsHydrationListener(syncFromSettings);
  // The system's languages can change while Ryco runs; "System default" follows them.
  window.addEventListener("languagechange", apply);
  i18n.subscribe(syncDocumentLanguage);
  syncDocumentLanguage();
  apply();
  syncFromSettings();
}
