/**
 * The Hub origin and node name a node's settings carry, validated without the identity
 * transcripts (`nodeIdentity.ts`) and their CBOR encoder, which only Hub enrollment and key work
 * need: the server reads its Hub settings at every start.
 *
 * `nodeIdentity.ts` keeps its own copy of these rules, because the Hub builds that module with a
 * fixed set of sibling files that this one is not part of; `hubNodeSettings.test.ts` keeps the two
 * equal.
 *
 * @module hubNodeSettings
 */

export const HUB_NODE_NAME_MAX_LENGTH = 100;

export class HubNodeSettingValidationError extends Error {
  readonly code = "invalid_node_identity_input" as const;

  constructor() {
    super("Node identity input is invalid.");
    this.name = "HubNodeSettingValidationError";
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function invalid(): never {
  throw new HubNodeSettingValidationError();
}

/** The Hub origin exactly as given: https (or http on loopback), with no path, query or credentials. */
export function canonicalizeHubOrigin(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid();
  }
  const isLoopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (
    (url.protocol !== "https:" && !isLoopbackHttp) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    value !== url.origin
  ) {
    invalid();
  }
  return url.origin;
}

/** The node name, trimmed, non-empty and at most {@link HUB_NODE_NAME_MAX_LENGTH} characters. */
export function normalizeHubNodeName(value: string): string {
  if (typeof value !== "string") invalid();
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > HUB_NODE_NAME_MAX_LENGTH) invalid();
  return normalized;
}
