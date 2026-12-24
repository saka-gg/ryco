#!/bin/bash
# Starts the installed app on a phone; `run.sh` calls it after the install.
#
#   launch-device.sh <device> <bundle id> [pairing link] [core url]
#
# A locked phone starts nothing. That is no failure, because the app is installed: it says so in
# one line and exits with 0. Any other failure keeps devicectl's words and its exit code.
set -euo pipefail

device="$1" bundle_id="$2" pair="${3:-}" core_url="${4:-}"

variables=()
if [[ -n "$pair$core_url" ]]; then
  # devicectl cannot decode an empty object, so the option is only there with something in it.
  variables=(--environment-variables "$(node -p 'JSON.stringify({ RYCO_PAIRING_URL: process.argv[1] || undefined, RYCO_CORE_URL: process.argv[2] || undefined })' "$pair" "$core_url")")
fi

status=0
answer="$(xcrun devicectl device process launch --device "$device" --terminate-existing \
  "${variables[@]+"${variables[@]}"}" "$bundle_id" 2>&1)" || status=$?
if ((status == 0)); then
  echo "$answer"
elif grep -qiE 'could not be, unlocked|reason: locked' <<< "$answer"; then
  if [[ -n "$pair$core_url" ]]; then
    echo "Installed, but the phone is locked. Unlock it and run this again: only a start from here passes on what you gave it."
  else
    echo "Installed, but the phone is locked. Unlock it and open the app there."
  fi
else
  echo "$answer" >&2
  exit "$status"
fi
