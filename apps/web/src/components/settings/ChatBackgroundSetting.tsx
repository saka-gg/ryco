import { settingsAppearanceMessages } from "@ryco/client-runtime/i18n/messages/settingsAppearance";

import { useTranslation } from "../../i18n";
import {
  CHAT_BACKGROUND_OPTIONS,
  hasAppearancePreferenceOverride,
  type AppearancePreferenceKey,
  type ChatBackgroundPreference,
} from "../../themes/appearancePreferences";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

/** Appearance → Chat background: the animated field behind an empty chat. */
export function ChatBackgroundSetting({
  value,
  onChange,
  onReset,
}: {
  readonly value: string;
  readonly onChange: (key: AppearancePreferenceKey, value: string) => void;
  readonly onReset: (key: AppearancePreferenceKey) => void;
}) {
  const t = useTranslation(settingsAppearanceMessages);
  const title = t("chatBackground.title");
  return (
    <SettingsRow
      id="settings-chat-background"
      title={title}
      description={t("chatBackground.description")}
      resetAction={
        hasAppearancePreferenceOverride("chatBackground") ? (
          <SettingResetButton
            label={t("chatBackground.name")}
            onClick={() => onReset("chatBackground")}
          />
        ) : null
      }
      control={
        <SettingsSelect
          value={value as ChatBackgroundPreference}
          onValueChange={(next) => onChange("chatBackground", next)}
          options={CHAT_BACKGROUND_OPTIONS.map((option) => ({
            value: option.value,
            label: t(`chatBackground.${option.value}`),
          }))}
          ariaLabel={title}
          width="sm"
        />
      }
    />
  );
}
