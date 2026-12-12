/**
 * Linked nodes through the Hub (`docs/linked-nodes.md`), kept in step with the Hub.
 *
 * A link the owner created on both nodes (`nodeLinks.ts`) is also registered with the Hub, by
 * the owner's own Hub session, so the Hub lets the acting node open relay channels to the target
 * at the link's role. The acting node asks for a single-use ticket with a node-identity proof and
 * opens the channel on its own relay route; the Hub opens it on the target with the link named in
 * `channel.open`. The Hub only routes; the target still requires its own inbound link and, for
 * anything past viewer, an end-to-end encrypted channel that authenticates the acting node's link
 * key, which the target pinned when the link was created.
 *
 * @module nodeLinkRelay
 */
import * as Schema from "effect/Schema";

import { NodeLinkId, NodeLinkRole } from "./nodeLinks.ts";
import { NodeHubProof } from "./nodeProof.ts";
import { RelayNodeId } from "./relayNodeId.ts";

/**
 * The relay node feature a target advertises when it accepts linked-node channels. The Hub opens
 * a linked-node channel only on a node that advertised it on its current connection, so a node
 * that predates links never sees one.
 */
export const NODE_LINK_RELAY_FEATURE = "node-link-channels";

// --- Owner → Hub: register, list and revoke links (Hub session, CSRF) ---------------------------

export const HUB_NODE_LINKS_PATH = "/api/node-links";

/** A node as the Hub names it: the environment id hosted clients key it by. */
const HubEnvironmentId = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
);

/**
 * `POST` registers a link and answers the {@link HubNodeLink}. The caller must be an owner of the
 * space that holds both nodes, and neither node may be revoked. Registering a link between two
 * nodes that already have one in that direction replaces it; registering the same `linkId` again
 * answers the existing link. `GET` lists the space's active links; `DELETE /:linkId` revokes one,
 * closing its open channels at once. Refusals answer 4xx with `{ error }`, one of
 * {@link HubNodeLinkRefusal}.
 */
export const HubNodeLinkCreateInput = Schema.Struct({
  linkId: NodeLinkId,
  sourceEnvironmentId: HubEnvironmentId,
  targetEnvironmentId: HubEnvironmentId,
  role: NodeLinkRole,
});
export type HubNodeLinkCreateInput = typeof HubNodeLinkCreateInput.Type;

export const HubNodeLink = Schema.Struct({
  linkId: NodeLinkId,
  sourceEnvironmentId: HubEnvironmentId,
  targetEnvironmentId: HubEnvironmentId,
  role: NodeLinkRole,
  createdAt: Schema.String,
});
export type HubNodeLink = typeof HubNodeLink.Type;

export const HubNodeLinkList = Schema.Struct({ links: Schema.Array(HubNodeLink) });
export type HubNodeLinkList = typeof HubNodeLinkList.Type;

export const HubNodeLinkRevokeResult = Schema.Struct({ revoked: Schema.Boolean });
export type HubNodeLinkRevokeResult = typeof HubNodeLinkRevokeResult.Type;

export const HubNodeLinkRefusal = Schema.Literals([
  /** No node of the caller's space has that environment id. */
  "node-unknown",
  "node-revoked",
  "space-mismatch",
  /** Source and target are the same node. */
  "self",
  /** The caller is not an owner of the space. */
  "not-owner",
  /** The `linkId` names another pair of nodes. */
  "link-conflict",
  "not-found",
]);
export type HubNodeLinkRefusal = typeof HubNodeLinkRefusal.Type;

// --- Desktop renderer → Desktop main: register with Desktop's own Hub session -----------------

/**
 * Why Desktop main did not register a link for the renderer (`DesktopBridge.createHubNodeLink`):
 * the Hub's own refusal ({@link HubNodeLinkRefusal}), `signed-out` when Desktop holds no Hub
 * session, `invalid-request` when the input did not decode, and `unavailable` for anything else
 * (the Hub did not answer, or answered something Desktop does not name).
 */
