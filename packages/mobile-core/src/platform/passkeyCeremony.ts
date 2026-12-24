import type { PasskeyCeremonyService } from "@ryco/client-runtime/platform";

import { hubHost } from "./hubHost.ts";
import {
  encodeAuthenticationRequest,
  encodeRegistrationRequest,
  mapNativePasskeyError,
  normalizeAuthenticationResponse,
  normalizeRegistrationResponse,
  withPasskeyAbort,
  type DecodedAuthenticationOptions,
  type DecodedRegistrationOptions,
} from "./passkeyTranscript.ts";

/**
 * Native passkey ceremonies (iOS AuthenticationServices / Android Credential
 * Manager) behind the runtime's `PasskeyCeremony` seam.
 *
 * The runtime validates and decodes the server's options before calling this
 * adapter, so binary members arrive as `Uint8Array`; all encoding, normalizing,
 * and error bounding lives in the pure `passkeyTranscript` module so it is
 * testable without a native binary. The app's adapter owns only the native call.
 */

/** Whether the platform can run a passkey ceremony at all (iOS 15+ / Android 28+). */
export async function isMobilePasskeySupported(): Promise<boolean> {
  try {
    return await hubHost().passkeys().isSupported();
  } catch {
    return false;
  }
}

export const mobilePasskeyCeremony: PasskeyCeremonyService = {
  authenticate: async (options, signal) => {
    const request = encodeAuthenticationRequest(options as DecodedAuthenticationOptions);
    const result = await withPasskeyAbort(signal, async () => {
      try {
        return await hubHost().passkeys().get(request);
      } catch (cause) {
        throw mapNativePasskeyError(cause);
      }
    });
    return normalizeAuthenticationResponse(result);
  },
  register: async (options, signal) => {
    const request = encodeRegistrationRequest(options as DecodedRegistrationOptions);
    const result = await withPasskeyAbort(signal, async () => {
      try {
        return await hubHost().passkeys().create(request);
      } catch (cause) {
        throw mapNativePasskeyError(cause);
      }
    });
    return normalizeRegistrationResponse(result);
  },
};
