# Performance Testing

Ryco's external performance harness runs outside the application and observes the same production
HTTP, WebSocket, browser, and process boundaries a user exercises. It complements unit, browser,
and instrumentation tests; it does not replace them.

## Quick smoke run

Build the production server and web app, install the pinned Chromium runtime if necessary, then run
one short iteration:

```sh
bun run build --filter=ryco-cli --filter=@ryco/web
bun run --cwd apps/web test:browser:install
bun run perf:smoke
```

The generated JSON is written below `.perf-results/`, which Git ignores.

## Browser cache and traffic

Use `bun run perf:smoke --browser-cache warm` to open the route once, close that tab,
and measure a new tab in the same isolated browser context. Pairing is done once.
The default `cold` run starts in an empty context with the HTTP cache disabled.
Warm runs include the effect of a primed server, browser storage and HTTP caches.
Service workers stay blocked in both modes. Keep the fixture and mode the same in
each comparison. Process-tree measurements include the primer.

Use `bun run perf:smoke --clients 2` to leave the first tab connected to the same node
while measuring the second tab. Both tabs must reach the authenticated shell. They
share a browser session and a warm cache. This measures a second subscription on the
same node. Testing two independent devices or accounts needs separate sessions.
Only the measured tab contributes browser traffic and timing metrics. Compare runs
with matching tab counts and cache modes.

Each phase reports browser HTTP cache hits, incoming `webSocketBytes` and outgoing
`webSocketSentBytes`, with frame counts in both directions. These are decoded payload
sizes. Headers and transport compression are outside this measurement. The aggregate
metrics include medians and p95s for bootstrap, visible idle, hidden idle and reconnect.
Each sample also records `rpcRequestsBySource` for direct, single-request JSON text
frames up to 65,536 characters. It counts browser RPCs, including joins that the node
can serve from cache. These counts do not measure actual forge HTTP calls. Large,
binary and encrypted frames contribute to traffic totals without being classified.

## Long conversations

To measure the desktop conversation list, use the Chromium benchmark.

```sh
VITE_RYCO_PERF_PROFILE=1 bun run --cwd apps/web test:browser -- \
  src/components/chat/MessagesTimeline.longChat.perf.browser.tsx
```

The test opens a 150-turn conversation, switches to another thread and back, and scrolls up
120 times by 240 CSS pixels. It reports seven samples and their medians. Reveal time ends when
a row is visible. The test also measures a list of fixed-height rows without the message renderer.

The virtual list updates its height estimates as it discovers new content. This can change the
scroll offset even if a visible row tracks the wheel exactly. Read the measurements together.

- `wheelDriftPx`, `wheelJumps` and `maxJumpPx` compare row displacement with the change in
  `scrollTop`. They preserve the original sampling rule for comparison with earlier runs.
- `wheelObservedSteps` estimates how many wheel steps the visible rows moved. Check the result
  against the 120 inputs. A large reply can cover the entire screen, so the probe also follows
  such a row when there is no visible row boundary.
- `wheelOffStepFrames` counts frames where the same row moved more than one pixel away from
  a whole number of steps in the intended direction. `maxWheelStepErrorPx` is the largest
  deviation. This allows multiple inputs to land in one frame. It can miss an extra whole
  step, and it cannot compare positions across a frame where the tracked row disappeared.

These are measurements of fixed wheel inputs in a desktop browser. They leave frame latency,
trackpad momentum and native touch scrolling to separate device tests.

## Active source-control scenario

Run the credential-free source-control workload after building the production server and web app:

```sh
bun run perf:source-control
```

This profile creates a temporary Git repository and bare local remote, registers the repository in
a fresh Ryco home, then drives the production UI in Chromium. The repository keeps a synthetic
GitHub-shaped fetch URL for provider detection while a repository-scoped SSH transport and push URL
route Git entirely to the harness-owned bare repository. A fixture-local `gh` answers
the node's repository and PR discovery calls. The subprocess uses a disposable home,
ignores inherited Git overrides and starts without GitHub tokens. This profile turns off
provider update checks in its fresh temporary home so notifications cannot cover the review
tabs. A supplied fixture home keeps its own settings.

The browser performs a real push to trigger post-push workflow discovery. Deterministic
source-control RPC responses then let the harness verify and measure:

- the 10-second discovery request stream;
- the PR reader reusing detail and workflow reads after navigating to Projects and back;
- the 30-second active-check cadence;
- zero timer-driven source-control requests while hidden;
- zero timer-driven requests after checks settle;
- renderer task time, heap, long tasks, and frame pacing with 12 continuously animated status
  rows; and
- production server/process-tree CPU and RSS throughout the scenario.

The default one-iteration scenario takes about 90 seconds because it observes real production
cadences rather than scaling timers. Tune its bounded windows only for diagnosis:

```sh
bun run perf:external -- \
  --profile active-source-control \
  --iterations 3 \
  --source-control-active-ms 35000 \
  --source-control-hidden-ms 5000 \
  --source-control-settled-ms 32000 \
  --source-control-status-rows 12
```

Use the same profile with `perf:compare` for a controlled main-versus-candidate measurement. Do
not supply a real user home to this profile: its local fixture is intentionally disposable and
isolated per iteration.

## Measure the current checkout

```sh
bun run perf:external -- \
  --iterations 7 \
  --idle-ms 5000 \
  --hidden-idle-ms 5000
```

The current-checkout command uses existing production build output. Rebuild first after changing
application code.

An already-running deployment can be measured without launching a local server:

```sh
bun run perf:external -- --url http://127.0.0.1:3773/pair --iterations 7
```

The URL must already be usable. A one-time local pairing URL is handled automatically only when the
harness launches the production server.

## Compare Git revisions

Commit the candidate worktree, then run:

```sh
bun run perf:compare -- \
  --base origin/main \
  --candidate HEAD \
  --iterations 7
```

