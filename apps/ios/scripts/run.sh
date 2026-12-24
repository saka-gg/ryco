#!/bin/bash
# Builds the app, installs it and starts it.
#
#   run.sh [options]                             the free one of the shared simulators
#   run.sh --simulator <name or udid> [options]
#   run.sh --device <name or udid> [options]
#
#   --variant <Development|Preview|Production>   default: Development
#   --pair <url>       pair with this link after the start (Development)
#   --core-url <url>   load the core from here, not from the app (Development)
#   --build-only       build and sign, but neither install nor start
#
# A phone needs a signing team: RYCO_IOS_APPLE_TEAM_ID in the environment or in
# Config/Local.xcconfig. Xcode has to be signed in to it, and it has to know the
# phone already. Builds for phones share ~/Library/Caches/ryco-native/dd/device.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

usage() {
  sed -n '2,17s/^# \{0,1\}//p' "${BASH_SOURCE[0]}" >&2
  exit 2
}

kind="" target="" team="" variant=Development pair="" core_url="" build_only=""
while (($#)); do
  if [[ "$1" == --build-only ]]; then
    build_only=--build-only
    shift
    continue
  fi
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
# Lent for the build and the start only: `simulator.ts zsh` keeps one for longer.
if [[ "$kind" != device ]]; then
  if [[ -z "${RYCO_IOS_SIMULATOR:-}" || ( -n "$target" && "$target" != "$RYCO_IOS_SIMULATOR" ) ]]; then
    exec node "$ios_dir/scripts/simulator.ts" ${target:+--simulator "$target"} \
      "$ios_dir/scripts/run.sh" --variant "$variant" --pair "$pair" --core-url "$core_url" $build_only
  fi
  kind=simulator target="$RYCO_IOS_SIMULATOR"
fi

"$ios_dir/scripts/generate.sh"
project=(-project "$ios_dir/Ryco.xcodeproj" -scheme "Ryco $variant")

if [[ "$kind" == simulator ]]; then
  xcrun simctl bootstatus "$target" -b > /dev/null
  sdk=iphonesimulator destination="generic/platform=iOS Simulator" signing=()
else
  sdk=iphoneos destination="generic/platform=iOS" signing=(-allowProvisioningUpdates)
  derived_data="${RYCO_IOS_DERIVED_DATA:-$HOME/Library/Caches/ryco-native/dd/device}"
  # Xcode would say so only after the build, and not where to put it.
  team="$(xcodebuild -showBuildSettings "${project[@]}" -destination "$destination" |
    awk '$1 == "DEVELOPMENT_TEAM" && !found++ { print $3 }')"
  if [[ -z "$team" ]]; then
    echo "No signing team. Set RYCO_IOS_APPLE_TEAM_ID, or name it in $ios_dir/Config/Local.xcconfig." >&2
    exit 1
  fi
fi

xcodebuild build -quiet \
  "${project[@]}" -destination "$destination" -derivedDataPath "$derived_data" \
  ONLY_ACTIVE_ARCH=YES ARCHS=arm64 "${signing[@]+"${signing[@]}"}"

app="$derived_data/Build/Products/$variant-$sdk/Ryco.app"
info() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Info.plist"; }
bundle_id="$(info CFBundleIdentifier)"
if [[ "$kind" == device ]]; then codesign --verify --strict "$app"; fi
echo "Built $(info CFBundleDisplayName) ($bundle_id)${team:+ for team $team}, Hub $(info RycoHubURL): $app"
if [[ -n "$build_only" ]]; then exit; fi

if [[ "$kind" == simulator ]]; then
  xcrun simctl install "$target" "$app"
  SIMCTL_CHILD_RYCO_PAIRING_URL="$pair" SIMCTL_CHILD_RYCO_CORE_URL="$core_url" \
    xcrun simctl launch --terminate-running-process "$target" "$bundle_id"
else
  xcrun devicectl device install app --device "$target" "$app"
  environment="$(node -p 'JSON.stringify({ RYCO_PAIRING_URL: process.argv[1] || undefined, RYCO_CORE_URL: process.argv[2] || undefined })' "$pair" "$core_url")"
  xcrun devicectl device process launch --device "$target" --terminate-existing \
    --environment-variables "$environment" "$bundle_id"
fi
