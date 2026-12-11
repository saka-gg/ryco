// FILE: linkNodes.ts
// Purpose: Linking two nodes (`docs/plans/2026-12-12-linked-nodes.md`): mint the link id, ask the
//          target for an invite, hand it to the acting node, once per direction, and say how each
//          direction went. Also the small calls Settings and the CLI make on one node's links.
// Layer: Pure orchestration over two node APIs. No React, no DOM, no client state: the web app
//        passes its connections' RPC calls, the `ryco link` CLI its own RPC clients.

import type { EnvironmentId } from "@ryco/contracts";
import type {
  NodeLinkAddOutboundInput,
  NodeLinkAgentWrites,
  NodeLinkDirection,
  NodeLinkEndpoint,
  NodeLinkErrorReason,
  NodeLinkId,
  NodeLinkInvite,
  NodeLinkList,
  NodeLinkOutbound,
  NodeLinkPrepareInboundInput,
  NodeLinkRemoveInput,
  NodeLinkRemoveResult,
  NodeLinkRole,
  NodeLinkUpdateOutboundInput,
} from "@ryco/contracts/node-links";

/** The calls a node's link RPCs answer (`nodeLinks.*`); every one is an owner call. */
export interface NodeLinksApi {
  readonly list: () => Promise<NodeLinkList>;
  readonly prepareInbound: (input: NodeLinkPrepareInboundInput) => Promise<NodeLinkInvite>;
  readonly addOutbound: (input: NodeLinkAddOutboundInput) => Promise<NodeLinkOutbound>;
  readonly updateOutbound: (input: NodeLinkUpdateOutboundInput) => Promise<NodeLinkOutbound>;
  readonly remove: (input: NodeLinkRemoveInput) => Promise<NodeLinkRemoveResult>;
}

/** What the target of a direction is asked: an invite, and to drop it when it goes unused. */
export type NodeLinkTargetApi = Pick<NodeLinksApi, "prepareInbound" | "remove">;
/** What the acting node of a direction is asked: to redeem the invite. */
export type NodeLinkActingApi = Pick<NodeLinksApi, "addOutbound">;

/** One of the two nodes being linked. */
export interface LinkNodeSide {
  /**
   * The node's own environment id: the one its server descriptor states, which the other node
   * sees when it connects. Not a Hub alias a hosted client may key the node by.
   */
  readonly environmentId: EnvironmentId;
  /** The name the user calls the node; the other node records it as the peer's label. */
  readonly label: string;
  readonly api: NodeLinkTargetApi & NodeLinkActingApi;
  /**
   * Addresses the caller reaches this node by that the other node may try after the ones this
   * node advertises (an SSH tunnel's, a reverse proxy's). Only ones the other node can use.
   */
  readonly extraEndpoints?: ReadonlyArray<NodeLinkEndpoint> | undefined;
}

/** `aToB`: A acts on B. `bToA`: B acts on A. */
export type LinkDirectionKey = "aToB" | "bToA";

/** Why a step failed: the node's own reason, `access` for a refused session, else `unknown`. */
export type NodeLinkFailureReason = NodeLinkErrorReason | "access" | "unknown";

export interface NodeLinkFailure {
  readonly reason: NodeLinkFailureReason;
  readonly message: string;
}

interface LinkDirectionFacts {
  readonly direction: LinkDirectionKey;
  readonly actingEnvironmentId: EnvironmentId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly linkId: NodeLinkId;
}

export type LinkDirectionOutcome =
  | (LinkDirectionFacts & { readonly status: "linked"; readonly link: NodeLinkOutbound })
  | (LinkDirectionFacts &
      NodeLinkFailure & {
        readonly status: "failed";
        /** `prepare`: the target refused the invite; `add`: the acting node could not redeem it. */
        readonly step: "prepare" | "add";
      });

export interface LinkNodesResult {
  readonly aToB: LinkDirectionOutcome;
  /** Null when only one direction was asked for. */
  readonly bToA: LinkDirectionOutcome | null;
}

export type LinkNodesStep = "preparing" | "redeeming" | "linked" | "failed";

