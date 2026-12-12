import type { LinkDirectionOutcome } from "@ryco/client-runtime/nodeLinks";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import { EnvironmentId } from "@ryco/contracts";
import type {
  DesktopHubNodeLinkRefusal,
  DesktopHubNodeLinkResult,
  HubNodeLink,
  HubNodeLinkCreateInput,
} from "@ryco/contracts/node-link-relay";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLinkableNodes,
  desktopHubNodeLinkRefusalMessage,
  directionLinked,
  extraEndpointsForLink,
  hubEnvironmentIdOf,
  hubLinkRegistrar,
  hubNodeLinkFailure,
  hubRegistrationNote,
  linkTransportsOf,
  NO_HUB,
  peerLabelOf,
  peerLinkState,
  resolveInboundLinkAliases,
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

  it("offers a server reached directly and through the Hub only once, with both routes", () => {
    const direct = entry("own-mini", "Mac mini");
    const relay = { ...mini, transport: "relay" as const };
    const separate = entry("other", "Mac mini");
    const options = {
      ownerEnvironmentIds: new Set([
        direct.environmentId,
        mini.environmentId,
        separate.environmentId,
      ]),
      ownFacts: (key: EnvironmentId) => facts[key] ?? { environmentId: key, nodeLinks: true },
      hub: { ...NO_HUB, desktopMachineIds: new Set([mini.environmentId]) },
    };
    for (const pair of [
      [direct, relay],
      [relay, direct],
    ]) {
      const result = buildLinkableNodes({ ...options, nodes: [...pair, separate] });
      expect(result.map((node) => [node.key, node.hubEnvironmentId])).toEqual([
        [direct.environmentId, mini.environmentId],
        [separate.environmentId, null],
      ]);
    }
    const result = buildLinkableNodes({
      ...options,
      nodes: [{ ...direct, presence: "offline" }, relay],
    });
    expect(result.map((node) => node.key)).toEqual([mini.environmentId]);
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

  it("can request an online Hub owner device before it has a current server id", () => {
    const options = {
      nodes: [mini, old, away, shared],
      ownerEnvironmentIds: owners,
      ownFacts: (key: EnvironmentId) => (key === old.environmentId ? (facts[key] ?? null) : null),
    };
    const hosted = buildLinkableNodes({ ...options, hub: { ...NO_HUB, hosted: true } });
    expect(hosted.map((node) => [node.unavailable, !!node.needsConnection])).toEqual([
      [null, true],
      ["update", false],
      ["offline", false],
      ["owner", false],
    ]);
    expect(buildLinkableNodes({ ...options, hub: NO_HUB })[0]?.unavailable).toBe("unknown-version");
    const live = buildLinkableNodes({
      ...options,
      hub: { ...NO_HUB, hosted: true },
      ownFacts: (key) =>
        key === mini.environmentId
          ? { environmentId: key, nodeLinks: true }
          : options.ownFacts(key),
    });
    expect(sameLinkableNodes(hosted, live)).toBe(false);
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

  const link: HubNodeLinkCreateInput = {
    linkId: NodeLinkId.make("link-0123456789abcdef"),
    sourceEnvironmentId: "hub-laptop",
    targetEnvironmentId: "hub-mini",
    role: "operator",
  };
  const registered: HubNodeLink = { ...link, createdAt: "2026-12-12T00:00:00.000Z" };

  it("registers through Desktop main only while Desktop is signed in and offers the call", async () => {
    const calls: Array<HubNodeLinkCreateInput> = [];
    const createHubNodeLink = async (
      input: HubNodeLinkCreateInput,
    ): Promise<DesktopHubNodeLinkResult> => {
      calls.push(input);
      return { outcome: "registered", link: registered };
    };
    const register = (desktop: Parameters<typeof hubLinkRegistrar>[0]["desktop"]) =>
      hubLinkRegistrar({ hosted: false, signedIn: false, createNodeLink, desktop });

    expect(register({ signedIn: false, createHubNodeLink })).toBeUndefined();
    expect(register({ signedIn: true, createHubNodeLink: undefined })).toBeUndefined();
    expect(register(null)).toBeUndefined();
    // Hosted never goes through a desktop bridge.
    expect(
      hubLinkRegistrar({
        hosted: true,
        signedIn: false,
        createNodeLink,
        desktop: { signedIn: true, createHubNodeLink },
      }),
    ).toBeUndefined();

    const registrar = register({ signedIn: true, createHubNodeLink });
    await expect(registrar?.(link)).resolves.toEqual(registered);
    expect(calls).toEqual([link]);
  });

  it("rejects a Desktop refusal with a message the link dialog shows", async () => {
    const refusing =
      (reason: DesktopHubNodeLinkRefusal) => async (): Promise<DesktopHubNodeLinkResult> => ({
        outcome: "refused",
        reason,
      });
    const registrar = (reason: DesktopHubNodeLinkRefusal) =>
      hubLinkRegistrar({
        hosted: false,
        signedIn: false,
        createNodeLink,
        desktop: { signedIn: true, createHubNodeLink: refusing(reason) },
      });

    await expect(registrar("not-owner")?.(link)).rejects.toThrow(
      desktopHubNodeLinkRefusalMessage("not-owner"),
    );
    await expect(registrar("signed-out")?.(link)).rejects.toThrow(
      "This app is not signed in to the Hub.",
    );
  });
});

describe("hubNodeLinkFailure", () => {
  it("words the Hub's refusal and passes any other failure through", () => {
    const refused = Object.assign(new Error("Hub is temporarily unavailable."), {
      wireCode: "not-owner",
    });
    expect(hubNodeLinkFailure(refused)).toEqual(
      new Error(desktopHubNodeLinkRefusalMessage("not-owner")),
    );
    const other = Object.assign(new Error("offline"), { wireCode: "unavailable" });
    expect(hubNodeLinkFailure(other)).toBe(other);
    expect(hubNodeLinkFailure("plain")).toBe("plain");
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

  it("offers a registration retry only when the failed Hub route is the only one", () => {
    const failure = { status: "failed", reason: "unknown", message: "offline" } as const;
    expect(directionLinked(linked(["hub"], failure))).toBe(false);
    expect(directionLinked(linked(["hub"], { status: "skipped" }))).toBe(false);
    expect(directionLinked(linked(["hub"], { status: "registered" }))).toBe(true);
    expect(directionLinked(linked(["direct", "hub"], failure))).toBe(true);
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

describe("peerLinkState", () => {
  const laptop = EnvironmentId.make("own-laptop");
  const mini = EnvironmentId.make("own-mini");
  const linkId = NodeLinkId.make("link-0123456789abcdef");
  const outbound: NodeLinkOutbound = {
    linkId,
    peerEnvironmentId: mini,
    peerLabel: "Mini",
    role: "operator",
    agentWrites: "ask",
    createdAt: "2026-12-12T00:00:00.000Z",
  };
  const inbound = {
    linkId,
    peerEnvironmentId: laptop,
    peerLabel: "Laptop",
    role: "operator" as const,
    createdAt: outbound.createdAt,
  };
  it("pairs the two records for one direction even before the first relay connection", () => {
    const lists = new Map([
      [mini, { outbound: [], inbound: [inbound] }],
      [laptop, { outbound: [outbound], inbound: [] }],
    ]);
    expect(peerLinkState(laptop, outbound, lists)).toBe("paired");
    expect(peerLinkState(mini, inbound, lists)).toBe("paired");
  });
  it("recognizes an earlier Hub alias only with a live binding and the same direction", () => {
    const alias = EnvironmentId.make("hub-laptop");
    const grant = { ...inbound, peerEnvironmentId: alias };
    const route = { environmentId: laptop, hubEnvironmentId: alias, unavailable: null };
    const lists = new Map([
      [mini, { outbound: [], inbound: [grant] }],
      [laptop, { outbound: [outbound], inbound: [] }],
    ]);
    const resolved = resolveInboundLinkAliases(lists, [route]);
    expect(peerLinkState(laptop, outbound, resolved)).toBe("paired");
    expect(peerLinkState(mini, resolved.get(mini)!.inbound[0]!, resolved)).toBe("paired");
    expect(grant.peerEnvironmentId).toBe(alias);
    for (const routes of [
      [],
      [{ ...route, needsConnection: true }],
      [{ ...route, unavailable: "offline" as const }],
      [route, { ...route, environmentId: EnvironmentId.make("another") }],
    ]) {
      expect(peerLinkState(laptop, outbound, resolveInboundLinkAliases(lists, routes))).toBe(
        "missing",
      );
    }
    lists.set(laptop, {
      outbound: [{ ...outbound, linkId: NodeLinkId.make("different-link-123456") }],
      inbound: [],
    });
    expect(resolveInboundLinkAliases(lists, [route]).get(mini)?.inbound[0]).toBe(grant);
  });
  it("reports a missing grant only after the target replies", () => {
    expect(peerLinkState(laptop, outbound, new Map())).toBe("unknown");
    expect(peerLinkState(laptop, outbound, new Map([[mini, { outbound: [], inbound: [] }]]))).toBe(
      "missing",
    );
  });
  it("does not mistake the reverse direction, an older grant or a different device for a match", () => {
    const other = EnvironmentId.make("other-laptop");
    const lists = new Map([
      [
        mini,
        {
          outbound: [{ ...outbound, peerEnvironmentId: laptop }],
          inbound: [
            { ...inbound, linkId: NodeLinkId.make("older-0123456789abcdef") },
            { ...inbound, peerEnvironmentId: other },
          ],
        },
      ],
    ]);
    expect(peerLinkState(laptop, outbound, lists)).toBe("missing");
    expect(peerLinkState(mini, inbound, new Map([[laptop, { outbound: [], inbound: [] }]]))).toBe(
      "missing",
    );
  });
});
