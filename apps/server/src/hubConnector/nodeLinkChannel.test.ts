/**
 * A linked-node relay channel on its target (`nodeLinkChannel.ts`): refused without the inbound
 * link or its pinned link key, and the link's role only once the channel's end-to-end encryption
 * authenticated that key. The handshake runs for real: the acting node's
 * initiator (`nodeLinkE2eeAttempt`, as `connectNodeLinkThroughHub` builds it) against the node's
 * channel session over the relay channel registry.
 */
import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, type NodeLinkInbound } from "@ryco/contracts/node-links";
import { RelayNodeId } from "@ryco/contracts/relay";
import type { RelayE2eeHost } from "@ryco/client-runtime/relay";
import { makeRelayE2eeInitiator } from "@ryco/client-runtime/relay/e2ee";
import { decodeRelayFrame, encodeRelayFrame } from "@ryco/shared/relayCodec";
import { T_HANDSHAKE } from "@ryco/shared/relayE2eeConstants";
import { Deferred, Effect, Exit } from "effect";
import { RpcClient } from "effect/rpc";
import { describe, expect, it, vi } from "vite-plus/test";

import { authorizeRpcPrincipal } from "../auth/wsAuthorization.ts";
import { generateNodeLinkKey, type NodeLinkKeyPair } from "../nodeLinks/nodeLinkKeys.ts";
import {
  nodeLinkE2eeAttempt,
  connectNodeLinkThroughHub,
  type NodeLinkRelaySocket,
} from "../nodeLinks/nodeLinkRelayClient.ts";
import {
  nodeLinkChannelAdmissible,
  nodeLinkChannelAuthorization,
  nodeLinkChannelRole,
  nodeLinkHandshakeVerified,
  nodeLinkRelayPrincipal,
} from "./nodeLinkChannel.ts";
import {
  CAPABILITY,
  CHANNEL_ID,
  HUB_ORIGIN,
  NOW,
  harness as nodeHarness,
  limits,
  stripPrelude,
} from "./testUtils/nodeE2eeChannelHarness.ts";

const LINK = NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa");
const OTHER_LINK = NodeLinkId.make("link_bbbbbbbbbbbbbbbbbbbb");

const inboundLink = (overrides: Partial<NodeLinkInbound> = {}): NodeLinkInbound => ({
  linkId: LINK,
  peerEnvironmentId: EnvironmentId.make("env-laptop"),
  peerLabel: "Laptop",
  role: "operator",
  createdAt: "2026-12-12T10:00:00.000Z",
  ...overrides,
});

describe("nodeLinkChannelAdmissible", () => {
  it("opens only for an inbound link that pinned a key, and never as an account grant", () => {
    const pinned = inboundLink({ peerLinkKey: generateNodeLinkKey().publicKey });
    expect(nodeLinkChannelAdmissible({ inbound: pinned, accountGrant: undefined })).toBe(true);
    expect(nodeLinkChannelAdmissible({ inbound: null, accountGrant: undefined })).toBe(false);
    expect(nodeLinkChannelAdmissible({ inbound: inboundLink(), accountGrant: undefined })).toBe(
      false,
    );
    expect(nodeLinkChannelAdmissible({ inbound: pinned, accountGrant: ["grant"] })).toBe(false);
  });
});

describe("nodeLinkChannelRole", () => {
  const key = generateNodeLinkKey().publicKey;

  it("refuses every call without the inbound link", () => {
    expect(nodeLinkChannelRole({ effectiveRole: "operator", inbound: null, verified: true })).toBe(
      null,
    );
  });

  it("never carries an owner channel", () => {
    expect(
      nodeLinkChannelRole({ effectiveRole: "owner", inbound: inboundLink(), verified: false }),
    ).toBe(null);
  });

  it("refuses every call when the inbound link pinned no key, encrypted or not", () => {
    for (const verified of [false, true]) {
      expect(
        nodeLinkChannelRole({ effectiveRole: "operator", inbound: inboundLink(), verified }),
      ).toBe(null);
    }
  });

  it("refuses every call of an unauthenticated channel when a key is pinned", () => {
    expect(
      nodeLinkChannelRole({
        effectiveRole: "operator",
        inbound: inboundLink({ peerLinkKey: key }),
        verified: false,
      }),
    ).toBe(null);
  });

  it("acts with the lower of the Hub's role and the link's once the key is authenticated", () => {
    const pinned = (role: NodeLinkInbound["role"]) => inboundLink({ role, peerLinkKey: key });
    expect(
      nodeLinkChannelRole({
        effectiveRole: "operator",
        inbound: pinned("operator"),
        verified: true,
      }),
    ).toBe("operator");
    expect(
      nodeLinkChannelRole({ effectiveRole: "operator", inbound: pinned("viewer"), verified: true }),
    ).toBe("viewer");
    expect(
      nodeLinkChannelRole({ effectiveRole: "viewer", inbound: pinned("operator"), verified: true }),
    ).toBe("viewer");
  });
});

