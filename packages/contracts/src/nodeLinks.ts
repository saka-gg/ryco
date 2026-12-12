/**
 * Linked nodes: one node acting on another (`docs/linked-nodes.md`).
 *
 * A link is directional. On the acting node it is an outbound link, holding a
 * session on the target; on the target it is an inbound link, which decides
 * the role that session acts with. An owner app connected to both nodes
 * creates links, in both directions by default: it asks the target for a
 * one-time invite (`nodeLinks.prepareInbound`) and hands it to the acting node
 * (`nodeLinks.addOutbound`), which redeems it at the target itself.
 *
 * Views never carry credentials: the invite's credential crosses the app once
 * and is then held only by the acting node.
 *
 * @module nodeLinks
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RelayNodeId } from "./relayNodeId.ts";

export { NODE_LINK_WS_METHODS } from "./nodeLinkMethods.ts";

/** Links a node keeps in each direction. */
export const NODE_LINK_MAX_PER_DIRECTION = 32;
/** How long an invite can be redeemed. */
export const NODE_LINK_INVITE_TTL_MINUTES = 15;
/**
 * Subject prefix of the direct sessions links hold on their target. Not exported: read it through
 * the helpers below. An exported constant only they use is tree-shaken out of client bundles
 * while a dynamic `import()` of this module still lists it, which makes Rolldown emit a getter of
 * a missing binding (and panic while chunking Desktop main).
 */
const NODE_LINK_SESSION_SUBJECT_PREFIX = "node-link:";

export const NodeLinkId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{16,64}$/u),
).pipe(Schema.brand("NodeLinkId"));
export type NodeLinkId = typeof NodeLinkId.Type;

/** What the acting node may do on the target: read, or also run ordinary workspace work. */
export const NodeLinkRole = Schema.Literals(["viewer", "operator"]);
export type NodeLinkRole = typeof NodeLinkRole.Type;

/**
 * Whether an agent's writes over the link (new threads, messages, interrupts, imports) wait for
 * the user's approval (`ask`) or run like on the agent's own node (`auto`). Reads never ask.
 */
export const NodeLinkAgentWrites = Schema.Literals(["ask", "auto"]);
export type NodeLinkAgentWrites = typeof NodeLinkAgentWrites.Type;

const NodeLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const HttpUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^https?:\/\//u),
);
const WsUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^wss?:\/\//u),
);

/**
 * How an outbound link reaches its target: `direct` over an address of the target (a session the
 * link holds there), `hub` through the Hub's relay (`nodeLinkRelay.ts`).
 */
export const NodeLinkTransport = Schema.Literals(["direct", "hub"]);
export type NodeLinkTransport = typeof NodeLinkTransport.Type;

/**
 * The acting node's link key: the public half of a P-256 key the acting node keeps for one link,
 * as the uncompressed point (65 bytes) in unpadded base64url. Through the Hub, the target admits
 * past viewer only a channel whose end-to-end encryption authenticated this key.
 */
export const NodeLinkKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{87}$/u)).pipe(
  Schema.brand("NodeLinkKey"),
);
export type NodeLinkKey = typeof NodeLinkKey.Type;

/**
 * What the acting node pins of the target for links through the Hub: the target's Hub, its node
 * id there, and the identity it proves in every channel's end-to-end encryption (its node
 * identity key fingerprint and continuity id, `docs/relay-e2ee-protocol.md` §13.1). Trust never
 * comes from the Hub: a channel whose node does not prove this identity is closed.
 */
