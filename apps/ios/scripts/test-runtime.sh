#!/bin/bash
# Tests the RycoRuntime package on this Mac, against the core as it is now.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

(cd "$ios_dir/../../packages/mobile-core" && node scripts/build.ts)
swift test --package-path "$ios_dir/Packages/RycoRuntime" --scratch-path "$derived_data-spm" "$@"