export interface LinkNodesInput {
  readonly a: LinkNodeSide;
  readonly b: LinkNodeSide;
  /** The role B grants A (direction A → B). */
  readonly roleOnB: NodeLinkRole;
  /** Whether A's agents ask before they write on B. */
  readonly agentWritesOnB: NodeLinkAgentWrites;
  /** The role A grants B (direction B → A). */
  readonly roleOnA: NodeLinkRole;
  /** Whether B's agents ask before they write on A. */
  readonly agentWritesOnA: NodeLinkAgentWrites;
  /** Also link B → A. */
  readonly twoWay: boolean;
  /** Random bytes for the link ids (`crypto.getRandomValues`, `node:crypto`'s `randomBytes`). */
  readonly randomBytes: (length: number) => Uint8Array;
  readonly onProgress?: ((direction: LinkDirectionKey, step: LinkNodesStep) => void) | undefined;
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** 18 bytes: 144 bits, 24 base64url characters, inside `NodeLinkId`'s 16-64. */
const LINK_ID_BYTES = 18;

/** A fresh link id: random base64url, the shape `NodeLinkId` accepts. */
export function mintNodeLinkId(randomBytes: (length: number) => Uint8Array): NodeLinkId {
  const bytes = randomBytes(LINK_ID_BYTES);
  if (bytes.length < LINK_ID_BYTES) throw new Error("Not enough random bytes for a link id.");
  let id = "";
  for (let index = 0; index < LINK_ID_BYTES; index += 3) {
    const chunk = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!;
    id +=
      BASE64URL[(chunk >> 18) & 63]! +
      BASE64URL[(chunk >> 12) & 63]! +
      BASE64URL[(chunk >> 6) & 63]! +
      BASE64URL[chunk & 63]!;
  }
  return id as NodeLinkId;
}

const NODE_LINK_REASONS: ReadonlySet<string> = new Set<NodeLinkErrorReason>([
  "not-found",
  "limit",
  "self",
  "unreachable",
  "identity-mismatch",
  "rejected",
  "storage",
]);

const MAX_LABEL_LENGTH = 120;

function messageOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("message" in value)) return null;
  const message = (value as { readonly message: unknown }).message;
  return typeof message === "string" && message.trim().length > 0 ? message.trim() : null;
}

/**
 * A failed link call in words: the node's `NodeLinkRpcError` as it stated it (its message
 * already names the problem, "Could not reach Mac mini at any of its addresses"), a refused
 * session as `access`, anything else (a dropped connection) as `unknown`.
 */
export function describeNodeLinkError(error: unknown): NodeLinkFailure {
  const tag =
    typeof error === "object" && error !== null && "_tag" in error
      ? (error as { readonly _tag: unknown })._tag
      : null;
  const message = messageOf(error);
  if (tag === "NodeLinkRpcError") {
    const reason = (error as { readonly reason?: unknown }).reason;
    return {
      reason:
        typeof reason === "string" && NODE_LINK_REASONS.has(reason)
          ? (reason as NodeLinkErrorReason)
          : "unknown",
      message: message ?? "The device refused the link.",
    };
  }
  if (tag === "AuthRpcError") {
    return { reason: "access", message: message ?? "This needs owner access to the device." };
  }
  return { reason: "unknown", message: message ?? "The device did not answer." };
}

async function linkDirection(input: {
  readonly direction: LinkDirectionKey;
  readonly acting: LinkNodeSide;
  readonly target: LinkNodeSide;
  readonly role: NodeLinkRole;
  readonly agentWrites: NodeLinkAgentWrites;
  readonly linkId: NodeLinkId;
  readonly onProgress?: ((direction: LinkDirectionKey, step: LinkNodesStep) => void) | undefined;
}): Promise<LinkDirectionOutcome> {
  const { direction, acting, target, linkId } = input;
  const facts: LinkDirectionFacts = {
    direction,
    actingEnvironmentId: acting.environmentId,
    targetEnvironmentId: target.environmentId,
    linkId,
  };
  const progress = (step: LinkNodesStep) => input.onProgress?.(direction, step);
  progress("preparing");
  let invite: NodeLinkInvite;
  try {
    invite = await target.api.prepareInbound({
      linkId,
      peerEnvironmentId: acting.environmentId,
      peerLabel: acting.label.trim().slice(0, MAX_LABEL_LENGTH),
      role: input.role,
    });
  } catch (error) {
    progress("failed");
    return { ...facts, status: "failed", step: "prepare", ...describeNodeLinkError(error) };
  }
  progress("redeeming");
  try {
    const extraEndpoints = target.extraEndpoints?.slice(0, 8) ?? [];
    const link = await acting.api.addOutbound({
      invite,
      agentWrites: input.agentWrites,
      ...(extraEndpoints.length > 0 ? { extraEndpoints } : {}),
    });
    progress("linked");
    return { ...facts, status: "linked", link };
  } catch (error) {
    // The target keeps an unredeemed inbound record until it expires; drop it so its list
    // shows only links that work. Best effort: the failure to report is the redeem's.
    await target.api.remove({ linkId, direction: "inbound" }).catch(() => undefined);
    progress("failed");
    return { ...facts, status: "failed", step: "add", ...describeNodeLinkError(error) };
  }
}

