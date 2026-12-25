import { hostedHubController, hostedHubStore } from "@ryco/client-runtime/authorization";
import type { KVService } from "@ryco/client-runtime/platform";

import {
  checkHubCapabilityWithTimeout,
  hubCapabilityFailureText,
  type createHubCapabilityClient,
} from "../../../hostedHub/hubCapability.ts";
import {
  buildHubDomainResetPlan,
  clearMobileHubProfile,
  createHubProfile,
  executeHubDomainResetPlan,
  normalizeHubOrigin,
  saveMobileHubProfile,
  type HubOriginFailureReason,
  type HubProfile,
} from "../../../hostedHub/hubProfile.ts";
import {
  ensureMobileHostedSession,
  invalidateMobileHostedRuntime,
} from "../../../hostedHub/runtime.ts";
import { isMobileHostedModeAvailable } from "../../../hostedHub/runtimeAvailability.ts";
import { mobileE2eeTrustStore } from "../../../platform/e2eeTrustStore.ts";
import { clearMobileHostedSessionToken } from "../../../platform/sessionCredentials.ts";

function originFailureText(reason: HubOriginFailureReason): string {
  switch (reason) {
    case "required":
      return "Enter the full Hub domain.";
    case "invalid-url":
    case "invalid-host":
      return "Enter a valid absolute Hub URL.";
    case "https-required":
      return "Hub domains must use HTTPS.";
    case "credentials-not-allowed":
      return "The Hub URL cannot contain a username or password.";
    case "origin-only":
      return "Use only the Hub origin, without a path, query, or fragment.";
    case "placeholder-host":
      return "Replace the placeholder with your real Hub domain.";
  }
}

/** Asks the Hub at `origin` whether this app can use it. Only such a one may be saved. */
export async function checkHubAddress(
  client: ReturnType<typeof createHubCapabilityClient>,
  origin: string,
  options: { readonly allowInsecure: boolean; readonly requireNativeIdentity?: boolean },
): Promise<{ readonly profile: HubProfile | null } | { readonly problem: string }> {
  const { allowInsecure } = options;
  const normalized = normalizeHubOrigin(origin, { allowInsecure });
  if (!normalized.ok) return { problem: originFailureText(normalized.reason) };
  const result = await checkHubCapabilityWithTimeout(client, normalized.origin);
  if (result.status === "incompatible") {
    return { problem: hubCapabilityFailureText(result.reason) };
  }
  if (options.requireNativeIdentity === true && result.capability.nativeIdentity === undefined) {
    return { problem: "This Hub does not advertise native account access." };
  }
  return {
    profile: createHubProfile({
      origin: normalized.origin,
      label: result.capability.relyingParty.displayName,
      allowInsecure,
      compatibility: {
        status: "compatible",
        checkedAt: result.checkedAt,
        protocolVersion: result.capability.protocolVersion,
        handoffVersion: result.capability.nativeHandoff.version,
        relyingPartyId: result.capability.relyingParty.id,
      },
    }),
  };
}

/**
 * Makes `next` this phone's Hub; null is the one of the build. Leaving a Hub
 * signs out of it and forgets what this phone kept for it, trust included.
 * The person confirmed `buildHubDomainResetPlan`'s question before, if it has one.
 */
export async function changeHubProfile(input: {
  readonly kv: Pick<KVService, "setItem" | "removeItem">;
  readonly fromOrigin: string | null;
  readonly next: HubProfile | null;
}): Promise<void> {
  const { kv, next } = input;
  const persistReplacement = async () => {
    if (next) await saveMobileHubProfile(kv, next);
    else await clearMobileHubProfile(kv);
    invalidateMobileHostedRuntime();
    void ensureMobileHostedSession();
  };
  const plan = buildHubDomainResetPlan(input.fromOrigin, next?.origin ?? null);
  if (!plan) {
    await persistReplacement();
    return;
  }
  await executeHubDomainResetPlan(plan, {
    attemptRemoteSignOut: async () => {
      if (
        !isMobileHostedModeAvailable() ||
        hostedHubStore.getState().accountStatus !== "authenticated"
      ) {
        return;
      }
      await hostedHubController.signOut();
      if (hostedHubStore.getState().accountStatus === "authenticated") {
        throw new Error("remote sign-out unavailable");
      }
    },
    clearLocalHubState: async () => {
      if (
        isMobileHostedModeAvailable() &&
        hostedHubStore.getState().accountStatus !== "signed-out"
      ) {
        await hostedHubController.expireSession();
      }
      // The origin is about to change. Clear the native token even when
      // the old Hub was unreachable and its controller could not run.
      await clearMobileHostedSessionToken();
      // And the §13 trust state recorded under the origin being left:
      // pins, latches, owner legacy consents, the strict-legacy policy,
      // and the `anyNodeVerified` marker. There is no generic secret-wipe
      // path this could ride on, so the registration is by hand, and
      // `plan.fromOrigin` is the origin the records were taken under —
      // the profile has not been replaced yet at this point.
      if (plan.fromOrigin !== null) {
        await mobileE2eeTrustStore.forgetHubOrigin(plan.fromOrigin);
      }
    },
    replaceProfile: persistReplacement,
  });
}
