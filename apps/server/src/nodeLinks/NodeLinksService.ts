/**
 * NodeLinks - the service tag and shape of this node's links (`docs/linked-nodes.md`).
 *
 * Kept apart from the implementation (`NodeLinks.ts`), which the server loads with its first use
 * (`NodeLinksDeferred.ts`), so the boot path carries only this tag (serverBundleBoundaries.test.ts).
 *
 * @module NodeLinksService
 */
import type { EnvironmentId } from "@ryco/contracts";
import type {
  NodeLinkAddOutboundInput,
  NodeLinkId,
  NodeLinkInvite,
  NodeLinkList,
  NodeLinkOutbound,
  NodeLinkPrepareInboundInput,
  NodeLinkPrepareOutboundInput,
  NodeLinkPrepareOutboundResult,
  NodeLinkRpcError,
  NodeLinkUpdateOutboundInput,
} from "@ryco/contracts/node-links";
import { Context, Duration, Effect, Schedule, type Scope } from "effect";

import type { CliRemoteRpcClient } from "../cliRemote/remotes.ts";

/** The RPC client a link lends: the target's whole application API, at the link's role. */
export type NodeLinkRpcClient = CliRemoteRpcClient;

/** A link's session is renewed when it is older than this (sessions last 30 days). */
export const NODE_LINK_SESSION_RENEW_AFTER = Duration.days(7);
/** How often due sessions are renewed in the background. */
export const NODE_LINK_RENEW_EVERY = Duration.hours(3);
/** The first renewal run after the node starts. */
export const NODE_LINK_RENEW_FIRST_AFTER = Duration.minutes(2);

export interface NodeLinksShape {
  readonly list: Effect.Effect<NodeLinkList>;
  /** Makes the key of a link this node is about to act through, and answers its public half. */
  readonly prepareOutbound: (
    input: NodeLinkPrepareOutboundInput,
  ) => Effect.Effect<NodeLinkPrepareOutboundResult, NodeLinkRpcError>;
  readonly prepareInbound: (
    input: NodeLinkPrepareInboundInput,
  ) => Effect.Effect<NodeLinkInvite, NodeLinkRpcError>;
  readonly addOutbound: (
    input: NodeLinkAddOutboundInput,
  ) => Effect.Effect<NodeLinkOutbound, NodeLinkRpcError>;
  readonly updateOutbound: (
    input: NodeLinkUpdateOutboundInput,
  ) => Effect.Effect<NodeLinkOutbound, NodeLinkRpcError>;
  readonly removeOutbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkRpcError>;
  readonly removeInbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkRpcError>;
  /** The outbound link to a node, by environment id. */
  readonly outboundFor: (
    peerEnvironmentId: EnvironmentId,
  ) => Effect.Effect<NodeLinkOutbound | null>;
  /**
   * Renews every link session that is due. Runs in the background every few hours
   * (`forkNodeLinkRenewal`); failures are recorded on their link.
   */
  readonly renewDueSessions: Effect.Effect<void>;
  /**
   * Runs `use` with an RPC client for the link's target. The connection is shared, opened on
   * first use and closed when idle; a call that fails on a broken socket retires it, so the next
   * call connects again. A link that could not be reached is not tried again for a while
   * (15 seconds, doubling to 5 minutes): meanwhile calls fail at once as `unreachable`.
   */
  readonly withPeer: <A, E, R>(
    linkId: NodeLinkId,
    use: (client: NodeLinkRpcClient) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | NodeLinkRpcError, R>;
}

export class NodeLinks extends Context.Service<NodeLinks, NodeLinksShape>()(
  "ryco/nodeLinks/NodeLinks",
) {}

/**
 * Runs `renew` in the background, first two minutes after start and then every three hours, for
 * as long as the layer's scope lives, so a link nobody used for weeks does not quietly expire.
 */
export const forkNodeLinkRenewal = (
  renew: Effect.Effect<void>,
): Effect.Effect<void, never, Scope.Scope> =>
  renew.pipe(
    Effect.catchCause((cause) => Effect.logWarning("node-links.renewal-failed", { cause })),
    Effect.delay(NODE_LINK_RENEW_FIRST_AFTER),
    Effect.repeat(Schedule.spaced(NODE_LINK_RENEW_EVERY)),
    Effect.forkScoped,
    Effect.asVoid,
  );
