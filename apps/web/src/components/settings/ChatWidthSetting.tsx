import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";
import { ChatWidth, DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

/** The Chat width setting: how far the timeline and composer grow on large screens. */
export function ChatWidthSetting() {
  const t = useTranslation(settingsAppearanceMessages);
  const chatWidth = useSettings((settings) => settings.chatWidth);
  const title = t("chatWidth.title");
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      id="settings-chat-width"
      title={title}
      description={t("chatWidth.description")}
      resetAction={
        chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
          <SettingResetButton
            label={t("chatWidth.name")}
            onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
          />
        ) : null
      }
      control={
        <SettingsSelect
          value={chatWidth}
          onValueChange={(value) => updateSettings({ chatWidth: value })}
          options={ChatWidth.literals.map((value) => ({
            value,
            label: t(`chatWidth.${value}`),
          }))}
          ariaLabel={title}
          width="sm"
        />
      }
    />
  );
}
