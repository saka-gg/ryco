import { hubNearbyMessages } from "@ryco/client-runtime/i18n/messages/hubNearby";
import type {
  DesktopNearbyDevices,
  DesktopNearbyNetworkDevice,
  DesktopNearbyTailscaleScan,
} from "@ryco/contracts/desktop-nearby-devices";
import { inferEnvironmentMachineKind } from "@ryco/shared/environmentIcon";
import { KeyRoundIcon, RadarIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { useTranslation } from "../../../i18n";
import { useLocaleFormatters } from "../../../i18n/formatters";
import { cn } from "../../../lib/utils";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";
import { Button } from "../../ui/button";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { DisclosureRegion } from "../../ui/DisclosureRegion";
import { HostedNodeEnrollmentFlow } from "../HostedNodeEnrollment";
import {
  HUB_ITEM_ATTRIBUTE,
  HubEntrance,
  useHubEntrance,
  useHubListMotion,
} from "../shell/HubMotion";
import { HubPage } from "../shell/HubPage";
import {
  HUB_DISCLOSURE_CLASS_NAME,
  HUB_SURFACE_CLASS_NAME,
  HubSectionHeading,
} from "../shell/HubSection";
import { NearbyAddFlow } from "./NearbyAddFlow";
import {
  networkDeviceDetail,
  newSshHosts,
  sortTailscaleDevices,
  tailscaleDeviceDetail,
} from "./nearbyDevices.logic";
import { SetUpOptions } from "./SetUpOptions";
import {
  type NearbyNetwork,
  useKnownDevices,
  useNearbyNetwork,
  useSshHosts,
  useTailscaleDevices,
} from "./useNearbyDevices";

/**
 * Adding a computer to the account in the desktop app (docs/adding-devices.md):
 * what is nearby needs a press and a look at two codes; everything else has its
 * way here too. `onDone` leaves once one was added, or nothing more is wanted.
 */
export function AddAccountDevice({
  otherWays,
  onDone,
}: {
  /** Below what was found: the ways to a device that has nothing to do with the account. */
  readonly otherWays: ReactNode;
  readonly onDone: () => void;
}) {
  const [adding, setAdding] = useState<DesktopNearbyNetworkDevice | null>(null);
  const [enteringCode, setEnteringCode] = useState(false);
  const bridge = window.desktopBridge?.nearbyDevices;
  if (bridge === undefined || enteringCode) {
    return (
      <HostedNodeEnrollmentFlow
        onClose={onDone}
        onCancel={bridge === undefined ? onDone : () => setEnteringCode(false)}
      />
    );
  }
  if (adding !== null) {
    return (
      <NearbyAddFlow
        bridge={bridge}
        device={adding}
        onBack={() => setAdding(null)}
        onDone={onDone}
      />
    );
  }
  return (
    <FoundNearby
      bridge={bridge}
      otherWays={otherWays}
      onAdd={setAdding}
      onEnterCode={() => setEnteringCode(true)}
    />
  );
}

function FoundNearby({
  bridge,
  otherWays,
  onAdd,
  onEnterCode,
}: {
  readonly bridge: DesktopNearbyDevices;
  readonly otherWays: ReactNode;
  readonly onAdd: (device: DesktopNearbyNetworkDevice) => void;
  readonly onEnterCode: () => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const network = useNearbyNetwork(bridge);
  const tailscale = useTailscaleDevices(bridge);
  const entering = useHubEntrance("add-device");
  return (
    <HubPage
      title={t("found.title")}
      description={t("found.description")}
      actions={
        <Button variant="outline" onClick={onEnterCode}>
          <KeyRoundIcon aria-hidden /> {t("found.enterCode")}
        </Button>
      }
    >
      <div className="space-y-10">
        <HubEntrance index={0} active={entering}>
          <OnThisNetwork network={network} onAdd={onAdd} />
        </HubEntrance>
        <HubEntrance index={1} active={entering}>
          <OnTailscale scan={tailscale} network={network} onEnterCode={onEnterCode} />
        </HubEntrance>
        <HubEntrance index={2} active={entering}>
          <FromSsh network={network} tailscale={tailscale} onEnterCode={onEnterCode} />
        </HubEntrance>
        <HubEntrance index={3} active={entering}>
          {otherWays}
        </HubEntrance>
      </div>
    </HubPage>
  );
}

function OnThisNetwork({
  network,
  onAdd,
}: {
  readonly network: NearbyNetwork;
  readonly onAdd: (device: DesktopNearbyNetworkDevice) => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const { devices } = network;
  return (
    <section>
      <HubSectionHeading
        title={t("found.nearby")}
        detail={
          <span role="status" className="flex items-center gap-1.5">
            <span aria-hidden className="relative flex size-1.5 rounded-full bg-success">
              <span className="hub-presence-pulse absolute inset-0 rounded-full bg-success" />
            </span>
            {t("found.looking")}
          </span>
        }
      />
      {devices.length === 0 ? <NothingYet state={network.state} /> : null}
      <NetworkDevices devices={devices} onAdd={onAdd} />
    </section>
  );
}

function NetworkDevices({
  devices,
  onAdd,
}: {
  readonly devices: ReadonlyArray<DesktopNearbyNetworkDevice>;
  readonly onAdd: (device: DesktopNearbyNetworkDevice) => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const listRef = useHubListMotion<HTMLUListElement>(devices.map((device) => device.id).join());
  return (
    <ul
      ref={listRef}
      aria-label={t("found.list")}
      className={cn(
        "relative divide-y divide-border/60 overflow-hidden",
        devices.length > 0 && HUB_SURFACE_CLASS_NAME,
      )}
    >
      {devices.map((device) => (
        <li key={device.id} className="relative" {...{ [HUB_ITEM_ATTRIBUTE]: device.id }}>
          <DeviceRow
            name={device.name}
            detail={networkDeviceDetail(t, device)}
            {...(device.kind === "app" ? { platformOs: "darwin" } : {})}
            end={
              device.compatibility === "ready" ? (
                <Button
                  size="sm"
                  aria-label={t("found.addLabel", { device: device.name })}
                  onClick={() => onAdd(device)}
                >
                  {t("found.add")}
                </Button>
              ) : (
                <span className="shrink-0 text-right text-warning-foreground text-xs">
                  {t(
                    device.compatibility === "device-too-old"
                      ? "found.updateThere"
                      : "found.updateHere",
                  )}
                </span>
              )
            }
          />
        </li>
      ))}
    </ul>
  );
}

function NothingYet({ state }: { readonly state: NearbyNetwork["state"] }) {
  const t = useTranslation(hubNearbyMessages);
  return (
    <div className={`${HUB_SURFACE_CLASS_NAME} flex items-start gap-3 px-4 py-4`}>
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"
      >
        <RadarIcon className="size-4.5" />
      </span>
      <div className="min-w-0 text-muted-foreground text-xs leading-relaxed">
        <p className="font-medium text-foreground text-sm">
          {t(
            state === null
              ? "found.first"
              : state === "no-network"
                ? "found.noNetwork"
                : "found.none",
          )}
        </p>
        <p className="mt-1">
          {t.rich("found.howTo", {
            path: (chunks) => (
              <span key="path" className="text-foreground">
                {chunks}
              </span>
            ),
            command: (chunks) => (
              <code key="command" className="whitespace-nowrap font-mono text-foreground">
                {chunks}
              </code>
            ),
          })}
        </p>
      </div>
    </div>
  );
}

function DeviceRow({
  name,
  detail,
  platformOs,
  quiet = false,
  end,
}: {
  readonly name: string;
  readonly detail: ReactNode;
  readonly platformOs?: string;
  readonly quiet?: boolean;
  readonly end?: ReactNode;
}) {
  return (
    <div className="flex min-h-15 items-center gap-3 px-4 py-3">
      <span
        aria-hidden
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted",
          quiet ? "text-muted-foreground" : "text-foreground",
        )}
      >
        <EnvironmentMachineIcon
          kind={inferEnvironmentMachineKind(platformOs, name)}
          className="size-4.5"
        />
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn("truncate font-medium text-sm", quiet && "text-muted-foreground")}>
          {name}
        </p>
        <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">{detail}</p>
      </div>
      {end}
    </div>
  );
}

/** A row that opens onto the ways to set the computer up. */
function SetUpRow({
  name,
  detail,
  platformOs,
  host,
  port = null,
  runsRyco = false,
  onEnterCode,
}: {
  readonly name: string;
  readonly detail: ReactNode;
  readonly platformOs?: string;
  readonly host: string;
  readonly port?: number | null;
  readonly runsRyco?: boolean;
  readonly onEnterCode: () => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const [open, setOpen] = useState(false);
  // Stays once it was opened, so that it can close and keeps what was typed.
  const [opened, setOpened] = useState(false);
  const regionId = useId();
  return (
    <>
      <DeviceRow
        name={name}
        detail={detail}
        {...(platformOs === undefined ? {} : { platformOs })}
        end={
          <Button
            size="sm"
            variant="outline"
            aria-expanded={open}
            aria-controls={regionId}
            aria-label={t(runsRyco ? "setup.howToLabel" : "setup.openLabel", { device: name })}
            onClick={() => {
              setOpened(true);
              setOpen((value) => !value);
            }}
          >
            {t(runsRyco ? "setup.howTo" : "setup.open")}
          </Button>
        }
      />
      <div id={regionId}>
        <DisclosureRegion open={open} className={HUB_DISCLOSURE_CLASS_NAME}>
          {opened ? (
            <SetUpOptions
              target={{ name, host, port }}
              runsRyco={runsRyco}
              onEnterCode={onEnterCode}
            />
          ) : null}
        </DisclosureRegion>
      </div>
    </>
  );
}

function OnTailscale({
  scan,
  network,
  onEnterCode,
}: {
  readonly scan: DesktopNearbyTailscaleScan | null;
  readonly network: NearbyNetwork;
  readonly onEnterCode: () => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const formatters = useLocaleFormatters();
  const known = useKnownDevices();
  if (scan === null || scan.state === "missing") return null;
  const { added, offered } = sortTailscaleDevices(scan.devices, known, network.devices);
  return (
    <section>
      <HubSectionHeading title={t("tailscale.title")} />
      {offered.length === 0 ? null : (
        <ul className={`${HUB_SURFACE_CLASS_NAME} divide-y divide-border/60 overflow-hidden`}>
          {offered.map((device) => (
            <li key={device.id}>
              {device.online ? (
                <SetUpRow
                  name={device.name}
                  detail={tailscaleDeviceDetail(t, device)}
                  platformOs={device.os}
                  host={device.host}
                  runsRyco={device.ryco !== null}
                  onEnterCode={onEnterCode}
                />
              ) : (
                <DeviceRow
                  quiet
                  name={device.name}
                  detail={tailscaleDeviceDetail(t, device)}
                  platformOs={device.os}
                  end={
                    <span className="shrink-0 text-muted-foreground text-xs">
                      {t("tailscale.offline")}
                    </span>
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-muted-foreground text-xs leading-relaxed first:mt-0">
        {scan.state === "stopped"
          ? t("tailscale.stopped")
          : added.length > 0
            ? t("tailscale.added", { count: added.length, devices: formatters.list(added) })
            : offered.length === 0
              ? t("tailscale.none")
              : null}
      </p>
    </section>
  );
}

/** Quieter than the rest: it is there for who works over SSH, and closed for everybody else. */
function FromSsh({
  network,
  tailscale,
  onEnterCode,
}: {
  readonly network: NearbyNetwork;
  readonly tailscale: DesktopNearbyTailscaleScan | null;
  readonly onEnterCode: () => void;
}) {
  const t = useTranslation(hubNearbyMessages);
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const known = useKnownDevices();
  const hosts = newSshHosts(useSshHosts(), known, [
    ...network.devices,
    ...(tailscale?.devices ?? []),
  ]);
  if (hosts.length === 0) return null;
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        className="flex items-center gap-1.5 rounded-md text-muted-foreground text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((value) => !value)}
      >
        <DisclosureChevron open={open} />
        {t("ssh.title", { count: hosts.length })}
      </button>
      <div id={regionId}>
        <DisclosureRegion open={open} className={HUB_DISCLOSURE_CLASS_NAME}>
          <ul
            className={`${HUB_SURFACE_CLASS_NAME} mt-3 divide-y divide-border/60 overflow-hidden`}
          >
            {hosts.map((host) => (
              <li key={`${host.alias}:${String(host.port)}`}>
                <SetUpRow
                  name={host.alias}
                  detail={t("ssh.source")}
                  host={host.alias}
                  port={host.port}
                  onEnterCode={onEnterCode}
                />
              </li>
            ))}
          </ul>
        </DisclosureRegion>
      </div>
    </section>
  );
}
