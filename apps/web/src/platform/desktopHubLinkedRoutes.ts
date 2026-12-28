import type { EnvironmentId } from "@ryco/contracts";
import {
  BETTER_ROUTE_CHECK_INTERVAL_MS,
  RELAY_ROUTE,
  createEnvironmentRouteUpgrader,
  environmentRouteKey,
  environmentRouteKind,
  routeCheckAccepted,
  type BetterRouteTrigger,
} from "@ryco/client-runtime/connection";
import { createHubLinkedRoutes } from "@ryco/client-runtime/connection/hubLinkedRoutes";
import {
  nodeRouteOrder,
  publishNodeConnection,
  type NodeRouteStatus,
} from "@ryco/client-runtime/state/nodeRoutes";

import {
  fetchRemoteEnvironmentDescriptor,
  isRemoteEnvironmentAuthHttpError,
  resolveRemoteWebSocketConnectionUrl,
} from "../environments/remote/api";
import { requestWebDirectRouteIdentityProof } from "./directRouteIdentityRequest";
import {
  listLinkedDirectRecords,
  readSavedEnvironmentBearerToken,
  removeSavedEnvironmentBearerToken,
  useSavedEnvironmentRegistryStore,
  waitForSavedEnvironmentRegistryHydration,
  type SavedEnvironmentRecord,
} from "../environments/runtime/catalog";
import { addClientSettingsListener, getClientSettingsSnapshot } from "../hooks/clientSettingsStore";
import { haltDesktopLinking } from "./desktopHubLinkedDirectAccess";
import { readDesktopWorkspaceState, subscribeDesktopWorkspaceState } from "./desktopWorkspace";
import {
  openDirectSocket,
  type DesktopWorkspaceActiveRoute,
  type DesktopWorkspaceDirectRoutes,
  type DesktopWorkspaceLiveRoute,
} from "./desktopWorkspaceSocket";
import {
  canPinLocalNetworkCertificates,
  forgetLocalNetworkCertificates,
  pinLocalNetworkCertificates,
} from "./localNetworkCertificates";

/**
 * Desktop's routes to a Hub machine (`docs/environment-routes.md`, phase 2).
 *
 * The machine stays one environment under its Hub id. Its linked direct access
 * (a saved record carrying `hubLink`) is a route of that environment, never an
 * environment of its own: each connection attempt to the machine walks those
 * addresses first (`@ryco/client-runtime/connection/hubLinkedRoutes`, shared
 * with the phone) and takes the best one that answers as the machine and
 * proves its identity key, with the linked bearer. Otherwise the relay, which
 * the Electron workspace transport owns as before. Addresses that refused the
 * bearer or the proof stay out until their link changes
 * (`requestDesktopHubRouteCheck`), never on a timer: trying one again would
 * only drop a healthy relay connection for the same refusal.
 */
/** Which way the person wants this machine reached first. */
export function desktopNodeRouteOrder(hubEnvironmentId: EnvironmentId) {
  const settings = getClientSettingsSnapshot();
  return nodeRouteOrder(
    settings.nodeRouteOrderByEnvironment?.[hubEnvironmentId] ?? settings.nodeRouteOrder,
  );
}

const linkedRoutes = createHubLinkedRoutes<WebSocket>({
  openSocket: openDirectSocket,
  readOrder: desktopNodeRouteOrder,
  // A desktop build without the hook leaves the machine's local network addresses out.
  ...(canPinLocalNetworkCertificates() ? { pinCertificates: pinLocalNetworkCertificates } : {}),
  listLinkedRecords: listLinkedDirectRecords,
  readBearerToken: readSavedEnvironmentBearerToken,
  fetchDescriptorId: async (httpBaseUrl, signal) =>
    (await fetchRemoteEnvironmentDescriptor({ httpBaseUrl, signal })).environmentId,
  requestProof: requestWebDirectRouteIdentityProof,
  socketUrl: ({ route, bearerToken, signal }) =>
    resolveRemoteWebSocketConnectionUrl({
      wsBaseUrl: route.wsBaseUrl,
      httpBaseUrl: route.httpBaseUrl,
      bearerToken,
      signal,
    }),
  isBearerRefused: isRemoteEnvironmentAuthHttpError,
});

/** The route walk each attempt to `hubEnvironmentId` makes before falling back to the relay. */
export function createDesktopHubLinkedRoutes(
  hubEnvironmentId: EnvironmentId,
  options?: {
    /** The node refused the linked bearer or the identity proof: link again over the relay. */
    readonly onRefused?: () => void;
  },
): DesktopWorkspaceDirectRoutes {
  return {
    resolve: async (signal, resolveOptions) => {
      const attempt = await linkedRoutes.resolve(hubEnvironmentId, signal, options?.onRefused, {
        relayFailed: resolveOptions?.relayFailed === true,
      });
      return attempt?.socket === undefined
        ? null
        : { routeKey: attempt.routeKey, url: attempt.url, socket: attempt.socket };
    },
  };
}