export const NodeLinkHubPin = Schema.Struct({
  hubOrigin: TrimmedNonEmptyString.check(
    Schema.isMaxLength(512),
    Schema.isPattern(/^https?:\/\/[^/?#]+$/u),
  ),
  nodeId: RelayNodeId,
  /** Unpadded base64url of the 32-byte `ryco.node-key.v1` fingerprint. */
  identityFingerprint: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  continuityId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type NodeLinkHubPin = typeof NodeLinkHubPin.Type;

/** An address of the target the acting node may try, most private first. */
export const NodeLinkEndpoint = Schema.Struct({
  httpBaseUrl: HttpUrl,
  wsBaseUrl: WsUrl,
});
export type NodeLinkEndpoint = typeof NodeLinkEndpoint.Type;

/** How a link may reach its target, in the order it tries them. */
export const NodeLinkTransports = Schema.Array(NodeLinkTransport).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2),
);

/** The acting node's side of a link. */
export const NodeLinkOutbound = Schema.Struct({
  linkId: NodeLinkId,
  peerEnvironmentId: EnvironmentId,
  peerLabel: NodeLabel,
  role: NodeLinkRole,
  agentWrites: NodeLinkAgentWrites,
  /**
   * How the link may reach the target, in the order it tries them. Absent from nodes older than
   * links through the Hub: such a link goes directly only.
   */
  transports: Schema.optionalKey(NodeLinkTransports),
  /** The address the link last connected through directly; absent before it did. */
  endpoint: Schema.optionalKey(NodeLinkEndpoint),
  /** The transport of the last connection that worked. */
  connectedVia: Schema.optionalKey(NodeLinkTransport),
  createdAt: IsoDateTime,
  lastConnectedAt: Schema.optionalKey(IsoDateTime),
  /** Why the last connection failed, in words; cleared by the next success. */
  lastError: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type NodeLinkOutbound = typeof NodeLinkOutbound.Type;

/** The target's side of a link. */
export const NodeLinkInbound = Schema.Struct({
  linkId: NodeLinkId,
  peerEnvironmentId: EnvironmentId,
  peerLabel: NodeLabel,
  role: NodeLinkRole,
  /**
   * The acting node's link key, pinned when the link was made. Through the Hub, a channel for
   * this link must authenticate it end to end, or it is refused; without one, such a channel
   * acts at viewer at most.
   */
  peerLinkKey: Schema.optionalKey(NodeLinkKey),
  createdAt: IsoDateTime,
  /** Set once the acting node redeemed the invite. */
  redeemedAt: Schema.optionalKey(IsoDateTime),
});
export type NodeLinkInbound = typeof NodeLinkInbound.Type;

export const NodeLinkList = Schema.Struct({
  outbound: Schema.Array(NodeLinkOutbound),
  inbound: Schema.Array(NodeLinkInbound),
});
export type NodeLinkList = typeof NodeLinkList.Type;

export const NodeLinkPrepareInboundInput = Schema.Struct({
  /** Minted by the app; the same id names the link on both nodes. */
  linkId: NodeLinkId,
  /** The node that will act on this one. */
  peerEnvironmentId: EnvironmentId,
  peerLabel: NodeLabel,
  role: NodeLinkRole,
  /** The acting node's link key (`nodeLinks.prepareOutbound`), pinned on this node. */
  peerLinkKey: Schema.optionalKey(NodeLinkKey),
});
export type NodeLinkPrepareInboundInput = typeof NodeLinkPrepareInboundInput.Type;

/**
 * What the acting node needs to redeem a link at the target: who the target is, where it may be
 * reached, and a one-time credential bound to the link.
 */
export const NodeLinkInvite = Schema.Struct({
  linkId: NodeLinkId,
  environmentId: EnvironmentId,
  label: NodeLabel,
  role: NodeLinkRole,
  credential: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  endpoints: Schema.Array(NodeLinkEndpoint).check(Schema.isMaxLength(16)),
  /** Present when the target is enrolled with a Hub: what the acting node pins to use it. */
  hub: Schema.optionalKey(NodeLinkHubPin),
  expiresAt: IsoDateTime,
});
export type NodeLinkInvite = typeof NodeLinkInvite.Type;

/**
 * The first step on the acting node, before the target is asked for an invite: the acting node
 * makes the link's key and answers its public half, which the app hands to the target
 * (`NodeLinkPrepareInboundInput.peerLinkKey`).
 */
export const NodeLinkPrepareOutboundInput = Schema.Struct({ linkId: NodeLinkId });
export type NodeLinkPrepareOutboundInput = typeof NodeLinkPrepareOutboundInput.Type;

export const NodeLinkPrepareOutboundResult = Schema.Struct({
  linkId: NodeLinkId,
  linkKey: NodeLinkKey,
});
export type NodeLinkPrepareOutboundResult = typeof NodeLinkPrepareOutboundResult.Type;

export const NodeLinkAddOutboundInput = Schema.Struct({
  invite: NodeLinkInvite,
  agentWrites: NodeLinkAgentWrites,
  /**
   * Addresses the app reaches the target by, tried after the invite's own. An app may know an
   * address the target cannot advertise (an SSH tunnel's, a reverse proxy's).
   */
  extraEndpoints: Schema.optionalKey(Schema.Array(NodeLinkEndpoint).check(Schema.isMaxLength(8))),
});
export type NodeLinkAddOutboundInput = typeof NodeLinkAddOutboundInput.Type;

export const NodeLinkUpdateOutboundInput = Schema.Struct({
  linkId: NodeLinkId,
  agentWrites: NodeLinkAgentWrites,
});
export type NodeLinkUpdateOutboundInput = typeof NodeLinkUpdateOutboundInput.Type;

export const NodeLinkDirection = Schema.Literals(["outbound", "inbound"]);
export type NodeLinkDirection = typeof NodeLinkDirection.Type;

export const NodeLinkRemoveInput = Schema.Struct({
  linkId: NodeLinkId,
  direction: NodeLinkDirection,
});
export type NodeLinkRemoveInput = typeof NodeLinkRemoveInput.Type;

export const NodeLinkRemoveResult = Schema.Struct({ removed: Schema.Boolean });
export type NodeLinkRemoveResult = typeof NodeLinkRemoveResult.Type;

export const NodeLinkErrorReason = Schema.Literals([
  "not-found",
  "limit",
  "self",
  "unreachable",
  "identity-mismatch",
  "rejected",
  "storage",
]);
export type NodeLinkErrorReason = typeof NodeLinkErrorReason.Type;

export class NodeLinkRpcError extends Schema.TaggedError<NodeLinkRpcError>()("NodeLinkRpcError", {
  reason: NodeLinkErrorReason,
  message: TrimmedNonEmptyString,
}) {}

/** True for a session a link holds on this node. */
export const isNodeLinkSessionSubject = (subject: string): boolean =>
  subject.startsWith(NODE_LINK_SESSION_SUBJECT_PREFIX);

export const nodeLinkSessionSubject = (linkId: NodeLinkId): string =>
  `${NODE_LINK_SESSION_SUBJECT_PREFIX}${linkId}`;

/** The link id a link session's subject names, or null for any other subject. */
export const nodeLinkIdOfSubject = (subject: string): NodeLinkId | null => {
  if (!isNodeLinkSessionSubject(subject)) return null;
  return Option.getOrNull(
    Schema.decodeUnknownOption(NodeLinkId)(subject.slice(NODE_LINK_SESSION_SUBJECT_PREFIX.length)),
  );
};
