import type { DesktopDiscoveredSshHost } from "@ryco/contracts";
import type {
  DesktopNearbyDevices,
  DesktopNearbyNetworkDevice,
  DesktopNearbyNetworkScan,
  DesktopNearbyTailscaleScan,
} from "@ryco/contracts/desktop-nearby-devices";
import { useEffect, useMemo, useState } from "react";

import { useSavedEnvironmentRegistryStore } from "../../../environments/runtime";
import { useHubDirectoryState } from "../../../hostedHub/hubDirectory";
import { createVisibilityAwarePoller } from "../../../lib/visibilityPolling";
import { webAppLifecycle } from "../../../platform/appLifecycle";
import { wasJustAdded } from "./nearbyAdding";
import type { KnownDevices } from "./nearbyDevices.logic";

/** Between two looks at the network; one look takes about a second. */
const NETWORK_POLL_MS = 2_500;
const TAILSCALE_POLL_MS = 30_000;
/** A device that missed so many looks in a row is gone. */
const MISSED_LOOKS = 3;

export interface NearbyNetwork {
  /** `null` until the first look is over. */
  readonly state: DesktopNearbyNetworkScan["state"] | null;
  readonly devices: ReadonlyArray<DesktopNearbyNetworkDevice>;
}

interface Seen {
  readonly device: DesktopNearbyNetworkDevice;
  readonly missed: number;
}

/** What is there now, with a device that missed a look or two still in its place. */
export function afterLook(
  before: ReadonlyArray<Seen>,
  devices: ReadonlyArray<DesktopNearbyNetworkDevice>,
): ReadonlyArray<Seen> {
  const now = new Map(devices.map((device) => [device.id, device]));
  const kept = before.flatMap(({ device, missed }): ReadonlyArray<Seen> => {
    const again = now.get(device.id);
    now.delete(device.id);
    if (again !== undefined) return [{ device: again, missed: 0 }];
    return missed + 1 < MISSED_LOOKS ? [{ device, missed: missed + 1 }] : [];
  });
  return [...kept, ...[...now.values()].map((device) => ({ device, missed: 0 }))];
}

/** Looks at the local network for as long as the page that calls it is shown. */
export function useNearbyNetwork(bridge: DesktopNearbyDevices): NearbyNetwork {
  const [state, setState] = useState<NearbyNetwork["state"]>(null);
  const [seen, setSeen] = useState<ReadonlyArray<Seen>>([]);
  useEffect(() => {
    let current = true;
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: async () => {
        const scan = await bridge.scanNetwork().catch(() => null);
        if (!current || scan === null) return;
        setState(scan.state);
        const devices = scan.devices.filter((device) => !wasJustAdded(device.id));
        setSeen((before) => afterLook(before, devices));
      },
      resolveDelayMs: () => NETWORK_POLL_MS,
      runImmediately: true,
    });
    return () => {
      current = false;
      poller.stop();
    };
  }, [bridge]);
  return useMemo(() => ({ state, devices: seen.map(({ device }) => device) }), [seen, state]);
}

/** The person's computers on Tailscale; `null` until they were read once. */
export function useTailscaleDevices(
  bridge: DesktopNearbyDevices,
): DesktopNearbyTailscaleScan | null {
  const [scan, setScan] = useState<DesktopNearbyTailscaleScan | null>(null);
  useEffect(() => {
    let current = true;
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: async () => {
        const read = await bridge.scanTailscale().catch(() => null);
        if (current && read !== null) setScan(read);
      },
      resolveDelayMs: () => TAILSCALE_POLL_MS,
      runImmediately: true,
    });
    return () => {
      current = false;
      poller.stop();
    };
  }, [bridge]);
  return scan;
}

const NO_HOSTS: ReadonlyArray<DesktopDiscoveredSshHost> = [];

export function useSshHosts(): ReadonlyArray<DesktopDiscoveredSshHost> {
  const [hosts, setHosts] = useState(NO_HOSTS);
  useEffect(() => {
    let current = true;
    void window.desktopBridge
      ?.discoverSshHosts()
      .then((found) => {
        if (current) setHosts(found);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return hosts;
}

export function useKnownDevices(): KnownDevices {
  const { nodes } = useHubDirectoryState();
  const linked = useSavedEnvironmentRegistryStore((state) => state.linkedById);
  return useMemo(
    () => ({
      nodes: nodes.filter((node) => node.revokedAt === null),
      ownIds: new Set(Object.keys(linked)),
    }),
    [linked, nodes],
  );
}
