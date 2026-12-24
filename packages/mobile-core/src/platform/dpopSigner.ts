import type { DpopSignerService } from "@ryco/client-runtime/platform";
import { createDpopProofSigner } from "@ryco/client-runtime/relay/dpop";

import { getMobileDeviceSigningKey } from "./deviceKey.ts";
import { randomUuid } from "./entropy.ts";

/**
 * The mobile DPoP proof signer.
 *
 * Proof construction itself lives in the runtime (`createDpopProofSigner`);
 * this module supplies only the platform primitives it needs — the hardware
 * key, a bound clock, a fresh jti, and a digest — and memoizes the signer so it
 * is built once per key rather than per request.
 */

/**
 * React Native has no `crypto.subtle`, and `atob`/`btoa` are not guaranteed
 * present in every Hermes build. The runtime's base64url codecs depend on them,
 * so a missing global must surface here as a clear hosted-unavailable state
 * rather than an unexplained failure deep inside the signer.
 */
export function assertHostedRuntimeGlobals(): void {
  if (typeof globalThis.atob !== "function" || typeof globalThis.btoa !== "function") {
    throw new Error("Hosted mode requires base64 support that is missing on this device.");
  }
}

let signerPromise: Promise<DpopSignerService> | undefined;

/**
 * Build (or return) the memoized DPoP signer.
 *
 * Rejects when no hardware key is available; the caller must then leave hosted
 * mode unconfigured rather than proceeding without proof capability.
 */
export async function createMobileDpopSigner(): Promise<DpopSignerService> {
  signerPromise ??= (async () => {
    assertHostedRuntimeGlobals();
    const key = await getMobileDeviceSigningKey();
    return createDpopProofSigner(key, {
      // Bound wrappers: unbound platform methods throw "Illegal invocation".
      now: () => Date.now(),
      randomJti: randomUuid,
      // Loaded with the first proof: the hash module is not on the launch path.
      sha256: async (bytes) => (await import("@ryco/shared/relayE2eeKeys")).e2eeSha256(bytes),
    });
  })().catch((cause: unknown) => {
    signerPromise = undefined;
    throw cause;
  });
  return await signerPromise;
}

/** Test seam: drop the memoized signer between cases. */
export function resetMobileDpopSignerForTests(): void {
  signerPromise = undefined;
}
