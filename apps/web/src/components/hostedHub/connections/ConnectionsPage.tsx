import { nodeRouteOrder, useNodeRoutesStore } from "@ryco/client-runtime/state/nodeRoutes";
import type { EnvironmentId } from "@ryco/contracts";
import { MonitorUpIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../../environments/primary";
import { refreshHubDirectory, useHubDirectoryState } from "../../../hostedHub/hubDirectory";
import { openHubPage } from "../../../hostedHub/hubNavigation";
import type { HostedHubNode } from "../../../hostedHub/types";
import { updateClientNodeRouteOrder } from "../../../hooks/nodeRouteSettings";
import {
  updateClientHubOnlyEnvironment,
  useSettings,
  useUpdateSettings,
} from "../../../hooks/useSettings";
import { preloadableLazy, useLazyComponentReady } from "../../../lib/preloadableLazy";
import {
  linkDesktopMachineDirectAccess,
  unlinkDesktopMachineDirectAccess,
} from "../../../platform/desktopHubLinkedDirectAccess";
import { useDesktopWorkspaceState } from "../../../platform/desktopWorkspace";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import { Skeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { sortNodes } from "../HostedNodeDisplay.logic";
import { HubEntrance, useHubEntrance } from "../shell/HubMotion";
import { HubPage } from "../shell/HubPage";
import { HubPageFrame } from "../shell/HubPageFrame";
import { HUB_SURFACE_CLASS_NAME, HubSectionHeading } from "../shell/HubSection";
import { ConnectionMap, type MapDevice } from "./ConnectionMap";
import { deviceLineState, sameOrder } from "./connections.logic";
import { RouteOrderList } from "./RouteOrderList";

/** The links load their own chunk: they bring the dialog that makes one. */
const LazyDeviceLinks = preloadableLazy(() =>
  import("./DeviceLinks").then((module) => module.DeviceLinks),
);

/**
 * How this computer reaches the account's other devices, which way it tries
 * first, and how the devices reach each other (`docs/environment-routes.md`).
 */
export function ConnectionsPage() {
  const { nodes, status } = useHubDirectoryState();
  const { machines } = useDesktopWorkspaceState();
  const connections = useNodeRoutesStore((state) => state.byEnvironmentId);
  const thisDeviceId = usePrimaryEnvironmentId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const linksReady = useLazyComponentReady(LazyDeviceLinks, true);
  const present = sortNodes(nodes.filter((node) => node.revokedAt === null));
  const computer = present.find((node) => node.environmentId === thisDeviceId) ?? null;
  const devices = present
    .filter((node) => node !== computer)
    .map((node): MapDevice => {
      const connection = connections[node.environmentId] ?? null;
      const machine = machines.find((entry) => entry.environmentId === node.environmentId);
      return {
        node,
        connection,
        state: deviceLineState({
          online: node.presence.online,
          connection,
          machineState: machine?.connectionState ?? null,
        }),
      };
    });
  const selected = devices.find((device) => device.node.id === selectedId) ?? null;
  const loading = status === "loading" && nodes.length === 0;
  const entering = useHubEntrance("connections", !loading);

  return (
    <HubPageFrame current="connections">
      <HubPage
        title="Connections"
        description="How this computer reaches your other devices, and which way it tries first."
      >
        {loading ? (
          <Skeleton className="h-60 w-full rounded-2xl" />
        ) : devices.length === 0 ? (
          <NoOtherDevices />
        ) : (
          <div className="space-y-10">
            <HubEntrance index={0} active={entering}>
              <ConnectionMap
                computer={{ label: computer?.label ?? "This computer", node: computer }}
                devices={devices}
                selectedId={selected?.node.id ?? null}
                onSelect={setSelectedId}
              />
            </HubEntrance>
            <HubEntrance index={1} active={entering}>
              {selected ? (
                <DeviceWays
                  key={selected.node.id}
                  device={selected}
                  onClose={() => setSelectedId(null)}
                />
              ) : (
                <GeneralOrder />
              )}
            </HubEntrance>
            <HubEntrance index={2} active={entering}>
              {linksReady ? <LazyDeviceLinks /> : null}
            </HubEntrance>
            <HubEntrance index={3} active={entering}>
              <ThisComputer />
            </HubEntrance>
          </div>
        )}
      </HubPage>
    </HubPageFrame>
  );
}

function GeneralOrder() {
  const stored = useSettings((settings) => settings.nodeRouteOrder);
  const order = nodeRouteOrder(stored);
  const changed = !sameOrder(order, nodeRouteOrder(undefined));
  return (
    <section>
      <HubSectionHeading
        title="Which way first"
        actions={
          changed ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => updateClientNodeRouteOrder(null, null)}
            >
              Reset
            </Button>
          ) : null
        }
      />
      <RouteOrderList
        label="Order in which the ways to a device are tried"
        order={order}
        onChange={(next) => updateClientNodeRouteOrder(next, null)}
      />
      <p className="mt-3 text-muted-foreground text-xs leading-relaxed">
        The first way that answers is used, and a better one takes over once it does. Choose a
        device above to give it an order of its own.
      </p>
    </section>
  );
}

