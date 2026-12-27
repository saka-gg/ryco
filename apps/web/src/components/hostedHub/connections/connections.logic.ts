import { routeReachForBaseUrl } from "@ryco/client-runtime/connection";
import type {
  NodeConnectionStatus,
  NodeRouteState,
  NodeRouteStatus,
} from "@ryco/client-runtime/state/nodeRoutes";
import type { NodeLinkOutbound } from "@ryco/contracts/node-links";
import type { NodeRouteKind } from "@ryco/contracts/node-routes";

/** The ways to a device, as the app says them. */
export const ROUTE_NAMES: Readonly<
  Record<NodeRouteKind, { readonly short: string; readonly name: string; readonly detail: string }>
> = {
  lan: {
    short: "LAN",
    name: "Local network",
    detail: "The same Wi-Fi or cable. The fastest way, encrypted to the device itself.",
  },
  tailscale: {
    short: "Tailscale",
    name: "Tailscale",
    detail: "Your private network, from anywhere both devices are signed in to it.",
  },
  public: {
    short: "Direct",
    name: "Public address",
    detail: "An HTTPS address of the device's own on the internet.",
  },
  hub: {
    short: "Hub",
    name: "Ryco Hub",
    detail: "From anywhere, with nothing to set up. Encrypted end to end.",
  },
};

export type DeviceLineState = "connected" | "connecting" | "idle" | "offline";

/** How the line to a device is drawn. */
export function deviceLineState(input: {
  readonly online: boolean;
  readonly connection: NodeConnectionStatus | null;
  readonly machineState: "disconnected" | "connecting" | "connected" | "error" | null;
}): DeviceLineState {
  if (!input.online) return "offline";
  if (input.connection?.inUse) return "connected";
  // Main holds the device for this window, which has yet to say which way it got there.
  if (input.machineState === "connecting" || input.machineState === "connected") {
    return "connecting";
  }
  return "idle";
}

export function lineLabel(
  state: DeviceLineState,
  connection: NodeConnectionStatus | null,
): { readonly kind: NodeRouteKind | null; readonly text: string } {
  switch (state) {
    case "connected": {
      const kind = connection?.inUse ?? null;
      if (kind === null) return { kind, text: "Connected" };
      const latency = latencyLabel(connection?.roundTripMs ?? null);
      return { kind, text: [ROUTE_NAMES[kind].short, latency].filter(Boolean).join(" · ") };
    }
    case "connecting":
      return { kind: null, text: "Connecting…" };
    case "offline":
      return { kind: null, text: "Offline" };
    case "idle":
      return { kind: null, text: "Not connected" };
  }
}

export function latencyLabel(roundTripMs: number | null): string | null {
  if (roundTripMs === null) return null;
  return roundTripMs < 1 ? "<1 ms" : `${String(Math.round(roundTripMs))} ms`;
}

const STATE_WORDS: Readonly<Record<NodeRouteState, string>> = {
  "in-use": "In use",
  available: "Ready",
  unchecked: "Not checked yet",
  unreachable: "Not reachable",
  refused: "Refused",
};

export function routeStateLabel(
  status: NodeRouteStatus | null,
  connection: NodeConnectionStatus | null,
): string {
  if (status === null) return "Not offered";
  const latency = status.state === "in-use" ? latencyLabel(connection?.roundTripMs ?? null) : null;
  return latency === null ? STATE_WORDS[status.state] : `${STATE_WORDS[status.state]} · ${latency}`;
}

/** A device may have several addresses of one kind; the one that says most about it. */
export function bestStatusOfKind(
  routes: ReadonlyArray<NodeRouteStatus>,
  kind: NodeRouteKind,
): NodeRouteStatus | null {
  const rank: Readonly<Record<NodeRouteState, number>> = {
    "in-use": 0,
    available: 1,
    refused: 2,
    unchecked: 3,
    unreachable: 4,
  };
  return (
    routes
      .filter((route) => route.kind === kind)
      .toSorted((left, right) => rank[left.state] - rank[right.state])[0] ?? null
  );
}

export function moveRoute(
  order: ReadonlyArray<NodeRouteKind>,
  kind: NodeRouteKind,
  to: number,
): ReadonlyArray<NodeRouteKind> {
  const others = order.filter((entry) => entry !== kind);
  return [...others.slice(0, to), kind, ...others.slice(to)];
}

export function sameOrder(
  left: ReadonlyArray<NodeRouteKind>,
  right: ReadonlyArray<NodeRouteKind>,
): boolean {
  return left.length === right.length && left.every((kind, index) => kind === right[index]);
}

/** The way a link between two devices last worked, or `null` before it did. */
export function linkRouteKind(link: NodeLinkOutbound): NodeRouteKind | null {
  if (link.connectedVia === "hub") return "hub";
  if (link.endpoint === undefined) return null;
  switch (routeReachForBaseUrl(link.endpoint.httpBaseUrl)) {
    case "lan":
      return "lan";
    case "tailnet":
    case "tailnet-https":
      return "tailscale";
    case "public":
      return "public";
    case null:
      return null;
  }
}

/** The lines from this computer, in pixels: one start in the middle, one end per row. */
export function lineGeometry(input: {
  readonly count: number;
  readonly rowHeight: number;
  readonly gap: number;
  readonly width: number;
}) {
  const { count, rowHeight, gap, width } = input;
  const height = count * rowHeight + Math.max(0, count - 1) * gap;
  const start = height / 2;
  return {
    height,
    lines: Array.from({ length: count }, (_, index) => {
      const end = index * (rowHeight + gap) + rowHeight / 2;
      const [from, middle, to] = [start, width / 2, end].map(round);
      return {
        path: `M 0 ${from} C ${middle} ${from}, ${middle} ${to}, ${round(width)} ${to}`,
        // Half way along that curve, where its label sits.
        labelTop: (start + end) / 2,
      };
    }),
  };
}

const round = (value: number) => String(Math.round(value * 10) / 10);
