import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLinkableNodes,
  extraEndpointsForLink,
  peerLabelOf,
  sameLinkableNodes,
} from "./LinkedNodesSettings.logic";

function entry(id: string, label: string, overrides: Partial<NodeCatalogEntry> = {}) {
  const node: NodeCatalogEntry = {
    environmentId: EnvironmentId.make(id),
    label,
    isPrimary: false,
    isThisDevice: false,
    presence: "online",
    platformOs: "darwin",
    iconKind: null,
    canMutate: true,
    mutateBlockedReason: null,
    projectCopySupport: "yes",
    transport: "direct",
    lastSeenAt: null,
    ...overrides,
  };
  return node;
}

describe("buildLinkableNodes", () => {
  const laptop = entry("hub-laptop", "Laptop");
  const mini = entry("hub-mini", "Mac mini");
  const old = entry("hub-old", "Old box");
  const shared = entry("hub-shared", "Shared");
  const away = entry("hub-away", "Away", { presence: "offline" });
  const owners = new Set([laptop, mini, old, away].map((node) => node.environmentId));
  const facts = {
    "hub-laptop": { environmentId: EnvironmentId.make("own-laptop"), nodeLinks: true },
    "hub-mini": { environmentId: EnvironmentId.make("own-mini"), nodeLinks: true },
    "hub-old": { environmentId: EnvironmentId.make("own-old"), nodeLinks: false },
    "hub-shared": { environmentId: EnvironmentId.make("own-shared"), nodeLinks: true },
  } as Record<string, { environmentId: EnvironmentId; nodeLinks: boolean }>;

  const nodes = buildLinkableNodes({
    nodes: [laptop, mini, old, shared, away],
    ownerEnvironmentIds: owners,
    ownFacts: (key) => facts[key] ?? null,
  });

  it("keys links by each node's own id, not the id the app reaches it by", () => {
    expect(nodes.map((node) => [node.key, node.environmentId])).toEqual([
      ["hub-laptop", "own-laptop"],
      ["hub-mini", "own-mini"],
      ["hub-old", "own-old"],
      ["hub-shared", "own-shared"],
      // Not reported yet: the app's id stands in until its descriptor arrives.
      ["hub-away", "hub-away"],
    ]);
  });

  it("says why a node can't be linked", () => {
    expect(nodes.map((node) => node.unavailable)).toEqual([
      null,
      null,
      "update",
      "owner",
      "offline",
    ]);
  });

  it("keeps its identity while nothing it shows changes", () => {
    const again = buildLinkableNodes({
      nodes: [laptop, mini, old, shared, away],
      ownerEnvironmentIds: owners,
      ownFacts: (key) => facts[key] ?? null,
    });
    expect(sameLinkableNodes(nodes, again)).toBe(true);
    expect(sameLinkableNodes(nodes, again.slice(1))).toBe(false);
  });

  it("names a peer as the app knows it, else as the link recorded it", () => {
    expect(
      peerLabelOf({ peerEnvironmentId: EnvironmentId.make("own-mini"), peerLabel: "mini" }, nodes),
    ).toBe("Mac mini");
    expect(
      peerLabelOf({ peerEnvironmentId: EnvironmentId.make("own-gone"), peerLabel: "Gone" }, nodes),
    ).toBe("Gone");
  });
});

describe("extraEndpointsForLink", () => {
  const lan = { httpBaseUrl: "http://192.168.1.20:3773", wsBaseUrl: "ws://192.168.1.20:3773" };
  const tunnel = { httpBaseUrl: "http://127.0.0.1:41234", wsBaseUrl: "ws://127.0.0.1:41234" };

  it("passes the app's addresses for the target, deduplicated", () => {
    expect(
      extraEndpointsForLink({ targetAddresses: [lan, lan], actingIsThisDevice: false }),
    ).toEqual([lan]);
  });

  it("passes a loopback address only to the device this app runs on", () => {
    expect(
      extraEndpointsForLink({ targetAddresses: [tunnel, lan], actingIsThisDevice: false }),
    ).toEqual([lan]);
    expect(extraEndpointsForLink({ targetAddresses: [tunnel], actingIsThisDevice: true })).toEqual([
      tunnel,
    ]);
  });

  it("leaves out addresses the link contract refuses", () => {
    expect(
      extraEndpointsForLink({
        targetAddresses: [
          { httpBaseUrl: "ftp://host", wsBaseUrl: "ws://host" },
          { httpBaseUrl: "http://host", wsBaseUrl: "http://host" },
        ],
        actingIsThisDevice: false,
      }),
    ).toEqual([]);
  });
});
