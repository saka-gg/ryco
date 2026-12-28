import type {
  PersistedSavedEnvironmentRecord,
  SavedEnvironmentHubLink,
} from "@ryco/contracts/saved-environment";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored `hubLink` read back from disk or browser storage. */
export function isSavedEnvironmentHubLink(value: unknown): value is SavedEnvironmentHubLink {
  return (
    isObject(value) &&
    typeof value.hubEnvironmentId === "string" &&
    value.hubEnvironmentId.length > 0 &&
    typeof value.linkedAt === "string" &&
    Number.isFinite(Date.parse(value.linkedAt)) &&
    (value.nodeIdentityPublicKey === undefined ||
      (typeof value.nodeIdentityPublicKey === "string" &&
        value.nodeIdentityPublicKey.length > 0)) &&
    (value.addresses === undefined ||
      (Array.isArray(value.addresses) && value.addresses.every(isLinkedAddress)))
  );
}

const isLinkedAddress = (value: unknown): boolean =>
  isObject(value) &&
  typeof value.httpBaseUrl === "string" &&
  typeof value.wsBaseUrl === "string" &&
  (value.certificateSha256 === undefined || typeof value.certificateSha256 === "string");

/**
 * Exactly the persisted fields of a saved environment, with every optional one
 * kept only when present. Each store adds its own credential fields beside
 * these, so a new record field is added here once rather than in each store.
 */
export function persistedSavedEnvironmentRecordFields(
  record: Readonly<
    Omit<PersistedSavedEnvironmentRecord, "desktopSsh" | "hubLink" | "disabledAt">
  > & {
    readonly desktopSsh?: PersistedSavedEnvironmentRecord["desktopSsh"] | undefined;
    readonly hubLink?: PersistedSavedEnvironmentRecord["hubLink"] | undefined;
    readonly disabledAt?: string | undefined;
  },
): PersistedSavedEnvironmentRecord {
  return {
    environmentId: record.environmentId,
    label: record.label,
    httpBaseUrl: record.httpBaseUrl,
    wsBaseUrl: record.wsBaseUrl,
    createdAt: record.createdAt,
    lastConnectedAt: record.lastConnectedAt,
    ...(record.desktopSsh ? { desktopSsh: record.desktopSsh } : {}),
    ...(record.hubLink ? { hubLink: record.hubLink } : {}),
    ...(typeof record.disabledAt === "string" ? { disabledAt: record.disabledAt } : {}),
  };
}

/**
 * The readable records of a stored saved-environment registry, decoded one by
 * one through `record` (`PersistedSavedEnvironmentRecord`, or a store's
 * extension of it with its credential fields). A record this build cannot read
 * (corrupt, or written in a shape it does not know) is left out rather than
 * half-trusted, and never hides the others; anything but an array reads as an
 * empty registry.
 */
export function decodeSavedEnvironmentRecords<A>(value: unknown, record: Schema.Decoder<A>): A[] {
  if (!Array.isArray(value)) return [];
  const decode = Schema.decodeUnknownOption(record);
  const records: A[] = [];
  for (const item of value) {
    const decoded = decode(item);
    if (Option.isSome(decoded)) records.push(decoded.value);
  }
  return records;
}
