import { SAVED_SESSION_LIFETIME_MS } from "@ryco/client-runtime/connection";
import { BROWSER_SAVED_ENVIRONMENT_BEARER_TOKEN_MAX_AGE_MS } from "@ryco/client-runtime/state/settings";
import type { AdvertisedEndpoint } from "@ryco/contracts";
import type { settingsDevicesMessages } from "@ryco/client-runtime/i18n/messages/settingsDevices";

import type {
  SavedEnvironmentRecord,
  SavedEnvironmentRuntimeState,
} from "~/environments/runtime/catalog";
import type { Translator } from "../../i18n";
import { resolveDesktopPairingUrl, resolveHostedPairingUrl } from "./pairingUrls";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The node no longer accepts this saved environment's pairing. Reconnecting
 * cannot fix that, so the row offers pairing again instead. An SSH environment
 * mints a fresh credential through its own tunnel, so it never needs one.
 */
export function savedBackendNeedsRepair(
  runtime: SavedEnvironmentRuntimeState | null,
  record: SavedEnvironmentRecord,
): boolean {
  return runtime?.authState === "requires-auth" && !record.desktopSsh;
}

/** The host to prefill when pairing a saved environment again. */
export function savedBackendRepairHost(record: SavedEnvironmentRecord): string {
  const url = new URL(record.httpBaseUrl);
  return url.pathname === "/" && url.search === "" && url.hash === ""
    ? url.origin
    : record.httpBaseUrl;
}

/**
 * The row's connection button. Next to Re-pair it is "retry": the node's
 * rejection may have been a passing fault on its side, and a retry checks the
 * saved pairing again without replacing it.
 */
export function savedBackendConnectionAction(input: {
  readonly isConnected: boolean;
  readonly isConnecting: boolean;
  readonly isDisconnecting: boolean;
  readonly needsRepair: boolean;
}): "disconnecting" | "disconnect" | "connecting" | "retry" | "connect" {
  if (input.isConnected) return input.isDisconnecting ? "disconnecting" : "disconnect";
  if (input.isConnecting) return "connecting";
  return input.needsRepair ? "retry" : "connect";
}

/**
 * What a saved pairing's credential lasts on this client. The node renews a
 * pairing in use up to a year after pairing, and one left unused for 30 days
 * lapses. A plain browser keeps the token in local storage, which drops it a
 * week after it was last written — at pairing or a renewal — so there the
 * browser's limit is the one that applies.
 */
export function savedPairingLifetimeNote(
  credentialStore: "desktop" | "browser",
  t: Translator<typeof settingsDevicesMessages.source>,
): string {
  const idleDays = Math.round(
    (credentialStore === "browser"
      ? Math.min(BROWSER_SAVED_ENVIRONMENT_BEARER_TOKEN_MAX_AGE_MS, SAVED_SESSION_LIFETIME_MS)
      : SAVED_SESSION_LIFETIME_MS) / DAY_MS,
  );
  return t(`pairing.lifetime.${credentialStore}`, { count: idleDays });
}

/** The pairing link for an endpoint: the hosted-app link for an HTTPS endpoint it can open. */
export function resolveAdvertisedEndpointPairingUrl(
  endpoint: AdvertisedEndpoint,
  credential: string,
): string {
  if (endpoint.compatibility.hostedHttpsApp === "compatible") {
    return (
      resolveHostedPairingUrl(endpoint.httpBaseUrl, credential) ??
      resolveDesktopPairingUrl(endpoint.httpBaseUrl, credential)
    );
  }
  return resolveDesktopPairingUrl(endpoint.httpBaseUrl, credential);
}

export function isHostedAppPairingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.pathname === "/pair" && url.searchParams.has("host");
  } catch {
    return false;
  }
}
