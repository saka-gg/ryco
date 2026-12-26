#!/bin/bash
# Called only by the protected candidate job on a disposable hosted Mac.
set -euo pipefail
set +x
umask 077

[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch &&
   "${GITHUB_REPOSITORY:-}" == saka-gg/ryco && "${GITHUB_REF:-}" == refs/heads/main &&
   "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$(uname -m)" == arm64 ]] || exit 1
[[ -n "${MAC_PREVIEW_TEAM_ID:-}" && ${#MAC_PREVIEW_TEAM_ID} -eq 10 &&
   "$MAC_PREVIEW_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || { echo "::error::Set MAC_PREVIEW_TEAM_ID."; exit 1; }
: "${CSC_LINK:?}" "${CSC_KEY_PASSWORD:?}" "${APPLE_API_KEY:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}" "${MAC_PREVIEW_VERSION:?}"

work="$(mktemp -d "$RUNNER_TEMP/preview-signing.XXXXXXXX")"
keychain="$work/preview.keychain-db"
cleanup() {
  /usr/bin/security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

# Never print signing identities, certificate diagnostics or Apple credentials.
exec 3>&2
stage="preparing the temporary keychain"
trap 'echo "::error::Mac preview failed while $stage." >&3' ERR
{
  password="$(openssl rand -hex 32)"
  printf '%s' "$CSC_LINK" | base64 --decode > "$work/identity.p12"
  printf '%s' "$APPLE_API_KEY" > "$work/key.p8"
  unset CSC_LINK APPLE_API_KEY
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 2700 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security import "$work/identity.p12" -k "$keychain" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain"
  unset CSC_KEY_PASSWORD password

  stage="selecting the Developer ID Application certificate"
  identity="$(security find-identity -v -p codesigning "$keychain" |
    node apps/server/scripts/macPreviewRelease.ts identity "$MAC_PREVIEW_TEAM_ID")"
  stage="configuring notarization"
  xcrun notarytool store-credentials ryco-preview --keychain "$keychain" \
    --key "$work/key.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --validate
  unset APPLE_API_KEY_ID APPLE_API_ISSUER
  rm -f "$work/identity.p12" "$work/key.p8"
  stage="signing, notarizing or verifying the app"
  MAC_PREVIEW_KEYCHAIN="$keychain" node apps/server/scripts/buildMacPreview.ts \
    "$RUNNER_TEMP/candidate" --release "$identity" "$MAC_PREVIEW_TEAM_ID" ryco-preview
} >"$work/signing.log" 2>&1
