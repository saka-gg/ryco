import {
  type LocaleCode,
  isLocaleCode,
  localeDefinition,
  resolveLocaleSelection,
  SUPPORTED_LOCALES,
  SYSTEM_LANGUAGE,
} from "@ryco/client-runtime/i18n";
import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useAppPreferencesLabel } from "../../deviceName";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { FORMAT_PREVIEW_DATE, useLocaleFormatters } from "../../i18n/formatters";
import { systemLanguages } from "../../i18n/webI18n";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

type LanguageChoice = typeof SYSTEM_LANGUAGE | LocaleCode;

/**
 * Appearance → Language: "System default" (the browser's or OS's languages) or one of the
 * languages Ryco ships, each named in itself. A machine-translated language says so.
 */
export function LanguageSetting() {
  const t = useTranslation(settingsAppearanceMessages);
  const formatters = useLocaleFormatters();
  const language = useSettings((settings) => settings.language);
  const { updateSettings } = useUpdateSettings();
  const scope = useAppPreferencesLabel();
  const title = t("language.title");
  // A language this build lacks (a newer build's choice) shows as what it resolves to: the system's.
  const value: LanguageChoice = isLocaleCode(language) ? language : SYSTEM_LANGUAGE;
  const systemEndonym = localeDefinition(
    resolveLocaleSelection(SYSTEM_LANGUAGE, systemLanguages()).locale,
  ).endonym;
  const options = [
    {
      value: SYSTEM_LANGUAGE as LanguageChoice,
      label: t("language.systemResolved", { language: systemEndonym }),
      triggerLabel: t("language.system"),
    },
    ...SUPPORTED_LOCALES.map((locale) => ({
      value: locale.code as LanguageChoice,
      label: (
        <span lang={locale.code} className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate">{locale.endonym}</span>
          {locale.review === "machine" ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {t("language.machineTranslated")}
            </span>
          ) : null}
        </span>
      ),
      triggerLabel: <span lang={locale.code}>{locale.endonym}</span>,
    })),
  ];
  return (
    <SettingsRow
      id="settings-language"
      title={title}
      description={t("language.description")}
      status={t("language.preview", {
        date: formatters.date(FORMAT_PREVIEW_DATE, "date"),
        number: formatters.number(1234.5),
      })}
      owner="client"
      scope={scope}
      resetAction={
        language !== DEFAULT_UNIFIED_SETTINGS.language ? (
          <SettingResetButton
            label={t("language.name")}
            onClick={() => updateSettings({ language: DEFAULT_UNIFIED_SETTINGS.language })}
          />
        ) : null
      }
      control={
        <SettingsSelect
          value={value}
          onValueChange={(next) => updateSettings({ language: next })}
          options={options}
          ariaLabel={title}
          width="md"
        />
      }
    />
  );
}
