import type { NativeAuthorizationService } from "@ryco/client-runtime/platform";

import { randomBytes } from "./entropy.ts";
import { hubHost, type AuthorizationBrowserPort, type MobileAppVariant } from "./hubHost.ts";

const CALLBACK_URIS: Readonly<Record<MobileAppVariant, string>> = {
  development: "ryco-dev://hosted/complete",
  preview: "ryco-preview://hosted/complete",
  production: "ryco://hosted/complete",
};

export interface MobileNativeAuthorizationDependencies {
  readonly variant: () => MobileAppVariant;
  readonly deviceLabel: () => string;
  readonly browser: () => AuthorizationBrowserPort;
}

export function mobileAuthorizationCallbackUri(variant: MobileAppVariant): string {
  return CALLBACK_URIS[variant];
}

export function createMobileNativeAuthorization(
  dependencies: MobileNativeAuthorizationDependencies,
): NativeAuthorizationService {
  return {
    callbackUri: () => mobileAuthorizationCallbackUri(dependencies.variant()),
    deviceLabel: dependencies.deviceLabel,
    randomBytes: async (length) => randomBytes(length),
    // Loaded with the first sign-in: the hash module is not on the launch path.
    sha256: async (value) => (await import("@ryco/shared/relayE2eeKeys")).e2eeSha256(value),
    openSystemBrowser: async (authorizationUrl, callbackUri, signal) =>
      signal?.aborted
        ? { type: "cancel" }
        : await dependencies.browser().open(authorizationUrl, callbackUri, signal),
  };
}

/**
 * Native public-client authorization.
 *
 * PKCE, state, callback validation, DPoP, and token adoption remain in the
 * shared runtime. This adapter owns only entropy, hashing, the exact app
 * scheme, and the system browser presentation.
 */
export const mobileNativeAuthorization = createMobileNativeAuthorization({
  variant: () => hubHost().build().variant,
  deviceLabel: () => hubHost().build().deviceLabel,
  browser: () => hubHost().browser(),
});
