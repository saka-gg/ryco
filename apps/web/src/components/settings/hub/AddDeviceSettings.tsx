import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import { QrCodeIcon, UserRoundIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { useShowsHubAccount } from "../../../hostedHub/hubAccount";
import { useTranslation } from "../../../i18n";
import { preloadableLazy } from "../../../lib/preloadableLazy";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { AddAccountDevice } from "../../hostedHub/nearby/AddDevicePage";
import { HubPage, HubPageInSettingsProvider } from "../../hostedHub/shell/HubPage";
import { HUB_IN_SETTINGS_PROPS } from "../../hostedHub/shell/HubSection";
import { Button } from "../../ui/button";
import { useAddDeviceFlow } from "../AddDeviceEntry";
import type * as ConnectionsModule from "../ConnectionsSettings";
import { SettingsNotice, SettingsRow, SettingsSection } from "../settingsLayout";

/** Off this chunk: it brings the frozen tier's whole connection settings. */
const LazyConnectedDevicesSettings = preloadableLazy<
  NonNullable<ComponentProps<typeof ConnectionsModule.ConnectedDevicesSettings>>
>(() => import("../ConnectionsSettings").then((module) => module.ConnectedDevicesSettings));

/**
 * Settings → Devices & connections → Add a device, for every kind of device in
 * one place: a computer for the account (`docs/adding-devices.md`), a phone or
 * browser for this computer, and a Ryco server reached directly.
 */
export function AddDeviceSettings({ hubAccount }: { readonly hubAccount: boolean }) {
  const t = useTranslation(settingsHubMessages);
  const signedIn = useShowsHubAccount();
  const setSection = useSettingsDialogStore((state) => state.setSection);
  return (
    <HubPageInSettingsProvider value>
      <div {...HUB_IN_SETTINGS_PROPS}>
        {signedIn ? (
          <AddAccountDevice otherWays={<OtherWays />} onDone={() => setSection("devices")} />
        ) : (
          <HubPage title={t("devices.add")} description={t("add.description")}>
            {hubAccount ? (
              <SettingsNotice
                title={t("devices.signInTitle")}
                className="mb-9"
                action={
                  <Button size="xs" onClick={() => setSection("account")}>
                    <UserRoundIcon aria-hidden /> {t("devices.signIn")}
                  </Button>
                }
              >
                {t("devices.signInDescription")}
              </SettingsNotice>
            ) : null}
            <OtherWays />
          </HubPage>
        )}
      </div>
    </HubPageInSettingsProvider>
  );
}

/** Pairing without an account: a device with this computer, or this app with another server. */
function OtherWays() {
  const t = useTranslation(settingsHubMessages);
  const pairing = useAddDeviceFlow();
  return (
    <SettingsSection title={t("add.otherWays")}>
      {pairing.available ? (
        <SettingsRow
          title={t("add.phoneTitle")}
          description={t("add.phoneDescription")}
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={pairing.open}
              onPointerEnter={pairing.preload}
              onFocus={pairing.preload}
            >
              <QrCodeIcon aria-hidden /> {t("add.showCode")}
            </Button>
          }
        />
      ) : null}
      <LazyConnectedDevicesSettings show="add" />
      {pairing.dialog}
    </SettingsSection>
  );
}
