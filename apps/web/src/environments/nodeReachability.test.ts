import { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  nodeReachabilityOf,
  offlineEnvironmentIdsOf,
  type NodeReachabilitySources,
} from "./nodeReachability";

import { unreachableNodeMessage } from "../hooks/unavailableDraftNode";

const PRIMARY = EnvironmentId.make("env-primary");
const ONLINE = EnvironmentId.make("env-online");
const OFFLINE = EnvironmentId.make("env-offline");
const CONNECTING = EnvironmentId.make("env-connecting");
const SAVED = EnvironmentId.make("env-saved");

function sources(overrides: Partial<NodeReachabilitySources> = {}): NodeReachabilitySources {
  return {
    hosted: false,
    primaryEnvironmentId: PRIMARY,
    hostedMachines: [],
    desktop: { ready: true, localEnvironmentId: null, machines: [] },
    saved: [],
    ...overrides,
  };
}

const DESKTOP_MACHINES = [
  { environmentId: ONLINE, label: "Laptop", connectionState: "connected", online: true },
  { environmentId: OFFLINE, label: "Mac mini", connectionState: "disconnected", online: false },
  { environmentId: CONNECTING, label: "Server", connectionState: "connecting", online: false },
] as const;

describe("nodeReachability", () => {
  it("lists the Desktop Hub machines that are offline", () => {
    const nodes = nodeReachabilityOf(
      sources({ desktop: { ready: true, localEnvironmentId: null, machines: DESKTOP_MACHINES } }),
    );
    expect([...offlineEnvironmentIdsOf(nodes)]).toEqual([OFFLINE]);
  });

  it("reads hosted machines by their directory presence", () => {
    const nodes = nodeReachabilityOf(
      sources({
        hosted: true,
        hostedMachines: [
          {
            environmentId: OFFLINE,
            label: "Mac mini",
            connectionState: "disconnected",
            presence: { online: false },
          },
          {
            environmentId: ONLINE,
            label: "Laptop",
            connectionState: "disconnected",
            presence: { online: true },
          },
        ],
        // Hosted mode reads only the hosted machines.
        desktop: { ready: true, localEnvironmentId: null, machines: DESKTOP_MACHINES },
      }),
    );
    expect([...offlineEnvironmentIdsOf(nodes)]).toEqual([OFFLINE]);
  });

  it("lets a saved session outrank the Desktop Hub machine of the same id", () => {
    const nodes = nodeReachabilityOf(
      sources({
        saved: [
          {
            environmentId: OFFLINE,
            label: "Mac mini",
            switchedOff: false,
            connectionState: "connected",
          },
        ],
        desktop: { ready: true, localEnvironmentId: null, machines: DESKTOP_MACHINES },
      }),
    );
    expect(offlineEnvironmentIdsOf(nodes).has(OFFLINE)).toBe(false);
  });

  it("treats a disconnected or switched-off saved environment as offline", () => {
    const nodes = nodeReachabilityOf(
      sources({
        saved: [
          { environmentId: SAVED, label: "Box", switchedOff: false, connectionState: "error" },
          {
            environmentId: ONLINE,
            label: "Laptop",
            switchedOff: true,
            connectionState: "connected",
          },
        ],
      }),
    );
    expect([...offlineEnvironmentIdsOf(nodes)].toSorted()).toEqual([ONLINE, SAVED].toSorted());
  });

  it("never counts the primary or the Desktop's local alias as offline", () => {
    const nodes = nodeReachabilityOf(
      sources({
        desktop: {
          ready: true,
          localEnvironmentId: OFFLINE,
          machines: [
            { environmentId: PRIMARY, label: "Here", connectionState: "error", online: false },
            ...DESKTOP_MACHINES,
          ],
        },
      }),
    );
    expect(offlineEnvironmentIdsOf(nodes).size).toBe(0);
  });

  it("names an offline node instead of its environment id", () => {
    const nodes = nodeReachabilityOf(
      sources({ desktop: { ready: true, localEnvironmentId: null, machines: DESKTOP_MACHINES } }),
    );
    const message = unreachableNodeMessage(OFFLINE, nodes);
    expect(message).toContain("Mac mini is offline");
    expect(message).not.toContain(OFFLINE);
    expect(unreachableNodeMessage(CONNECTING, nodes)).toBe(
      "Server is not connected yet. Try again in a moment.",
    );
    expect(unreachableNodeMessage(EnvironmentId.make("env-unknown"), nodes)).toBe(
      "This device is not connected. Reconnect to it and try again.",
    );
  });
});
