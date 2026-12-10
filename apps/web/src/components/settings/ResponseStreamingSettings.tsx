import { DEFAULT_UNIFIED_SETTINGS, type ResponseStreamingMode } from "@ryco/contracts/settings";
import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";

import { useSettings } from "../../hooks/useSettings";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { useServerConfig } from "../../rpc/serverState";
import { SettingsSection } from "./settingsLayout";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation, type Translator } from "../../i18n";

const modeOptions = (
  t: Translator<typeof settingsChatMessages.source>,
): ReadonlyArray<SettingsSelectOption<ResponseStreamingMode>> => [
  { value: "paragraph", label: t("streaming.paragraph") },
  { value: "turn", label: t("streaming.turn") },
  // The full label truncates in the standard-width trigger; the popup keeps "(legacy)".
  { value: "token", label: t("streaming.token"), triggerLabel: t("streaming.tokenShort") },
];

const nodeKeepsStreamingModes = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.responseStreamingModes === true;

/** Node setting for how assistant text reaches every client while a reply streams. */
export function ResponseStreamingSettings() {
  const t = useTranslation(settingsChatMessages);
  // Token by token asks first: it only exists for backwards compatibility.
  const selectMode = (
    next: ResponseStreamingMode,
    apply: (mode: ResponseStreamingMode) => void,
  ) => {
    if (next !== "token") {
      apply(next);
      return;
    }
    void (async () => {
      const confirmed = await (readLocalApi() ?? ensureLocalApi()).dialogs.confirm(
        t("streaming.confirmToken"),
      );
      if (confirmed) apply("token");
    })();
  };

  return (
    <SettingsSection title={t("responses.title")} owner="node">
      <SharedSettingRow
        settingKey="responseStreamingMode"
        description={<ResponseStreamingDescription />}
        knowsSetting={nodeKeepsStreamingModes}
        unknownSettingStatus={t("streaming.unsupportedStatus")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.responseStreamingMode}
        resetLabel={t("streaming.resetName")}
        render={(control) => (
          // An older node reports no mode: it streams its own way, so no mode is claimed.
          <SettingsSelect
            value={control.known ? control.value : ""}
            onValueChange={(next) => selectMode(next, control.onChange)}
            options={modeOptions(t)}
            ariaLabel={sharedControlLabel(t("streaming.name"), control)}
            placeholder={t("node.setByNode")}
            disabled={control.disabled || !control.known}
          />
        )}
      />
    </SettingsSection>
  );
}

/** The shown device's mode, described; an older node streams its own way. */
function ResponseStreamingDescription() {
  const t = useTranslation(settingsChatMessages);
  const config = useServerConfig();
  const mode = useSettings((settings) => settings.responseStreamingMode);
  if (config !== null && config.environment.capabilities.responseStreamingModes !== true)
    // An older node reports no mode: it streams whole messages, or tokens if its legacy switch
    // is on, and this client cannot read that switch.
    return t("streaming.unsupportedDescription");
  return t(`streaming.${mode}Description`);
}
