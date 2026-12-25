/**
 * nodeLinkChannel - what a linked-node relay channel may do on this node, the target
 * (`docs/linked-nodes.md`, "Through the Hub").
 *
 * The Hub names the link in `channel.open` (`nodeLink`), but it only routes: this node decides.
 *
 * - No inbound link with that id, or one that pinned no link key: the channel is refused before
 *   it opens. An acting node never goes through the Hub without a key, so such a channel can only
 *   be forged (by the Hub, or by another node registered on the Hub under that link id).
 * - Otherwise only a channel whose end-to-end encryption authenticated the pinned key carries
 *   any call. The handshake is the relay E2EE IK suite `0x01`, admitted by
 *   {@link nodeLinkChannelAuthorization}, which approves that one key, for that link's account id
 *   (`nodeLinkE2eeAccountId`), and nothing else: no §13.6 record, no pairing. Such a channel acts
 *   with the lower of the Hub's role and the inbound link's.
 *
 * The Hub's `sourceNodeId` is not checked: the target does not know the acting node's Hub node
 * id, and the key pin already binds the channel to the acting node and the link.
 *
 * Both are read per call, from the inbound link as it is now: a narrowed link narrows open
 * channels, and a removed one refuses their calls (and closes them, `NodeLinkHub`).
 *
 * @module nodeLinkChannel
 */
import { nodeLinkE2eeAccountId } from "@ryco/contracts/node-link-relay";
import type { EnvironmentId } from "@ryco/contracts/base-schemas";
import type { NodeLinkId, NodeLinkInbound } from "@ryco/contracts/node-links";
import type { RelayCapability, RelayEffectiveRole } from "@ryco/contracts/relay";
import type { NativeE2eeTrustSource } from "@ryco/contracts/native-e2ee";
import type {
  E2eeAdmittedAuthoritySnapshot,
  E2eeClientAuthorization,
  E2eeClientAuthorizationKey,
} from "@ryco/shared/relayE2eeHandshake";
import { e2eeBytesEqual } from "@ryco/shared/relayE2eeKeys";

import { nodeLinkKeyFingerprint } from "../nodeLinks/nodeLinkChannelKeys.ts";
import type { RpcPrincipal, RpcPrincipalRole } from "../ws/RpcPrincipal.ts";
import type { NodeE2eeChannelAuthorization } from "./NodeE2eeChannelSession.ts";

const RPC_CAPABILITY: RelayCapability = "ryco.rpc";

const ROLE_RANK: Readonly<Record<RpcPrincipalRole, number>> = {
  viewer: 0,
  operator: 1,
  owner: 2,
};

/** The Hub's role for the channel, when it is one a link can carry (never owner). */
const linkCeiling = (effectiveRole: RelayEffectiveRole): "viewer" | "operator" | null =>
  effectiveRole === "viewer" || effectiveRole === "operator" ? effectiveRole : null;

/** The fingerprint of the link key the inbound link pinned, or null without a usable one. */
const pinnedFingerprint = (inbound: NodeLinkInbound | null): Uint8Array | null =>
  inbound?.peerLinkKey === undefined ? null : nodeLinkKeyFingerprint(inbound.peerLinkKey);

/**
 * Whether a key names this link's pinned key: the channel's Hub, the link's account id, and the
 * pinned key's fingerprint.
 */
const isLinkKey = (
  key: E2eeClientAuthorizationKey,
  input: { readonly hubOrigin: string; readonly linkId: NodeLinkId },
  inbound: NodeLinkInbound | null,
): boolean => {
  const expected = pinnedFingerprint(inbound);
  return (
    expected !== null &&
    key.hubOrigin === input.hubOrigin &&
    key.accountId === nodeLinkE2eeAccountId(input.linkId) &&
    e2eeBytesEqual(key.clientIdentityFingerprint, expected)
  );
};

/**
 * Whether a linked-node channel may open at all: this node holds the inbound link it names, that
 * link pinned the acting node's key, and the channel is not also an account-grant channel.
 */
export function nodeLinkChannelAdmissible(input: {
  readonly inbound: NodeLinkInbound | null;
  readonly accountGrant: unknown;
}): boolean {
  return input.inbound?.peerLinkKey !== undefined && input.accountGrant === undefined;
}