describe("nodeLinkRelayPrincipal", () => {
  const authorize = (
    principal: ReturnType<typeof nodeLinkRelayPrincipal>,
    access: "viewer" | "operator",
  ) => Effect.runSyncExit(authorizeRpcPrincipal(principal, access, "orchestration.dispatch"));

  it("reads the inbound link per call: a narrowed link narrows, a removed one refuses", () => {
    let inbound: NodeLinkInbound | null = inboundLink({
      peerLinkKey: generateNodeLinkKey().publicKey,
    });
    const principal = nodeLinkRelayPrincipal({
      channelId: CHANNEL_ID,
      linkId: LINK,
      peerLabel: "Laptop",
      peerEnvironmentId: EnvironmentId.make("environment-laptop"),
      effectiveRole: "operator",
      inbound: () => inbound,
      verified: () => true,
      endToEndEncrypted: () => true,
    });
    expect(principal.nodeLink?.linkId).toBe(LINK);
    expect(principal.relayAuthority?.()).toEqual({ trustSource: "none" });
    expect(Exit.isSuccess(authorize(principal, "operator"))).toBe(true);

    inbound = { ...inbound, role: "viewer" };
    expect(principal.role).toBe("viewer");
    expect(Exit.isFailure(authorize(principal, "operator"))).toBe(true);
    expect(Exit.isSuccess(authorize(principal, "viewer"))).toBe(true);

    inbound = null;
    expect(principal.nodeLink?.admitted?.()).toBe(false);
    expect(Exit.isFailure(authorize(principal, "viewer"))).toBe(true);
  });

  it("refuses even reads on a channel that did not authenticate the pinned key", () => {
    const principal = nodeLinkRelayPrincipal({
      channelId: CHANNEL_ID,
      linkId: LINK,
      peerLabel: "Laptop",
      peerEnvironmentId: EnvironmentId.make("environment-laptop"),
      effectiveRole: "operator",
      inbound: () => inboundLink({ peerLinkKey: generateNodeLinkKey().publicKey }),
      verified: () => false,
      endToEndEncrypted: () => false,
    });
    expect(Exit.isFailure(authorize(principal, "viewer"))).toBe(true);
  });
});

