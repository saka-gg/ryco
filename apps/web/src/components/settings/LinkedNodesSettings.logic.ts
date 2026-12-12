// FILE: LinkedNodesSettings.logic.ts
// Purpose: What Settings → Linked nodes shows and sends, as pure functions: which known nodes
//          can be linked (and why not), each node's own and Hub environment ids, the addresses
//          this app reaches a node by that the other node may try, whether links are registered
//          with the Hub, and how a direction's Hub registration went.
// Layer: Web UI logic, pure. The orchestration itself is `@ryco/client-runtime/nodeLinks`.

import {
  nodeLinkUnavailableReason,
  type LinkDirectionOutcome,
  type NodeLinkUnavailableReason,
} from "@ryco/client-runtime/nodeLinks";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import type { EnvironmentId } from "@ryco/contracts";
import type {
  DesktopHubNodeLinkRefusal,
  DesktopHubNodeLinkResult,
  HubNodeLinkCreateInput,
  HubNodeLinkRefusal,
} from "@ryco/contracts/node-link-relay";
import type {
  NodeLinkEndpoint,
  NodeLinkInbound,
  NodeLinkList,
  NodeLinkOutbound,
  NodeLinkTransport,
} from "@ryco/contracts/node-links";
import { isLoopbackHostname } from "@ryco/shared/loopbackHost";

/** What the app knows of a node's own server: its descriptor's id and link support. */
export interface NodeOwnFacts {
  /** The id the node's own descriptor states; a hosted client may key the node by another. */
  readonly environmentId: EnvironmentId;
  /** `capabilities.nodeLinks`; false when the descriptor is known and lacks it. */
  readonly nodeLinks: boolean;
}

/**
 * What the app knows of the Hub's ids for its nodes. Hosted, every node is a Hub machine and the
 * app keys it by its Hub id. On Desktop, main connects the Hub machines under their Hub ids
 * (`connectDesktopWorkspaceEnvironment`), and the Hub knows this device by its own alias, which
 * the catalog folds into the primary entry.
 */
export interface NodeHubFacts {
  readonly hosted: boolean;
  /** Desktop: the Hub machines Desktop main lists, by their Hub ids. */
  readonly desktopMachineIds: ReadonlySet<EnvironmentId>;
  /** Desktop: the Hub's id for this device (`DesktopWorkspaceStateProjection.localEnvironmentId`). */
  readonly localHubEnvironmentId: EnvironmentId | null;
}

/** No Hub: a plain local app, or Desktop not signed in to one. */
export const NO_HUB: NodeHubFacts = {
  hosted: false,
  desktopMachineIds: new Set(),
  localHubEnvironmentId: null,
};

/** The id the Hub knows a node by; null for a node this app does not reach as a Hub machine. */
export function hubEnvironmentIdOf(
  entry: Pick<NodeCatalogEntry, "environmentId" | "isThisDevice">,
  hub: NodeHubFacts,
): EnvironmentId | null {
  if (hub.hosted || hub.desktopMachineIds.has(entry.environmentId)) return entry.environmentId;
  if (entry.isThisDevice) return hub.localHubEnvironmentId;
  return null;
}

export interface LinkableNode {
  /** The id this app keys the node by (its connection, the catalog). */
  readonly key: EnvironmentId;
  /** The node's own environment id: the one links record, and the other node sees. */
  readonly environmentId: EnvironmentId;
  /** The id the Hub knows the node by (`LinkNodeSide.hubEnvironmentId`); null off the Hub. */
  readonly hubEnvironmentId: EnvironmentId | null;
  readonly label: string;
  readonly entry: NodeCatalogEntry;
  readonly unavailable: NodeLinkUnavailableReason | null;
  /** Selectable Hub owner route whose server identity needs a live connection. */
  readonly needsConnection?: boolean;
}

/**
 * Every node of the catalog as the link UI sees it, in catalog order: each with its own id and
 * the reason it can't be linked now, if any.
 */
