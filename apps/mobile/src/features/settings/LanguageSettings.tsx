import {
  isLocaleCode,
  localeDefinition,
  resolveLocaleSelection,
  SUPPORTED_LOCALES,
  SYSTEM_LANGUAGE,
} from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";

import { useTranslation } from "../../i18n";
import { deviceLanguages } from "../../i18n/deviceLanguages";
import { updatePreferences, usePreferences } from "../../state/preferencesStore";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

/**
 * Appearance → Language, as on the web: "System default" (the device's languages) or one of the
 * languages Ryco ships, each named in itself. Saved in this phone's preferences, so it overrides
 * the device language for this app only.
 */
export function LanguageSettings() {
  const t = useTranslation(settingsAppearanceMessages);
  const tMobile = useTranslation(mobileSettingsMessages);
  const preference = usePreferences().language;
  // A language this build lacks (a newer build's choice) shows as what it resolves to: the system's.
  const value = preference !== undefined && isLocaleCode(preference) ? preference : SYSTEM_LANGUAGE;
  const systemEndonym = localeDefinition(
    resolveLocaleSelection(SYSTEM_LANGUAGE, deviceLanguages()).locale,
  ).endonym;
  const selected = (choice: string) => (choice === value ? tMobile("row.selected") : undefined);
  return (
    <SettingsSection title={t("language.title")} footer={t("language.description")}>
      <SettingsRow
        first
        label={t("language.systemResolved", { language: systemEndonym })}
        value={selected(SYSTEM_LANGUAGE)}
        onPress={() => updatePreferences({ language: SYSTEM_LANGUAGE })}
      />
      {SUPPORTED_LOCALES.map((locale) => (
        <SettingsRow
          key={locale.code}
          label={locale.endonym}
          detail={locale.review === "machine" ? t("language.machineTranslated") : undefined}
          value={selected(locale.code)}
          onPress={() => updatePreferences({ language: locale.code })}
        />
      ))}
    </SettingsSection>
  );
}
