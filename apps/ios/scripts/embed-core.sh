#!/bin/bash
# Xcode build phase: bundles packages/mobile-core into the app, with the open source licenses
# of everything the app ships.
set -euo pipefail

# A released app without a Hub would only show it to the person who installed it.
if [[ "${RYCO_VARIANT:-}" == production && "${RYCO_HUB_URL:-}" != https://?* ]]; then
  echo "error: A Production build needs a Hub: RYCO_HUB_URL is '${RYCO_HUB_URL:-}', not an https origin. See apps/ios/Config." >&2
  exit 1
fi

# Xcode started from the Dock has no Homebrew, nvm or mise on its PATH.
node="${RYCO_NODE_BINARY:-}"
if [[ -z "$node" ]]; then
  node="$(command -v node || "${SHELL:-/bin/zsh}" -lic 'command -v node' 2> /dev/null | tail -n 1 || true)"
fi
if [[ ! -x "$node" ]]; then
  echo "error: Node was not found. Set RYCO_NODE_BINARY in apps/ios/Config/Local.xcconfig." >&2
  exit 1
fi

cd "$SRCROOT/../../packages/mobile-core"
if [[ ! -d node_modules ]]; then
  echo "error: Run 'bun install --frozen-lockfile' in the repository first." >&2
  exit 1
fi
if ! stale="$("$node" scripts/generate-swift.ts --check 2>&1)"; then
  echo "error: The checked-in generated Swift is not what the contracts in packages/mobile-core give (details below). Run 'bun run --cwd packages/mobile-core generate:swift' and build again." >&2
  echo "$stale" >&2
  exit 1
fi
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
"$node" scripts/build.ts --out "$resources/ryco-core.js" --licenses "$resources/licenses.json"