export const DesktopHubNodeLinkRefusal = Schema.Literals([
  ...HubNodeLinkRefusal.literals,
  "signed-out",
  "invalid-request",
  "unavailable",
]);
export type DesktopHubNodeLinkRefusal = typeof DesktopHubNodeLinkRefusal.Type;

/** Desktop main's answer to a link registration; it never throws across the preload. */
export const DesktopHubNodeLinkResult = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("registered"), link: HubNodeLink }),
  Schema.Struct({ outcome: Schema.Literal("refused"), reason: DesktopHubNodeLinkRefusal }),
]);
export type DesktopHubNodeLinkResult = typeof DesktopHubNodeLinkResult.Type;

// --- Acting node → Hub: `POST /api/node/relay/link-tickets` ------------------------------------

export const NODE_LINK_RELAY_TICKET_PATH = "/api/node/relay/link-tickets";

export const NodeLinkRelayTicketInput = Schema.Struct({
  proof: NodeHubProof,
  linkId: NodeLinkId,
});
export type NodeLinkRelayTicketInput = typeof NodeLinkRelayTicketInput.Type;

/** Why the Hub refused a ticket; the acting node shows it on the link. */
export const NodeLinkRelayTicketRefusal = Schema.Literals([
  /** The Hub has no such link: the owner never registered it there. */
  "link-unknown",
  /** The link, or one of its nodes, was revoked. */
  "link-revoked",
  /** The proof's node is not the link's acting node. */
  "not-link-source",
  /** The target has no relay connection now. Retryable. */
  "target-offline",
  /** The target's connection did not advertise {@link NODE_LINK_RELAY_FEATURE}. Retryable. */
  "target-unsupported",
  /** The two nodes are no longer in one space. */
  "space-mismatch",
  /** Whoever registered the link is no longer an owner of the space. */
  "owner-missing",
]);
export type NodeLinkRelayTicketRefusal = typeof NodeLinkRelayTicketRefusal.Type;

export const NodeLinkRelayTicketIssued = Schema.Struct({
  outcome: Schema.Literal("issued"),
  /** Single use, bound to the acting node's current key; redeem on the linked-node route. */
  relayTicket: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  expiresAt: Schema.String,
  targetNodeId: RelayNodeId,
  role: NodeLinkRole,
});
export type NodeLinkRelayTicketIssued = typeof NodeLinkRelayTicketIssued.Type;

/**
 * The Hub's answer to an authenticated node's ticket request (HTTP 200). A request whose proof
 * the Hub does not accept gets 401, and one over the rate 429, as on the other node-proof routes.
 */
export const NodeLinkRelayTicketResult = Schema.Union([
  NodeLinkRelayTicketIssued,
  Schema.Struct({ outcome: Schema.Literal("refused"), reason: NodeLinkRelayTicketRefusal }),
]);
export type NodeLinkRelayTicketResult = typeof NodeLinkRelayTicketResult.Type;

// --- Acting node → Hub: the linked-node relay route ---------------------------------------------

/**
 * The acting node's relay route: no cookie, Authorization header or Origin, and a first frame
 * that is a client `auth` frame carrying the ticket.
 */
export const NODE_LINK_RELAY_ROUTE = "/v1/relay/node-link";

/**
 * What `channel.open` carries on the target for a linked-node channel (protocol minor 3 or newer,
 * only to nodes that advertised {@link NODE_LINK_RELAY_FEATURE}). `effectiveRole` is the Hub's
 * record of the link's role; the target acts with the lower of it and its own inbound link's.
 */
export const RelayNodeLinkChannelContext = Schema.Struct({
  linkId: NodeLinkId,
  sourceNodeId: RelayNodeId,
});
export type RelayNodeLinkChannelContext = typeof RelayNodeLinkChannelContext.Type;

/**
 * The account id a linked-node channel's end-to-end encryption names (§8.3 element 10 and the
 * client prekey certificate): the link, not a Hub account. The target expects exactly this value
 * for the link `channel.open` named, so the handshake binds the link id too; the Hub never sees
 * it, as it travels inside the encrypted handshake.
 */
export const nodeLinkE2eeAccountId = (linkId: NodeLinkId): string => `node-link:${linkId}`;
