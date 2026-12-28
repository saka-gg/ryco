/**
 * The ways one device reaches another (`docs/environment-routes.md`), as a person names them.
 *
 * @module nodeRoutes
 */
import * as Schema from "effect/Schema";

/** The local network, Tailscale, a public address, or the Hub's relay. */
export const NODE_ROUTE_KINDS = ["lan", "tailscale", "public", "hub"] as const;
export const NodeRouteKind = Schema.Literals(NODE_ROUTE_KINDS);
export type NodeRouteKind = typeof NodeRouteKind.Type;

/** Nearest first: the first one that answers is used. */
export const DEFAULT_NODE_ROUTE_ORDER: ReadonlyArray<NodeRouteKind> = NODE_ROUTE_KINDS;

/**
 * Which way to try first, as a person ordered them. Read through `nodeRouteOrder` (client runtime),
 * which appends the kinds a stored order does not name.
 */
export const NodeRouteOrder = Schema.Array(NodeRouteKind);
export type NodeRouteOrder = typeof NodeRouteOrder.Type;
