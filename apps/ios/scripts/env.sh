# Sourced by the scripts here.
ios_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Outside the repository: build output is large and must not reach Git or watchers.
# One directory per checkout, told apart by its whole path, so that two worktrees
# never rebuild each other's app.
checkout="$(cd "$ios_dir/../.." && pwd)"
derived_data="${RYCO_IOS_DERIVED_DATA:-$HOME/Library/Caches/ryco-native/dd/$(basename "$checkout")-$(printf %s "$checkout" | shasum | cut -c1-8)}"
