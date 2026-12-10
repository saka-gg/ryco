import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { Switch } from "../ui/switch";
import { SettingsSection } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation } from "../../i18n";

// An older node would silently drop the key: its control stays disabled.
const nodeSuggestsPrompts = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.promptSuggestions === true;

/** Node setting: after a Claude or Codex turn, offer the predicted next message (Tab accepts). */
export function PromptSuggestionSettings() {
  const t = useTranslation(settingsChatMessages);
  return (
    <SettingsSection title={t("suggestions.title")} owner="node">
      <SharedSettingRow
        settingKey="promptSuggestions"
        description={t("suggestions.description")}
        knowsSetting={nodeSuggestsPrompts}
        unknownSettingStatus={t("suggestions.unsupportedStatus")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.promptSuggestions}
        resetLabel={t("suggestions.resetName")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("suggestions.name"), control)}
          />
        )}
      />
    </SettingsSection>
  );
}
