import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation } from "../../i18n";

/** The Open chat tabs setting: open chats as tabs in the chat header on desktop and web. */
export function OpenChatTabsSetting() {
  const t = useTranslation(settingsChatMessages);
  const openChatTabs = useSettings((settings) => settings.openChatTabs);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title={t("tabs.title")}
      description={t("tabs.description")}
      resetAction={
        openChatTabs !== DEFAULT_UNIFIED_SETTINGS.openChatTabs ? (
          <SettingResetButton
            label={t("tabs.resetName")}
            onClick={() => updateSettings({ openChatTabs: DEFAULT_UNIFIED_SETTINGS.openChatTabs })}
          />
        ) : null
      }
      control={
        <Switch
          checked={openChatTabs}
          onCheckedChange={(checked) => updateSettings({ openChatTabs: Boolean(checked) })}
          aria-label={t("tabs.label")}
        />
      }
    />
  );
}