describe("a linked-node channel's end-to-end encryption", () => {
  /**
   * One channel: the node holds `inbound` for `LINK`; the acting node presents `actingKey` for
   * `actingLinkId`, pinning the node's own identity.
   */
  const connect = async (input: {
    readonly inbound: NodeLinkInbound | null;
    readonly actingKey: NodeLinkKeyPair;
    readonly actingLinkId?: NodeLinkId;
  }) => {
    const sessions: Array<Parameters<typeof nodeLinkHandshakeVerified>[0]> = [];
    const node = await nodeHarness({
      effectiveRole: "operator",
      authorization: nodeLinkChannelAuthorization({
        hubOrigin: HUB_ORIGIN,
        linkId: LINK,
        effectiveRole: "operator",
        inbound: () => input.inbound,
      }),
      registerSession: (session) => {
        sessions.push(session);
        return () => undefined;
      },
    });
    const advertisement = await node.open();
    let outbound = Promise.resolve();
    const host: RelayE2eeHost = {
      limits,
      channel: {
        channelId: CHANNEL_ID,
        capability: CAPABILITY,
        effectiveRole: "operator",
        relayProtocolMajor: 1,
        relayProtocolMinor: 2,
      },
      admit: () => ({
        send: (message) => {
          outbound = outbound.then(() => node.deliver(message));
          return true;
        },
        release: () => undefined,
      }),
      lockMode: () => undefined,
      close: () => undefined,
      now: () => NOW,
      setTimeout: () => Symbol("e2ee-deadline"),
      clearTimeout: () => undefined,
    };
    const { attempt } = nodeLinkE2eeAttempt({
      linkId: input.actingLinkId ?? LINK,
      hubOrigin: HUB_ORIGIN,
      pin: {
        hubOrigin: HUB_ORIGIN,
        nodeId: RelayNodeId.make(advertisement.material.nodeId),
        identityFingerprint: Buffer.from(advertisement.material.nodeIdentityFingerprint).toString(
          "base64url",
        ),
        continuityId: advertisement.material.continuityId,
      },
      privateKeyPkcs8: input.actingKey.privateKeyPkcs8,
      now: NOW,
    });
    const machine = makeRelayE2eeInitiator({ host, attempt });
    expect(node.dataPayloads()).toHaveLength(1);
    await machine.intercept(stripPrelude(node.dataPayloads()[0]!));
    await outbound;
    const answer = node.dataPayloads()[1];
    if (answer !== undefined) await machine.intercept(stripPrelude(answer));
    const session = sessions[0];
    const verified =
      session !== undefined &&
      node.session().mode() === "e2ee" &&
      nodeLinkHandshakeVerified(session, { hubOrigin: HUB_ORIGIN, linkId: LINK }, input.inbound);
    return { machine, node, verified };
  };

  it("authenticates the link key the inbound link pinned, and acts with the link's role", async () => {
    const actingKey = generateNodeLinkKey();
    const inbound = inboundLink({ peerLinkKey: actingKey.publicKey });
    const { machine, node, verified } = await connect({ inbound, actingKey });
    expect(machine.mode()).toBe("e2ee");
    expect(node.session().mode()).toBe("e2ee");
    expect(verified).toBe(true);
    expect(nodeLinkChannelRole({ effectiveRole: "operator", inbound, verified })).toBe("operator");
  });

  it("refuses another key", async () => {
    const inbound = inboundLink({ peerLinkKey: generateNodeLinkKey().publicKey });
    const { machine, node, verified } = await connect({
      inbound,
      actingKey: generateNodeLinkKey(),
    });
    expect(machine.mode()).not.toBe("e2ee");
    expect(node.session().mode()).not.toBe("e2ee");
    expect(verified).toBe(false);
    expect(nodeLinkChannelRole({ effectiveRole: "operator", inbound, verified })).toBe(null);
  });

  it("refuses the pinned key presented for another link", async () => {
    const actingKey = generateNodeLinkKey();
    const inbound = inboundLink({ peerLinkKey: actingKey.publicKey });
    const { machine, node, verified } = await connect({
      inbound,
      actingKey,
      actingLinkId: OTHER_LINK,
    });
    expect(machine.mode()).not.toBe("e2ee");
    expect(node.session().mode()).not.toBe("e2ee");
    expect(verified).toBe(false);
  });

  it("admits no key at all when the inbound link pinned none", async () => {
    const { machine, verified } = await connect({
      inbound: inboundLink(),
      actingKey: generateNodeLinkKey(),
    });
    expect(machine.mode()).not.toBe("e2ee");
    expect(verified).toBe(false);
  });
});

