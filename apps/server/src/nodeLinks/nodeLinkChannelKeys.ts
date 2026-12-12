/**
 * nodeLinkChannelKeys - a link key on a relay channel (`docs/linked-nodes.md`, "Through the
 * Hub"): its §7.1 fingerprint, which the target compares with the key its inbound link pinned,
 * and one channel's IK credentials, which the acting node presents. Loads with the Hub connector
 * and the relay client, never on the serve path.
 *
 * @module nodeLinkChannelKeys
 */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";

import { nodeLinkE2eeAccountId } from "@ryco/contracts/node-link-relay";
import type { NodeLinkId, NodeLinkKey } from "@ryco/contracts/node-links";
import { E2EE_PREKEY_LIFETIME } from "@ryco/shared/relayE2eeConstants";
import { e2eeKeyFingerprint, generateE2eeAgreementKeyPair } from "@ryco/shared/relayE2eeKeys";
import { encodeClientE2eePrekeyTranscript } from "@ryco/shared/relayE2eeTranscripts";

import { nodeLinkKeyBytes, publicPoint } from "./nodeLinkKeys.ts";

/** How far before now a channel's prekey certificate starts, for clock skew. */
const PREKEY_BACKDATE_MS = 5 * 60_000;
/** A channel's prekey certificate is valid this long: the channel needs it once, at its hello. */
const CHANNEL_PREKEY_LIFETIME_MS = Math.min(E2EE_PREKEY_LIFETIME, 24 * 60 * 60_000);

/** The `ryco.client-key.v1` fingerprint of a link key (§7.1), or null when it is invalid. */
export function nodeLinkKeyFingerprint(key: NodeLinkKey | string): Uint8Array | null {
  const bytes = nodeLinkKeyBytes(key);
  return bytes === null ? null : e2eeKeyFingerprint("client-identity", bytes);
}

/**
 * One channel's IK credentials (§8.5): the link key, a fresh agreement key and the prekey
 * certificate binding the two to the Hub and the link. The agreement secret is the caller's to
 * erase once the hello is built.
 */
export interface NodeLinkChannelCredentials {
  readonly accountId: string;
  readonly identityPublicKey: Uint8Array;
  readonly agreementPublicKey: Uint8Array;
  readonly agreementSecretKey: Uint8Array;
  readonly prekeyTranscript: Uint8Array;
  readonly prekeySignature: Uint8Array;
}

export function nodeLinkChannelCredentials(input: {
  readonly linkId: NodeLinkId;
  readonly hubOrigin: string;
  readonly privateKeyPkcs8: Uint8Array;
  readonly now: number;
}): NodeLinkChannelCredentials {
  const privateKey = createPrivateKey({
    key: Buffer.from(input.privateKeyPkcs8),
    format: "der",
    type: "pkcs8",
  });
  const identityPublicKey = publicPoint(createPublicKey(privateKey));
  // §6.2: the one sanctioned path to the agreement curve.
  const { secretKey: agreementSecretKey, publicKey: agreementPublicKey } =
    generateE2eeAgreementKeyPair();
  const accountId = nodeLinkE2eeAccountId(input.linkId);
  const createdAt = Math.max(0, input.now - PREKEY_BACKDATE_MS);
  const prekeyTranscript = encodeClientE2eePrekeyTranscript({
    hubOrigin: input.hubOrigin,
    accountId,
    identityPublicKey,
    agreementPublicKey,
    createdAt,
    expiresAt: createdAt + CHANNEL_PREKEY_LIFETIME_MS,
  });
  // §7.1 fixes the raw `r ‖ s` encoding; DER would be refused by the certificate verifier.
  const prekeySignature = Uint8Array.from(
    sign("sha256", prekeyTranscript, { key: privateKey, dsaEncoding: "ieee-p1363" }),
  );
  return {
    accountId,
    identityPublicKey,
    agreementPublicKey,
    agreementSecretKey,
    prekeyTranscript,
    prekeySignature,
  };
}
