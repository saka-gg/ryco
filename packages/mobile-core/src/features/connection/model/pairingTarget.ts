import { resolveRemotePairingTarget } from "@ryco/client-runtime/connection";

import type { ResolvedPairingTarget } from "../../../connection/environmentActions.ts";
import { buildPairingUrl, extractPairingToken } from "./pairing.ts";

const PAIRING_BASE_ORIGIN_FALLBACK = "https://app.ryco.space";

/**
 * App-level pairing-target resolver wired into the saved-environment actions.
 * Direct-node only (`readHostedPairingRequest` answers null). Accepts a pairing
 * URL or host+code (folded into a URL first). `origin` is the app's configured
 * default node, or empty.
 */
export function resolveAppPairingTarget(
  input: {
    readonly pairingUrl?: string;
    readonly host?: string;
    readonly pairingCode?: string;
  },
  origin: string,
): ResolvedPairingTarget {
  const pairingUrl =
    input.pairingUrl?.trim() ||
    (input.host ? buildPairingUrl(input.host, input.pairingCode ?? "") : "");
  const target = resolveRemotePairingTarget(
    { pairingUrl },
    origin || PAIRING_BASE_ORIGIN_FALLBACK,
    {
      readPairingToken: (url) => extractPairingToken(url.toString()),
      readHostedPairingRequest: () => null,
    },
  );
  return {
    httpBaseUrl: target.httpBaseUrl,
    wsBaseUrl: target.wsBaseUrl,
    credential: target.credential,
  };
}
