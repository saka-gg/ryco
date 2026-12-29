import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { NodeConnectionStatus, NodeRouteStatus } from "@ryco/client-runtime/state/nodeRoutes";
import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";
import { describe, expect, it } from "vite-plus/test";

import {
  bestStatusOfKind,
  deviceLineState,
  latencyLabel,
  lineGeometry,
  lineLabel,
  linkRouteKind,
  moveRoute,
  routeStateLabel,
  sameOrder,
} from "./connections.logic";

const t = sourceTranslator(settingsHubMessages);

const route = (patch: Partial<NodeRouteStatus>): NodeRouteStatus => ({
  kind: "lan",
  address: "192.168.1.20:3774",
  state: "available",
  checkedAt: 1,
  ...patch,
});
const connection = (patch: Partial<NodeConnectionStatus> = {}): NodeConnectionStatus => ({
  routes: [route({ state: "in-use" }), route({ kind: "hub", address: null })],
  inUse: "lan",
  connectedAt: 1,
  roundTripMs: 3.6,
  ...patch,
});

describe("the line to a device", () => {
  it("says the way in use with its round trip", () => {
    expect(lineLabel(t, "connected", connection())).toEqual({ kind: "lan", text: "LAN · 4 ms" });
    expect(lineLabel(t, "connected", connection({ roundTripMs: null })).text).toBe("LAN");
    expect(latencyLabel(0.4)).toBe("<1 ms");
  });

  it("is offline before anything else, and idle for a device nobody opened", () => {
    const base = { online: true, connection: null, machineState: "disconnected" as const };
    expect(deviceLineState({ ...base, online: false, connection: connection() })).toBe("offline");
    expect(deviceLineState(base)).toBe("idle");
    expect(deviceLineState({ ...base, machineState: "connecting" })).toBe("connecting");
    // Never a guess at the way before the connection has said it.
    expect(deviceLineState({ ...base, machineState: "connected" })).toBe("connecting");
    expect(lineLabel(t, "connecting", null)).toEqual({ kind: null, text: "Connecting…" });
  });

  it("starts at one point in the middle and ends at the middle of each row", () => {
    const { height, lines } = lineGeometry({ count: 2, rowHeight: 72, gap: 12, width: 200 });
    expect(height).toBe(156);
    expect(lines.map((line) => line.path)).toEqual([
      "M 0 78 C 100 78, 100 36, 200 36",
      "M 0 78 C 100 78, 100 120, 200 120",
    ]);
    expect(lines.map((line) => line.labelTop)).toEqual([57, 99]);
    expect(lineGeometry({ count: 0, rowHeight: 72, gap: 12, width: 200 }).height).toBe(0);
  });
});

describe("the ways to a device", () => {
  it("shows the best of several addresses of one kind", () => {
    const routes = [
      route({ address: "10.0.0.5:3774", state: "unreachable" }),
      route({ address: "192.168.1.20:3774", state: "available" }),
    ];
    expect(bestStatusOfKind(routes, "lan")?.address).toBe("192.168.1.20:3774");
    expect(bestStatusOfKind(routes, "tailscale")).toBeNull();
    expect(routeStateLabel(t, null, null)).toBe("Not offered");
    expect(routeStateLabel(t, route({ state: "in-use" }), connection())).toBe("In use · 4 ms");
  });

  it("moves one way in the order and keeps the others", () => {
    const order = ["lan", "tailscale", "public", "hub"] as const;
    expect(moveRoute(order, "hub", 0)).toEqual(["hub", "lan", "tailscale", "public"]);
    expect(moveRoute(order, "lan", 2)).toEqual(["tailscale", "public", "lan", "hub"]);
    expect(sameOrder(order, moveRoute(order, "lan", 0))).toBe(true);
    expect(sameOrder(order, moveRoute(order, "hub", 0))).toBe(false);
  });
});

describe("a link between two devices", () => {
  const link = (patch: Partial<NodeLinkOutbound>): NodeLinkOutbound => ({
    linkId: NodeLinkId.make("link-between-two-1"),
    peerEnvironmentId: EnvironmentId.make("env-peer"),
    peerLabel: "Workstation",
    role: "operator",
    agentWrites: "ask",
    createdAt: "2026-12-27T00:00:00.000Z",
    ...patch,
  });

  it("names the way it last worked", () => {
    expect(linkRouteKind(link({}))).toBeNull();
    expect(linkRouteKind(link({ connectedVia: "hub" }))).toBe("hub");
    const over = (url: string) =>
      linkRouteKind(
        link({ connectedVia: "direct", endpoint: { httpBaseUrl: url, wsBaseUrl: url } }),
      );
    expect(over("http://192.168.1.20:3773")).toBe("lan");
    expect(over("http://100.64.0.20:3773")).toBe("tailscale");
    expect(over("https://mac.tail1234.ts.net")).toBe("tailscale");
    expect(over("https://node.example.com")).toBe("public");
    expect(over("http://127.0.0.1:3773")).toBeNull();
  });
});
