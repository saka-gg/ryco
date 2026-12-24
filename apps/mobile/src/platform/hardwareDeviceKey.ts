import type { HardwareDeviceKey } from "@ryco/mobile-core/platform/hubHost";

import { derSignatureToRaw } from "./ecdsa";

/** The native module, loaded at first use: loading it reaches the keystore. */
async function deviceKeyModule() {
  return (await import("@ryco/mobile-device-key")).default;
}

/** Base64 (not base64url) is the native module's wire format for raw bytes. */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const decoded = atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

export const mobileHardwareDeviceKey: HardwareDeviceKey = {
  ensureKey: async () => {
    const { publicKey, backing } = await (await deviceKeyModule()).ensureKey();
    return { publicKey: fromBase64(publicKey), backing };
  },
  // Both platforms return DER.
  sign: async (message) =>
    derSignatureToRaw(fromBase64(await (await deviceKeyModule()).sign(toBase64(message)))),
};
