// FILE: LinkedNodesSettings.logic.ts
// Purpose: What Settings → Linked nodes shows and sends, as pure functions: which known nodes
//          can be linked (and why not), each node's own environment id, and the addresses this
//          app reaches a node by that the other node may try.
// Layer: Web UI logic, pure. The orchestration itself is `@ryco/client-runtime/nodeLinks`.

import {
  nodeLinkUnavailableReason,
  type NodeLinkUnavailableReason,
} from "@ryco/client-runtime/nodeLinks";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import type { EnvironmentId } from "@ryco/contracts";
import type { NodeLinkEndpoint } from "@ryco/contracts/node-links";
import { isLoopbackHostname } from "@ryco/shared/loopbackHost";

/** What the app knows of a node's own server: its descriptor's id and link support. */
export interface NodeOwnFacts {
  /** The id the node's own descriptor states; a hosted client may key the node by another. */
  readonly environmentId: EnvironmentId;
  /** `capabilities.nodeLinks`; false when the descriptor is known and lacks it. */
  readonly nodeLinks: boolean;
}

export interface LinkableNode {
  /** The id this app keys the node by (its connection, the catalog). */
  readonly key: EnvironmentId;
  /** The node's own environment id: the one links record, and the other node sees. */
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly entry: NodeCatalogEntry;
  readonly unavailable: NodeLinkUnavailableReason | null;
}

/**
 * Every node of the catalog as the link UI sees it, in catalog order: each with its own id and
 * the reason it can't be linked now, if any.
 */
export function buildLinkableNodes(input: {
  readonly nodes: ReadonlyArray<NodeCatalogEntry>;
  readonly ownerEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly ownFacts: (key: EnvironmentId) => NodeOwnFacts | null;
}): ReadonlyArray<LinkableNode> {
  return input.nodes.map((entry) => {
    const facts = input.ownFacts(entry.environmentId);
    return {
      key: entry.environmentId,
      environmentId: facts?.environmentId ?? entry.environmentId,
      label: entry.label,
      entry,
      unavailable: nodeLinkUnavailableReason({
        online: entry.presence === "online",
        owner: input.ownerEnvironmentIds.has(entry.environmentId),
        capability: facts?.nodeLinks,
      }),
    };
  });
}

/** Two lists the same when every node shows the same, so a re-read that changes nothing re-renders nothing. */
export function sameLinkableNodes(
  left: ReadonlyArray<LinkableNode>,
  right: ReadonlyArray<LinkableNode>,
): boolean {
  return (
    left.length === right.length &&
    left.every((node, index) => {
      const other = right[index]!;
      return (
        node.entry === other.entry &&
        node.key === other.key &&
        node.environmentId === other.environmentId &&
        node.unavailable === other.unavailable
      );
    })
  );
}

const MAX_URL_LENGTH = 2048;
const MAX_EXTRA_ENDPOINTS = 8;

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * The addresses this app reaches the target by, for the acting node to try after the ones the
 * target advertises. A loopback address names the machine this app runs on, so it reaches the
 * target only from that machine: it is passed only when the acting node is this device (an SSH
 * tunnel this app holds). Malformed addresses are left out.
 */
export function extraEndpointsForLink(input: {
  readonly targetAddresses: ReadonlyArray<{
    readonly httpBaseUrl: string;
    readonly wsBaseUrl: string;
  }>;
  readonly actingIsThisDevice: boolean;
}): ReadonlyArray<NodeLinkEndpoint> {
  const endpoints: Array<NodeLinkEndpoint> = [];
  const seen = new Set<string>();
  for (const address of input.targetAddresses) {
    const httpBaseUrl = address.httpBaseUrl.trim();
    const wsBaseUrl = address.wsBaseUrl.trim();
    if (!/^https?:\/\//u.test(httpBaseUrl) || !/^wss?:\/\//u.test(wsBaseUrl)) continue;
    if (httpBaseUrl.length > MAX_URL_LENGTH || wsBaseUrl.length > MAX_URL_LENGTH) continue;
    const hostname = hostnameOf(httpBaseUrl);
    if (hostname === null) continue;
    if (!input.actingIsThisDevice && isLoopbackHostname(hostname, { unspecified: true })) continue;
    const key = `${httpBaseUrl} ${wsBaseUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    endpoints.push({ httpBaseUrl, wsBaseUrl });
    if (endpoints.length === MAX_EXTRA_ENDPOINTS) break;
  }
  return endpoints;
}

/**
 * The label to show for a link's peer: the name this app knows the node by when it knows it
 * (matched by the node's own id), else the label the link recorded.
 */
export function peerLabelOf(
  link: { readonly peerEnvironmentId: EnvironmentId; readonly peerLabel: string },
  nodes: ReadonlyArray<LinkableNode>,
): string {
  return (
    nodes.find((node) => node.environmentId === link.peerEnvironmentId)?.label ?? link.peerLabel
  );
}
