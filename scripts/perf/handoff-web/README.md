# Web perf handoff (worktree a618, branch ryco/agent-control-e25a7e54-2850-4189-80b6-2)

Nothing here ships. These are the measurement tools and baseline data for the
web performance work: thread open, idle, streaming, attachments and bundle.
The commits and findings are in the final report of the thread. This file
covers how to reproduce the measurements.

## Contents

- `scripts/probe.ts`: app-level probe. It starts the production server
  (`apps/server/dist/bin.mjs`, with the web build in `apps/server/dist/client`)
  on a copy of a fixture home, then drives Chromium with Playwright through
  these phases:
  - boot
  - openShort, openLong, backShort, backLong, openLong2 (thread opens and
    warm switches)
  - idleVisible and idleHidden (30 s each)

  Per phase it records:
  - React commits and fibers (DevTools hook stub)
  - setTimeout, setInterval and rAF fires, with stacks when `--stacks` is set
  - long tasks
  - WebSocket frames and bytes, plus the RPC methods sent
  - HTTP count and bytes
  - time until the newest message row is visible

  The local copy also records which thread each `subscribeThreadWindow` and
  `getThreadHistoryPage` frame targets (`windows`). That field was added after
  the baseline was taken and has not run yet.
- `scripts/ChatView.perfProbe.browser.tsx` (five activities appended, then
  warm switches between two threads) and `scripts/ChatView.perfProbe2.browser.tsx`
  (40 streamed text deltas). Both are browser-suite render-count probes. Copy
  one into `apps/web/src/components/`, run it, then delete it. Each reports
  by throwing `Error("REPORT ...")`, because the suite swallows console
  output.
- `scripts/ab-browser.sh <patch> <testfile> <tag>`: runs a browser probe with
  the patch reverted, then with it applied. Writes `/tmp/a618perf/<tag>-base.log`
  and `<tag>-after.log`.
- `scripts/attrib.ts`: helper for attributing timers and RPCs from the probe JSON.
- `baseline/app-base-1.json`: app-probe baseline, before any change here.
  Timings in it were taken at load average around 100 and are not usable.
  Counts and bytes are.
- `baseline/probe1-base.log` and `probe1-after.log`: perfProbe render counts
  before and after commit 15fc005ce.
- `baseline/budget-baseline.log`: bundle budgets before any change.
- `agent-control-approvals-gate.patch`: the unmeasured, uncommitted
  AgentControlApprovals change. It is also stashed in the repo as
  `a618-agent-control-approvals-gate`
  (stash SHA ed91ba8a6e3a5e2191343418bb15dbc06c64ac6d).

## Reproducing the app probe

1. Fixture home (Node 24):

   ```sh
   node apps/server/scripts/generate-fixture-home.ts --out /tmp/a618perf/fixture-home
   ```

   It uses the defaults: 30 projects, 2000 threads. Recover it once: the
   first server start replays about 2,400 provider intents and stalls the
   probe. Start the server on a copy, let it finish, stop it, and probe
   against that copy (`fixture-rec`).
2. Production build with source maps, for the bundle budget:

   ```sh
   RYCO_WEB_SOURCEMAP=hidden bun run build --filter=@ryco/web
   bun run perf:bundle-budget
   ```

   Then copy `apps/web/dist` over `apps/server/dist/client`. That folder
   currently holds the baseline web build.
3. Run the probe:

   ```sh
   cd scripts && IDLE_MS=30000 bun probe.ts <repoRoot> <fixture-rec> out.json --stacks
   ```

   Edit `nodeBin`, which points to Node 24 under Homebrew, and the
   Playwright import path at the top of `probe.ts` for the new machine.
4. For A/B runs, keep both web builds and swap them into
   `apps/server/dist/client`. Alternate after, base, after, and record the
   load average with every timing.

## Running the browser probes

```sh
cp scripts/ChatView.perfProbe2.browser.tsx <repo>/apps/web/src/components/
cd <repo>/apps/web && bun run test:browser -- src/components/ChatView.perfProbe2.browser.tsx --hookTimeout=400000 --testTimeout=400000
rm src/components/ChatView.perfProbe2.browser.tsx
```

## On another machine

The scripts and logs name the repository root as `__REPO__`. Before running
them, replace it with the checkout's path:

```sh
grep -rl __REPO__ scripts/perf/handoff-web | xargs sed -i '' "s|__REPO__|$(git rev-parse --show-toplevel)|g"
```

This folder lives only on the `perf/web-thread-opening-handoff` branch. The
performance commits themselves are on `perf/web-thread-opening`; do not merge
this folder.
