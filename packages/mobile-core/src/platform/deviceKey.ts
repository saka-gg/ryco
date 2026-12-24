import type { DpopPublicJwk, DpopSigningKey } from "@ryco/client-runtime/relay/dpop";

import { uncompressedPointToJwk } from "@ryco/client-runtime/relay/ecdsa";

import { hubHost, type DeviceKeyBacking } from "./hubHost.ts";

/**
 * Builds a {@link DpopSigningKey} over the hardware device-key module.
 *
 * The app's adapter is asked at first use, so importing this never touches the
 * keystore, and the resulting key is memoized: the signer is built
 * once per key, never per request.
 *
 * Fails closed throughout. There is no software fallback — if the enclave or
 * StrongBox is unavailable the hosted plane must present an unavailable state
 * rather than sign with a weaker key.
 *
 * The same key is the relay E2EE client identity key: `docs/relay-e2ee-protocol.md`
 * §6.2 cross-signs the device's static agreement key with it, so the public point
 * is surfaced alongside the JWK. It never gains a second signing entry point —
 * §7.2's rule is that only a named encoder's output is ever signed.
 */

export type { DeviceKeyBacking };

const HARDWARE_BACKINGS: ReadonlySet<string> = new Set<DeviceKeyBacking>([
  "secure-enclave",
  "strongbox",
  "tee",
]);

const UNAVAILABLE = "A hardware-backed device key is unavailable on this device.";

/**
 * The loaded key: the public point exactly as the platform emitted it, and the
 * signer over it.
 *
 * The point is kept alongside the JWK because two consumers need two encodings
 * of the same key and neither can derive the other cheaply. DPoP needs the JWK
 * (its thumbprint binds the session); the relay E2EE client prekey certificate
 * needs the X9.63 uncompressed point verbatim, because that is what
 * `docs/relay-e2ee-protocol.md` §7.4 element 4 carries and what its
 * `ryco.client-key.v1` fingerprint is computed over (§7.1).
 */
interface LoadedDeviceKey {
  readonly publicKey: Uint8Array;
  readonly publicJwk: DpopPublicJwk;
  readonly backing: Exclude<DeviceKeyBacking, "unavailable">;
  readonly sign: (signingInput: Uint8Array) => Promise<Uint8Array>;
}

let deviceKeyPromise: Promise<LoadedDeviceKey> | undefined;
let signingKeyPromise: Promise<DpopSigningKey> | undefined;

/**
 * Resolve the hardware key, creating it on first use.
 *
 * Rejects with a stable, bounded message when hardware backing is missing. The
 * rejection is not memoized, so a later attempt (for example after the user
 * sets a device passcode) can still succeed.
 */
async function loadDeviceKey(): Promise<LoadedDeviceKey> {
  deviceKeyPromise ??= (async () => {
    const deviceKey = hubHost().deviceKey();
    const { publicKey: point, backing } = await deviceKey.ensureKey();
    if (!HARDWARE_BACKINGS.has(backing) || backing === "unavailable") throw new Error(UNAVAILABLE);
    // Rejects a wrong-length or wrong-prefix point, so the point memoized here
    // has already passed the same encoding check the JWK conversion applies.
    const publicJwk = uncompressedPointToJwk(point);
    return {
      publicKey: point,
      publicJwk,
      backing: backing as Exclude<DeviceKeyBacking, "unavailable">,
      // JWS ES256 and §7.1's client signature encoding both take the raw `r || s` it returns.
      sign: (signingInput: Uint8Array) => deviceKey.sign(signingInput),
    };
  })().catch((cause: unknown) => {
    deviceKeyPromise = undefined;
    throw cause instanceof Error && cause.message === UNAVAILABLE ? cause : new Error(UNAVAILABLE);
  });
  return await deviceKeyPromise!;
}

/** The DPoP view of the device key: the JWK and the signer, never the point. */
export async function getMobileDeviceSigningKey(): Promise<DpopSigningKey> {
  signingKeyPromise ??= loadDeviceKey()
    .then(
      (key) =>
        ({
          algorithm: "ES256",
          publicJwk: key.publicJwk,
          sign: key.sign,
        }) satisfies DpopSigningKey,
    )
    .catch((cause: unknown) => {
      signingKeyPromise = undefined;
      throw cause;
    });
  return await signingKeyPromise;
}

/**
 * The device key's public half as an X9.63 uncompressed point
 * (`0x04 ‖ X(32) ‖ Y(32)`, `P256_PUBLIC_KEY_BYTES`).
 *
 * This is the client identity key of `docs/relay-e2ee-protocol.md` §7.4 element
 * 4. A COPY is returned each call: the memoized point outlives every caller, and
 * a caller that sliced or filled the shared buffer would corrupt every later
 * transcript signed under it.
 *
 * Read-only by construction. There is no signing entry point here — §7.2 forbids
 * ad-hoc to-be-signed bytes, so the only thing that reaches the device key's
 * signer under this protocol is a named encoder's output.
 */
export async function getMobileDeviceIdentityPublicKey(): Promise<Uint8Array> {
  const { publicKey } = await loadDeviceKey();
  return Uint8Array.from(publicKey);
}

/** The native module's measured backing, kept separate from the key's public bytes. */
export async function getMobileDeviceKeyBacking(): Promise<
  Exclude<DeviceKeyBacking, "unavailable">
> {
  return (await loadDeviceKey()).backing;
}

/** Whether a hardware key can be used, without surfacing why it cannot. */
export async function isMobileDeviceKeyAvailable(): Promise<boolean> {
  try {
    await getMobileDeviceSigningKey();
    return true;
  } catch {
    return false;
  }
}

/** Test seam: drop the memoized key between cases. */
export function resetMobileDeviceKeyForTests(): void {
  deviceKeyPromise = undefined;
  signingKeyPromise = undefined;
}
