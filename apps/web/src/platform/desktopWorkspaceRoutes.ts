import type { DesktopBridge, EnvironmentId } from "@ryco/contracts";

import { createKnownEnvironment } from "@ryco/client-runtime/knownEnvironment";
import { HostedWsTransport } from "../rpc/wsTransport";
import { keepDesktopMachineDirectAccess } from "./desktopHubLinkedDirectAccess";
import {
  createDesktopHubLinkedRoutes,
  desktopHubRouteAnswers,
  foldHubLinkedDirectAccessOnce,
  keepDesktopHubRouteUpgraded,
  readmitDesktopHubRoute,
  subscribeDesktopHubPresence,
} from "./desktopHubLinkedRoutes";
import {
  DesktopWorkspaceIpcSocketFactory,
  type DesktopWorkspaceLiveRoute,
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
  readonly bridge: DesktopWorkspaceTransportBridge &
    Pick<DesktopBridge, "threadWindow" | "reportDesktopWorkspaceDirectRoute">;
  /** Drops what an earlier Desktop kept under a machine's direct id. */
  readonly forgetFolded: (environmentId: EnvironmentId) => Promise<void>;
  /** Starts a new attempt, if this connection is still the machine's; settles once it is ready. */
  readonly reconnect: () => Promise<void>;
}

/** How long a lost direct connection still counts as direct: a machine that restarts is back by then. */
const DIRECT_LOST_AFTER_MS = 30_000;

/** How long another way may take to open beside a connection that went silent. */
const OTHER_WAY_TIMEOUT_MS = 10_000;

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
  /** The silence (`silentSince`) in which the address of the live connection did not answer either. */
  let gone: number | null = null;
  let stopped = false;
  const socketFactory = new DesktopWorkspaceIpcSocketFactory(
    machine.environmentId,
    bridge,
    createDesktopHubLinkedRoutes(machine.environmentId, {
      onRefused: () => keepDesktopMachineDirectAccess(machine, { force: true }),
    }),
    {
      onLiveChange: () => {
        reportDirect(socketFactory.live);
        kept?.liveChanged();
      },
      onSilent: () => void silent().catch(() => undefined),
      subscribePresence: (listener) => subscribeDesktopHubPresence(machine.environmentId, listener),
    },
  );
  /**
   * Main ends the connections of machines the Hub reports offline. One that
   * runs directly does not need the Hub, so main hears which ones do.
   */
  let direct = false;
  let directLost: ReturnType<typeof setTimeout> | null = null;
  const setDirect = (next: boolean) => {
    if (directLost !== null) globalThis.clearTimeout(directLost);
    directLost = null;
    if (next === direct) return;
    direct = next;
    void bridge
      .reportDesktopWorkspaceDirectRoute?.({ environmentId: machine.environmentId, direct })
      .catch(() => undefined);
  };
  const reportDirect = (live: DesktopWorkspaceLiveRoute | null) => {
    if (live !== null) setDirect(live.routeKey !== "relay");
    else if (stopped) setDirect(false);
    else if (direct) {
      directLost ??= globalThis.setTimeout(() => setDirect(false), DIRECT_LOST_AFTER_MS);
    }
  };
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
  /**
   * A direct connection stopped making a sound. While its address answers, the
   * machine only takes its time. Otherwise the way there is gone, though nothing
   * closed: the connection moves once another way is open, so a machine that is
   * itself frozen keeps the one it has. Until then it is asked again and again;
   * an address that is back while the connection stays silent gets a new one.
   */
  const silent = async () => {
    const from = socketFactory.live;
    if (from === null || replacing > 0) return;
    const deadline = AbortSignal.timeout(OTHER_WAY_TIMEOUT_MS);
    const answers = await desktopHubRouteAnswers(machine.environmentId, from.routeKey, deadline);
    const since = socketFactory.silentSince;
    if (since === null || stopped) return;
    if (answers && gone !== since) {
      socketFactory.listenAgain();
      return;
    }
    gone = since;
    upgrading?.abort();
    const opened = await socketFactory.openOtherWay(deadline);
    readmitDesktopHubRoute(from.routeKey);
    if (opened && !stopped) reconnect();
    else if (socketFactory.silentSince !== null) socketFactory.listenAgain({ now: true });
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
        networkChanged: () => socketFactory.networkChanged(),
        directHeldUntil: () => socketFactory.directHeldUntil,
        withdrawDirectAccess: () => socketFactory.withdrawDirectAccess(),
        onRelay: (options) => keepDesktopMachineDirectAccess(machine, options),
        upgrade: (routeKey) => void upgrade(routeKey).catch(() => undefined),
        reconnect,
      });
    },
    stop: () => {
      stopped = true;
      setDirect(false);
      upgrading?.abort();
      kept?.stop();
    },
  };
}
