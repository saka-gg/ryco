import type { DesktopBridge, EnvironmentId } from "@ryco/contracts";

import { createKnownEnvironment } from "@ryco/client-runtime/knownEnvironment";
import { HostedWsTransport } from "../rpc/wsTransport";
import { keepDesktopMachineDirectAccess } from "./desktopHubLinkedDirectAccess";
import {
  createDesktopHubLinkedRoutes,
  foldHubLinkedDirectAccessOnce,
  keepDesktopHubRouteUpgraded,
} from "./desktopHubLinkedRoutes";
import {
  DesktopWorkspaceIpcSocketFactory,
  type DesktopWorkspaceTransportBridge,
} from "./desktopWorkspaceSocket";

/**
 * How one connection to a Hub machine finds its way: each attempt walks the
 * machine's routes, a linked direct address that answers as the machine or the
 * relay Desktop main owns, and while it lives it moves to a better one
 * (`docs/environment-routes.md`). The machine keeps its Hub id either way.
 * Loaded with Desktop's first machine, never at boot.
 */
export function createDesktopWorkspaceRoutes(input: DesktopWorkspaceRoutesInput) {
  const { environmentId, label } = input.machine;
  const { socketFactory, keep, stop } = createRouteWalk(input);
  const target = "desktop-workspace.invalid";
  return {
    knownEnvironment: {
      ...createKnownEnvironment({
        id: environmentId,
        label,
        source: "hub-hosted",
        target: { httpBaseUrl: `http://${target}`, wsBaseUrl: `ws://${target}` },
      }),
      environmentId,
    },
    transport: new HostedWsTransport(() => socketFactory.nextUrl(), {
      preserveSocketPath: true,
      webSocketConstructor: (url) => socketFactory.createSocket(url) as unknown as WebSocket,
      retryTransientErrors: false,
      ...socketFactory.lifecycleHandlers,
      onDispose: () => {
        stop();
        socketFactory.lifecycleHandlers.onDispose?.();
      },
      getConnectionLabel: () => label,
      getEnvironmentId: () => environmentId,
    }),
    /** Once the connection is registered. */
    keep,
  };
}

interface DesktopWorkspaceRoutesInput {
  readonly machine: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly bridge: DesktopWorkspaceTransportBridge & Pick<DesktopBridge, "threadWindow">;
  /** Drops what an earlier Desktop kept under a machine's direct id. */
  readonly forgetFolded: (environmentId: EnvironmentId) => Promise<void>;
  /** Starts a new attempt, if this connection is still the machine's; settles once it is ready. */
  readonly reconnect: () => Promise<void>;
}

/** The part that decides; exported for its tests. */
export function createRouteWalk(input: DesktopWorkspaceRoutesInput) {
  const { machine, bridge } = input;
  // Only the main window maintains direct-route credentials. A thread window
  // uses main's authenticated relay for the machine it was opened on.
  if (bridge.threadWindow) {
    return {
      socketFactory: new DesktopWorkspaceIpcSocketFactory(machine.environmentId, bridge),
      keep: () => undefined,
      stop: () => undefined,
    };
  }
  // Hub-linked direct access is a route of its Hub machine now, not a second environment.
  void foldHubLinkedDirectAccessOnce(input.forgetFolded).catch(() => undefined);
  let kept: ReturnType<typeof keepDesktopHubRouteUpgraded> | null = null;
  /** New attempts under way: the transport answers a second one with the first. */
  let replacing = 0;
  let upgrading: AbortController | null = null;
  let stopped = false;
  const socketFactory = new DesktopWorkspaceIpcSocketFactory(
    machine.environmentId,
    bridge,
    createDesktopHubLinkedRoutes(machine.environmentId, {
      onRefused: () => keepDesktopMachineDirectAccess(machine, { force: true }),
    }),
    () => kept?.liveChanged(),
  );
  const reconnect = () => {
    replacing += 1;
    void input
      .reconnect()
      .catch(() => undefined)
      .then(() => {
        replacing -= 1;
        kept?.liveChanged();
      });
  };
  const upgrade = async (routeKey: string) => {
    upgrading?.abort();
    const own = new AbortController();
    upgrading = own;
    const from = socketFactory.live;
    await socketFactory.whenQuiet();
    if (own.signal.aborted) return;
    if (routeKey !== "relay" && !(await socketFactory.openUpgrade(routeKey, own.signal))) return;
    // Lost, withdrawn or replaced meanwhile, or no longer wanted: nothing to upgrade.
    if (own.signal.aborted || socketFactory.live?.connectedAt !== from?.connectedAt) return;
    reconnect();
  };
  return {
    socketFactory,
    keep: () => {
      if (stopped) return;
      kept = keepDesktopHubRouteUpgraded({
        hubEnvironmentId: machine.environmentId,
        readActiveRouteKey: () => socketFactory.activeRoute,
        readLive: () => socketFactory.live,
        mayUpgrade: () => replacing === 0 && socketFactory.mayUpgrade,
        routesChanged: () => {
          upgrading?.abort();
          socketFactory.routesChanged();
        },
        withdrawDirectAccess: () => socketFactory.withdrawDirectAccess(),
        onRelay: (options) => keepDesktopMachineDirectAccess(machine, options),
        upgrade: (routeKey) => void upgrade(routeKey).catch(() => undefined),
        reconnect,
      });
    },
    stop: () => {
      stopped = true;
      upgrading?.abort();
      kept?.stop();
    },
  };
}
