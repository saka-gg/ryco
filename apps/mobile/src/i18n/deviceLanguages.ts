/**
 * The device's preferred languages, most preferred first, from expo-localization. Apart from
 * the runtime wiring (`@ryco/mobile-core/i18n/mobileI18n`) so that stays testable without the native module.
 */
type ExpoLocalization = typeof import("expo-localization");

let localization: ExpoLocalization | null | undefined;

/**
 * Loaded on first use, not imported: expo-localization looks its native module up as it loads and
 * throws when the installed build predates it, which a static import would turn into a crash at
 * startup. Without it the device simply has no language preference.
 */
function loadLocalization(): ExpoLocalization | null {
  if (localization === undefined) {
    try {
      localization = require("expo-localization") as ExpoLocalization;
    } catch {
      localization = null;
    }
  }
  return localization;
}

export function deviceLanguages(): ReadonlyArray<string> {
  try {
    return (
      loadLocalization()
        ?.getLocales()
        .map((locale) => locale.languageTag) ?? []
    );
  } catch {
    // An unexpected platform reply: no system preference.
    return [];
  }
}