/** Whether the Hub reaches the machine, whatever other way this app has to it. */
const isOnHub = (hubEnvironmentId: EnvironmentId): boolean =>
  readDesktopWorkspaceState().machines.some(
    (machine) =>
      machine.environmentId === hubEnvironmentId && machine.online && machine.offHub !== true,
  );

/** Calls `listener` each time the Hub sees the machine come back. */
export function subscribeDesktopHubPresence(
  hubEnvironmentId: EnvironmentId,
  listener: () => void,
): () => void {
  let online = isOnHub(hubEnvironmentId);
  return subscribeDesktopWorkspaceState(() => {
    const was = online;
    online = isOnHub(hubEnvironmentId);
    if (online && !was) listener();
  });
}

/** Whether the machine still answers at a direct route it is connected over, as itself. */
export async function desktopHubRouteAnswers(
  hubEnvironmentId: EnvironmentId,
  routeKey: DesktopWorkspaceActiveRoute,
  signal: AbortSignal,
): Promise<boolean> {
  const route = linkedRoutes
    .routesFor(hubEnvironmentId)
    .find((candidate) => environmentRouteKey(candidate) === routeKey);
  if (route === undefined) return false;
  const result = (await linkedRoutes.checkRoutes([route], signal)).get(routeKey);
  return result !== undefined && routeCheckAccepted(route, result);
}

/** A route in use went silent, and the way from it was decided: a later attempt may try it again. */
export function readmitDesktopHubRoute(routeKey: DesktopWorkspaceActiveRoute): void {
  linkedRoutes.clearUnanswered(routeKey);
}

const routeChecksByHubId = new Map<
  string,
  { readonly check: () => void; readonly withdraw: () => void }
>();

/**
 * Keep a Hub machine's connection on its best route: check better routes
 * every minute while the window is shown, when the network comes back, when
 * the window is shown again and when the person reorders the ways to it, and
 * start a new attempt when one answers. Meanwhile it publishes how the machine
 * is reached (`state/nodeRoutes`).
 */
