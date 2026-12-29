// Adapted from Synara v0.9.1; see docs/licenses/synara-computer-use.txt.
// Shared by the Desktop guard and the standalone app’s signed Info.plist.
export const COMPUTER_DENYLIST_BUNDLE_IDS: ReadonlySet<string> = new Set([
  "com.1password.1password",
  "com.agilebits.onepassword",
  "com.apple.keychainaccess",
  "com.apple.passwords",
  "com.apple.systempreferences",
  "com.apple.securityagent",
  "com.apple.security.authorization",
  "com.lastpass.lastpass",
  "com.bitwarden.desktop",
]);

/** Bundle-id prefixes matched verbatim, so every Dashlane variant is covered. */
export const COMPUTER_DENYLIST_BUNDLE_PREFIXES: readonly string[] = [
  "com.agilebits.onepassword",
  "com.dashlane.",
];

/**
 * Application and helper process names, matched after normalization
 * (lowercased, `.app` suffix and containing directories stripped). A name
 * followed by a version or edition suffix — `1Password 8`, `1Password mini` —
 * still matches, so renaming the edition cannot launder the surface.
 */
export const COMPUTER_DENYLIST_APP_NAMES: ReadonlySet<string> = new Set([
  "1password",
  "keychain access",
  "passwords",
  "system settings",
  "system preferences",
  "securityagent",
  "securityagenthelper",
  "bitwarden",
  "dashlane",
  "lastpass",
]);