The harness refuses a dirty `HEAD`. It creates detached temporary worktrees, runs
`bun install --frozen-lockfile`, forces equivalent production server and web builds without Turbo
cache reads, measures both revisions sequentially, and cleans up only the worktrees and homes it
created. The forced build matters because Turbo otherwise shares cache entries across Git
worktrees, which can make whichever revision is already cached appear dramatically faster.

Artifacts include:

- `baseline.json`: complete baseline samples and environment metadata;
- `candidate.json`: complete candidate samples;
- `comparison.json`: machine-readable metric decisions;
- `comparison.md`: reviewer-facing medians, changes, and failures.

Use the same machine and power state for both revisions. Close unrelated heavy applications and do
not compare reports produced on different hardware as if they were controlled experiments.

The `External Performance Comparison` GitHub Actions workflow exposes the same comparison as a
manual dispatch. Choose the candidate branch in the workflow UI, then supply the baseline ref and
sample count. It publishes the Markdown report to the job summary and retains raw JSON for 30 days.
It is intentionally not a required PR check until repeated runs establish the dedicated runner's
normal variance.

## Representative profiles

An empty application is insufficient for long-thread, cache, and rendering measurements. Prepare a
sanitized Ryco home, stop every server using it, and pass it as a fixture:

```sh
bun run perf:compare -- \
  --base origin/main \
  --candidate HEAD \
  --fixture-home /absolute/path/to/stopped-sanitized-home \
  --target-path /threads/example \
  --ready-selector '[data-thread-ready="true"]'
```

The harness copies the fixture into a new home for every iteration. It never symlinks or mutates the
source. If SQLite uses WAL mode, copy the database together with its `-wal` and `-shm` siblings only
while the source server is stopped. Never commit fixture homes, tokens, secrets, logs, or reports.

The target route and selector are scenario-specific. The default route is the authenticated empty
shell and the default readiness selector is `#root`.

## What is measured

- server spawn to headless readiness;
- TTFB, DOM content loaded, FCP, LCP, CLS, and usable-shell time;
- long-task count and maximum duration;
- HTTP request count and encoded bytes;
- WebSocket frames and payload bytes;
- foreground and hidden fetch/XHR polling;
- active source-control discovery, duplicate-observer, hidden, and settled request counts;
- active source-control cadence and continuous-status frame pacing;
- browser task duration and renderer heap around idle windows;
- offline-to-WebSocket-reconnect time;
- launched server/provider process-tree CPU, RSS, and process count;
- production build duration, build-process peak RSS, and emitted bundle totals.

Normal measurements force `RYCO_PERF_PROFILE=0` and `VITE_RYCO_PERF_PROFILE=0`. Run profiling
separately when diagnosing a regression because observers and trace exporters change the workload.

To see where boot spends main-thread time, add `--cpu-profile <directory>`. Each iteration then
records a CDP CPU profile (100 µs sampling) from navigation until 5 s after `primary-shell-painted`,
writes it as `<label>-iteration-<n>.cpuprofile` (open it in DevTools or speedscope), and stores a
self-time summary in the sample's `cpuProfile` field. A checkout the harness builds itself is
summarized by source file when the web build carries hidden source maps
(`RYCO_WEB_SOURCEMAP=hidden`); `--url` runs are summarized by chunk. Profiling adds the 5 s tail
and the sampler's overhead, so compare profiled runs only with other profiled runs.

`bun run perf:bundle-budget` also checks import depth on the built dist: every `import()` must
preload its target's whole static closure, so a route, shell, or dialog chunk graph loads in one
parallel round.

## Hosted node switch and cold load

The hosted web app (the build served by a Hub, with a node picked from the sidebar) has two
latencies a user feels that the checkout benchmarks above do not cover: switching to a thread on
another node, and loading a thread cold. These commands measure both against a compatible Hub URL
without changing the application. They extend the same harness; results are plain JSON next to the
other `.perf-results/` output.

### What is recorded

Each switch starts with a click on an inbox row, preceded by the primary-button press a pointer
produces. The press is delivered in its own task, as a pointer delivers it, so the row's press
handling, and whatever it starts, runs before the click; the release and the click follow in the
next task, with no hold time. A per-frame loop then records, in milliseconds from the click. The
pointer never rests on the row beforehand, so hover intent and its dwell are not exercised: the
switch has no hover head start. Each switch also records the press's epoch time, so the window
from the press to the click (one task) is visible to the server-side join below.

- `firstFrame`: the first animation frame after the click (main-thread time the click itself costs);
- `route`: the URL carries the target thread;
- `content`: a message row that was not on screen before the click;
- `writable`: content is present and the session accepts mutations. Builds that mark mutation
  readiness (`data-mutation-ready`) are measured by that marker; others by what a user sees: no
  "Read-only hosted session" banner and an editable composer;
- `readOnlySeen`: the first frame showing the read-only banner;
- `sendAccepted` (with `--send`): from pressing Enter on a typed marker message until the composer
  clears or a queued message appears. This mutates the fixture threads;
- long tasks that overlap the switch, as count, longest and total;
- `timeline.<phase>`: the app's own node-switch timeline for that switch, read through
  `__rycoNodeSwitchTimelines()` after the switch settles. Builds without it still produce every
  DOM metric above, so a baseline can be measured on an older revision.

Cross-node switches rotate through the nodes that list threads, never opening a thread whose id
equals the open one's (generated nodes reuse message ids per thread id, so that switch would show
no new message); three same-node switches follow as a control. Switches are at least 1.5 s apart.
With `--cpu-profile`, the second cross-node and the second same-node switch are recorded as CPU
profiles (and summarized by source file when `--dist` points at a build made with
`RYCO_WEB_SOURCEMAP=hidden`). Profiled switches are left out of the medians because sampling slows
the main thread. A switch that errors, or a cross-node switch with no thread listed on another node,
is kept in the result file as a failed run (counted in `failures`, left out of the medians) and the
remaining switches still run. A cold load that fails (a navigation timeout or network error) is
recorded the same way.