/**
 * Links A → B, and B → A when `twoWay`: for each direction the target mints an invite bound to
 * a fresh link id and the acting node redeems it at the target itself. The directions are
 * independent: one that fails leaves the other as it went, and the result says which linked
 * and why the other did not, so the caller can show both and retry only what failed.
 */
export async function linkNodes(input: LinkNodesInput): Promise<LinkNodesResult> {
  const { a, b } = input;
  if (a.environmentId === b.environmentId) {
    const failure = (direction: LinkDirectionKey): LinkDirectionOutcome => ({
      direction,
      actingEnvironmentId: a.environmentId,
      targetEnvironmentId: b.environmentId,
      linkId: mintNodeLinkId(input.randomBytes),
      status: "failed",
      step: "prepare",
      reason: "self",
      message: "A device can't be linked to itself.",
    });
    return { aToB: failure("aToB"), bToA: input.twoWay ? failure("bToA") : null };
  }
  const aToB = await linkDirection({
    direction: "aToB",
    acting: a,
    target: b,
    role: input.roleOnB,
    agentWrites: input.agentWritesOnB,
    linkId: mintNodeLinkId(input.randomBytes),
    onProgress: input.onProgress,
  });
  if (!input.twoWay) return { aToB, bToA: null };
  const bToA = await linkDirection({
    direction: "bToA",
    acting: b,
    target: a,
    role: input.roleOnA,
    agentWrites: input.agentWritesOnA,
    linkId: mintNodeLinkId(input.randomBytes),
    onProgress: input.onProgress,
  });
  return { aToB, bToA };
}

/** Changes whether the node's agents ask before they write over its outbound link. */
export function updateNodeLinkAgentWrites(
  api: Pick<NodeLinksApi, "updateOutbound">,
  linkId: NodeLinkId,
  agentWrites: NodeLinkAgentWrites,
): Promise<NodeLinkOutbound> {
  return api.updateOutbound({ linkId, agentWrites });
}

/**
 * Drops one end of a link on this node. Removing the outbound end stops this node acting on its
 * peer; removing the inbound end revokes the peer's session here at once. The other node keeps
 * its record until it is removed there too, and finds the link refused meanwhile.
 */
export function removeNodeLink(
  api: Pick<NodeLinksApi, "remove">,
  linkId: NodeLinkId,
  direction: NodeLinkDirection,
): Promise<NodeLinkRemoveResult> {
  return api.remove({ linkId, direction });
}

/** Why a node can't take part in a link now; null when it can. */
export type NodeLinkUnavailableReason = "offline" | "unknown-version" | "update" | "owner";

/**
 * Whether a node can be linked from this client: it must be reachable, this client must hold
 * owner access there, and it must run a Ryco that serves the link RPCs (`capabilities.nodeLinks`).
 * `capability` is undefined while the node's descriptor is not known yet.
 */
export function nodeLinkUnavailableReason(node: {
  readonly online: boolean;
  readonly owner: boolean;
  readonly capability: boolean | undefined;
}): NodeLinkUnavailableReason | null {
  if (!node.online) return "offline";
  if (!node.owner) return "owner";
  if (node.capability === undefined) return "unknown-version";
  if (!node.capability) return "update";
  return null;
}
