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

// --- Acting node → Hub: `POST /api/node/relay/link-tickets` ------------------------------------

export const NODE_LINK_RELAY_TICKET_PATH = "/api/node/relay/link-tickets";

export const NodeLinkRelayTicketInput = Schema.Struct({
  proof: NodeHubProof,
  linkId: NodeLinkId,
});
export type NodeLinkRelayTicketInput = typeof NodeLinkRelayTicketInput.Type;

export const NodeLinkRelayTicketResult = Schema.Struct({
  /** Single use, bound to the acting node's current key; redeem on the linked-node route. */
  relayTicket: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  expiresAt: Schema.String,
  targetNodeId: RelayNodeId,
  role: NodeLinkRole,
});
export type NodeLinkRelayTicketResult = typeof NodeLinkRelayTicketResult.Type;

/** Why the Hub refused a ticket; the acting node shows it on the link. */
export const NodeLinkRelayTicketRefusal = Schema.Literals([
  "link-unknown",
  "link-revoked",
  "not-link-source",
  "target-offline",
  "target-unsupported",
  "space-mismatch",
  "owner-missing",
]);
export type NodeLinkRelayTicketRefusal = typeof NodeLinkRelayTicketRefusal.Type;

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