A cold load opens a fresh browser context at a thread route and records `firstContent` and
`writable` (same definitions, from navigation start), every `ryco:startup:*` measure as
`startup.<name>`, and request totals. CDP network events also give the critical path: the chain of
requests behind the response that ended last before first content (a WebSocket counts at its last
frame), followed back through the module that started each request. `serialRoundTrips` is the number
of non-overlapping waves on that chain, and the cut list ranks its requests by their own duration
together with the module that started them.

Read hosted cold-load traffic in three separate counters: `httpResponseEncodedBytes` is CDP's
encoded length for completed HTTP responses; `webSocketReceivedPayloadBytes` and
`webSocketSentPayloadBytes` count decoded application payload bytes (UTF-8 text or binary).
`webSocketFrames` counts incoming frames; `webSocketSentFrames` counts outgoing frames.
These are not network-interface totals: they do not measure TLS/TCP/IP, WebSocket framing
or compression savings. Historical `transferBytes` is left unchanged for compatibility:
it mixes HTTP encoded bytes with the JS string length of incoming CDP WebSocket payloads
(base64 for binary). Do not use it to claim bandwidth savings.

A WebSocket on the critical path counts as one wave from its handshake to its last frame before
first content, so `serialRoundTrips` counts HTTP requests and sockets, not the request/response
exchanges inside one socket (for example authenticate, subscribe and snapshot over a relay
channel). Those inner exchanges can be the largest serial cost of a hosted load, so a low
`serialRoundTrips` does not mean few serial waits: `webSocketFrames` shows how chatty the sockets
are, and `hosted-correlate` places the server-side spans of those exchanges.

### Commands

```sh
# Switch latency: 7 cross-node switches and 3 same-node controls
bun scripts/perf/cli.ts hosted-switch \
  --hub-url http://localhost:3100 --cookie-file owner.json \
  --iterations 7 --output results/switch

# Cold load of the first online node's first thread (or --target-path /node/<id>/<env>/<thread>)
bun scripts/perf/cli.ts hosted-cold-load \
  --hub-url http://localhost:3100 --cookie-file owner.json \
  --iterations 7 --output results/cold

# Compare two result files; --targets maps a metric to the largest acceptable candidate median
bun scripts/perf/cli.ts hosted-compare \
  --baseline results/before/hosted-switch.json --candidate results/after/hosted-switch.json \
  --targets targets.json

# Local nodes enrolled with the Hub (runs until Ctrl+C)
bun scripts/perf/cli.ts hosted-fixture \
  --hub-url http://localhost:3100 --base-dir "$FIXTURE_DIR" --nodes 2 --threads 120 \
  --approve-command "<command that approves one enrollment file>"

# Join each switch, from its press, with node trace spans and Hub log events
bun scripts/perf/cli.ts hosted-correlate \
  --probe results/switch/hosted-switch.json --base-dir "$FIXTURE_DIR" --hub-log hub.log

# Fixed one-way delay in front of a port
bun scripts/perf/cli.ts delay-proxy --listen-port 3100 --target-port 3101 --delay-ms 40
```

`--cookie-file` is JSON with `cookieName` and `cookieValue` for a signed-in session on the Hub host;
how to obtain one depends on the Hub. Targets are a flat JSON object, for example
`{"cross-node.writable": 500, "same-node.writable": 150}`; `hosted-compare` prints per-metric median
deltas and exits 1 when a candidate median is above its target (or missing). A median covers only
the runs that produced the metric, so each result file also tallies `<kind>.runs`, `<kind>.timedOut`
and `<kind>.failed` (kinds `cross-node`, `same-node` and `cold`), and a target fails when the
candidate has more timed-out or failed runs of its kind than the baseline, or fewer samples of the
metric than runs that completed. As many timeouts as the baseline is judged on the median.

`hosted-fixture` generates a sanitized home per node (`apps/server/scripts/generate-fixture-home.ts`),
seeds a file-backed node identity so no platform keychain is used, starts `ryco serve` with the
Hub connector for each, writes an enrollment file per node, and, when `--approve-command` is given,
runs it with the file path appended and waits for the node to report `online`. It only needs the
Hub's origin and never reads the Hub's files. `--thread-cache` starts the nodes with the Hub thread
cache enabled. It writes `fixture.json` (ports, environment ids, process ids) and stops every node on
Ctrl+C.

`hosted-correlate` reads the node home's `userdata/logs/server.trace.ndjson` (and its rotated
`server.trace.ndjson.<n>` backups) for the start of `ws.rpc.orchestration.subscribeShell` and
`subscribeThreadWindow` (and the relay channel spans when present) and, with `--hub-log`, the first
matching event of a JSON-lines Hub log (`--hub-event`, default `relay.connection.authenticated`,
restricted to `--hub-route`, default `client`). It counts these events from each switch's press, not
its click, up to the next switch's press, and reports them in milliseconds from the click, so an
event the press started shows as a negative offset. Result files without the press time are joined
from each click up to the next click. Streaming RPC spans measure the lifetime of a
subscription, so only their start times are used.

### Topology

Run the Hub on port P+1 with its public origin set to port P, and put `delay-proxy` on P in front of
it. Browsers and nodes both use the public origin (nodes enroll with it), so both legs of a switch
pay the delay: one-way `D` ms adds roughly `2D` per round trip. `--delay-ms 0` measures the proxy
without delay. All processes run on loopback.

### Matrix

Vary one dimension at a time and keep everything else fixed:

- Hub session protocol version 1 or 2 (a Hub setting) and thread cache on or off (`--thread-cache`);
- cold (`hosted-cold-load`) or visited (`hosted-cold-load --visited`, a reload in a context that
  already loaded the app) profile;
- warm or cold target node (the node-switch timeline records whether the node was already
  connected when the switch started);
- cross-node switch against the same-node control;
- one-way delay `D` of 0, 20, 40 and 80 ms;
- 2 and 4 nodes (`--nodes`), and 120 and 2,000 threads per node (`--threads`).

### Gotchas

- Every run uses a fresh browser context: the hosted app's service worker and caches persist per
  context, so reusing one would measure a different load. Use a fresh context per build too.
- Keep at least 1.5 s between switches. Every local process is the same peer to the Hub, so
  per-peer rate buckets are shared by the browser and all nodes; faster clicking measures throttling.
- Compare builds with `--interleave`: `--hub-url` is the baseline Hub, `--candidate` a second Hub URL
  serving the other build, and each iteration measures both, alternating which goes first. Results
  are written as `hosted-*.baseline.json` and `hosted-*.candidate.json` for `hosted-compare`.
- Use at least seven iterations for decisions and report the median with the min-max range.
- Run one fixture at a time per machine: ports and the Hub's per-peer limits are shared.
- `--send` and a `--cpu-profile` run change the workload; compare them only with runs made the same
  way.

## Reconnect catch-up of long threads

When a phone reconnects, its open thread asks the node to resume after the last event it applied
(`resumeFromSequence`). The node replays the missed events if there are at most 1,000 of them in
the thread (`canResumeAfter` in `apps/server/src/ws/context/orchestrationStreams.ts` counts events,
not bytes) and otherwise sends a fresh bounded window, the snapshot below.
`apps/server/scripts/measure-reconnect-catch-up.ts` measures both answers:

```sh
# Node 24. The work directory must not exist yet. The full matrix takes roughly 20 minutes with 20 jobs.
node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir /tmp/ryco-catch-up \
  --jobs 20 --json /tmp/reconnect-catch-up.json
# About 80 seconds: the small control, the large replay and both second disconnects
node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir /tmp/ryco-catch-up-quick \
  --scenarios messages-40x120,messages-40x40000,twice-40x120,cut-40x40000 --repetitions 1 --jobs 16
# 6.5 minutes: an agent at work, 1 to 60 minutes away (part of the full matrix too)
node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir /tmp/ryco-catch-up-work \
  --scenarios work-1,work-5,work-15,work-30,work-60,twice-work-15,cut-work-60 \
  --repetitions 5 --jobs 16
```

