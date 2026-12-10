import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import { NEW_THREAD_PROVIDER_FALLBACK_OPTIONS } from "@ryco/client-runtime/state/settings/usageFallbackSettings";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";

import { Switch } from "../ui/switch";
import { SettingsSelect } from "./SettingsSelect";
import { UsageFallbackProviderOrder } from "./UsageFallbackProviderOrder";
import { SettingsSection } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";

const UNSUPPORTED_STATUS =
  "This node does not support usage-limit recovery. Update the node to change this setting.";

const FALLBACK_UNSUPPORTED_STATUS =
  "This node does not support switching accounts at a usage limit. Update the node to change this setting.";

// An older node would silently drop the keys: its controls stay disabled.
const nodeRunsLimitRecovery = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.usageLimitRecovery === true;
const nodeRunsAccountFallback = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.usageLimitAccountFallback === true;

const PROVIDER_FALLBACK_UNSUPPORTED_STATUS =
  "This node does not offer other providers for new threads. Update the node to change this setting.";
const nodeRunsProviderFallback = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.usageLimitProviderFallback === true;

/** Node settings for threads stopped by a provider usage limit, shared across devices. */
export function UsageLimitSettings() {
  return (
    <SettingsSection title="Usage limits" owner="node">
      <SharedSettingRow
        settingKey="handOffLimitedThreads"
        description="When a usage limit stops a thread, continue it right away on another account of the same provider that has usage left (another Claude or Codex instance, for example), with the conversation handed over as context. The thread never moves to a different provider. The timeline marks the switch, and later turns use the new account's allowance."
        knowsSetting={nodeRunsAccountFallback}
        unknownSettingStatus={FALLBACK_UNSUPPORTED_STATUS}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.handOffLimitedThreads}
        resetLabel="switch accounts when a thread hits a limit"
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel("Switch accounts when a thread hits a limit", control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="newThreadsAvoidLimitedAccounts"
        description="When the account of a new thread's default model is out of usage, open the thread on another account of the same provider that has usage left. The composer says what changed and offers the default back."
        knowsSetting={nodeRunsAccountFallback}
        unknownSettingStatus={FALLBACK_UNSUPPORTED_STATUS}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.newThreadsAvoidLimitedAccounts}
        resetLabel="new threads skip accounts out of usage"
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel("New threads skip accounts out of usage", control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="newThreadsProviderFallback"
        description="When a new thread's default account is out of usage and no other account of that provider has usage left, offer another provider with usage left, or switch to it. It opens on your last-used or favorite model there. Running threads, automations and Agent Control threads keep their provider."
        knowsSetting={nodeRunsProviderFallback}
        unknownSettingStatus={PROVIDER_FALLBACK_UNSUPPORTED_STATUS}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.newThreadsProviderFallback}
        resetLabel="other providers for new threads"
        render={(control) => (
          <SettingsSelect
            value={control.value}
            disabled={control.disabled}
            onValueChange={control.onChange}
            options={NEW_THREAD_PROVIDER_FALLBACK_OPTIONS}
            ariaLabel={sharedControlLabel("Other providers for new threads", control)}
          />
        )}
      />
      <UsageFallbackProviderOrder />
      <SharedSettingRow
        settingKey="autoResumeLimitedThreads"
        description="When a provider usage limit stops a thread, send 'Continue where you left off.' at the reported reset time. Limits apply to the whole provider account, and every resumed thread re-reads its conversation (on long Claude threads this rebuilds the prompt cache at full input cost). Each thread can cancel its scheduled resume."
        knowsSetting={nodeRunsLimitRecovery}
        unknownSettingStatus={UNSUPPORTED_STATUS}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads}
        resetLabel="auto-resume limited threads"
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel("Auto-resume limited threads", control)}
          />
        )}
      />
      <SharedSettingRow
        settingKey="snoozeLimitedThreads"
        description="Snooze usage-limit stops until the reported reset time. Combine with auto-resume to continue when they wake."
        knowsSetting={nodeRunsLimitRecovery}
        unknownSettingStatus={UNSUPPORTED_STATUS}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.snoozeLimitedThreads}
        resetLabel="snooze limited threads"
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel("Snooze limited threads", control)}
          />
        )}
      />
    </SettingsSection>
  );
}
