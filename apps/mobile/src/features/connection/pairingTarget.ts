import { resolveAppPairingTarget as resolvePhonePairingTarget } from "@ryco/mobile-core/features/connection/model/pairingTarget";

import type { ResolvedPairingTarget } from "../../connection/environmentActions";
import { getMobileEndpoint } from "../../connection/runtimeConfig";

/** The shared pairing-target resolver against this app's configured origin. */
export function resolveAppPairingTarget(
  input: Parameters<typeof resolvePhonePairingTarget>[0],
): ResolvedPairingTarget {
  return resolvePhonePairingTarget(input, getMobileEndpoint().origin());
}