async function openLinkedChannel(
  options: {
    ticketStatus?: number;
    stallHandshake?: boolean;
    expired?: boolean;
    onClose?: () => void;
  } = {},
) {
  const acting = generateNodeLinkKey();
  const inbound = inboundLink({ peerLinkKey: acting.publicKey });
  const node = await nodeHarness({
    protocolMinor: 3,
    effectiveRole: "operator",
    authorization: nodeLinkChannelAuthorization({
      hubOrigin: HUB_ORIGIN,
      linkId: LINK,
      effectiveRole: "operator",
      inbound: () => inbound,
    }),
  });
  const { material } = await node.open();
  const nodeId = RelayNodeId.make(material.nodeId);
  const pin = {
    hubOrigin: HUB_ORIGIN,
    nodeId,
    identityFingerprint: Buffer.from(material.nodeIdentityFingerprint).toString("base64url"),
    continuityId: material.continuityId,
  };
  const version = { protocolMajor: 1, protocolMinor: 3 } as const;
  const sourceNodeId = RelayNodeId.make("node_" + "Z".repeat(22));
  const events = new EventTarget();
  const deliver = (input: unknown) => {
    const encoded = encodeRelayFrame(input);
    if (!encoded.ok) throw new Error(encoded.error.code);
    events.dispatchEvent(
      new MessageEvent("message", { data: Uint8Array.from(encoded.value).buffer }),
    );
  };
  let index = 0;
  const flush = () => {
    for (const payload of node.dataPayloads().slice(index)) {
      deliver({ type: "data", ...version, channelId: CHANNEL_ID, sequence: index++, payload });
    }
  };
  const socket: NodeLinkRelaySocket = {
    binaryType: "",
    bufferedAmount: 0,
    readyState: 1,
    addEventListener: (type, fn) => events.addEventListener(type, fn),
    close: options.onClose ?? (() => undefined),
    send: (bytes) => {
      const decoded = decodeRelayFrame(bytes);
      if (!decoded.ok) throw new Error(decoded.error.code);
      const frame = decoded.value;
      if (frame.type === "auth")
        queueMicrotask(() => {
          deliver({ type: "ready", ...version, limits });
          deliver({
            type: "channel.open",
            ...version,
            channelId: CHANNEL_ID,
            capability: CAPABILITY,
            effectiveRole: "operator",
            nodeLink: { linkId: LINK, sourceNodeId },
          });
          deliver({ type: "channel.accept", ...version, channelId: CHANNEL_ID });
          flush();
        });
      if (frame.type === "data") {
        if (options.stallHandshake) {
          queueMicrotask(() => vi.advanceTimersByTime(T_HANDSHAKE));
          return;
        }
        void node.deliver(frame.payload).then(flush);
      }
    },
  };
  const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
  try {
    const connected = Deferred.makeUnsafe<void>();
    const disconnected = Deferred.makeUnsafe<void>();
    return await Effect.runPromise(
      Effect.scoped(
        connectNodeLinkThroughHub({
          linkId: LINK,
          peerLabel: "Peer",
          pin,
          privateKeyPkcs8: acting.privateKeyPkcs8,
          access: {
            hubOrigin: HUB_ORIGIN,
            readPin: async () => null,
            proofs: {
              hubOrigin: HUB_ORIGIN,
              connector: { asIdentityOwner: (run) => run() },
              identity: {
                createRelayAuthenticationFrame: async () => ({
                  type: "auth",
                  peer: "node",
                  ...version,
                  nodeId: sourceNodeId,
                  nonce: new Uint8Array(32),
                  signature: new Uint8Array(64),
                }),
              },
            },
          },
          fetch: Object.assign(
            async () =>
              options.ticketStatus !== undefined
                ? Response.json({}, { status: options.ticketStatus })
                : Response.json({
                    outcome: "issued",
                    relayTicket: Buffer.alloc(32, 1).toString("base64url"),
                    expiresAt: new Date(NOW + (options.expired ? -1 : 30_000)).toISOString(),
                    targetNodeId: nodeId,
                    role: "operator",
                  }),
            { preconnect: () => undefined },
          ),
          createSocket: () => {
            queueMicrotask(() => events.dispatchEvent(new Event("open")));
            return socket;
          },
        }).pipe(
          // The link pool waits for the real RPC reader and reopens after its disconnect.
          Effect.provideService(RpcClient.ConnectionHooks, {
            onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
            onDisconnect: Deferred.succeed(disconnected, undefined).pipe(Effect.asVoid),
          }),
          Effect.andThen(Deferred.await(connected)),
          Effect.andThen(
            Effect.sync(() => {
              expect(node.session().mode()).toBe("e2ee");
              events.dispatchEvent(new Event("close"));
            }),
          ),
          Effect.andThen(Deferred.await(disconnected)),
          Effect.match({ onFailure: (failure) => failure, onSuccess: () => "connected" as const }),
        ),
      ),
    );
  } finally {
    clock.mockRestore();
    await node.closeFromPeer();
  }
}

it("opens a linked node channel through the full relay client on protocol 1.3", async () => {
  expect(await openLinkedChannel()).toBe("connected");
});

it("closes the socket if the ticket expired before the relay engine started", async () => {
  const onClose = vi.fn();
  expect(await openLinkedChannel({ expired: true, onClose })).toMatchObject({
    reason: "unreachable",
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it("reports a local handshake timeout without recommending relinking", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    expect(await openLinkedChannel({ stallHandshake: true })).toMatchObject({
      reason: "unreachable",
      message: expect.stringContaining("timed out"),
    });
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [408, "unreachable"],
  [503, "unreachable"],
  [403, "rejected"],
] as const)("classifies a Hub ticket response of %i as %s", async (ticketStatus, reason) => {
  expect(await openLinkedChannel({ ticketStatus })).toMatchObject({ reason });
});
