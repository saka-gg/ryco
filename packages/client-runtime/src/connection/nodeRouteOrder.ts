import {
  DEFAULT_NODE_ROUTE_ORDER,
  type NodeRouteKind,
  type NodeRouteOrder,
} from "@ryco/contracts/node-routes";

/** A stored order, made whole: each kind once, the ones it does not name last. */
export function nodeRouteOrder(stored: NodeRouteOrder | undefined): ReadonlyArray<NodeRouteKind> {
  return [...new Set([...(stored ?? []), ...DEFAULT_NODE_ROUTE_ORDER])];
}
