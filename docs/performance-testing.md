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
not bytes) and otherwise sends a fresh bounded window. `apps/server/scripts/measure-reconnect-catch-up.ts`
measures both answers on the real WebSocket path:

```sh
# Shaped link: 200 ms RTT, 500 kb/s down, 200 kb/s up (the mobile lab's proxy)
bun scripts/perf/cli.ts delay-proxy --listen-port 39140 --target-port 39240 \
  --delay-ms 100 --down-kbps 500 --up-kbps 200
node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir /tmp/ryco-catch-up \
  --connect-port 39140 --direct-port 39240 [--scenarios small-40,large-messages-40] \
  [--deflate on] [--large-bytes 20000] [--json result.json]
```

The results below depend on the bandwidth cap that `--down-kbps` and `--up-kbps` set (see
[Mobile lab](#mobile-lab-seeded-nodes-on-a-slow-link)); without them `delay-proxy` only adds delay. Without
`--connect-port` the client connects straight to the node: bytes stay exact, times are loopback
times.

### Method

- Each scenario runs once per arm from an identical home. The home has one project and a
  150-turn thread (about 2,400 thread events: prompts, tools, usage reports, replies of 1.5–6 KB,
  diffs), written through the real engine (`apps/server/scripts/fixtureEngine.ts`). The node is a
  real `ryco serve` process.
- The client is the CLI's RPC client (`connectCliRemote`: Effect RPC over a WebSocket, JSON, the
  same protocol and stream acknowledgements as the app) with the phone's request:
  `subscribeThreadWindow` with limits 30/30/60/30, preview activity payloads and message texts, preview
  live activities and slim live events. Like the phone's socket, it does not negotiate
  permessage-deflate unless `--deflate on` (the desktop and browser socket).
- The client subscribes, keeps the last sequence it applied and disconnects. The node stops,
  the scenario's events are appended through the engine (no provider runs, so the node cannot
  produce them), and the node starts again. `quick-reconnect` drops only the socket.
- `replay` arm: the client resumes, as the app does. `window` arm: it subscribes without a resume
  point, as after a fallback or against an older node. Then, 750 ms later, it reads the rest of the
  usual window (120 messages, 90 activities) as two history pages, as the app's backfill does.
- Per reconnect, split at the moment the thread is current again: TCP bytes the client read and
  wrote, decoded payload bytes, stream chunks, acknowledged round trips (the node sends a stream's
  next chunk only after the previous one was acknowledged) and the time from each
  acknowledgement to the next chunk, history pages and their latency, and the time from the
  subscribe call to the head item and to current. The follow window ends after 30 s, or once the
  backfill finished and the socket was quiet for 3 s. The ws-token request and the socket upgrade
  come before the subscribe call, are the same for both arms and are not counted.
- These are harness results from a Node client, not native measurements. The phone also
  resubscribes its shell, the same in both arms; `children-50` runs it alongside the thread.

### Results (2026-12-19, 500/200 kb/s, 200 ms RTT, no deflate)

Equal event counts, different sizes: `small` are 120-byte tool results, `large-messages` 40,000-character
assistant replies, `large-activities` tool results with 40,000-character output. Down KiB are TCP bytes.