/**
 * The §13.6 reads a linked-node channel's handshake makes, answered from the inbound link alone:
 * approved for exactly the pinned link key, at the Hub's role for the channel (the link role
 * caps calls, not the handshake, so a Hub record ahead of the node's still connects), and
 * absent for everything else. Nothing is ever written: there is no pairing for a link.
 */
export function nodeLinkChannelAuthorization(input: {
  readonly hubOrigin: string;
  readonly linkId: NodeLinkId;
  readonly effectiveRole: RelayEffectiveRole;
  readonly inbound: () => NodeLinkInbound | null;
}): NodeE2eeChannelAuthorization {
  const lookup = (key: E2eeClientAuthorizationKey): E2eeClientAuthorization | undefined => {
    const ceiling = linkCeiling(input.effectiveRole);
    if (ceiling === null || !isLinkKey(key, input, input.inbound())) return undefined;
    return { status: "approved", maxRole: ceiling, capabilitySet: [RPC_CAPABILITY] };
  };
  return {
    lookupClientAuthorization: lookup,
    reReadAuthorization: lookup,
    // Removing the inbound link closes the channel through `NodeLinkHub`, not this sweep.
    registerInFlightHandshake: () => ({
      establish: () => ({
        kind: "entered",
        release: () => undefined,
        established: () => undefined,
      }),
      release: () => undefined,
    }),
    evaluatePairingAdmission: () => ({
      kind: "refused",
      reason: "pending_cap_global",
      spentPairingWindow: undefined,
    }),
    commitPairingAdmission: async () => undefined,
  };
}

/**
 * Whether an established handshake authenticated the inbound link's pinned key: IK, approved,
 * and its admitted key the pinned one (checked again here, not only trusted from the lookup).
 */
export function nodeLinkHandshakeVerified(
  session: {
    readonly trustSource: NativeE2eeTrustSource;
    readonly admittedAuthority: E2eeAdmittedAuthoritySnapshot | undefined;
  },
  input: { readonly hubOrigin: string; readonly linkId: NodeLinkId },
  inbound: NodeLinkInbound | null,
): boolean {
  const admitted = session.admittedAuthority;
  return (
    session.trustSource === "locally-verified" &&
    admitted !== undefined &&
    admitted.status === "approved" &&
    isLinkKey(admitted, input, inbound)
  );
}

/**
 * The role a linked-node channel acts with now, or null when it may make no call at all: no
 * inbound link, no pinned key, or a pinned key the channel has not authenticated.
 */
export function nodeLinkChannelRole(input: {
  readonly effectiveRole: RelayEffectiveRole;
  readonly inbound: NodeLinkInbound | null;
  /** The channel is end-to-end encrypted and its handshake authenticated the pinned key. */
  readonly verified: boolean;
}): RpcPrincipalRole | null {
  const { inbound } = input;
  const ceiling = linkCeiling(input.effectiveRole);
  if (inbound?.peerLinkKey === undefined || ceiling === null || !input.verified) return null;
  return ROLE_RANK[inbound.role] < ROLE_RANK[ceiling] ? inbound.role : ceiling;
}

/**
 * The RPC principal of a linked-node channel. Its role is read per call
 * ({@link nodeLinkChannelRole}); a call made while it has none is refused (`nodeLink.admitted`).
 * It identifies no device: a link is not a native app, so it can never call `relay_native`
 * methods.
 */
export function nodeLinkRelayPrincipal(input: {
  readonly channelId: string;
  readonly linkId: NodeLinkId;
  readonly peerLabel: string;
  readonly peerEnvironmentId: EnvironmentId;
  readonly effectiveRole: RelayEffectiveRole;
  readonly inbound: () => NodeLinkInbound | null;
  readonly verified: () => boolean;
  readonly endToEndEncrypted: () => boolean;
}): RpcPrincipal {
  const role = () =>
    nodeLinkChannelRole({
      effectiveRole: input.effectiveRole,
      inbound: input.inbound(),
      verified: input.verified(),
    });
  return {
    transport: "relay",
    get role(): RpcPrincipalRole {
      return role() ?? "viewer";
    },
    scopeId: input.channelId,
    canManageLocalAccess: false,
    nodeLink: {
      linkId: input.linkId,
      peerLabel: input.peerLabel,
      peerEnvironmentId: input.peerEnvironmentId,
      admitted: () => role() !== null,
    },
    relayAuthority: () => ({ trustSource: "none" }),
    connection: { kind: "relay", endToEndEncrypted: input.endToEndEncrypted },
  };
}
