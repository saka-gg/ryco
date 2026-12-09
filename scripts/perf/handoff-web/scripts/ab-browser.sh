#!/bin/zsh
# usage: ab-browser.sh <patch> <testfile> <tag>
set -u
cd __REPO__
git apply -R "$1" || exit 1
(cd apps/web && bun run test:browser -- "$2" --hookTimeout=400000 --testTimeout=400000 > /tmp/a618perf/$3-base.log 2>&1)
git apply "$1" || { echo "REAPPLY FAILED"; exit 1; }
(cd apps/web && bun run test:browser -- "$2" --hookTimeout=400000 --testTimeout=400000 > /tmp/a618perf/$3-after.log 2>&1)
echo done
