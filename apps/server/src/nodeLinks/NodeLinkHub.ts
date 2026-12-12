/**
 * NodeLinkHub - where links meet this node's Hub connector (`docs/linked-nodes.md`, "Through the
 * Hub").
 *
 * The connector is built late, after the router serves, and links are built early, with auth.
 * Neither waits for the other: the connector attaches what links need from it once it exists
 * (the Hub origin, node proofs, this node's identity as a link pins it), and registers each
 * linked-node channel it opens so that removing the inbound link closes the channel at once.
 *
 * @module NodeLinkHub
 */
import type { NodeLinkHubPin, NodeLinkId } from "@ryco/contracts/node-links";
import { Context, Effect, Layer } from "effect";

import type { NodeProofSource } from "../hubConnector/nodeProofPost.ts";

/** What links use of the Hub connector. */
export interface NodeLinkHubAccess {
  /** The Hub this node is enrolled with, as a canonical origin. */
  readonly hubOrigin: string;
  /** Fresh node proofs for this Hub, taken as the identity owner. */
  readonly proofs: NodeProofSource;
  /**
   * This node's identity on the Hub as an acting node pins it: its node id, identity
   * fingerprint and continuity id, from the capability statement it advertises. Null when the
   * node cannot advertise one now (not enrolled, or its continuity unresolved).
   */
  readonly readPin: () => Promise<NodeLinkHubPin | null>;
}

export interface NodeLinkHubShape {
  /** Called by the connector once it exists; the returned function detaches it. */
  readonly attach: (access: NodeLinkHubAccess) => () => void;
  /** The attached connector's access, or null while there is none. */
  readonly access: () => NodeLinkHubAccess | null;
  /** Registers an open linked-node channel; the returned function unregisters it. */
  readonly registerChannel: (linkId: NodeLinkId, close: () => void) => () => void;
  /** Closes every open channel of an inbound link. */
  readonly closeChannels: (linkId: NodeLinkId) => number;
}

export class NodeLinkHub extends Context.Service<NodeLinkHub, NodeLinkHubShape>()(
  "ryco/nodeLinks/NodeLinkHub",
) {}

export const makeNodeLinkHub = (): NodeLinkHubShape => {
  let attached: NodeLinkHubAccess | null = null;
  const channels = new Map<NodeLinkId, Set<() => void>>();
  return {
    attach: (access) => {
      attached = access;
      return () => {
        if (attached === access) attached = null;
      };
    },
    access: () => attached,
    registerChannel: (linkId, close) => {
      const closers = channels.get(linkId) ?? new Set<() => void>();
      // Its own function, so one channel registering the same closer twice stays two entries.
      const closer = () => close();
      closers.add(closer);
      channels.set(linkId, closers);
      return () => {
        closers.delete(closer);
        if (closers.size === 0 && channels.get(linkId) === closers) channels.delete(linkId);
      };
    },
    closeChannels: (linkId) => {
      const closers = channels.get(linkId);
      if (closers === undefined) return 0;
      channels.delete(linkId);
      for (const close of closers) {
        try {
          close();
        } catch {
          // One channel that fails to close never keeps the others open.
        }
      }
      return closers.size;
    },
  };
};

export const NodeLinkHubLive: Layer.Layer<NodeLinkHub> = Layer.effect(
  NodeLinkHub,
  Effect.sync(makeNodeLinkHub),
);
