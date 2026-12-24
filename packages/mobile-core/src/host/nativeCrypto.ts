import { installE2eeNativePrimitives } from "@ryco/shared/relayE2eeKeys";

import type { NativeHostCrypto } from "./native.ts";

/**
 * Below this many bytes the call into the host costs more than the cipher. A
 * JavaScriptCore app has no JIT, so the point is far lower than on a desktop.
 */
const CHACHA_MIN_BYTES = 64;

const bytesOrThrow = (value: ArrayBuffer | null, operation: string): Uint8Array => {
  if (value === null) throw new Error(`${operation} rejected its input.`);
  return new Uint8Array(value);
};

/** CryptoKit behind the relay's end-to-end encryption; same output as the JavaScript code. */
export function installNativeCrypto(crypto: NativeHostCrypto): void {
  installE2eeNativePrimitives({
    x25519PublicKey: (secretKey) => bytesOrThrow(crypto.x25519PublicKey(secretKey), "X25519"),
    x25519SharedSecret: (secretKey, publicKey) =>
      bytesOrThrow(crypto.x25519SharedSecret(secretKey, publicKey), "X25519"),
    ed25519Verify: crypto.ed25519Verify,
    p256Verify: crypto.p256Verify,
    chacha20Poly1305: {
      minBytes: CHACHA_MIN_BYTES,
      seal: (key, nonce, plaintext, aad) =>
        bytesOrThrow(crypto.chachaSeal(key, nonce, plaintext, aad), "ChaCha20-Poly1305 seal"),
      open: (key, nonce, ciphertext, aad) =>
        bytesOrThrow(crypto.chachaOpen(key, nonce, ciphertext, aad), "ChaCha20-Poly1305 open"),
    },
  });
}
