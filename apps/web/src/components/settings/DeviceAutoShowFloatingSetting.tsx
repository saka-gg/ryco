import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation } from "../../i18n";

/**
 * Where a simulator an agent opens shows up: floating over the chat, or as a
 * device tab in the workspace panel.
 */
export function DeviceAutoShowFloatingSetting() {
  const t = useTranslation(settingsChatMessages);
  const enabled = useSettings((settings) => settings.deviceAutoShowFloating);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title={t("floatDevices.title")}
      description={t("floatDevices.description")}
      resetAction={
        enabled !== DEFAULT_UNIFIED_SETTINGS.deviceAutoShowFloating ? (
          <SettingResetButton
            label={t("floatDevices.resetName")}
            onClick={() =>
              updateSettings({
                deviceAutoShowFloating: DEFAULT_UNIFIED_SETTINGS.deviceAutoShowFloating,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) =>
            updateSettings({ deviceAutoShowFloating: Boolean(checked) })
          }
          aria-label={t("floatDevices.label")}
        />
      }
    />
  );
}
