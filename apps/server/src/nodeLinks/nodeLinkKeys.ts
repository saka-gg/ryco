/**
 * nodeLinkKeys - the acting node's link key (`docs/linked-nodes.md`, "Through the Hub").
 *
 * A link key is a P-256 key the acting node makes for one outbound link. Its public half is
 * pinned on the target when the link is made; through the Hub, the acting node is the IK
 * initiator of the relay E2EE protocol (`docs/relay-e2ee-protocol.md` §8, suite `0x01`) with
 * this key as its client identity key. Each channel gets a fresh X25519 agreement key, certified
 * by the link key in a client prekey certificate (§7.4) whose account is the link
 * (`nodeLinkE2eeAccountId`). The target admits it because the inbound link pinned the key, not
 * through a §13.6 approval.
 *
 * Links load with auth, on the serve path, so this module uses `node:crypto` alone; the relay
 * E2EE side of the key (its fingerprint, a channel's credentials) is in `nodeLinkChannelKeys.ts`,
 * which loads with the Hub connector.
 *
 * @module nodeLinkKeys
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";

import type { NodeLinkKey } from "@ryco/contracts/node-links";

/** The uncompressed P-256 point: `0x04 ‖ x ‖ y`. */
const P256_POINT_BYTES = 65;

/** A link key's private half as PKCS#8 DER, and its public half as the link shows it. */
export interface NodeLinkKeyPair {
  readonly privateKeyPkcs8: Uint8Array;
  readonly publicKey: NodeLinkKey;
}

export const publicPoint = (key: KeyObject): Uint8Array => {
  const spki = key.export({ format: "der", type: "spki" });
  return Uint8Array.from(spki.subarray(spki.byteLength - P256_POINT_BYTES));
};

export function generateNodeLinkKey(): NodeLinkKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKeyPkcs8: Uint8Array.from(privateKey.export({ format: "der", type: "pkcs8" })),
    publicKey: Buffer.from(publicPoint(publicKey)).toString("base64url") as NodeLinkKey,
  };
}

/** The raw public point of a link key, or null when it is not a valid P-256 key. */
export function nodeLinkKeyBytes(key: NodeLinkKey | string): Uint8Array | null {
  const bytes = Uint8Array.from(Buffer.from(key, "base64url"));
  if (bytes.byteLength !== P256_POINT_BYTES || bytes[0] !== 0x04) return null;
  try {
    // Importing checks that the point is on the curve.
    createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(bytes.subarray(1, 33)).toString("base64url"),
        y: Buffer.from(bytes.subarray(33)).toString("base64url"),
      },
      format: "jwk",
    });
    return bytes;
  } catch {
    return null;
  }
}

/** The public half of a stored link key. */
export function nodeLinkPublicKeyOf(privateKeyPkcs8: Uint8Array): NodeLinkKey {
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyPkcs8),
    format: "der",
    type: "pkcs8",
  });
  return Buffer.from(publicPoint(createPublicKey(privateKey))).toString("base64url") as NodeLinkKey;
}
