import { settingsUsageMessages } from "@ryco/client-runtime/i18n/messages/settingsUsage";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useAppPreferencesLabel } from "../../deviceName";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * This app's usage-limit warnings in chats (`usageLimitNoticePresentation`). Stored in the
 * client, next to the node's usage-limit settings.
 */
export function UsageLimitWarningSettings() {
  const t = useTranslation(settingsUsageMessages);
  const enabled = useSettings((settings) => settings.usageLimitWarnings);
  const { updateSettings } = useUpdateSettings();
  const localScopeLabel = useAppPreferencesLabel();
  return (
    <SettingsSection title={t("warnings.section")}>
      <SettingsRow
        title={t("warnings.title")}
        description={t("warnings.description")}
        scope={localScopeLabel}
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.usageLimitWarnings ? (
            <SettingResetButton
              label={t("warnings.name")}
              onClick={() =>
                updateSettings({ usageLimitWarnings: DEFAULT_UNIFIED_SETTINGS.usageLimitWarnings })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => updateSettings({ usageLimitWarnings: Boolean(checked) })}
            aria-label={t("warnings.title")}
          />
        }
      />
    </SettingsSection>
  );
}
