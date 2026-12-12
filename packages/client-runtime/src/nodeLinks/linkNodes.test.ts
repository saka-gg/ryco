import { EnvironmentId } from "@ryco/contracts";
import type { HubNodeLinkCreateInput } from "@ryco/contracts/node-link-relay";
import {
  NodeLinkId,
  NodeLinkKey,
  NodeLinkRpcError,
  type NodeLinkAddOutboundInput,
  type NodeLinkInvite,
  type NodeLinkOutbound,
  type NodeLinkPrepareInboundInput,
  type NodeLinkRemoveInput,
} from "@ryco/contracts/node-links";
import { RelayNodeId } from "@ryco/contracts/relay";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  describeNodeLinkError,
  linkNodes,
  mintNodeLinkId,
  nodeLinkUnavailableReason,
  type LinkNodeSide,
} from "./linkNodes.ts";

const LAPTOP = EnvironmentId.make("env-laptop");
const MINI = EnvironmentId.make("env-mini");
const NOW = "2026-12-12T10:00:00.000Z";

function counterBytes() {
  let next = 0;
  return (length: number) => Uint8Array.from({ length }, () => next++ % 256);
}

interface FakeNode {
  readonly side: LinkNodeSide;
  readonly calls: Array<string>;
  readonly prepared: Array<NodeLinkPrepareInboundInput>;
  readonly added: Array<NodeLinkAddOutboundInput>;
  readonly removed: Array<NodeLinkRemoveInput>;
}

function fakeNode(
  environmentId: EnvironmentId,
  label: string,
  options: {
    readonly failPrepare?: unknown;
    readonly failAdd?: unknown;
    readonly extraEndpoints?: LinkNodeSide["extraEndpoints"];
  } = {},
): FakeNode {
  const calls: Array<string> = [];
  const prepared: Array<NodeLinkPrepareInboundInput> = [];
  const added: Array<NodeLinkAddOutboundInput> = [];
  const removed: Array<NodeLinkRemoveInput> = [];
  return {
    calls,
    prepared,
    added,
    removed,
    side: {
      environmentId,
      label,
      extraEndpoints: options.extraEndpoints,
      api: {
        prepareInbound: async (input) => {
          calls.push(`prepare:${input.linkId}`);
          prepared.push(input);
          if (options.failPrepare !== undefined) throw options.failPrepare;
          const invite: NodeLinkInvite = {
            linkId: input.linkId,
            environmentId,
            label,
            role: input.role,
            credential: `cred-${input.linkId}`,
            endpoints: [],
            expiresAt: NOW,
          };
          return invite;
        },
        addOutbound: async (input) => {
          calls.push(`add:${input.invite.linkId}`);
          added.push(input);
          if (options.failAdd !== undefined) throw options.failAdd;
          const link: NodeLinkOutbound = {
            linkId: input.invite.linkId,
            peerEnvironmentId: input.invite.environmentId,
            peerLabel: input.invite.label,
            role: input.invite.role,
            agentWrites: input.agentWrites,
            transports: ["direct"],
            createdAt: NOW,
          };
          return link;
        },
        remove: async (input) => {
          calls.push(`remove:${input.direction}:${input.linkId}`);
          removed.push(input);
          return { removed: true };
        },
      },
    },
  };
}

const unreachable = new NodeLinkRpcError({
  reason: "unreachable",
  message: "Could not reach Mac mini at any of its addresses",
});

describe("mintNodeLinkId", () => {
  it("mints ids NodeLinkId accepts", () => {
    const id = mintNodeLinkId(counterBytes());
    expect(id).toHaveLength(24);
    expect(Schema.is(NodeLinkId)(id)).toBe(true);
    expect(mintNodeLinkId(() => new Uint8Array(18).fill(255))).toBe("_".repeat(24));
  });

  it("refuses too few random bytes", () => {
    expect(() => mintNodeLinkId(() => new Uint8Array(4))).toThrow();
  });
});

