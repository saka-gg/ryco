/**
 * Keeps the shared interface-language runtime (`@ryco/client-runtime/i18n`, docs/i18n.md) on
 * the language the person wants: the app's Language setting (`Preferences.language`) when it
 * names a shipped language, otherwise the device's languages. The device list is read again
 * whenever the app returns to the front, since Android changes it without a restart.
 *
 * Every port is injected, so the decision is tested without React Native or Expo modules.
 */
import {
  resolveLocaleSelection,
  SYSTEM_LANGUAGE,
  type I18nRuntime,
} from "@ryco/client-runtime/i18n";

export interface MobileI18nPorts {
  readonly runtime: Pick<I18nRuntime, "select">;
  /** The device's languages, most preferred first. */
  readonly deviceLanguages: () => ReadonlyArray<string>;
  /** The app's Language setting; undefined or "system" follows the device. */
  readonly languagePreference: () => string | undefined;
  readonly subscribePreferences: (listener: () => void) => () => void;
  readonly subscribeAppInFront: (listener: (inFront: boolean) => void) => () => void;
}

/** Starts following the setting and the device. Returns a stop function. */
export function startMobileI18n(ports: MobileI18nPorts): () => void {
  let preference: string | null = null;
  let languages: ReadonlyArray<string> = [];
  const apply = () => {
    void ports.runtime.select(resolveLocaleSelection(preference ?? SYSTEM_LANGUAGE, languages));
  };
  const readDevice = () => {
    const next = ports.deviceLanguages();
    const changed =
      next.length !== languages.length || next.some((tag, index) => tag !== languages[index]);
    languages = next;
    return changed;
  };
  const readPreference = () => {
    const next = ports.languagePreference() ?? SYSTEM_LANGUAGE;
    const changed = next !== preference;
    preference = next;
    return changed;
  };
  readDevice();
  readPreference();
  apply();
  const stopPreferences = ports.subscribePreferences(() => {
    if (readPreference()) apply();
  });
  const stopAppInFront = ports.subscribeAppInFront((inFront) => {
    if (inFront && readDevice()) apply();
  });
  return () => {
    stopPreferences();
    stopAppInFront();
  };
}
