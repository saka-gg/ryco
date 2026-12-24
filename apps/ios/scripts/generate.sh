#!/bin/bash
# Writes Ryco.xcodeproj from project.yml.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

command -v xcodegen > /dev/null || {
  echo "XcodeGen is missing: brew install xcodegen" >&2
  exit 1
}
xcodegen generate --quiet --spec "$ios_dir/project.yml" --project "$ios_dir"
