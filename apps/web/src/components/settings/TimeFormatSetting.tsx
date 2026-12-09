import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";
import { DEFAULT_UNIFIED_SETTINGS, TimestampFormat } from "@ryco/contracts/settings";

import { useAppPreferencesLabel } from "../../deviceName";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { FORMAT_PREVIEW_DATE, useLocaleFormatters } from "../../i18n/formatters";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

/** The clock format timestamps use. Appearance on the settings page. */
export function TimeFormatSetting() {
  const t = useTranslation(settingsAppearanceMessages);
  const formatters = useLocaleFormatters();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const localScopeLabel = useAppPreferencesLabel();
  const title = t("timeFormat.title");
  return (
    <SettingsRow
      id="settings-time-format"
      title={title}
      description={t("timeFormat.description")}
      status={t("timeFormat.example", { time: formatters.date(FORMAT_PREVIEW_DATE, "time") })}
      owner="client"
      scope={localScopeLabel}
      resetAction={
        settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
          <SettingResetButton
            label={title}
            onClick={() =>
              updateSettings({
                timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
              })
            }
          />
        ) : null
      }
      control={
        <SettingsSelect
          value={settings.timestampFormat}
          onValueChange={(value) => updateSettings({ timestampFormat: value })}
          options={TimestampFormat.literals.map((value) => ({
            value,
            label: t(`timeFormat.${value}`),
          }))}
          ariaLabel={title}
          width="sm"
        />
      }
    />
  );
}
