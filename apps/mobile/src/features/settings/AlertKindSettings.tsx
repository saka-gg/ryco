import { wantedThreadAlertKinds } from "@ryco/client-runtime/state/settings";
import {
  ALERT_KIND_ROWS,
  withAlertKind,
} from "@ryco/mobile-core/features/notifications/model/alertSettings";

import { updatePreferences, usePreferences } from "../../state/preferencesStore";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/**
 * Which kinds alert, here and while Ryco is closed: the node sends only the kinds this device
 * registered (`effectivePushKinds`), and the app's own alerts leave out the same ones.
 */
export function AlertKindSettings() {
  const preferences = usePreferences();
  const wanted = new Set(wantedThreadAlertKinds(preferences.mutedAlertKinds));
  return (
    <SettingsSection title="Alert me about">
      {ALERT_KIND_ROWS.map((row, index) => (
        <SettingsSwitchRow
          key={row.kind}
          first={index === 0}
          label={row.label}
          detail={row.detail}
          value={wanted.has(row.kind)}
          onValueChange={(on) =>
            updatePreferences({
              mutedAlertKinds: withAlertKind(preferences.mutedAlertKinds, row.kind, on),
            })
          }
        />
      ))}
    </SettingsSection>
  );
}
