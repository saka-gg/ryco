import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useAppPreferencesLabel } from "../../deviceName";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * This app's usage-limit warnings in chats (`usageLimitNoticePresentation`). Stored in the
 * client, next to the node's usage-limit settings.
 */
export function UsageLimitWarningSettings() {
  const enabled = useSettings((settings) => settings.usageLimitWarnings);
  const { updateSettings } = useUpdateSettings();
  const localScopeLabel = useAppPreferencesLabel();
  return (
    <SettingsSection title="Usage-limit warnings">
      <SettingsRow
        title="Show usage-limit warnings"
        description="Show usage-limit banners in chats: a limit that has reset, and a new thread that opened on another account because its default is out of usage. When off, a limit that stops a thread still shows as one line with its reset time."
        scope={localScopeLabel}
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.usageLimitWarnings ? (
            <SettingResetButton
              label="usage-limit warnings"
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
            aria-label="Show usage-limit warnings"
          />
        }
      />
    </SettingsSection>
  );
}
