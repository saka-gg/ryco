import { settingsInboxMessages } from "@ryco/client-runtime/i18n/messages/settingsInbox";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { TemporaryRuleFields } from "../temporaryChat/TemporaryRulePanel";
import { SettingsBlock, SettingsSection } from "./settingsLayout";

/** What a new temporary chat starts with (docs/temporary-chats.md): this app's own choice. */
export function TemporaryChatSettings() {
  const t = useTranslation(settingsInboxMessages);
  const rule = useSettings((settings) => settings.temporaryChatRule);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsSection
      id="settings-temporary-chats"
      title={t("temporary.title")}
      description={t("temporary.description")}
    >
      <SettingsBlock className="py-1">
        <TemporaryRuleFields
          rule={rule}
          onChange={(temporaryChatRule) => updateSettings({ temporaryChatRule })}
        />
      </SettingsBlock>
    </SettingsSection>
  );
}
