import { normalizeHubOrigin } from "../hostedHub/hubProfile.ts";
import type { MobileAppVariant, MobileHostedConfig } from "./hubHost.ts";

/** Build-time values as they arrive: their types are a hint, so each is checked. */
export interface RawHostedConfig {
  readonly hubBaseUrl?: unknown;
  readonly appUrl?: unknown;
  readonly relyingParty?: unknown;
}

function trimmed(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

/**
 * The optional hosted web app URL may carry a path (the app need not sit at the
 * root) but never a query, fragment, or credential.
 */
function parseHostedAppUrl(value: unknown, allowInsecure: boolean): string | null {
  const raw = trimmed(value);
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.search !== "" || url.hash !== "") return null;
  return url.toString();
}

/**
 * The hosted plane of this build, or `null` when it has none.
 *
 * Fails closed: anything unparseable, insecure, or origin-impure yields `null`
 * (hosted mode simply stays off) rather than throwing, so a malformed value can
 * never take the direct plane down with it. The Hub origin must be an origin and
 * nothing more: the runtime appends every API pathname itself and signs that
 * exact origin into each DPoP proof. `http:` is tolerated only for a development
 * build pointed at a local Hub.
 */
export function parseMobileHostedConfig(
  hosted: RawHostedConfig | null | undefined,
  variant: MobileAppVariant,
): MobileHostedConfig | null {
  if (!hosted) return null;
  const allowInsecure = variant === "development";
  const origin = normalizeHubOrigin(hosted.hubBaseUrl, { allowInsecure });
  if (!origin.ok) return null;
  const relyingParty = trimmed(hosted.relyingParty);
  if (relyingParty === null) return null;
  return {
    hubOrigin: origin.origin,
    appUrl: parseHostedAppUrl(hosted.appUrl, allowInsecure),
    relyingParty,
  };
}