describe("linkNodes", () => {
  it("links both directions, each with its own id, role and agent writes", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini", {
      extraEndpoints: [{ httpBaseUrl: "http://10.0.0.2:3773", wsBaseUrl: "ws://10.0.0.2:3773" }],
    });
    const steps: Array<string> = [];
    const result = await linkNodes({
      a: laptop.side,
      b: mini.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "viewer",
      agentWritesOnA: "auto",
      twoWay: true,
      randomBytes: counterBytes(),
      onProgress: (direction, step) => steps.push(`${direction}:${step}`),
    });

    expect(result.aToB).toMatchObject({
      status: "linked",
      actingEnvironmentId: LAPTOP,
      targetEnvironmentId: MINI,
      link: { peerEnvironmentId: MINI, role: "operator", agentWrites: "ask" },
    });
    expect(result.bToA).toMatchObject({
      status: "linked",
      actingEnvironmentId: MINI,
      targetEnvironmentId: LAPTOP,
      link: { peerEnvironmentId: LAPTOP, role: "viewer", agentWrites: "auto" },
    });
    expect(result.aToB.linkId).not.toBe(result.bToA?.linkId);
    // The target hears who will act on it, under the acting node's own id and label.
    expect(mini.prepared[0]).toMatchObject({ peerEnvironmentId: LAPTOP, peerLabel: "Laptop" });
    expect(laptop.prepared[0]).toMatchObject({ peerEnvironmentId: MINI, peerLabel: "Mac mini" });
    // The acting node gets the addresses the caller knows for the target, and only those.
    expect(laptop.added[0]?.extraEndpoints).toEqual([
      { httpBaseUrl: "http://10.0.0.2:3773", wsBaseUrl: "ws://10.0.0.2:3773" },
    ]);
    expect(mini.added[0] && "extraEndpoints" in mini.added[0]).toBe(false);
    expect(steps).toEqual([
      "aToB:preparing",
      "aToB:redeeming",
      "aToB:linked",
      "bToA:preparing",
      "bToA:redeeming",
      "bToA:linked",
    ]);
  });

  it("links one direction only when asked", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini");
    const result = await linkNodes({
      a: laptop.side,
      b: mini.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "operator",
      agentWritesOnA: "ask",
      twoWay: false,
      randomBytes: counterBytes(),
    });
    expect(result.aToB.status).toBe("linked");
    expect(result.bToA).toBeNull();
    expect(laptop.prepared).toEqual([]);
    expect(mini.added).toEqual([]);
  });

  it("keeps the first direction when the second can't redeem, and drops the unused invite", async () => {
    // The Mac mini can't reach the laptop: B → A fails at its redeem.
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini", { failAdd: unreachable });
    const result = await linkNodes({
      a: laptop.side,
      b: mini.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "operator",
      agentWritesOnA: "ask",
      twoWay: true,
      randomBytes: counterBytes(),
    });
    expect(result.aToB.status).toBe("linked");
    expect(result.bToA).toMatchObject({
      status: "failed",
      step: "add",
      reason: "unreachable",
      message: "Could not reach Mac mini at any of its addresses",
    });
    // The laptop's unredeemed inbound record goes; the first direction's records stay.
    expect(laptop.removed).toEqual([{ linkId: result.bToA?.linkId, direction: "inbound" }]);
    expect(mini.removed).toEqual([]);
  });

  it("still tries the second direction when the first fails", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop", { failAdd: unreachable });
    const mini = fakeNode(MINI, "Mac mini");
    const result = await linkNodes({
      a: laptop.side,
      b: mini.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "operator",
      agentWritesOnA: "ask",
      twoWay: true,
      randomBytes: counterBytes(),
    });
    expect(result.aToB).toMatchObject({ status: "failed", step: "add", reason: "unreachable" });
    expect(result.bToA?.status).toBe("linked");
  });

  it("reports a refused invite without asking the acting node", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini", {
      failPrepare: new NodeLinkRpcError({ reason: "limit", message: "Mac mini has 32 links" }),
    });
    const result = await linkNodes({
      a: laptop.side,
      b: mini.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "operator",
      agentWritesOnA: "ask",
      twoWay: false,
      randomBytes: counterBytes(),
    });
    expect(result.aToB).toMatchObject({ status: "failed", step: "prepare", reason: "limit" });
    expect(laptop.added).toEqual([]);
    expect(mini.removed).toEqual([]);
  });

  it("pins the acting node's link key on the target and registers a Hub link with the Hub", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini");
    const KEY = NodeLinkKey.make("B".repeat(87));
    const registered: Array<HubNodeLinkCreateInput> = [];
    const acting: LinkNodeSide = {
      ...laptop.side,
      hubEnvironmentId: "hub-laptop",
      api: {
        ...laptop.side.api,
        prepareOutbound: async ({ linkId }) => ({ linkId, linkKey: KEY }),
        // The invite named the target's Hub identity: the link goes through the Hub too.
        addOutbound: async (input) => ({
          ...(await laptop.side.api.addOutbound(input)),
          transports: ["direct", "hub"],
        }),
      },
    };
    const result = await linkNodes({
      a: acting,
      b: { ...mini.side, hubEnvironmentId: "hub-mini" },
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "viewer",
      agentWritesOnA: "ask",
      twoWay: false,
      randomBytes: counterBytes(),
      registerWithHub: async (link) => {
        registered.push(link);
      },
    });
    expect(mini.prepared[0]?.peerLinkKey).toBe(KEY);
    expect(result.aToB.status).toBe("linked");
    expect(result.aToB.status === "linked" ? result.aToB.hub : null).toEqual({
      status: "registered",
    });
    expect(registered).toEqual([
      {
        linkId: result.aToB.linkId,
        sourceEnvironmentId: "hub-laptop",
        targetEnvironmentId: "hub-mini",
        role: "operator",
      },
    ]);
  });

  it.each([true, false])(
    "reconciles a lost add reply only for the exact saved direction (match %s)",
    async (match) => {
      const laptop = fakeNode(LAPTOP, "Laptop");
      const mini = fakeNode(MINI, "Mini");
      const registered: Array<HubNodeLinkCreateInput> = [];
      let saved: NodeLinkOutbound[] = [];
      const result = await linkNodes({
        a: {
          ...laptop.side,
          hubEnvironmentId: "hub-laptop",
          api: {
            ...laptop.side.api,
            prepareOutbound: async ({ linkId }) => ({
              linkId,
              linkKey: NodeLinkKey.make("B".repeat(87)),
            }),
            addOutbound: async (input) => {
              const link = await laptop.side.api.addOutbound(input);
              saved = [
                {
                  ...link,
                  transports: ["hub"],
                  linkId: match ? link.linkId : NodeLinkId.make("old_aaaaaaaaaaaaaaaaaaaa"),
                },
              ];
              throw new Error("socket closed");
            },
            list: async () => ({ outbound: saved, inbound: [] }),
          },
        },
        b: { ...mini.side, hubEnvironmentId: "hub-mini" },
        roleOnB: "operator",
        agentWritesOnB: "ask",
        roleOnA: "viewer",
        agentWritesOnA: "ask",
        twoWay: false,
        randomBytes: counterBytes(),
        registerWithHub: async (link) => {
          registered.push(link);
        },
      });
      expect(result.aToB.status).toBe(match ? "linked" : "failed");
      expect(laptop.added).toHaveLength(1);
      expect(registered.map((entry) => entry.linkId)).toEqual(match ? [result.aToB.linkId] : []);
      expect(mini.removed).toEqual(
        match ? [] : [{ linkId: result.aToB.linkId, direction: "inbound" }],
      );
    },
  );

  it.each(["lost reply", "wrong link"] as const)(
    "stops before creating an invite when key preparation fails (%s)",
    async (problem) => {
      const laptop = fakeNode(LAPTOP, "Laptop");
      const mini = fakeNode(MINI, "Mac mini");
      const registered: HubNodeLinkCreateInput[] = [];
      const result = await linkNodes({
        a: {
          ...laptop.side,
          hubEnvironmentId: "hub-laptop",
          api: {
            ...laptop.side.api,
            prepareOutbound: async () => {
              if (problem === "lost reply") throw new Error("socket closed");
              return {
                linkId: NodeLinkId.make("old_aaaaaaaaaaaaaaaaaaaa"),
                linkKey: NodeLinkKey.make("B".repeat(87)),
              };
            },
          },
        },
        b: { ...mini.side, hubEnvironmentId: "hub-mini" },
        roleOnB: "operator",
        agentWritesOnB: "ask",
        roleOnA: "viewer",
        agentWritesOnA: "ask",
        twoWay: false,
        randomBytes: counterBytes(),
        registerWithHub: async (link) => registered.push(link),
      });
      expect(result.aToB).toMatchObject({
        status: "failed",
        step: "prepare",
        reason: problem === "lost reply" ? "unknown" : "identity-mismatch",
      });
      expect(mini.prepared).toEqual([]);
      expect(laptop.added).toEqual([]);
      expect(registered).toEqual([]);
    },
  );

  it.each([
    "Unknown method nodeLinks.prepareOutbound",
    "Unknown request tag: nodeLinks.prepareOutbound",
  ])("keeps a legacy link direct when the target offers its Hub identity (%s)", async (message) => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const mini = fakeNode(MINI, "Mac mini");
    const result = await linkNodes({
      a: {
        ...laptop.side,
        api: {
          ...laptop.side.api,
          prepareOutbound: async () => {
            throw new Error(message);
          },
        },
      },
      b: {
        ...mini.side,
        api: {
          ...mini.side.api,
          prepareInbound: async (input) => ({
            ...(await mini.side.api.prepareInbound(input)),
            hub: {
              hubOrigin: "https://hub.example",
              nodeId: RelayNodeId.make(`node_${"L".repeat(22)}`),
              identityFingerprint: "F".repeat(43),
              continuityId: `nct_${"C".repeat(22)}`,
            },
          }),
        },
      },
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "viewer",
      agentWritesOnA: "ask",
      twoWay: false,
      randomBytes: counterBytes(),
    });
    expect(result.aToB.status).toBe("linked");
    expect(mini.prepared[0]?.peerLinkKey).toBeUndefined();
    expect(laptop.added).toHaveLength(1);
    expect(laptop.added[0]?.invite.hub).toBeUndefined();
  });

  it("refuses to link a node to itself without calling it", async () => {
    const laptop = fakeNode(LAPTOP, "Laptop");
    const result = await linkNodes({
      a: laptop.side,
      b: laptop.side,
      roleOnB: "operator",
      agentWritesOnB: "ask",
      roleOnA: "operator",
      agentWritesOnA: "ask",
      twoWay: true,
      randomBytes: counterBytes(),
    });
    expect(result.aToB).toMatchObject({ status: "failed", reason: "self" });
    expect(result.bToA).toMatchObject({ status: "failed", reason: "self" });
    expect(laptop.calls).toEqual([]);
  });
});

