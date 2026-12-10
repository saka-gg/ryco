import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import { settingsUsageMessages } from "@ryco/client-runtime/i18n/messages/settingsUsage";

import { useTranslation } from "../../i18n";
import { Switch } from "../ui/switch";
import { SettingsSection } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";

// An older node would silently drop the keys: its controls stay disabled.
const nodeRunsLimitRecovery = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.usageLimitRecovery === true;
const nodeRunsAccountFallback = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.usageLimitAccountFallback === true;

/** Node settings for threads stopped by a provider usage limit, shared across devices. */
export function UsageLimitSettings() {
  const t = useTranslation(settingsUsageMessages);
  return (
    <SettingsSection title={t("limits.section")} owner="node">
      <SharedSettingRow
        settingKey="handOffLimitedThreads"
        description={t("limits.handOff.description")}
        knowsSetting={nodeRunsAccountFallback}
        unknownSettingStatus={t("limits.fallbackUnsupported")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.handOffLimitedThreads}
        resetLabel={t("limits.handOff.name")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("limits.handOff.label"), control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="newThreadsAvoidLimitedAccounts"
        description={t("limits.avoid.description")}
        knowsSetting={nodeRunsAccountFallback}
        unknownSettingStatus={t("limits.fallbackUnsupported")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.newThreadsAvoidLimitedAccounts}
        resetLabel={t("limits.avoid.name")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("limits.avoid.label"), control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="autoResumeLimitedThreads"
        description={t("limits.autoResume.description")}
        knowsSetting={nodeRunsLimitRecovery}
        unknownSettingStatus={t("limits.unsupported")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads}
        resetLabel={t("limits.autoResume.name")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("limits.autoResume.label"), control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="snoozeLimitedThreads"
        description={t("limits.snooze.description")}
        knowsSetting={nodeRunsLimitRecovery}
        unknownSettingStatus={t("limits.unsupported")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.snoozeLimitedThreads}
        resetLabel={t("limits.snooze.name")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("limits.snooze.label"), control)}
          />
        )}
      />
    </SettingsSection>
  );
}
