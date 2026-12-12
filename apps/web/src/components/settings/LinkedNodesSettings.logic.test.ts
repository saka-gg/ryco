import type { LinkDirectionOutcome } from "@ryco/client-runtime/nodeLinks";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLinkableNodes,
  extraEndpointsForLink,
  hubEnvironmentIdOf,
  hubLinkRegistrar,
  hubRegistrationNote,
  linkTransportsOf,
  NO_HUB,
  peerLabelOf,
  sameLinkableNodes,
  type NodeHubFacts,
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
    hub: NO_HUB,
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
      hub: NO_HUB,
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

describe("hubEnvironmentIdOf", () => {
  const here = entry("primary", "This Mac", { isThisDevice: true });
  const machine = entry("hub-mini", "Mac mini");
  const saved = entry("saved-box", "Box");

  it("gives no node a Hub id without a Hub", () => {
    expect([here, machine, saved].map((node) => hubEnvironmentIdOf(node, NO_HUB))).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("keys every hosted node by its Hub id, the id the app keys it by", () => {
    const hosted: NodeHubFacts = { ...NO_HUB, hosted: true };
    expect(hubEnvironmentIdOf(machine, hosted)).toBe("hub-mini");
  });

  it("on Desktop, gives Hub machines their own key and this device the Hub's alias", () => {
    const desktop: NodeHubFacts = {
      hosted: false,
      desktopMachineIds: new Set([EnvironmentId.make("hub-mini")]),
      localHubEnvironmentId: EnvironmentId.make("hub-this-mac"),
    };
    expect([here, machine, saved].map((node) => hubEnvironmentIdOf(node, desktop))).toEqual([
      "hub-this-mac",
      "hub-mini",
      null,
    ]);
  });

  it("carries the Hub id into the linkable node, and compares by it", () => {
    const desktop: NodeHubFacts = {
      ...NO_HUB,
      desktopMachineIds: new Set([EnvironmentId.make("hub-mini")]),
    };
    const build = (hub: NodeHubFacts) =>
      buildLinkableNodes({
        nodes: [machine],
        ownerEnvironmentIds: new Set([machine.environmentId]),
        ownFacts: () => null,
        hub,
      });
    expect(build(desktop)[0]?.hubEnvironmentId).toBe("hub-mini");
    expect(sameLinkableNodes(build(desktop), build(NO_HUB))).toBe(false);
  });
});

describe("hubLinkRegistrar", () => {
  const createNodeLink = async () => undefined;

  it("registers with the Hub only from a signed-in hosted session", () => {
    expect(hubLinkRegistrar({ hosted: true, signedIn: true, createNodeLink })).toBe(createNodeLink);
    expect(hubLinkRegistrar({ hosted: true, signedIn: false, createNodeLink })).toBeUndefined();
    expect(hubLinkRegistrar({ hosted: false, signedIn: true, createNodeLink })).toBeUndefined();
  });
});

describe("hubRegistrationNote", () => {
  const linkId = NodeLinkId.make("link-0123456789abcdef");
  const link = (transports?: NodeLinkOutbound["transports"]): NodeLinkOutbound => ({
    linkId,
    peerEnvironmentId: EnvironmentId.make("own-mini"),
    peerLabel: "Mac mini",
    role: "operator",
    agentWrites: "ask",
    createdAt: "2026-12-12T00:00:00.000Z",
    ...(transports === undefined ? {} : { transports }),
  });
  const linked = (
    transports: NodeLinkOutbound["transports"],
    hub?: Extract<LinkDirectionOutcome, { status: "linked" }>["hub"],
  ): LinkDirectionOutcome => ({
    direction: "aToB",
    actingEnvironmentId: EnvironmentId.make("own-laptop"),
    targetEnvironmentId: EnvironmentId.make("own-mini"),
    linkId,
    status: "linked",
    link: link(transports),
    ...(hub === undefined ? {} : { hub }),
  });

  it("says nothing of a direction that failed or does not go through the Hub", () => {
    expect(hubRegistrationNote(null)).toBeNull();
    expect(hubRegistrationNote(linked(["direct"]))).toBeNull();
    expect(
      hubRegistrationNote({
        direction: "aToB",
        actingEnvironmentId: EnvironmentId.make("own-laptop"),
        targetEnvironmentId: EnvironmentId.make("own-mini"),
        linkId,
        status: "failed",
        step: "add",
        reason: "unreachable",
        message: "Could not reach Mac mini",
      }),
    ).toBeNull();
  });

  it("says how the registration went, louder when the Hub is the link's only way", () => {
    expect(hubRegistrationNote(linked(["direct", "hub"], { status: "registered" }))).toEqual({
      kind: "registered",
      hubOnly: false,
      tone: "muted",
    });
    expect(hubRegistrationNote(linked(["hub"], { status: "registered" }))).toEqual({
      kind: "registered",
      hubOnly: true,
      tone: "muted",
    });
    expect(hubRegistrationNote(linked(["direct", "hub"], { status: "skipped" }))).toEqual({
      kind: "skipped",
      hubOnly: false,
      tone: "muted",
    });
    expect(hubRegistrationNote(linked(["hub"], { status: "skipped" }))).toEqual({
      kind: "skipped",
      hubOnly: true,
      tone: "error",
    });
    const refused = {
      status: "failed",
      reason: "unknown",
      message: "forbidden",
    } as const;
    expect(hubRegistrationNote(linked(["direct", "hub"], refused))).toEqual({
      kind: "failed",
      hubOnly: false,
      tone: "warning",
      message: "forbidden",
    });
    expect(hubRegistrationNote(linked(["hub"], refused))?.tone).toBe("error");
  });

  it("reads a link without transports as direct only", () => {
    expect(linkTransportsOf(link())).toEqual(["direct"]);
    expect(linkTransportsOf(link(["hub", "direct"]))).toEqual(["hub", "direct"]);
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
