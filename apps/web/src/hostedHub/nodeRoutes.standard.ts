import { hostedOnly } from "./hostedOnly";

/**
 * Standard-build stand-in for `./nodeRoutes` (wired by `src/clientModeSeams.ts`).
 * A standard build keeps the router's own history, so no address ever carries a
 * node: the routed node stays the empty one, nobody is told of a change, and
 * everything that acts on the installed history answers that there is none, as
 * the real module does before one is installed. Installing it, and mapping
 * hosted addresses, are hosted-only. Signatures are pinned to the real module.
 */
type Hosted = typeof import("./nodeRoutes");

const NO_ROUTED_NODE: ReturnType<Hosted["getRoutedHostedNode"]> = {
  nodeId: null,
  malformed: false,
  logicalPathname: "/",
};
const nothing = () => undefined;

export const getRoutedHostedNode: Hosted["getRoutedHostedNode"] = () => NO_ROUTED_NODE;
export const subscribeRoutedHostedNode: Hosted["subscribeRoutedHostedNode"] = () => nothing;
export const getInstalledHostedNodeHistory: Hosted["getInstalledHostedNodeHistory"] = () => null;
export const enterHostedHomeRoute: Hosted["enterHostedHomeRoute"] = () => false;
export const adoptRoutedHostedNode: Hosted["adoptRoutedHostedNode"] = () => false;
export const leaveHostedNodeRouteToHubDirectory: Hosted["leaveHostedNodeRouteToHubDirectory"] =
  () => false;
export const dropHostedNodeRouteSegment: Hosted["dropHostedNodeRouteSegment"] = nothing;
export const clearHostedNodeRoute: Hosted["clearHostedNodeRoute"] = nothing;
export const resetHostedNodeRoutesForTests: Hosted["resetHostedNodeRoutesForTests"] = nothing;

export const installHostedNodeHistory: Hosted["installHostedNodeHistory"] = () =>
  hostedOnly("installHostedNodeHistory");
export const setHostedNodeRouteEnvironmentResolver: Hosted["setHostedNodeRouteEnvironmentResolver"] =
  () => hostedOnly("setHostedNodeRouteEnvironmentResolver");
export const setHostedNodeRouteDraftResolver: Hosted["setHostedNodeRouteDraftResolver"] = () =>
  hostedOnly("setHostedNodeRouteDraftResolver");
export const parseHostedNodeHref: Hosted["parseHostedNodeHref"] = () =>
  hostedOnly("parseHostedNodeHref");
export const buildHostedNodeHref: Hosted["buildHostedNodeHref"] = () =>
  hostedOnly("buildHostedNodeHref");
export const isHostedNodeScopedPathname: Hosted["isHostedNodeScopedPathname"] = () =>
  hostedOnly("isHostedNodeScopedPathname");
export const isValidHostedNodeRouteSegment: Hosted["isValidHostedNodeRouteSegment"] = () =>
  hostedOnly("isValidHostedNodeRouteSegment");
