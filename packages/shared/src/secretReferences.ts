/**
 * Telling secret references (`@ryco/contracts`, `secretReference.ts`) from literal settings
 * values, for the node that resolves them and the clients that show them.
 *
 * A value is a reference only when the whole of it has a provider's reference form, so a
 * literal that merely contains `op://` is still a literal.
 *
 * @module secretReferences
 */
import {
  KEYCHAIN_REFERENCE_PATTERN,
  ONE_PASSWORD_REFERENCE_PATTERN,
  SECRET_REFERENCE_MAX_CHARS,
  WINDOWS_CREDENTIAL_REFERENCE_PATTERN,
  type SecretProviderKind,
  type SecretReferenceState,
} from "@ryco/contracts/secret-reference";

export type ParsedSecretReference =
  | { readonly provider: "onePassword"; readonly reference: string }
  | {
      readonly provider: "keychain";
      readonly reference: string;
      readonly service: string;
      readonly account: string;
    }
  | {
      readonly provider: "windowsCredential";
      readonly reference: string;
      /** The generic credential's target name, as written. */
      readonly target: string;
    };

/** The prefixes a reference starts with, for telling a mistyped one from a literal. */
const REFERENCE_PREFIXES: ReadonlyArray<readonly [string, SecretProviderKind]> = [
  ["op://", "onePassword"],
  ["keychain://", "keychain"],
  ["wincred://", "windowsCredential"],
];

/** The reference `value` holds, or `null` for a literal. */
export function parseSecretReference(value: string): ParsedSecretReference | null {
  if (value.length > SECRET_REFERENCE_MAX_CHARS) return null;
  if (ONE_PASSWORD_REFERENCE_PATTERN.test(value)) {
    return { provider: "onePassword", reference: value };
  }
  const keychain = KEYCHAIN_REFERENCE_PATTERN.exec(value);
  if (keychain?.[1] !== undefined && keychain[2] !== undefined) {
    return {
      provider: "keychain",
      reference: value,
      service: decodeKeychainPart(keychain[1]),
      account: decodeKeychainPart(keychain[2]),
    };
  }
  const target = WINDOWS_CREDENTIAL_REFERENCE_PATTERN.exec(value)?.[1];
  if (target !== undefined) return { provider: "windowsCredential", reference: value, target };
  return null;
}

/** Whether `value` is a reference rather than a literal secret. */
export function isSecretReference(value: string): boolean {
  return parseSecretReference(value) !== null;
}

/**
 * The provider a value looks meant for although it is no valid reference (`op://vault` without
 * an item, say), so a form can point at the mistake instead of saving it as a literal secret.
 */
export function malformedSecretReferenceProvider(value: string): SecretProviderKind | null {
  const trimmed = value.trim();
  if (isSecretReference(trimmed)) return null;
  for (const [prefix, provider] of REFERENCE_PREFIXES) {
    if (trimmed.toLowerCase().startsWith(prefix)) return provider;
  }
  return null;
}

export function secretProviderLabel(provider: SecretProviderKind): string {
  switch (provider) {
    case "onePassword":
      return "1Password";
    case "keychain":
      return "Keychain";
    case "windowsCredential":
      return "Windows Credential Manager";
  }
}

/** How a reference of each provider is written, for placeholders and help text. */
export function secretReferenceExample(provider: SecretProviderKind): string {
  switch (provider) {
    case "onePassword":
      return "op://vault/item/field";
    case "keychain":
      return "keychain://service/account";
    case "windowsCredential":
      return "wincred://target";
  }
}

export function invalidSecretReferenceMessage(provider: SecretProviderKind): string {
  return `Not a valid ${secretProviderLabel(provider)} reference. Write it as ${secretReferenceExample(provider)}.`;
}

/** A short label for a reference's state, for a badge next to the value. */
export function secretReferenceStateLabel(state: SecretReferenceState): string {
  switch (state) {
    case "resolved":
      return "Resolves";
    case "locked":
      return "Locked";
    case "denied":
      return "Access denied";
    case "notFound":
      return "Not found";
    case "unavailable":
      return "Unavailable";
    case "timeout":
      return "No answer";
    case "invalid":
      return "Invalid";
  }
}

// Percent escapes let a service or account hold a `/`.
function decodeKeychainPart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
