import * as Schema from "effect/Schema";

/**
 * Secret references: settings values that name a secret kept in a secret manager instead of
 * holding it (docs/secret-references.md).
 *
 * A settings field that accepts a reference is a {@link SecretSettingValue}: one string that is
 * either the literal secret or, when the whole value has a provider's reference form, a
 * reference. The node resolves a reference on its own when the value is needed (a provider
 * instance is built, a token is sent) and never stores, logs or returns what it resolves to.
 * References themselves are not secret: they are kept in settings.json and shown to clients.
 *
 * The reference forms are each provider's own:
 *   - 1Password: `op://vault/item/field` or `op://vault/item/section/field`, optionally with
 *     one `?attribute=…` style query (`op read` syntax);
 *   - OS keychain: `keychain://service/account` (macOS Keychain generic password, libsecret's
 *     `service`/`account` attributes on Linux);
 *   - Windows Credential Manager: `wincred://target` (a generic credential's target name, read
 *     only on a Windows node).
 *
 * Environment variables are not a reference kind here: a value names them as `${NAME}`, the
 * interpolation Ryco's own MCP servers use, so there is one syntax for them.
 *
 * Schema only: parsing and status messages live in `@ryco/shared/secretReferences`.
 */

export const SecretProviderKind = Schema.Literals(["onePassword", "keychain", "windowsCredential"]);
export type SecretProviderKind = typeof SecretProviderKind.Type;

export const SECRET_REFERENCE_MAX_CHARS = 1_024;

/** A 1Password vault, item, section or field name, as `op read` accepts it unquoted. */
const OP_NAME = String.raw`[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]*[A-Za-z0-9._-])?`;
/**
 * `op://vault/item[/section]/field[?query]`. Braces, newlines and other characters `op` would
 * read as template syntax cannot appear, so a reference can never inject into a template.
 */
export const ONE_PASSWORD_REFERENCE_PATTERN = new RegExp(
  String.raw`^op://${OP_NAME}(?:/${OP_NAME}){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$`,
);

/** A keychain service or account: no `/`, no control characters, never a leading `-`. */
const KEYCHAIN_NAME = String.raw`[^\s/\-\x00-\x1f](?:[^/\x00-\x1f]*[^\s/\x00-\x1f])?`;
/** `keychain://service/account`. */
export const KEYCHAIN_REFERENCE_PATTERN = new RegExp(
  String.raw`^keychain://(${KEYCHAIN_NAME})/(${KEYCHAIN_NAME})$`,
);

/**
 * `wincred://target`: a Credential Manager generic credential's target name, taken as written
 * (it may hold `:` and `/`, as `git:https://host` does). No control characters, no leading `-`
 * or whitespace, no trailing whitespace.
 */
export const WINDOWS_CREDENTIAL_REFERENCE_PATTERN = new RegExp(
  String.raw`^wincred://([^\s\-\x00-\x1f](?:[^\x00-\x1f]{0,510}[^\s\x00-\x1f])?)$`,
);

/** Every reference form: a value is a reference only when the whole of it matches one. */
export const SECRET_REFERENCE_PATTERN = new RegExp(
  `(?:${ONE_PASSWORD_REFERENCE_PATTERN.source})|(?:${KEYCHAIN_REFERENCE_PATTERN.source})|(?:${WINDOWS_CREDENTIAL_REFERENCE_PATTERN.source})`,
);

/** A reference, never a secret. */
export const SecretReference = Schema.String.check(
  Schema.isMaxLength(SECRET_REFERENCE_MAX_CHARS),
  Schema.isPattern(SECRET_REFERENCE_PATTERN),
).pipe(Schema.brand("SecretReference"));
export type SecretReference = typeof SecretReference.Type;

/**
 * A settings value that holds a secret: a {@link SecretReference}, or else the literal secret.
 * Persisted and sent as a plain string either way, so builds that predate references read a
 * reference as an ordinary value and never fail to decode settings because of one.
 */
export const SecretSettingValue = Schema.Union([SecretReference, Schema.String]);
export type SecretSettingValue = typeof SecretSettingValue.Type;

/**
 * Whether a reference resolves now:
 *   - `resolved`: it does (the value itself never leaves the node);
 *   - `locked`: the provider needs an unlock or a sign-in first;
 *   - `denied`: the user dismissed or refused the provider's prompt;
 *   - `notFound`: the vault, item or field does not exist, or the field is empty;
 *   - `unavailable`: the provider's tool is missing or failed;
 *   - `timeout`: the provider did not answer in time (an unanswered unlock prompt);
 *   - `invalid`: the value is not a reference this node can read.
 */
export const SecretReferenceState = Schema.Literals([
  "resolved",
  "locked",
  "denied",
  "notFound",
  "unavailable",
  "timeout",
  "invalid",
]);
export type SecretReferenceState = typeof SecretReferenceState.Type;

export const SecretReferenceStatus = Schema.Struct({
  reference: Schema.String,
  provider: Schema.NullOr(SecretProviderKind),
  state: SecretReferenceState,
  /** Why it does not resolve; absent when it does. Never holds a secret. */
  message: Schema.optionalKey(Schema.String),
});
export type SecretReferenceStatus = typeof SecretReferenceStatus.Type;

/**
 * A settings value whose secret reference is being read, or could not be read, where it is used:
 * a provider instance's environment variable, a source-control variable of the node's
 * environment. Names the variable and its reference, never a value.
 *   - `pending`: the read runs in the background (an unlock prompt may wait for an answer);
 *   - `failed`: it did not resolve; `failure` and `message` say why. Checking the reference
 *     again (`secrets.checkReferences` with `refresh`) retries it.
 * FROZEN literals: clients that ship separately decode them; put a new meaning in a new field.
 */
export const SecretVariableResolution = Schema.Struct({
  variable: Schema.String,
  reference: Schema.String,
  state: Schema.Literals(["pending", "failed"]),
  failure: Schema.optionalKey(SecretReferenceState),
  message: Schema.optionalKey(Schema.String),
});
export type SecretVariableResolution = typeof SecretVariableResolution.Type;

export const SECRET_REFERENCE_CHECK_MAX = 32;

export const SecretReferencesCheckInput = Schema.Struct({
  references: Schema.Array(
    Schema.String.check(Schema.isMaxLength(SECRET_REFERENCE_MAX_CHARS)),
  ).check(Schema.isMaxLength(SECRET_REFERENCE_CHECK_MAX)),
  /** Read again instead of answering from the node's short-lived cache. */
  refresh: Schema.optionalKey(Schema.Boolean),
});
export type SecretReferencesCheckInput = typeof SecretReferencesCheckInput.Type;

export const SecretReferencesCheckResult = Schema.Struct({
  statuses: Schema.Array(SecretReferenceStatus),
});
export type SecretReferencesCheckResult = typeof SecretReferencesCheckResult.Type;

export class SecretReferencesError extends Schema.TaggedError<SecretReferencesError>()(
  "SecretReferencesError",
  { message: Schema.String },
) {}