export function keepDesktopHubRouteUpgraded(input: {
  readonly hubEnvironmentId: EnvironmentId;
  readonly readActiveRouteKey: () => string | null;
  /**
   * Whether a live connection may move now. False while it is being replaced,
   * and once the relay refused the machine: no route may go around that.
   */
  readonly mayUpgrade: () => boolean;
  /** The routes changed: an upgrade under way was for the old ones. */
  readonly routesChanged: () => void;
  /** This app is on another network: a direct route that just failed may work again. */
  readonly networkChanged?: () => void;
  /** Until when no direct route is tried, because one was just lost. */
  readonly directHeldUntil?: () => number;
  /** Move a working connection to the better route that just answered, a direct one or the relay. */
  readonly upgrade: (routeKey: DesktopWorkspaceActiveRoute) => void;
  /** Leave the connection's route now: it was withdrawn. */
  readonly reconnect: () => void;
  /** Immediately discard any selected or pending direct attempt when its access is removed. */
  readonly withdrawDirectAccess: () => boolean;
  /**
   * Each check while on the relay: the link is made, renewed or brought up to
   * date there. `fresh`: the relay just connected, or the network changed.
   */
  readonly onRelay?: (options: { readonly fresh: boolean }) => void;
  readonly readLive: () => DesktopWorkspaceLiveRoute | null;
}): {
  /** The open connection changed, or may move again. */
  readonly liveChanged: () => void;
  readonly stop: () => void;
} {
  const { hubEnvironmentId } = input;
  const publish = () => {
    publishNodeConnection(
      hubEnvironmentId,
      desktopNodeConnection(hubEnvironmentId, input.readLive()),
    );
  };
  const makeUpgrader = () =>
    createEnvironmentRouteUpgrader({
      readRoutes: () => [...linkedRoutes.routesFor(input.hubEnvironmentId), RELAY_ROUTE],
      readActiveRouteKey: input.readActiveRouteKey,
      readOrder: () => desktopNodeRouteOrder(hubEnvironmentId),
      checkRoutes: async (routes, signal) => {
        const results = await linkedRoutes.checkRoutes(routes, signal);
        publish();
        return results;
      },
      reconnect: (target) => {
        if (!input.mayUpgrade()) return;
        // Its route is gone: the next attempt walks the ones there are.
        if (target === null) input.reconnect();
        else input.upgrade(environmentRouteKey(target));
      },
      nowMs: () => Date.now(),
    });
  let upgrader = makeUpgrader();
  /** The routes changed while no connection could move: checked as soon as one can. */
  let owed = false;
  const trigger = (reason: BetterRouteTrigger) => {
    if (reason === "network-changed" || reason === "routes-changed") linkedRoutes.clearUnanswered();
    if (reason === "routes-changed") input.routesChanged();
    if (reason === "network-changed") input.networkChanged?.();
    if (input.readLive()?.routeKey === environmentRouteKey(RELAY_ROUTE)) {
      input.onRelay?.({ fresh: reason === "network-changed" });
    }
    // A hidden window (minimized, closed to the Dock) gains nothing from a better route until
    // it is shown, which checks at once; meanwhile a linked address that does not answer (a home
    // LAN while away) would be probed every minute. The link's renewal above still rides on it.
    if (reason === "interval" && globalThis.document?.visibilityState === "hidden") return;
    if (input.mayUpgrade()) upgrader.trigger(reason);
    else if (reason === "routes-changed") owed = true;
  };
  const interval = globalThis.setInterval(
    () => trigger("interval"),
    BETTER_ROUTE_CHECK_INTERVAL_MS,
  );
  const onOnline = () => trigger("network-changed");
  const onVisible = () => {
    if (globalThis.document?.visibilityState === "visible") trigger("resume");
  };
  globalThis.addEventListener?.("online", onOnline);
  globalThis.document?.addEventListener("visibilitychange", onVisible);
  let order = desktopNodeRouteOrder(hubEnvironmentId).join();
  const unsubscribeSettings = addClientSettingsListener(() => {
    const next = desktopNodeRouteOrder(hubEnvironmentId).join();
    if (next === order) return;
    order = next;
    publish();
    trigger("routes-changed");
  });
  // Whether the Hub can reach the machine is the directory's to say.
  const unsubscribeWorkspace = subscribeDesktopWorkspaceState(publish);
  let openedAt: number | null = null;
  // The wait after a lost direct connection rarely ends with the minute: look once when it does.
  let held: ReturnType<typeof setTimeout> | undefined;
  const checkOnceReleased = () => {
    globalThis.clearTimeout(held);
    const wait = (input.directHeldUntil?.() ?? 0) - Date.now();
    if (wait <= 0) return;
    held = globalThis.setTimeout(() => {
      if (globalThis.document?.visibilityState !== "hidden") trigger("resume");
    }, wait);
  };
  const liveChanged = () => {
    publish();
    const live = input.readLive();
    if (live !== null && live.connectedAt !== openedAt) {
      upgrader.landed();
      if (live.routeKey === environmentRouteKey(RELAY_ROUTE)) {
        input.onRelay?.({ fresh: true });
        checkOnceReleased();
      }
    }
    openedAt = live?.connectedAt ?? null;
    if (live === null || !owed || !input.mayUpgrade()) return;
    owed = false;
    trigger("routes-changed");
  };
  liveChanged();
  const checks = {
    check: () => {
      publish();
      trigger("routes-changed");
    },
    withdraw: () => {
      // A late optional probe must not replace a healthy relay for a removed route.
      upgrader.dispose();
      upgrader = makeUpgrader();
      input.routesChanged();
      if (input.withdrawDirectAccess()) input.reconnect();
      else trigger("routes-changed");
      publish();
    },
  };
  routeChecksByHubId.set(input.hubEnvironmentId, checks);
  return {
    liveChanged,
    stop: () => {
      globalThis.clearInterval(interval);
      globalThis.clearTimeout(held);
      globalThis.removeEventListener?.("online", onOnline);
      globalThis.document?.removeEventListener("visibilitychange", onVisible);
      unsubscribeSettings();
      unsubscribeWorkspace();
      if (routeChecksByHubId.get(input.hubEnvironmentId) === checks) {
        routeChecksByHubId.delete(input.hubEnvironmentId);
        publishNodeConnection(hubEnvironmentId, null);
      }
      upgrader.dispose();
    },
  };
}

/** How the machine is reached, and how else it could be, in the person's order. */
function desktopNodeConnection(
  hubEnvironmentId: EnvironmentId,
  live: DesktopWorkspaceLiveRoute | null,
) {
  const order = desktopNodeRouteOrder(hubEnvironmentId);
  const online = isOnHub(hubEnvironmentId);
  const overHub = live?.routeKey === environmentRouteKey(RELAY_ROUTE);
  const hub: NodeRouteStatus = {
    kind: "hub",
    address: null,
    state: overHub ? "in-use" : online ? "available" : "unreachable",
    checkedAt: null,
  };
  const direct = linkedRoutes
    .statusFor(hubEnvironmentId)
    .map(({ route, state, checkedAt }): NodeRouteStatus => ({
      kind: environmentRouteKind(route),
      address: new URL(route.httpBaseUrl).host,
      state: live?.routeKey === environmentRouteKey(route) ? "in-use" : state,
      checkedAt,
    }));
  const routes = [...direct, hub].toSorted(
    (left, right) => order.indexOf(left.kind) - order.indexOf(right.kind),
  );
  return {
    routes,
    inUse: routes.find((route) => route.state === "in-use")?.kind ?? null,
    connectedAt: live?.connectedAt ?? null,
    roundTripMs: live?.roundTripMs ?? null,
  };
}