| Scenario                         | Replay: current | Replay: down KiB (chunks)   | Window: current | Window: first view KiB | Window: + backfill KiB      | Replay / window, 30 s bytes |
| -------------------------------- | --------------- | --------------------------- | --------------- | ---------------------- | --------------------------- | --------------------------- |
| quick-reconnect (nothing missed) | 0.22 s          | 0.1 (1)                     | 1.7 s           | 89.4                   | 298.3                       | 0.00                        |
| small-5 (positive control)       | 0.48 s          | 2.7 (2)                     | 1.7 s           | 89.3                   | 298.1                       | 0.01                        |
| small-40                         | 0.78 s          | 20.5 (2)                    | 1.7 s           | 89.3                   | 298.5                       | 0.05                        |
| large-activities-40              | 2.0 s           | 97.4 (2)                    | 3.0 s           | 166.2                  | 298.5                       | 0.21                        |
| large-messages-40                | 27.5 s          | 1,576.5 (8)                 | 6.5 s           | 381.4                  | 398.1                       | 2.02                        |
| large-messages-120 (expensive)   | 81.9 s          | 4,729.3 (21)                | 6.5 s           | 381.4                  | 991.0, failed: ping timeout | 3.45                        |
| repeated-disconnect, 3 × 2 turns | 0.74–0.81 s     | 18.1 / 21.9 / 22.3 (2 each) | 1.7 s each      | 86–88                  | 300–303 each                | 0.05–0.06                   |
| children-50 (foreground switch)  | 0.64 s          | 12.3 (2) + 72.1 shell       | 1.8 s           | 91.5                   | 297.1 + 72.1 shell          | 0.18                        |

- With deflate (`--deflate on`): quick reconnect 0.23 s / 0.1 KiB against 0.58 s / 21.2 + 71.0 KiB;
  small-40 0.50 s / 2.9 KiB against 0.61 s / 21.3 + 71.1 KiB; large-messages-40 8.2 s / 396.4 KiB
  against 1.8 s / 92.5 + 95.5 KiB.
- With 20,000-character replies (`--large-bytes 20000`, below the window's preview threshold),
  large-messages-40 replays 795.0 KiB in 14.1 s; the window sends 535.9 KiB in 9.1 s and then
  544.3 KiB of backfill. Over 30 s the replay sends fewer bytes (0.74).
- `children-50`: every child and the parent ran a turn while the app was away. Only the parent's
  17 events are in its replay. The shell resumes from its change index alongside the thread (72.1 KiB,
  last chunk after 1.8 s with a replay and 2.9 s with a window); its bytes are in the totals above.
- Two earlier runs of the full matrix agreed within a few percent in bytes.

### What it shows

- Replay is the cheaper catch-up whenever the missed events are small or bounded: 4–30× fewer
  first-view bytes (1.7× with large tool output) and a quarter to a half of the time to current (two
  thirds with large tool output) for ordinary turns, repeated disconnects and the 50-child
  foreground switch. The window also costs about 300 KiB of backfill on every reconnect. Large tool
  output is bounded in both paths (`liveActivityPayloads: "preview"`).
- The crossover is material only for long finished assistant replies. A window previews messages over
  32,000 characters to their first 12,000 (`toSentMessageRows`), but replayed and live message events
  carry whole texts. Forty 40,000-character replies take 27.5 s to replay against 6.5 s for a window.
  Below the preview threshold the window carries the same texts and the advantage mostly disappears.
- Every resumed replay costs one extra acknowledged round trip: the `resumed` head is a chunk of its
  own before the first events (`small-5`: 2 chunks for 2.7 KiB).
- The RPC client's keepalive (8 s pings, 16 s timeout since the last frame received) closes the socket
  when one frame takes longer than the timeout to arrive. The 120-reply backfill page (about 1 MB in one
  message) failed this way at 500 kb/s; the app's direct socket uses the same defaults.

### Why the admission still counts events

A byte-aware admission (send a window when the estimated replay is larger) is not used. The window is
not proven equivalent to the replay in every case: the app replaces the thread's body with the
window, the window holds only the newest activities (60, then 150 after the backfill), and the app
derives pending approvals and blocking questions from the activities it holds. One requested
longer ago is in the replayed client's state but not in a window's. Open optional questions are
safe: every window attaches them, however old. The node already sends a window in that
situation for a backlog of more than 1,000 events. Moving the threshold by bytes would make it more
frequent. A byte estimate would also read up to 1,000 stored payloads per resume, while the current
probe reads none. The measured case that loses is long finished replies. Bounding them in replayed
events, as windows and activity payloads already are, would fix it without a snapshot.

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
