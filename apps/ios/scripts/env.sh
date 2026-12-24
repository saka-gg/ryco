# Sourced by the scripts here.
ios_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Outside the repository: build output is large and must not reach Git or watchers.
# One directory per checkout, so two worktrees do not rebuild each other's app.
derived_data="${RYCO_IOS_DERIVED_DATA:-$HOME/Library/Caches/ryco-native/dd/$(basename "$(cd "$ios_dir/../.." && pwd)")}"
