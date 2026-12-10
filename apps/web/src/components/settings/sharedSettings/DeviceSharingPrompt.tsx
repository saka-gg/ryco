import type { EnvironmentId } from "@ryco/contracts";
import type { NodeSettingsTarget } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import {
  describeSettingsSharingResult,
  readDeviceValuesFromBeforeSharing,
  readSharedSettingViews,
  resolveDeviceDifferences,
} from "@ryco/client-runtime/state/settings/sharedDeviceSettings";
import type { ShareableServerSettingKey } from "@ryco/shared/settingsSharing";
import { settingsSharingMessages } from "@ryco/client-runtime/i18n/messages/settingsSharing";
import { useMemo, useState } from "react";

import { type Translator, useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { SettingsNotice } from "../settingsLayout";
import { sharedSettingTitle } from "./sharedSettingsCatalog";
import {
  useSharedSettingsSnapshot,
  useSharedSettingsSource,
  type SharedSettingsSnapshot,
} from "./sharedSettingsSource";
import { errorMessage } from "~/lib/errorMessage";

/** The device's keys holding a value from before sharing, unlike the shared one. */
function useValuesFromBeforeSharing(
  snapshot: SharedSettingsSnapshot,
  environmentId: EnvironmentId,
): ReadonlyArray<ShareableServerSettingKey> {
  return useMemo(
    () =>
      readDeviceValuesFromBeforeSharing(
        readSharedSettingViews({
          devices: snapshot.devices,
          cache: snapshot.cache,
          attempts: snapshot.attempts,
        }),
        environmentId,
      ),
    [environmentId, snapshot],
  );
}

function settingTitles(
  keys: ReadonlyArray<ShareableServerSettingKey>,
  t: Translator<typeof settingsSharingMessages.source>,
): string {
  const titles = keys.map((key) => sharedSettingTitle(key, t));
  return titles.length <= 4
    ? titles.join(", ")
    : t("prompt.andMore", { titles: titles.slice(0, 3).join(", "), count: titles.length - 3 });
}

/**
 * "<device> has N settings that differ from your shared ones": a device that never took a
 * shared write (added later, or updated to share settings) keeps its own values until a person
 * chooses (docs/shared-device-settings.md). "Use shared values" gives it the shared ones,
 * "Keep its own" makes them its own values; one write either way. Renders nothing while the
 * device has none.
 */
export function DeviceSharingPrompt({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const t = useTranslation(settingsSharingMessages);
  const source = useSharedSettingsSource();
  const snapshot = useSharedSettingsSnapshot();
  const keys = useValuesFromBeforeSharing(snapshot, environmentId);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const device = snapshot.devices.find((entry) => entry.environmentId === environmentId);
  if (device === undefined || (keys.length === 0 && outcome === null)) return null;
  if (keys.length === 0)
    return (
      <SettingsNotice role="status" className="mb-3">
        {outcome}
      </SettingsNotice>
    );
  const writable = device.connected && device.canWrite && device.config !== null;

  const resolve = async (choice: "shared" | "own") => {
    const stamp = source.nextStamp(snapshot.devices);
    if (stamp === null) {
      setOutcome(t("prompt.notReady"));
      return;
    }
    const command = resolveDeviceDifferences({
      device,
      devices: snapshot.devices,
      keys,
      choice,
      stamp,
      cache: snapshot.cache,
    });
    if (command === null) return;
    setBusy(true);
    setOutcome(null);
    try {
      const extra: ReadonlyArray<NodeSettingsTarget> = snapshot.devices.filter(
        (entry) =>
          !source.readDevices().some((known) => known.environmentId === entry.environmentId),
      );
      const result = await source.run(command, extra);
      setOutcome(describeSettingsSharingResult(command, result));
    } catch (error) {
      setOutcome(errorMessage(error, t("notes.notSaved")));
    }
    setBusy(false);
  };

  return (
    <SettingsNotice
      tone="warning"
      role="status"
      className="mb-3"
      title={t("prompt.title", { device: device.label, count: keys.length })}
      action={
        <span className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !writable}
            onClick={() => void resolve("shared")}
          >
            {t("prompt.useShared")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || !writable}
            onClick={() => void resolve("own")}
          >
            {t("prompt.keepOwn")}
          </Button>
        </span>
      }
    >
      <span data-testid="device-sharing-prompt" data-device={environmentId}>
        {t("prompt.titles", { titles: settingTitles(keys, t) })}{" "}
        {writable
          ? t("prompt.writable")
          : device.connected
            ? t("prompt.ownerOnly", { device: device.label })
            : t("prompt.disconnected", { device: device.label })}
        {outcome ? <span className="block">{outcome}</span> : null}
      </span>
    </SettingsNotice>
  );
}

/** One prompt per device that has values from before sharing (All devices). */
export function DeviceSharingPrompts() {
  const snapshot = useSharedSettingsSnapshot();
  if (snapshot.devices.length < 2) return null;
  return (
    <>
      {snapshot.devices.map((device) => (
        <DeviceSharingPrompt key={device.environmentId} environmentId={device.environmentId} />
      ))}
    </>
  );
}