export function buildLinkableNodes(input: {
  readonly nodes: ReadonlyArray<NodeCatalogEntry>;
  readonly ownerEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly ownFacts: (key: EnvironmentId) => NodeOwnFacts | null;
  readonly hub: NodeHubFacts;
}): ReadonlyArray<LinkableNode> {
  const byServer = new Map<EnvironmentId, LinkableNode>();
  for (const entry of input.nodes) {
    const facts = input.ownFacts(entry.environmentId);
    const hubEnvironmentId = hubEnvironmentIdOf(entry, input.hub);
    const unavailable = nodeLinkUnavailableReason({
      online: entry.presence === "online",
      owner: input.ownerEnvironmentIds.has(entry.environmentId),
      capability: facts?.nodeLinks,
    });
    const needsConnection =
      unavailable === "unknown-version" && hubEnvironmentId === entry.environmentId;
    const node: LinkableNode = {
      key: entry.environmentId,
      environmentId: facts?.environmentId ?? entry.environmentId,
      hubEnvironmentId,
      label: entry.label,
      entry,
      unavailable: needsConnection ? null : unavailable,
      ...(needsConnection ? { needsConnection } : {}),
    };
    // Two routes to one server are one link target. Prefer a usable route,
    // keeping the direct address and the Hub registration when both work.
    const other = byServer.get(node.environmentId);
    if (!other || (node.unavailable === null && other.unavailable !== null)) {
      byServer.set(node.environmentId, node);
    } else if (node.unavailable === null && other.unavailable === null) {
      const direct = node.entry.transport === "direct" ? node : other;
      byServer.set(node.environmentId, {
        ...direct,
        hubEnvironmentId:
          direct.hubEnvironmentId ?? other.hubEnvironmentId ?? node.hubEnvironmentId,
      });
    }
  }
  return [...byServer.values()];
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
        node.hubEnvironmentId === other.hubEnvironmentId &&
        node.needsConnection === other.needsConnection &&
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

/** Registers a direction that goes through the Hub with the Hub (`HostedHubApi.createNodeLink`). */
export type HubLinkRegistrar = (link: HubNodeLinkCreateInput) => Promise<unknown>;

/** Desktop main's registration by Desktop's own Hub session (`DesktopBridge.createHubNodeLink`). */
export type DesktopHubNodeLinkCall = (
  link: HubNodeLinkCreateInput,
) => Promise<DesktopHubNodeLinkResult>;

const HUB_NODE_LINK_REFUSAL_MESSAGES: Record<HubNodeLinkRefusal, string> = {
  "node-unknown": "The Hub does not know one of these devices.",
  "node-revoked": "One of these devices was removed from the Hub.",
  "space-mismatch": "These devices are not in the same Hub space.",
  self: "A device can't be linked to itself.",
  "not-owner": "Only an owner of the Hub space can link its devices.",
  "link-conflict": "The Hub has this link for another pair of devices.",
  "not-found": "The Hub did not find the link.",
};

const DESKTOP_HUB_NODE_LINK_REFUSAL_MESSAGES: Record<DesktopHubNodeLinkRefusal, string> = {
  ...HUB_NODE_LINK_REFUSAL_MESSAGES,
  "signed-out": "This app is not signed in to the Hub.",
  "invalid-request": "The Hub registration was malformed.",
  unavailable: "The Hub did not register the link. Try again later.",
};

function isHubNodeLinkRefusal(code: unknown): code is HubNodeLinkRefusal {
  return typeof code === "string" && Object.hasOwn(HUB_NODE_LINK_REFUSAL_MESSAGES, code);
}

/** A refusal in words, for the dialog's Hub note (`linkNodes` shows the rejection's message). */
export function desktopHubNodeLinkRefusalMessage(reason: DesktopHubNodeLinkRefusal): string {
  return DESKTOP_HUB_NODE_LINK_REFUSAL_MESSAGES[reason];
}

/**
 * A hosted registration's failure as `linkNodes` should show it: the Hub's refusal
 * (`HostedHubApiError.wireCode`) in the same words Desktop's get; any other failure as it is.
 */
export function hubNodeLinkFailure(error: unknown): unknown {
  const code =
    typeof error === "object" && error !== null && "wireCode" in error ? error.wireCode : null;
  return isHubNodeLinkRefusal(code) ? new Error(HUB_NODE_LINK_REFUSAL_MESSAGES[code]) : error;
}

/** Desktop's registration as a {@link HubLinkRegistrar}: a refusal rejects with its message. */
function desktopHubLinkRegistrar(createHubNodeLink: DesktopHubNodeLinkCall): HubLinkRegistrar {
  return async (link) => {
    const result = await createHubNodeLink(link);
    if (result.outcome === "registered") return result.link;
    throw new Error(desktopHubNodeLinkRefusalMessage(result.reason));
  };
}

/**
 * The `registerWithHub` to link with, when this app can call the Hub as its signed-in owner:
 * hosted, the Hub API's by the browser's session; on Desktop, main's by Desktop's own session
 * (the renderer never holds it), when this Desktop build offers it. Otherwise undefined, so
 * links are direct only.
 */
export function hubLinkRegistrar(input: {
  readonly hosted: boolean;
  readonly signedIn: boolean;
  readonly createNodeLink: HubLinkRegistrar;
  /** Desktop: whether main is signed in to a Hub, and its registration call, if any. */
  readonly desktop?:
    | {
        readonly signedIn: boolean;
        readonly createHubNodeLink: DesktopHubNodeLinkCall | undefined;
      }
    | null
    | undefined;
}): HubLinkRegistrar | undefined {
  if (input.hosted) return input.signedIn ? input.createNodeLink : undefined;
  const desktop = input.desktop;
  if (desktop?.signedIn !== true || desktop.createHubNodeLink === undefined) return undefined;
  return desktopHubLinkRegistrar(desktop.createHubNodeLink);
}

/**
 * How a linked direction's Hub registration went, for the dialog: `hubOnly` when the link has
 * no direct way to its target, so it works only once the Hub knows it, and the tone to show it
 * in: `error` for a link that cannot connect without the Hub, `warning` for a refusal the link
 * outlives directly. Null when the direction did not link or does not go through the Hub.
 */
export type HubRegistrationNote = {
  readonly hubOnly: boolean;
  readonly tone: "muted" | "warning" | "error";
} & (
  | { readonly kind: "registered" | "skipped" }
  | { readonly kind: "failed"; readonly message: string }
);

export function hubRegistrationNote(
  outcome: LinkDirectionOutcome | null | undefined,
): HubRegistrationNote | null {
  if (outcome?.status !== "linked" || outcome.hub === undefined) return null;
  const hubOnly = !linkTransportsOf(outcome.link).includes("direct");
  const { hub } = outcome;
  if (hub.status === "registered") return { kind: "registered", hubOnly, tone: "muted" };
  const tone = hubOnly ? "error" : hub.status === "failed" ? "warning" : "muted";
  return hub.status === "failed"
    ? { kind: "failed", hubOnly, tone, message: hub.message }
    : { kind: "skipped", hubOnly, tone };
}

/** A Hub-only direction cannot connect until registration succeeds. */
export function directionLinked(outcome: LinkDirectionOutcome | undefined | null): boolean {
  return outcome?.status === "linked" && hubRegistrationNote(outcome)?.tone !== "error";
}

/** How an outbound link may reach its target; a node older than links through the Hub goes directly. */
export function linkTransportsOf(
  link: Pick<NodeLinkOutbound, "transports">,
): ReadonlyArray<NodeLinkTransport> {
  return link.transports ?? ["direct"];
}

/**
 * Earlier Hub clients recorded the acting route on an inbound grant.
 * Recognize it only from a live alias and the exact reverse record on the
 * acting server. Keep stored grants and the ids used to route RPCs intact.
 */
export function resolveInboundLinkAliases(
  lists: ReadonlyMap<EnvironmentId, NodeLinkList>,
  nodes: ReadonlyArray<
    Pick<LinkableNode, "hubEnvironmentId" | "environmentId" | "unavailable" | "needsConnection">
  >,
): ReadonlyMap<EnvironmentId, NodeLinkList> {
  const aliases = new Map<EnvironmentId, EnvironmentId | null>();
  for (const node of nodes) {
    const alias = node.hubEnvironmentId;
    if (!alias || node.unavailable || node.needsConnection || lists.has(alias)) continue;
    aliases.set(alias, aliases.has(alias) ? null : node.environmentId);
  }
  if (!aliases.size) return lists;
  const result = new Map(lists);
  for (const [target, list] of lists) {
    const inbound = list.inbound.map((grant) => {
      const source = aliases.get(grant.peerEnvironmentId);
      if (
        !source ||
        source === target ||
        !lists
          .get(source)
          ?.outbound.some(
            (link) => link.linkId === grant.linkId && link.peerEnvironmentId === target,
          )
      )
        return grant;
      return { ...grant, peerEnvironmentId: source };
    });
    result.set(target, { ...list, inbound });
  }
  return result;
}

/** An address and a display name can change. Only the same link id with the
 * two server ids reversed represents the other end of this exact direction.
 * An unavailable peer is unknown, never evidence of a removed authorization.
 */
export function peerLinkState(
  nodeId: EnvironmentId,
  link: NodeLinkInbound | NodeLinkOutbound,
  lists: ReadonlyMap<EnvironmentId, NodeLinkList>,
): "unknown" | "paired" | "missing" {
  const peer = lists.get(link.peerEnvironmentId);
  if (!peer) return "unknown";
  const opposite = "agentWrites" in link ? peer.inbound : peer.outbound;
  return opposite.some(
    (other) => other.peerEnvironmentId === nodeId && other.linkId === link.linkId,
  )
    ? "paired"
    : "missing";
}

export interface LinkRepair {
  readonly source: EnvironmentId;
  readonly target: EnvironmentId;
  readonly role: NodeLinkOutbound["role"];
  readonly ask: boolean;
}
