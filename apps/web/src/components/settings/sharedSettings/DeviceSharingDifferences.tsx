import type { EnvironmentId } from "@ryco/contracts";
import {
  readDeviceSharingDifferences,
  readNodeSharedSettingKeys,
  readSharedSettingViews,
  type SharedSettingDeviceState,
} from "@ryco/client-runtime/state/settings/sharedDeviceSettings";
import { settingsSharingMessages } from "@ryco/client-runtime/i18n/messages/settingsSharing";
import { useMemo } from "react";

import { type Translator, useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { settingsSection } from "../settingsRegistry";
import { SettingsCard, SettingsRow, SettingsSection } from "../settingsLayout";
import { DeviceSharingPrompt } from "./DeviceSharingPrompt";
import { openSharedSetting } from "./openSharedSetting";
import {
  formatSharedSettingValue,
  SHARED_SETTING_DISPLAY,
  sharedSettingTitle,
} from "./sharedSettingsCatalog";
import { useSharedSettingsSnapshot } from "./sharedSettingsSource";

function stateLabel(
  state: SharedSettingDeviceState,
  t: Translator<typeof settingsSharingMessages.source>,
): string {
  switch (state.kind) {
    case "override":
      return t("mark.ownValue");
    case "queued":
      return state.reason === "offline" ? t("state.queuedOffline") : t("state.queuedOwner");
    case "syncing":
      return t("state.syncing");
    case "couldNotApply":
      return t("mark.couldNotApply", { reason: state.reason });
    case "unsupported":
      return t("state.unsupported");
    case "differs":
      return t("state.differs");
    case "unknown":
    case "shared":
      return "";
  }
}

/**
 * A device page's "Where this device differs": its shared settings with their own value,
 * waiting for it, refused by it, or simply differing from another device's (before any shared
 * write, or on an older node), each with Open; values read as written (a path as `~/w`). Above
 * it, the prompt for values it kept from before sharing. Self-contained: it reads every device
 * itself.
 */
export function DeviceSharingDifferences({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const t = useTranslation(settingsSharingMessages);
  const snapshot = useSharedSettingsSnapshot();
  const differences = useMemo(
    () =>
      readDeviceSharingDifferences(
        readSharedSettingViews({
          devices: snapshot.devices,
          cache: snapshot.cache,
          attempts: snapshot.attempts,
        }),
        environmentId,
      ),
    [environmentId, snapshot],
  );
  const device = snapshot.devices.find((entry) => entry.environmentId === environmentId);
  // One device never differs from itself.
  if (device === undefined || snapshot.devices.length < 2) return null;
  // An older node shares nothing: one line, not every setting.
  const olderNode = device.config !== null && readNodeSharedSettingKeys(device.config) === null;
  return (
    <div data-testid="device-sharing-differences">
      <DeviceSharingPrompt environmentId={environmentId} />
      <SettingsSection title={t("differences.title")} bare>
        <SettingsCard>
          {olderNode ? (
            <SettingsRow
              title={t("differences.olderTitle")}
              description={t("differences.olderDescription", { device: device.label })}
            />
          ) : differences.length === 0 ? (
            <SettingsRow
              title={t("differences.matchesTitle")}
              description={t("differences.matchesDescription")}
            />
          ) : (
            differences.map(({ key, state, value: written }) => {
              const display = SHARED_SETTING_DISPLAY[key];
              const value = written === undefined ? "—" : formatSharedSettingValue(key, written, t);
              return (
                <SettingsRow
                  key={key}
                  title={sharedSettingTitle(key, t)}
                  description={t("differences.here", {
                    section: settingsSection(display.section).title,
                    value,
                  })}
                  status={stateLabel(state, t)}
                  control={
                    <Button size="xs" variant="outline" onClick={() => openSharedSetting(key)}>
                      {t("differences.open")}
                    </Button>
                  }
                />
              );
            })
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
