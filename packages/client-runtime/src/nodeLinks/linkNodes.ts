// FILE: linkNodes.ts
// Purpose: Linking two nodes (`docs/plans/2026-12-12-linked-nodes.md`): mint the link id, have
//          the acting node make the link's key, ask the target for an invite pinning it, hand the
//          invite to the acting node, register a link that goes through the Hub with the Hub,
//          once per direction, and say how each direction went. Also the small calls Settings
//          and the CLI make on one node's links.
// Layer: Pure orchestration over two node APIs. No React, no DOM, no client state: the web app
//        passes its connections' RPC calls, the `ryco link` CLI its own RPC clients.

import type { EnvironmentId } from "@ryco/contracts";
import type { HubNodeLinkCreateInput } from "@ryco/contracts/node-link-relay";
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
  NodeLinkKey,
  NodeLinkPrepareInboundInput,
  NodeLinkPrepareOutboundInput,
  NodeLinkPrepareOutboundResult,
  NodeLinkRemoveInput,
  NodeLinkRemoveResult,
  NodeLinkRole,
  NodeLinkUpdateOutboundInput,
} from "@ryco/contracts/node-links";
import { isUnsupportedRpcError } from "../errors/transportError.ts";

/** The calls a node's link RPCs answer (`nodeLinks.*`); every one is an owner call. */
export interface NodeLinksApi {
  readonly list: () => Promise<NodeLinkList>;
  /** Absent where the caller does not pass it on: the link then pins no key. */
  readonly prepareOutbound?: (
    input: NodeLinkPrepareOutboundInput,
  ) => Promise<NodeLinkPrepareOutboundResult>;
  readonly prepareInbound: (input: NodeLinkPrepareInboundInput) => Promise<NodeLinkInvite>;
  readonly addOutbound: (input: NodeLinkAddOutboundInput) => Promise<NodeLinkOutbound>;
  readonly updateOutbound: (input: NodeLinkUpdateOutboundInput) => Promise<NodeLinkOutbound>;
  readonly remove: (input: NodeLinkRemoveInput) => Promise<NodeLinkRemoveResult>;
}

/** What the target of a direction is asked: an invite, and to drop it when it goes unused. */
export type NodeLinkTargetApi = Pick<NodeLinksApi, "prepareInbound" | "remove">;
/**
 * What the acting node of a direction is asked: to make the link's key (a node that predates
 * links through the Hub has no `prepareOutbound`), and to redeem the invite.
 */
export type NodeLinkActingApi = Pick<NodeLinksApi, "addOutbound" | "prepareOutbound"> &
  Partial<Pick<NodeLinksApi, "list">>;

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
  /**
   * The environment id the Hub keys this node by, when the caller reaches it through a Hub
   * (`HubNodeLinkCreateInput`). Without it on both sides, a link is not registered with the Hub.
   */
  readonly hubEnvironmentId?: string | undefined;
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

/**
 * A linked direction that may go through the Hub and how its registration there went:
 * `registered`, `skipped` (no Hub to register with: the caller gave no `registerWithHub`, or a
 * side has no Hub environment id), or why the Hub refused. A link the Hub does not know still
 * works directly; one that can only go through the Hub (`link.transports` is `["hub"]`) does not.
 */
export type NodeLinkHubRegistration =
  | { readonly status: "registered" }
  | { readonly status: "skipped" }
  | ({ readonly status: "failed" } & NodeLinkFailure);