/** One device: every way to it as it is now, its own order, and whether only the Hub may be used. */
function DeviceWays({
  device,
  onClose,
}: {
  readonly device: MapDevice;
  readonly onClose: () => void;
}) {
  const { node, connection } = device;
  const general = useSettings((settings) => settings.nodeRouteOrder);
  const own = useSettings(
    (settings) => settings.nodeRouteOrderByEnvironment?.[node.environmentId as EnvironmentId],
  );
  const hubOnly = useSettings(
    (settings) => settings.hubOnlyEnvironmentIds?.includes(node.environmentId) === true,
  );
  return (
    <section className="settings-subsections-enter" aria-label={`Ways to ${node.label}`}>
      <HubSectionHeading
        title={<span className="truncate">Ways to {node.label}</span>}
        actions={
          <>
            {own ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => updateClientNodeRouteOrder(null, node.environmentId)}
              >
                Use the general order
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Close the ways to ${node.label}`}
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          </>
        }
      />
      <RouteOrderList
        label={`Order in which the ways to ${node.label} are tried`}
        order={nodeRouteOrder(own ?? general)}
        connection={connection}
        disabled={hubOnly}
        onChange={(next) => updateClientNodeRouteOrder(next, node.environmentId)}
      />
      <div className={`${HUB_SURFACE_CLASS_NAME} mt-3`}>
        <HubOnlySwitch node={node} hubOnly={hubOnly} />
      </div>
    </section>
  );
}

function HubOnlySwitch({
  node,
  hubOnly,
}: {
  readonly node: HostedHubNode;
  readonly hubOnly: boolean;
}) {
  const change = (only: boolean) => {
    updateClientHubOnlyEnvironment(node.environmentId, only);
    // The connection follows at once; what it does not reach now it does the next time.
    void (
      only
        ? unlinkDesktopMachineDirectAccess(node.environmentId)
        : linkDesktopMachineDirectAccess({ environmentId: node.environmentId, label: node.label })
    ).catch(() => undefined);
  };
  return (
    <SwitchRow
      title="Only through the Hub"
      description={`Never connect to ${node.label} directly from this app.`}
      checked={hubOnly}
      onChange={change}
    />
  );
}

function ThisComputer() {
  const allowed = useSettings((settings) => settings.localNetworkConnections);
  const { updateSettings } = useUpdateSettings();
  return (
    <section>
      <HubSectionHeading title="This computer" />
      <div className={HUB_SURFACE_CLASS_NAME}>
        <SwitchRow
          title="Let your other devices connect over the local network"
          description="Encrypted, and only for devices of your account. Off, they reach this computer over Tailscale or the Hub."
          checked={allowed}
          onChange={(localNetworkConnections) => updateSettings({ localNetworkConnections })}
        />
      </div>
    </section>
  );
}

function SwitchRow({
  title,
  description,
  checked,
  onChange,
}: {
  readonly title: string;
  readonly description: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-6 px-4 py-3.5">
      <span className="min-w-0">
        <span className="block font-medium text-sm">{title}</span>
        <span className="mt-0.5 block text-muted-foreground text-xs leading-relaxed">
          {description}
        </span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function NoOtherDevices() {
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorUpIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Nothing to connect to yet</EmptyTitle>
        <EmptyDescription>
          Add another device to your account and it appears here, with the way this computer reaches
          it.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => openHubPage("add-device")}>
          <MonitorUpIcon aria-hidden /> Add device
        </Button>
        <Button variant="ghost" onClick={() => void refreshHubDirectory()}>
          Look again
        </Button>
      </EmptyContent>
    </Empty>
  );
}
