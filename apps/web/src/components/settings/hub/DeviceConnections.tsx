import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import { nodeRouteOrder, useNodeRoutesStore } from "@ryco/client-runtime/state/nodeRoutes";
import type { EnvironmentId } from "@ryco/contracts";
import { UserRoundIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useShowsHubAccount } from "../../../hostedHub/hubAccount";
import { openHubPage } from "../../../hostedHub/hubNavigation";
import { updateClientNodeRouteOrder } from "../../../hooks/nodeRouteSettings";
import { useRelativeLabelTick } from "../../../hooks/useRelativeTimeTick";
import { useSettings } from "../../../hooks/useSettings";
import { useTranslation } from "../../../i18n";
import {
  linkDesktopMachineDirectAccess,
  unlinkDesktopMachineDirectAccess,
} from "../../../platform/desktopHubLinkedDirectAccess";
import { useDesktopComputerJoinProblem } from "../../../platform/desktopComputerJoin";
import {
  retainDesktopWorkspaceInteractiveScope,
  useDesktopWorkspaceState,
} from "../../../platform/desktopWorkspace";
import { useStore } from "../../../store";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { ConnectionMap, type MapDevice } from "../../hostedHub/connections/ConnectionMap";
import { deviceLineState, sameOrder } from "../../hostedHub/connections/connections.logic";
import { HUB_IN_SETTINGS_PROPS } from "../../hostedHub/shell/HubSection";
import { RouteOrderList } from "../../hostedHub/connections/RouteOrderList";
import { openHomeDevice } from "../../hostedHub/home/hubHomeStore";
import { DeviceIcon } from "../../DeviceIcon";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SettingsCard, SettingsNotice, SettingsRow, SettingsSection } from "../settingsLayout";
import { useSettingsDeviceText } from "../SettingsDeviceCards";
import type { SettingsDeviceChoice } from "../useSettingsDevices";
import { DeviceTrustRow } from "./DeviceTrustRow";
import { RemoveDeviceRow } from "./RemoveDeviceRow";

/**
 * Settings → Devices & connections in the desktop app: every device once, on
 * one map with the way this computer reaches it, and everything about the
 * chosen one beside it (`docs/desktop-hub.md`, `docs/environment-routes.md`).
 */