export type LinkDirectionOutcome =
  | (LinkDirectionFacts & {
      readonly status: "linked";
      readonly link: NodeLinkOutbound;
      /** Absent when the link does not go through the Hub. */
      readonly hub?: NodeLinkHubRegistration;
    })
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
  /**
   * Registers a direction that goes through the Hub with the Hub, as the owner
   * (`HostedHubApi.createNodeLink`). Without it, links are not registered there.
   */
  readonly registerWithHub?: ((link: HubNodeLinkCreateInput) => Promise<unknown>) | undefined;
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
  readonly registerWithHub?: ((link: HubNodeLinkCreateInput) => Promise<unknown>) | undefined;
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
  // Only an older node can skip the key. A lost reply can leave a pending key on
  // the acting node that the target never saw, so stop before creating an invite.
  let peerLinkKey: NodeLinkKey | undefined;
  if (acting.api.prepareOutbound !== undefined) {
    try {
      const prepared = await acting.api.prepareOutbound({ linkId });
      if (prepared.linkId !== linkId) {
        progress("failed");
        return {
          ...facts,
          status: "failed",
          step: "prepare",
          reason: "identity-mismatch",
          message: "The device returned a key for another link.",
        };
      }
      peerLinkKey = prepared.linkKey;
    } catch (error) {
      const failure = describeNodeLinkError(error);
      const unsupported =
        failure.reason === "unknown" &&
        (isUnsupportedRpcError(error) ||
          failure.message === "Unknown method nodeLinks.prepareOutbound");
      if (!unsupported) {
        progress("failed");
        return { ...facts, status: "failed", step: "prepare", ...failure };
      }
    }
  }
  let invite: NodeLinkInvite;
  try {
    invite = await target.api.prepareInbound({
      linkId,
      peerEnvironmentId: acting.environmentId,
      peerLabel: acting.label.trim().slice(0, MAX_LABEL_LENGTH),
      role: input.role,
      ...(peerLinkKey === undefined ? {} : { peerLinkKey }),
    });
    // Older targets advertised a Hub identity even when no acting key was pinned.
    if (peerLinkKey === undefined && invite.hub !== undefined) {
      const { hub: _, ...directInvite } = invite;
      invite = directInvite;
    }
  } catch (error) {
    progress("failed");
    return { ...facts, status: "failed", step: "prepare", ...describeNodeLinkError(error) };
  }
  progress("redeeming");
  let link: NodeLinkOutbound;
  try {
    const extraEndpoints = target.extraEndpoints?.slice(0, 8) ?? [];
    link = await acting.api.addOutbound({
      invite,
      agentWrites: input.agentWrites,
      ...(extraEndpoints.length > 0 ? { extraEndpoints } : {}),
    });
  } catch (error) {
    // When the reply was lost the acting node might already have committed
    // this direction. Dropping its grant would leave a link the relay refuses.
    // Reconcile only the new id with the exact peer and permissions requested.
    const failure = describeNodeLinkError(error);
    const saved =
      failure.reason === "unknown" && acting.api.list
        ? await acting.api.list().then(
            (list) =>
              list.outbound.find(
                (entry) =>
                  entry.linkId === linkId &&
                  entry.peerEnvironmentId === target.environmentId &&
                  entry.role === input.role &&
                  entry.agentWrites === input.agentWrites,
              ),
            () => undefined,
          )
        : undefined;
    if (!saved) {
      await target.api.remove({ linkId, direction: "inbound" }).catch(() => undefined);
      progress("failed");
      return { ...facts, status: "failed", step: "add", ...failure };
    }
    link = saved;
  }
  if (link.transports?.includes("hub") !== true) {
    progress("linked");
    return { ...facts, status: "linked", link };
  }
  const hub = await registerWithHub(input.registerWithHub, {
    linkId,
    sourceEnvironmentId: acting.hubEnvironmentId,
    targetEnvironmentId: target.hubEnvironmentId,
    role: input.role,
  });
  progress("linked");
  return { ...facts, status: "linked", link, hub };
}

export async function registerWithHub(
  register: ((link: HubNodeLinkCreateInput) => Promise<unknown>) | undefined,
  link: {
    readonly linkId: NodeLinkId;
    readonly sourceEnvironmentId: string | undefined;
    readonly targetEnvironmentId: string | undefined;
    readonly role: NodeLinkRole;
  },
): Promise<NodeLinkHubRegistration> {
  const { sourceEnvironmentId, targetEnvironmentId } = link;
  if (register === undefined || sourceEnvironmentId === undefined) return { status: "skipped" };
  if (targetEnvironmentId === undefined) return { status: "skipped" };
  try {
    await register({
      linkId: link.linkId,
      sourceEnvironmentId,
      targetEnvironmentId,
      role: link.role,
    });
    return { status: "registered" };
  } catch (error) {
    const message = messageOf(error);
    return {
      status: "failed",
      reason: "unknown",
      message: message ?? "The Hub did not register the link.",
    };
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
    registerWithHub: input.registerWithHub,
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
    registerWithHub: input.registerWithHub,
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