/** A machine's routes changed (linked, renewed, removed): check them now. */
export function requestDesktopHubRouteCheck(hubEnvironmentId: string): void {
  linkedRoutes.clearRefusals(hubEnvironmentId);
  routeChecksByHubId.get(hubEnvironmentId)?.check();
}

/**
 * Forget Hub-linked direct access: one Hub machine's (Remove direct access),
 * or every machine's (Hub sign-out or account change). Records and their
 * bearers go; the machines' connections leave any direct route they were on.
 */
export async function forgetDesktopHubLinkedDirectAccess(hubEnvironmentId?: string): Promise<void> {
  const linkingHalted = await haltDesktopLinking();
  const hubs = new Set<string>();
  const removed: EnvironmentId[] = [];
  for (const record of listLinkedDirectRecords()) {
    const hub = record.hubLink?.hubEnvironmentId;
    if (hub === undefined || (hubEnvironmentId !== undefined && hub !== hubEnvironmentId)) continue;
    hubs.add(hub);
    useSavedEnvironmentRegistryStore.getState().remove(record.environmentId);
    linkedRoutes.forgetRecord(record);
    removed.push(record.environmentId);
  }
  // Invalidate all affected attempts before yielding to asynchronous bearer deletion.
  // Optional route promotion, including its OPEN gate, is deliberately separate.
  for (const hub of hubs) routeChecksByHubId.get(hub)?.withdraw();
  void forgetLocalNetworkCertificates().catch(() => undefined);
  await Promise.all(
    removed.map((id) => removeSavedEnvironmentBearerToken(id).catch(() => undefined)),
  );
  linkingHalted();
}

type ForgetFoldedEnvironment = (environmentId: EnvironmentId) => Promise<void>;

/**
 * A link was made or renewed: it replaces an older link of the same Hub
 * machine under another direct id (the node was reinstalled), drops what this
 * client held under the direct id, and the machine's connection checks its
 * routes now.
 */
export async function adoptHubLinkedDirectAccess(
  record: SavedEnvironmentRecord,
  forgetFolded: ForgetFoldedEnvironment,
): Promise<void> {
  const hubEnvironmentId = record.hubLink?.hubEnvironmentId;
  if (hubEnvironmentId === undefined) return;
  for (const stale of listLinkedDirectRecords()) {
    if (
      stale.environmentId === record.environmentId ||
      stale.hubLink?.hubEnvironmentId !== hubEnvironmentId
    ) {
      continue;
    }
    useSavedEnvironmentRegistryStore.getState().remove(stale.environmentId);
    await removeSavedEnvironmentBearerToken(stale.environmentId).catch(() => undefined);
  }
  await forgetFolded(record.environmentId);
  requestDesktopHubRouteCheck(hubEnvironmentId);
}

let folded: Promise<void> | null = null;

/**
 * Once per run, after the saved registry loaded: a Desktop that linked a
 * machine before routes existed kept it as a second environment. Its data
 * under the direct id goes, and only the newest link per Hub machine stays.
 */
export function foldHubLinkedDirectAccessOnce(
  forgetFolded: ForgetFoldedEnvironment,
): Promise<void> {
  folded ??= (async () => {
    await waitForSavedEnvironmentRegistryHydration();
    const newestByHub = new Map<string, SavedEnvironmentRecord>();
    for (const record of listLinkedDirectRecords()) {
      const hub = record.hubLink?.hubEnvironmentId;
      if (hub === undefined) continue;
      const kept = newestByHub.get(hub);
      if (kept === undefined || (record.hubLink?.linkedAt ?? "") > (kept.hubLink?.linkedAt ?? "")) {
        newestByHub.set(hub, record);
      }
    }
    for (const record of listLinkedDirectRecords()) {
      await forgetFolded(record.environmentId);
      const hub = record.hubLink?.hubEnvironmentId;
      if (hub !== undefined && newestByHub.get(hub) !== record) {
        useSavedEnvironmentRegistryStore.getState().remove(record.environmentId);
        await removeSavedEnvironmentBearerToken(record.environmentId).catch(() => undefined);
      }
    }
  })();
  return folded;
}
