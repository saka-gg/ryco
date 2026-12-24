#!/bin/bash
# Builds the app, installs it and starts it.
#
#   run.sh --simulator <name or udid> [options]
#   run.sh --device <name or udid> [options]
#
#   --variant <Development|Preview|Production>   default: Development
#   --pair <url>       pair with this link after the start (Development)
#   --core-url <url>   load the core from here, not from the app (Development)
#
# A phone needs a signing team: RYCO_IOS_APPLE_TEAM_ID in the environment or in
# Config/Local.xcconfig.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

usage() {
  sed -n '2,14s/^# \{0,1\}//p' "${BASH_SOURCE[0]}" >&2
  exit 2
}

kind="" target="" variant=Development pair="" core_url=""
while (($#)); do
  (($# >= 2)) || usage
  case "$1" in
    --simulator) kind=simulator target="$2" ;;
    --device) kind=device target="$2" ;;
    --variant) variant="$2" ;;
    --pair) pair="$2" ;;
    --core-url) core_url="$2" ;;
    *) usage ;;
  esac
  shift 2
done
[[ -n "$target" ]] || usage

"$ios_dir/scripts/generate.sh"

if [[ "$kind" == simulator ]]; then
  xcrun simctl bootstatus "$target" -b > /dev/null
  sdk=iphonesimulator destination="generic/platform=iOS Simulator" signing=()
else
  sdk=iphoneos destination="generic/platform=iOS" signing=(-allowProvisioningUpdates)
fi

xcodebuild build -quiet \
  -project "$ios_dir/Ryco.xcodeproj" -scheme "Ryco $variant" \
  -destination "$destination" -derivedDataPath "$derived_data" \
  ONLY_ACTIVE_ARCH=YES ARCHS=arm64 "${signing[@]+"${signing[@]}"}"

app="$derived_data/Build/Products/$variant-$sdk/Ryco.app"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"

if [[ "$kind" == simulator ]]; then
  xcrun simctl install "$target" "$app"
  SIMCTL_CHILD_RYCO_PAIRING_URL="$pair" SIMCTL_CHILD_RYCO_CORE_URL="$core_url" \
    xcrun simctl launch --terminate-running-process "$target" "$bundle_id"
else
  xcrun devicectl device install app --device "$target" "$app"
  environment="$(node -p 'JSON.stringify({ RYCO_PAIRING_URL: process.argv[1], RYCO_CORE_URL: process.argv[2] })' "$pair" "$core_url")"
  xcrun devicectl device process launch --device "$target" --terminate-existing \
    --environment-variables "$environment" "$bundle_id"
fi
