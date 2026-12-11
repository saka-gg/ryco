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

export const NODE_LINK_WS_METHODS = {
  list: "nodeLinks.list",
  prepareInbound: "nodeLinks.prepareInbound",
  addOutbound: "nodeLinks.addOutbound",
  updateOutbound: "nodeLinks.updateOutbound",
  remove: "nodeLinks.remove",
} as const;

/** Links a node keeps in each direction. */
export const NODE_LINK_MAX_PER_DIRECTION = 32;
/** How long an invite can be redeemed. */
export const NODE_LINK_INVITE_TTL_MINUTES = 15;
/** Subject prefix of the direct sessions links hold on their target. */
export const NODE_LINK_SESSION_SUBJECT_PREFIX = "node-link:";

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

/** An address of the target the acting node may try, most private first. */
export const NodeLinkEndpoint = Schema.Struct({
  httpBaseUrl: HttpUrl,
  wsBaseUrl: WsUrl,
});
export type NodeLinkEndpoint = typeof NodeLinkEndpoint.Type;

/** The acting node's side of a link. */
export const NodeLinkOutbound = Schema.Struct({
  linkId: NodeLinkId,
  peerEnvironmentId: EnvironmentId,
  peerLabel: NodeLabel,
  role: NodeLinkRole,
  agentWrites: NodeLinkAgentWrites,
  /** The address the link last connected through; absent before it connected. */
  endpoint: Schema.optionalKey(NodeLinkEndpoint),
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
  expiresAt: IsoDateTime,
});
export type NodeLinkInvite = typeof NodeLinkInvite.Type;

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
