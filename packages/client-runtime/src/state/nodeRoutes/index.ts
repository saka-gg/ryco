/**
 * How this app reaches each device right now, for the surfaces that show it
 * (`docs/environment-routes.md`). The connection layer writes it; nothing here
 * connects or chooses anything.
 */
import type { EnvironmentId } from "@ryco/contracts";
import {
  DEFAULT_NODE_ROUTE_ORDER,
  type NodeRouteKind,
  type NodeRouteOrder,
} from "@ryco/contracts/node-routes";
import { create } from "zustand";

export type NodeRouteState =
  /** The live connection runs over it. */
  | "in-use"
  /** It answered as the device at the last check. */
  | "available"
  /** Known, and not asked yet. */
  | "unchecked"
  | "unreachable"
  /** It answered, but refused this app or could not prove it is the device. */
  | "refused";

export interface NodeRouteStatus {
  readonly kind: NodeRouteKind;
  /** The address, without a path; `null` for the Hub. */
  readonly address: string | null;
  readonly state: NodeRouteState;
  readonly checkedAt: number | null;
}

export interface NodeConnectionStatus {
  /** In the order they are tried. */
  readonly routes: ReadonlyArray<NodeRouteStatus>;
  /** `null` while the device is not connected. */
  readonly inUse: NodeRouteKind | null;
  readonly connectedAt: number | null;
  /** The last measured round trip over the route in use. */
  readonly roundTripMs: number | null;
}

interface NodeRoutesStore {
  readonly byEnvironmentId: Readonly<Record<string, NodeConnectionStatus>>;
}

export const useNodeRoutesStore = create<NodeRoutesStore>(() => ({ byEnvironmentId: {} }));

export function publishNodeConnection(
  environmentId: EnvironmentId,
  status: NodeConnectionStatus | null,
): void {
  useNodeRoutesStore.setState(({ byEnvironmentId }) => {
    if (status === null) {
      if (byEnvironmentId[environmentId] === undefined) return {};
      const { [environmentId]: _, ...rest } = byEnvironmentId;
      return { byEnvironmentId: rest };
    }
    return { byEnvironmentId: { ...byEnvironmentId, [environmentId]: status } };
  });
}

/** A stored order, made whole: each kind once, the ones it does not name last. */
export function nodeRouteOrder(stored: NodeRouteOrder | undefined): ReadonlyArray<NodeRouteKind> {
  return [...new Set([...(stored ?? []), ...DEFAULT_NODE_ROUTE_ORDER])];
}
