import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";

import { useSettings, useUpdateSettings } from "../../../hooks/useSettings";
import { useTranslation } from "../../../i18n";
import { Switch } from "../../ui/switch";
import { HubSection } from "../HubSection";
import { SettingsRow } from "../settingsLayout";

/**
 * This computer's own connection to the Hub, on its page under Access, with
 * whether the account's other devices may come straight over the local network.
 */
export function ComputerHubSettings() {
  return (
    <HubSection desktopBridge={window.desktopBridge} part="computer">
      <LocalNetworkRow />
    </HubSection>
  );
}

function LocalNetworkRow() {
  const t = useTranslation(settingsHubMessages);
  const allowed = useSettings((settings) => settings.localNetworkConnections);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title={t("network.title")}
      description={t("network.description")}
      control={
        <Switch
          checked={allowed}
          aria-label={t("network.title")}
          onCheckedChange={(localNetworkConnections) => updateSettings({ localNetworkConnections })}
        />
      }
    />
  );
}
