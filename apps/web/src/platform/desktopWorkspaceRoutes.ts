import type { DesktopBridge, EnvironmentId } from "@ryco/contracts";

import { keepDesktopMachineDirectAccess } from "./desktopHubLinkedDirectAccess";
import {
  createDesktopHubLinkedRoutes,
  foldHubLinkedDirectAccessOnce,
  keepDesktopHubRouteUpgraded,
} from "./desktopHubLinkedRoutes";
import { DesktopWorkspaceIpcSocketFactory } from "./desktopWorkspaceSocket";

/**
 * How one connection to a Hub machine finds its way: each attempt walks the
 * machine's routes, a linked direct address that answers as the machine or the
 * relay Desktop main owns, and while it lives it moves to a better one
 * (`docs/environment-routes.md`). The machine keeps its Hub id either way.
 * Loaded with Desktop's first machine, never at boot.
 */
export function createDesktopWorkspaceRoutes(input: {
  readonly machine: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly bridge: DesktopBridge;
  /** Drops what an earlier Desktop kept under a machine's direct id. */
  readonly forgetFolded: (environmentId: EnvironmentId) => Promise<void>;
  /** Starts a new attempt, if this connection is still the machine's. */
  readonly reconnect: () => void;
}) {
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
  let stopped = false;
  const socketFactory = new DesktopWorkspaceIpcSocketFactory(
    machine.environmentId,
    bridge,
    createDesktopHubLinkedRoutes(machine.environmentId, {
      onRefused: () => keepDesktopMachineDirectAccess(machine, { force: true }),
    }),
    () => kept?.liveChanged(),
  );
  const upgrade = async (routeKey: string) => {
    const from = socketFactory.live;
    await socketFactory.whenQuiet();
    if (routeKey !== "relay" && !(await socketFactory.openUpgrade(routeKey))) return;
    // Lost, withdrawn or replaced meanwhile: nothing to upgrade.
    if (socketFactory.live?.connectedAt === from?.connectedAt) input.reconnect();
  };
  return {
    socketFactory,
    /** Once the connection is registered. */
    keep: () => {
      if (stopped) return;
      kept = keepDesktopHubRouteUpgraded({
        hubEnvironmentId: machine.environmentId,
        readActiveRouteKey: () => socketFactory.activeRoute,
        readLive: () => socketFactory.live,
        mayUpgrade: () => socketFactory.mayUpgrade,
        withdrawDirectAccess: () => socketFactory.withdrawDirectAccess(),
        onRelay: (options) => keepDesktopMachineDirectAccess(machine, options),
        upgrade: (routeKey) => void upgrade(routeKey).catch(() => undefined),
        reconnect: input.reconnect,
      });
    },
    stop: () => {
      stopped = true;
      kept?.stop();
    },
  };
}