The default link has a 200 ms round trip, 500 kb/s down and 200 kb/s up (`--delay-ms`, `--down-kbps`,
`--up-kbps`). `--transports` takes `direct` (the phone's socket, which negotiates no deflate), `relay`
and `direct-deflate` (the desktop and browser socket). The script's header lists the scenarios.

### Method

- Every run is a process of its own with its own copy of one home: a 150-turn thread (about 2,400
  events) written through the real engine, a real `ryco serve` node and a shaped loopback link.
- The client uses the app's requests: the phone's first-window limits (30 messages, 30 plans, 60
  activities, 30 checkpoints), preview payloads, the thread list's own resume and the app's history
  pagination controller. After a snapshot it reads the older history the app reads.
- The arms differ in one field. `replay` sends `resumeFromSequence`, `window` leaves it out.
- The client disconnects, the node stops, events are appended, the node starts, the client
  reconnects. `messages-40x120` and `messages-40x40000` miss the same number of events.
- `twice-*` disconnects again after the first catch-up and misses as much again. `cut-*` loses the
  connection 4 s into the first catch-up and reconnects at once.
- `relay` puts the production compressor, encryption records, message chunks and frames
  (`reconnectRelayCarrier.ts`) between client and node. It has no Hub, handshake, flow control or relay
  keepalive.
- Times and bytes count from the first subscribe call. Bytes are TCP payload the client read,
  the thread list's included. **First usable content** is the first missed content applied: the oldest
  missed events of a replay, or the whole snapshot. When nothing was missed it is the node's
  answer. **Caught up** is everything missed applied.
- **ACK waits** run from a stream acknowledgement to the next chunk: to its first byte (the round trip),
  and to the whole chunk (with its transfer). The node sends a chunk only after the last was
  acknowledged.
- A crossover is a change of the lower median between neighbouring sizes, interpolated. Differences
  under 5 % count as a tie.

### Harness results (2026-12-25)

These are harness-only numbers from a Node client on loopback, not from a phone. Medians of three
runs, replay / snapshot, at commit `47caf4949`. The historical data contains 456 observations:
432 uncut reconnects and 24 deliberate interruptions, with zero recorded errors under the original
accounting. Nine cut observations had not caught up and 18 had not settled when cut. The compact data
with ranges is in [measurements/reconnect-catch-up.json](measurements/reconnect-catch-up.json).
The revised harness reports intentional cuts separately and fails on unexpected errors or uncut
reconnects that fail to reach the measured milestones.
"40 × 120" is 40 finished assistant replies of 120 characters, one event each.

Direct route:

| Missed                         | First usable content, s | KiB to it   | Caught up, s | KiB to it   | KiB through 30 s | Replay ACK waits, s | Snapshot history pages |
| ------------------------------ | ----------------------- | ----------- | ------------ | ----------- | ---------------- | ------------------- | ---------------------- |
| nothing (quick reconnect)      | 0.24 / 1.67             | 0.2 / 86.9  | 0.24 / 1.67  | 0.2 / 86.9  | 0.2 / 392        | 0                   | 6 (6.4 s)              |
| **40 × 120 (small control)**   | 0.75 / 0.79             | 18.5 / 31.9 | 0.75 / 0.79  | 18.5 / 31.9 | 19.9 / 317       | 1: 0.27 / 0.51      | 6 (6.0 s)              |
| 40 × 4,000                     | 3.27 / 2.72             | 172 / 148   | 3.27 / 2.72  | 172 / 148   | 173 / 470        | 1: 0.27 / 3.02      | 6 (6.7 s)              |
| 40 × 8,000                     | 4.66 / 4.66             | 257 / 267   | 6.09 / 4.66  | 332 / 267   | 332 / 628        | 2: 0.54 / 5.84      | 6 (7.3 s)              |
| 40 × 16,000                    | 4.45 / 8.55             | 244 / 504   | 11.49 / 8.55 | 648 / 504   | 648 / 945        | 3: 0.82 / 11.24     | 6 (8.6 s)              |
| 40 × 31,000                    | 4.55 / 8.76             | 250 / 518   | 21.65 / 8.76 | 1,242 / 518 | 1,242 / 1,509    | 5: 1.37 / 21.40     | 6 (17.6 s)             |
| 40 × 33,000                    | 4.25 / 6.60             | 232 / 387   | 23.13 / 6.60 | 1,322 / 387 | 1,322 / 788      | 6: 1.63 / 22.88     | 6 (7.9 s)              |
| **40 × 40,000 (large)**        | 4.40 / 6.60             | 240 / 387   | 27.89 / 6.60 | 1,599 / 387 | 1,599 / 788      | 7: 1.90 / 27.62     | 6 (7.9 s)              |
| 120 × 40,000                   | 4.39 / 6.61             | 240 / 387   | 82.99 / 6.61 | 4,794 / 387 | 1,715 / 1,572    | 20: 5.47 / 82.70    | 6 (20.8 s)             |
| 40 tool results × 40,000       | 2.08 / 3.00             | 98.4 / 167  | 2.08 / 3.00  | 98.4 / 167  | 99.8 / 472       | 1: 0.28 / 1.82      | 6 (6.4 s)              |
| 2 ordinary turns               | 0.81 / 1.72             | 22.1 / 87.1 | 0.81 / 1.72  | 22.1 / 87.1 | 23.6 / 393       | 1: 0.27 / 0.57      | 6 (6.4 s)              |
| 1 turn, plus 50 child threads  | 0.65 / 1.71             | 12.2 / 88.0 | 0.65 / 1.71  | 12.2 / 88.0 | 84.3 / 466       | 1: 0.27 / 0.41      | 6 (6.6 s)              |
| second disconnect, 40 × 120    | 0.75 / 0.84             | 18.5 / 31.9 | 0.75 / 0.84  | 18.5 / 31.9 | 19.9 / 238       | 1: 0.27 / 0.51      | 6 (4.7 s)              |
| second disconnect, 40 × 40,000 | 4.40 / 6.62             | 240 / 387   | 27.93 / 6.62 | 1,599 / 387 | 1,599 / 1,181    | 7: 1.92 / 27.64     | 6 (14.4 s)             |

Relay route:

| Missed                         | First usable content, s | KiB to it   | Caught up, s | KiB to it   | KiB through 30 s | Replay ACK waits, s | Snapshot history pages |
| ------------------------------ | ----------------------- | ----------- | ------------ | ----------- | ---------------- | ------------------- | ---------------------- |
| nothing (quick reconnect)      | 0.47 / 1.01             | 0.4 / 32.4  | 0.47 / 1.01  | 0.4 / 32.4  | 0.9 / 176        | 0                   | 6 (3.8 s)              |
| **40 × 120 (small control)**   | 1.01 / 0.84             | 20.4 / 17.9 | 1.01 / 0.84  | 20.4 / 17.9 | 20.9 / 152       | 1: 0.28 / 0.52      | 6 (3.6 s)              |
| 40 × 4,000                     | 3.54 / 1.59             | 174 / 65.9  | 3.54 / 1.59  | 174 / 65.9  | 174 / 215        | 1: 0.29 / 3.05      | 6 (3.9 s)              |
| 40 × 8,000                     | 4.91 / 2.13             | 258 / 97.9  | 6.35 / 2.13  | 332 / 97.9  | 333 / 263        | 2: 0.57 / 5.86      | 6 (4.1 s)              |
| 40 × 16,000                    | 4.71 / 3.69             | 245 / 194   | 11.78 / 3.69 | 649 / 194   | 650 / 393        | 3: 0.86 / 11.28     | 6 (4.7 s)              |
| 40 × 31,000                    | 4.79 / 4.22             | 250 / 226   | 21.94 / 4.22 | 1,244 / 226 | 1,244 / 649      | 5: 1.42 / 21.45     | 6 (8.4 s)              |
| 40 × 33,000                    | 4.49 / 3.14             | 233 / 162   | 23.44 / 3.14 | 1,323 / 162 | 1,323 / 345      | 6: 1.69 / 22.96     | 6 (4.5 s)              |
| **40 × 40,000 (large)**        | 4.64 / 3.15             | 242 / 162   | 28.23 / 3.15 | 1,601 / 162 | 1,601 / 345      | 7: 1.98 / 27.74     | 6 (4.4 s)              |
| 120 × 40,000                   | 4.67 / 3.15             | 242 / 162   | 83.51 / 3.15 | 4,799 / 162 | 1,693 / 631      | 20: 5.65 / 82.97    | 6 (9.2 s)              |
| 40 tool results × 40,000       | 2.33 / 1.57             | 100 / 65.9  | 2.33 / 1.57  | 100 / 65.9  | 101 / 209        | 1: 0.29 / 1.84      | 6 (3.8 s)              |
| 2 ordinary turns               | 1.08 / 1.07             | 24.1 / 33.9 | 1.08 / 1.07  | 24.1 / 33.9 | 24.5 / 177       | 1: 0.28 / 0.58      | 6 (3.8 s)              |
| 1 turn, plus 50 child threads  | 2.02 / 2.23             | 84.8 / 105  | 2.02 / 2.23  | 84.8 / 105  | 85.3 / 246       | 1: 1.28 / 1.41      | 6 (3.7 s)              |
| second disconnect, 40 × 120    | 1.01 / 0.75             | 20.4 / 17.9 | 1.01 / 0.75  | 20.4 / 17.9 | 20.9 / 129       | 1: 0.28 / 0.52      | 6 (3.2 s)              |
| second disconnect, 40 × 40,000 | 4.64 / 2.59             | 242 / 130   | 28.23 / 2.59 | 1,601 / 130 | 1,601 / 469      | 7: 1.99 / 27.73     | 6 (7.0 s)              |

Connection lost 4 s into the first catch-up of 40 × 40,000:

| Route  | Arm      | Applied before the cut     | KiB before the cut | Caught up after reconnecting, s | KiB to it |
| ------ | -------- | -------------------------- | ------------------ | ------------------------------- | --------- |
| direct | replay   | nothing                    | 212                | 27.90                           | 1,599     |
| direct | snapshot | nothing                    | 224                | 6.59                            | 387       |
| relay  | replay   | nothing                    | 202                | 28.20                           | 1,599     |
| relay  | snapshot | the snapshot, after 3.12 s | 162                | 0.47                            | 0.4       |

Direct route with permessage-deflate:

| Missed           | First usable content, s | KiB to it   | Caught up, s | KiB to it   | KiB through 30 s | Replay ACK waits, s | Snapshot history pages |
| ---------------- | ----------------------- | ----------- | ------------ | ----------- | ---------------- | ------------------- | ---------------------- |
| 40 × 120         | 0.57 / 0.40             | 4.0 / 8.1   | 0.57 / 0.40  | 4.0 / 8.1   | 4.7 / 114        | 1: 0.28 / 0.28      | 6 (3.1 s)              |
| 40 × 4,000       | 1.47 / 1.12             | 61.6 / 49.8 | 1.48 / 1.12  | 61.6 / 49.8 | 61.6 / 172       | 1: 0.28 / 1.21      | 6 (3.4 s)              |
| 40 × 16,000      | 1.99 / 3.41             | 92.0 / 189  | 4.91 / 3.41  | 246 / 189   | 246 / 357        | 3: 0.84 / 4.66      | 6 (4.2 s)              |
| 40 × 40,000      | 1.99 / 2.72             | 89.5 / 144  | 12.34 / 2.72 | 646 / 144   | 646 / 295        | 7: 1.96 / 12.08     | 6 (3.9 s)              |
| 2 ordinary turns | 0.56 / 0.78             | 6.1 / 30.6  | 0.56 / 0.78  | 6.1 / 30.6  | 6.8 / 146        | 1: 0.28 / 0.31      | 6 (3.3 s)              |

### Crossover (harness)

The measured interval is in parentheses.

| Swept                             | Metric                       | Direct                                                       | Relay                                                |
| --------------------------------- | ---------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| Size of 40 replies                | Bytes through 30 s           | snapshot lower above ~31,700 characters (31,000–33,000)      | snapshot lower above ~5,500 characters (4,000–6,000) |
| Size of 40 replies                | Bytes to caught up           | snapshot lower above ~1,500 characters (1,000–2,000)         | none, snapshot lower from 120                        |
| Size of 40 replies                | Time to caught up            | tie at 120 and 500, snapshot lower from 1,000                | none, snapshot lower from 120                        |
| Size of 40 replies                | Time to first usable content | as above, but replay lower again above ~7,900 (6,000–12,000) | none, snapshot lower from 120                        |
| Number of 120-character replies   | Bytes through 30 s           | none, replay lower up to 80                                  | none, replay lower up to 80                          |
| Number of 120-character replies   | Time to caught up            | ~61 (20–80)                                                  | ~31 (20–40)                                          |
| Number of 4,000-character replies | Bytes through 30 s           | none, replay lower up to 80                                  | ~51 (40–80)                                          |
| Number of 4,000-character replies | Time to caught up            | ~30 (20–40)                                                  | ~9 (5–10)                                            |

- Equal event counts do not cost the same. On the direct route, 40 small replies take 0.75 s and 20 KiB
  to replay, and 40 large ones 27.9 s and 1.6 MiB.
- Small gaps favour the replay over 30 s on both routes, because a snapshot is followed by six older-history
  pages. After a small gap these cost 110–145 KiB on the relay and 205–310 KiB on the direct route, and
  up to 990 KiB when the thread holds replies just under the preview threshold.
- The direct 30 s crossover is a step, not a gradual one: a window previews messages over 32,000
  characters to their first 12,000 (`toSentMessageRows`), and replayed events carry whole texts.
- The relay crosses over much earlier because the node compresses thread windows and history pages
  there but not events (`relayResponseCompression.ts`). It moves with how well the text compresses;
  the fixture's deflates 2.35:1.
- ACK round trips are the smaller part of a slow replay: 1.9 of 27.6 s for the large one. The rest is
  transfer. Every replay with events pays one, because the `resumed` head is a chunk of its own.
- A second disconnect costs the same again. When the connection dropped 4 s in, the replay had applied
  nothing and started over. So had the direct snapshot; the relay one had arrived at 3.1 s and resumed.
  A resumed connection after an interrupted snapshot backfill measures catch-up to the sequence
  already seen; it does not demonstrate that canceled older-history pages were retrieved.
- Tool output is bounded in both arms (`liveActivityPayloads: "preview"`).

Limits: the link has no loss or jitter, and the sizes between the measured points are interpolated.
Load on the machine reached 47 during this run. An earlier full run at a load of 3 to 9 gave the same
medians within 2 % for bytes and 8 % for times. On the relay,
`children-50` (1 turn, plus 50 child threads) is unsteady in both arms: the thread list and the thread
share the link in either order, so its times and ACK waits jump by about a second between runs.

### Catching up on an agent at work (harness, 2026-12-25)

The scenarios above miss finished replies. What a phone usually misses is an agent at work: tool calls
with their progress, background tasks, reasoning and usage reports. `work-<minutes>` appends such
gaps. Their event mix, sizes and repetition follow a real event log, read as counts, sizes and field
names only (`reconnectWorkHistory.ts`); all text is this repository's documentation. In that log
messages were 2 to 3 % of a gap's bytes, and no reply reached the 32,000-character preview threshold.

| Away   | Events | Replay in the real log, median KiB | Replay in the harness, KiB |
| ------ | ------ | ---------------------------------- | -------------------------- |
| 1 min  | 21     | 31                                 | 32.7                       |
| 5 min  | 73     | 128                                | 118                        |
| 15 min | 174    | 307                                | 318                        |
| 30 min | 317    | 554                                | 582                        |
| 60 min | 538    | 967                                | 999                        |

The thread holds eight hours of such work before the first disconnect. Medians of five runs, each with a
gap of its own, replay / snapshot. The 180 historical observations include 160 uncut connections
(including the post-cut resumes) and 20 deliberate interruptions. The original harness recorded zero
errors; ten cut replay observations had not caught up and none of the 20 cut observations had settled.
Data with ranges: [measurements/reconnect-work-gaps.json](measurements/reconnect-work-gaps.json).

Direct route:

| Missed                    | First usable content, s | KiB to it  | Caught up, s | KiB to it  | KiB through 30 s | Replay ACK waits, s | Snapshot history pages |
| ------------------------- | ----------------------- | ---------- | ------------ | ---------- | ---------------- | ------------------- | ---------------------- |
| 1 min                     | 0.98 / 3.13             | 32.7 / 174 | 0.98 / 3.13  | 32.7 / 174 | 34.1 / 551       | 1: 0.27 / 0.74      | 6 (7.6 s)              |
| 5 min                     | 2.38 / 2.73             | 118 / 148  | 2.38 / 2.73  | 118 / 148  | 119 / 493        | 1: 0.27 / 2.13      | 6 (7.0 s)              |
| 15 min                    | 4.72 / 2.34             | 260 / 126  | 5.90 / 2.34  | 318 / 126  | 318 / 455        | 2: 0.55 / 5.65      | 6 (6.5 s)              |
| 30 min                    | 4.72 / 2.69             | 260 / 148  | 10.40 / 2.69 | 582 / 148  | 582 / 427        | 3: 0.82 / 10.15     | 6 (6.1 s)              |
| 60 min                    | 4.72 / 2.53             | 260 / 138  | 17.50 / 2.53 | 999 / 138  | 999 / 419        | 4: 1.10 / 17.21     | 6 (6.0 s)              |
| second disconnect, 15 min | 4.72 / 2.59             | 260 / 142  | 5.87 / 2.59  | 318 / 142  | 318 / 434        | 2: 0.55 / 5.63      | 6 (6.2 s)              |

Relay route:

| Missed                    | First usable content, s | KiB to it   | Caught up, s | KiB to it    | KiB through 30 s | Replay ACK waits, s | Snapshot history pages |
| ------------------------- | ----------------------- | ----------- | ------------ | ------------ | ---------------- | ------------------- | ---------------------- |
| 1 min                     | 1.25 / 1.28             | 34.6 / 49.9 | 1.25 / 1.28  | 34.6 / 49.9  | 35.1 / 163       | 1: 0.28 / 0.76      | 6 (3.3 s)              |
| 5 min                     | 2.64 / 1.33             | 120 / 49.9  | 2.64 / 1.33  | 120 / 49.9   | 120 / 153        | 1: 0.29 / 2.15      | 6 (3.1 s)              |
| 15 min                    | 4.99 / 1.31             | 262 / 49.9  | 6.14 / 1.31  | 319 / 49.9   | 319 / 153        | 2: 0.57 / 5.64      | 6 (3.2 s)              |
| 30 min                    | 4.98 / 1.28             | 261 / 49.9  | 10.69 / 1.28 | 583 / 49.9   | 583 / 139        | 3: 0.85 / 10.19     | 6 (2.9 s)              |
| 60 min                    | 4.98 / 1.28             | 261 / 49.9  | 17.75 / 1.28 | 1,000 / 49.9 | 1,000 / 138      | 4: 1.15 / 17.24     | 6 (2.9 s)              |
| second disconnect, 15 min | 4.98 / 1.31             | 262 / 49.9  | 6.11 / 1.31  | 319 / 49.9   | 319 / 143        | 2: 0.57 / 5.63      | 6 (3.0 s)              |

Crossover in minutes away, with the measured interval; the snapshot is lower above it:

| Metric             | Direct      | Relay                           |
| ------------------ | ----------- | ------------------------------- |
| Time to caught up  | ~6 (5–15)   | tie at 1, snapshot lower from 5 |
| Bytes to caught up | ~6 (5–15)   | ~2 (1–5)                        |
| Bytes through 30 s | ~22 (15–30) | ~7 (5–15)                       |

- The snapshot stays about the same size however long the gap was. The replay grows with it, to 17.5 s
  and 1 MiB for an hour.
- **The arms do not carry the same thing here.** A replay brings every missed event. A snapshot brings the
  newest state, and with the pages after it the newest 150 activities; after an hour away about 500 were
  missed. The older ones load when the user scrolls to them, which is not counted.
- On the relay the difference is larger because snapshots compress and replayed events do not. Sizes there
  move in padding steps of 16 KiB, so its crossovers are coarse.
- A connection lost 4 s into the hour's catch-up left the replay with nothing applied, on both routes; it
  started over and took 17.5 s (direct) and 17.7 s (relay). The snapshot had arrived by then and resumed in
  0.2 and 0.5 s. These latter times show only the resumed connection reaching the sequence already
  applied, not completion of its interrupted older-history backfill. The first snapshot connection
  completed a median of one of six history pages on direct and four of six on relay before the cut.
  The next connection requested no history pages. The historical JSON's `settledMs` and
  `settledWireBytes` for `cut-work-60` / `window` / cycle 2 therefore describe that resumed
  connection only; full history settlement was not measured. The raw values are retained for
  reproducibility, not as evidence of completed backfill.

The mix comes from one machine's log, mostly one provider's threads. Other providers write other events.

### Native-device results

Not measured. No phone or simulator was available, so nothing here covers rendering, the JavaScript
engine's decoding time, a real radio, or a real Hub.

### Why the admission still counts events

A byte-aware admission (send a window when the estimated replay is larger) is not used. The window is
not proven equivalent to the replay in every case: the app replaces the thread's body with the
window, the window holds only the newest activities (60, then 150 after the backfill), and the app
derives pending approvals and blocking questions from the activities it holds. One requested
longer ago is in the replayed client's state but not in a window's. Open optional questions are
safe: every window attaches them, however old. The node already sends a window in that
situation for a backlog of more than 1,000 events. Moving the threshold by bytes would make it more
frequent. A byte estimate would also read up to 1,000 stored payloads per resume, while the current
probe reads none. The crossover also depends on the route, which a single byte threshold would miss. The
most expensive case per event is long finished replies, which real threads rarely hold; the common one is
half an hour or more of tool activity. Smaller tool events in replays would lower its cost without a
snapshot; that is not measured here.

## Mobile lab: seeded nodes on a slow link

`mobile-lab` starts local nodes for testing the phone app (or any client) against long
conversations and delegated fan-out on a constrained link, without a Hub or a provider:

```sh
bun scripts/perf/cli.ts mobile-lab --base-dir "$LAB"
# defaults: --children 0,50 --turns 150 --port-base 39110 --delay-ms 100 --down-kbps 500 --up-kbps 200
```

For each `--children` count it generates a home with one parent thread of `--turns` settled turns
(two messages each) and that many settled, delegated child threads
(`generate-fixture-home.ts --delegated-children <n>`), starts `ryco serve` on loopback with the Hub
connector off, and puts the delay proxy in front of it with a bandwidth cap. The parent thread is
identical across variants, so a 0-children node is the control for the fan-out node. Shaped ports
start at `--port-base` (nodes listen 100 above it, for an unshaped comparison), and `lab.json`
(mode 600) holds a one-time pairing link per node that points at its shaped port. Homes are kept
under a new private `$LAB/run-*` directory each time, never read from previous runs. This keeps
old settings, interrupted generation and previous client activity out of the comparison. The
command prints that directory and the path to its pairing file; pair again on a new run.
Stop with Ctrl+C before deleting only a run directory you no longer need. Pairing links are
local credentials: keep `lab.json` and the node logs out of shared output.

The iOS simulator shares the Mac's loopback, so it can open the shaped `http://127.0.0.1:<port>`
links directly. Build the development client for the simulator with code signing on (the
project's team, `-allowProvisioningUpdates`); a `CODE_SIGNING_ALLOWED=NO` build has no keychain and
fails after redeeming the link with "Unable to persist saved environment credentials". A physical phone cannot (the proxy only binds loopback); use a network conditioner
or a controlled lab link there instead.

The cap applies per TCP connection, so several sockets do not share one radio budget. The proxy
stops reading a sender once 64 KiB wait in one direction, so a node sees backpressure instead of
draining at loopback speed. It never drops packets, and it does not prove real phone latency.
`delay-proxy` takes the same `--down-kbps` and `--up-kbps` caps for a Hub topology.

The children are settled transcripts: they test summaries, unread state and child navigation,
not 50 running providers. Count child detail subscriptions, bytes before first content and over the
next 30 seconds, and time first cached text, first fresh text and the writable state separately.

## Mobile app renders

This harness drives browsers only. The native mobile app has its own measurement: a development-only
React render counter read through Metro's Hermes inspector, driven by
`apps/mobile/scripts/measure-renders.mts` while a real reply streams into an open thread or while a
screen opens. It reports renders, commits and renders per commit, with the top components and the
cause of each render, and compares two saved runs. See "Measuring renders (development client)" in
[apps/mobile/README.md](../apps/mobile/README.md#measuring-renders-development-client).

## Regression policy

Default gates require both an absolute and relative regression, which prevents millisecond noise
from failing a run. For example, startup timings must be at least 15% and 50 ms slower. LCP and
usable-shell time use a 100 ms absolute floor. Transfer and memory metrics have byte floors.

Foreground and hidden polling are stricter: the candidate may issue at most one additional
fetch/XHR request during each idle window. Page errors, console errors, failed samples, missing
candidate measurements, server crashes, and incomplete iteration counts fail the comparison.

Override checked-in defaults with a JSON policy when a dedicated runner has established tighter
variance bounds:

```sh
bun run perf:compare -- --policy ./perf-policy.json
```

Only fields supplied by the file replace defaults; metric entries merge by name.

## Limitations

- Headless Chromium is a stable regression environment, not a substitute for physical mobile or
  packaged Electron measurements.
- Browser task time is obtained from CDP. Server/provider CPU and RSS come from the spawned process
  tree. They intentionally have different attribution boundaries.
- `ps` process-tree sampling is currently available on macOS and Linux. Windows reports the metric
  as unavailable instead of fabricating it.
- Provider and terminal bursts require an explicit sanitized fixture or external workload driver.
  The harness does not add production-only endpoints or bypass authentication to create load.
- Use at least seven measured iterations for decisions. The one-iteration smoke command verifies
  mechanics, not performance significance.