describe("describeNodeLinkError", () => {
  it("reads the node's reason, a refused session and anything else", () => {
    expect(describeNodeLinkError(unreachable)).toEqual({
      reason: "unreachable",
      message: "Could not reach Mac mini at any of its addresses",
    });
    expect(describeNodeLinkError({ _tag: "AuthRpcError", message: "Owner only" })).toEqual({
      reason: "access",
      message: "Owner only",
    });
    expect(describeNodeLinkError(new Error("socket closed"))).toEqual({
      reason: "unknown",
      message: "socket closed",
    });
    expect(describeNodeLinkError(undefined).reason).toBe("unknown");
  });
});

describe("nodeLinkUnavailableReason", () => {
  it("checks presence, then owner access, then the node's version", () => {
    expect(nodeLinkUnavailableReason({ online: false, owner: true, capability: true })).toBe(
      "offline",
    );
    expect(nodeLinkUnavailableReason({ online: true, owner: false, capability: false })).toBe(
      "owner",
    );
    expect(nodeLinkUnavailableReason({ online: true, owner: true, capability: undefined })).toBe(
      "unknown-version",
    );
    expect(nodeLinkUnavailableReason({ online: true, owner: true, capability: false })).toBe(
      "update",
    );
    expect(nodeLinkUnavailableReason({ online: true, owner: true, capability: true })).toBeNull();
  });
});