export function DeviceConnections({
  choices,
  primaryEnvironmentId,
  hubAccount,
  onOpenSettings,
}: {
  readonly choices: ReadonlyArray<SettingsDeviceChoice>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  /** This app can hold a Hub account, so it may ask to sign in to one. */
  readonly hubAccount: boolean;
  readonly onOpenSettings: (environmentId: EnvironmentId) => void;
}) {
  const t = useTranslation(settingsHubMessages);
  const signedIn = useShowsHubAccount();
  const [selectedId, setSelectedId] = useState<EnvironmentId | null>(null);
  const computer = choices.find((choice) => choice.environmentId === primaryEnvironmentId) ?? null;
  const devices = useMapDevices(choices.filter((choice) => choice !== computer));
  const selected = devices.find((device) => device.environmentId === selectedId) ?? null;
  const setSection = useSettingsDialogStore((state) => state.setSection);
  // Signed in, and this computer is missing from its own account: said where the devices are.
  const [stayedOut] = useDesktopComputerJoinProblem(signedIn && hubAccount, computer?.status);

  return (
    <>
      <SettingsSection title={t("devices.title")} bare>
        {stayedOut === null ? null : (
          <SettingsNotice
            title={t("join.notInAccount")}
            className="mb-3"
            action={
              <Button size="xs" onClick={() => setSection("account")}>
                <UserRoundIcon aria-hidden /> {t("join.openAccount")}
              </Button>
            }
          >
            {t(`join.problem.${stayedOut}`)}
          </SettingsNotice>
        )}
        {signedIn || !hubAccount ? null : (
          <SettingsNotice
            title={t("devices.signInTitle")}
            className="mb-3"
            action={
              <Button size="xs" onClick={() => setSection("account")}>
                <UserRoundIcon aria-hidden /> {t("devices.signIn")}
              </Button>
            }
          >
            {t("devices.signInDescription")}
          </SettingsNotice>
        )}
        <div {...HUB_IN_SETTINGS_PROPS}>
          <ConnectionMap
            computer={{
              label: computer?.label ?? t("devices.thisComputer"),
              environmentId: computer?.environmentId ?? null,
              onOpen: computer === null ? null : () => onOpenSettings(computer.environmentId),
            }}
            devices={devices}
            selectedId={selected?.environmentId ?? null}
            onSelect={setSelectedId}
            onAdd={() => setSection("add-device")}
          />
        </div>
        {selected ? (
          <DeviceDetails
            key={selected.environmentId}
            device={selected}
            onOpenSettings={() => onOpenSettings(selected.environmentId)}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </SettingsSection>
      {signedIn && devices.some((device) => device.paired === null) && selected === null ? (
        <GeneralOrder />
      ) : null}
    </>
  );
}

/** The other devices as the map draws them, in the order settings lists them. */
function useMapDevices(
  choices: ReadonlyArray<SettingsDeviceChoice>,
): ReadonlyArray<MapDevice & { readonly online: boolean }> {
  const { machines } = useDesktopWorkspaceState();
  const connections = useNodeRoutesStore((state) => state.byEnvironmentId);
  const deviceText = useSettingsDeviceText();
  const nowMs = useRelativeLabelTick(choices.map((choice) => choice.lastSeenAt ?? undefined));
  return choices.map((choice) => {
    const { environmentId, label } = choice;
    const machine = machines.find((entry) => entry.environmentId === environmentId);
    const paired = choice.kind === "ssh" ? "SSH" : choice.kind === "remote" ? "Direct" : null;
    const connection = paired === null ? (connections[environmentId] ?? null) : null;
    const online = choice.status !== "offline";
    return {
      environmentId,
      label,
      platformOs: machine?.platformOs ?? null,
      connection,
      paired,
      lastSeen: online || choice.lastSeenAt === null ? null : deviceText.status(choice, nowMs),
      online,
      state:
        paired === null
          ? deviceLineState({
              online,
              connection,
              machineState: machine?.connectionState ?? null,
            })
          : choice.status === null
            ? "connected"
            : choice.status,
    };
  });
}

function GeneralOrder() {
  const t = useTranslation(settingsHubMessages);
  const stored = useSettings((settings) => settings.nodeRouteOrder);
  const order = nodeRouteOrder(stored);
  const changed = !sameOrder(order, nodeRouteOrder(undefined));
  return (
    <SettingsSection
      title={t("order.title")}
      description={t("order.description")}
      headerAction={
        changed ? (
          <Button size="xs" variant="ghost" onClick={() => updateClientNodeRouteOrder(null, null)}>
            {t("order.reset")}
          </Button>
        ) : null
      }
    >
      <RouteOrderList
        label={t("order.label")}
        order={order}
        onChange={(next) => updateClientNodeRouteOrder(next, null)}
      />
    </SettingsSection>
  );
}

/** One device: its ways as they are now, its own order, how it is protected, and where to go. */
function DeviceDetails({
  device,
  onOpenSettings,
  onClose,
}: {
  readonly device: MapDevice & { readonly online: boolean };
  readonly onOpenSettings: () => void;
  readonly onClose: () => void;
}) {
  const t = useTranslation(settingsHubMessages);
  const { environmentId, label, state } = device;
  const closeSettings = useSettingsDialogStore((store) => store.closeSettings);
  // Asked for here, so held while this is open; whatever opens the device then holds it itself.
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    if (connecting) return retainDesktopWorkspaceInteractiveScope(environmentId);
  }, [connecting, environmentId]);
  const open = () => {
    useStore.getState().setActiveEnvironmentId(environmentId);
    openHomeDevice(environmentId);
    closeSettings();
    openHubPage("home");
  };
  return (
    <SettingsCard
      role="region"
      aria-label={t("device.details", { device: label })}
      className="settings-subsections-enter mt-3"
    >
      <div className="flex min-w-0 items-center gap-3 px-4 py-3 sm:px-5">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
        >
          <DeviceIcon environmentId={environmentId} label={label} className="size-4" />
        </span>
        <h3 className="min-w-0 flex-1 truncate font-medium text-[13px]">{label}</h3>
        {state === "idle" ? (
          <Button size="xs" variant="outline" onClick={() => setConnecting(true)}>
            {t("device.connect")}
          </Button>
        ) : state === "connected" ? (
          <Button size="xs" variant="outline" onClick={open}>
            {t("device.open")}
          </Button>
        ) : null}
        <Button size="xs" variant="outline" onClick={onOpenSettings}>
          {t("device.settings")}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t("device.close", { device: label })}
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {device.paired === null ? (
        <AccountDeviceWays device={device} />
      ) : (
        <p className="border-border/60 border-t px-4 py-3 text-muted-foreground text-xs leading-relaxed sm:px-5">
          {t("device.pairedDescription")}
        </p>
      )}
    </SettingsCard>
  );
}

function AccountDeviceWays({ device }: { readonly device: MapDevice }) {
  const t = useTranslation(settingsHubMessages);
  const { environmentId, label, connection } = device;
  const general = useSettings((settings) => settings.nodeRouteOrder);
  const own = useSettings((settings) => settings.nodeRouteOrderByEnvironment?.[environmentId]);
  const hubOnly = useSettings(
    (settings) => settings.hubOnlyEnvironmentIds?.includes(environmentId) === true,
  );
  const changeHubOnly = (only: boolean) => {
    // Kept first, so a device that does not answer now follows the next time.
    void (
      only
        ? unlinkDesktopMachineDirectAccess(environmentId)
        : linkDesktopMachineDirectAccess({ environmentId, label })
    ).catch(() => undefined);
  };
  return (
    <>
      <div className="border-border/60 border-t">
        <RouteOrderList
          label={t("device.orderLabel", { device: label })}
          order={nodeRouteOrder(own ?? general)}
          connection={connection}
          disabled={hubOnly}
          onChange={(next) => updateClientNodeRouteOrder(next, environmentId)}
        />
      </div>
      {own && !hubOnly ? (
        <div className="border-border/60 border-t px-4 py-2 sm:px-5">
          <Button
            size="xs"
            variant="ghost"
            className="-ml-2"
            onClick={() => updateClientNodeRouteOrder(null, environmentId)}
          >
            {t("device.useGeneral")}
          </Button>
        </div>
      ) : null}
      <SettingsRow
        className="border-t!"
        title={t("device.hubOnly")}
        description={t("device.hubOnlyDescription", { device: label })}
        control={
          <Switch
            checked={hubOnly}
            aria-label={t("device.hubOnly")}
            onCheckedChange={(checked) => changeHubOnly(checked)}
          />
        }
      />
      <DeviceTrustRow environmentId={environmentId} label={label} />
      <RemoveDeviceRow environmentId={environmentId} />
    </>
  );
}
