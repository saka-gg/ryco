# Ryco work tracking and cross-device review

**First implementation and verification pass · 12 December 2026**

This is the original benchmark record. The [follow-up implementation and tests](./2026-12-12-ryco-completion.md)
cover editable boards, native group changes, assignments, separate desktop windows,
offline patches and explicit review draft transfer. The limits and measurements below describe
the first pass only.

This follows the [T3 Code and Synara comparison](./2026-12-12-ryco-t3-code-synara.md).
It covers changes in the Ryco worktree based on `c55b49caf`. These features need a
build of this code on the appropriate node and client. No release or deployment is implied.

## A practical walkthrough

1. **Find an issue.** Open a project in Explorer and search for an older issue or pull request. The first matches appear from the loaded page. Use the expanded search to include results beyond that page. Change the state while a search is pending. The previous answer must stay out of the new list.
2. **Turn it into work.** Start from Issues on the web or choose **Add to Tasks** on a supported native repository or Jira detail. If two people using the same node add the same issue to the same project, the node returns one open task. The phone opens the identifier returned by the node, including an existing task.
3. **Organize the threads.** In web Tasks choose **Groups**. Give a group a title or use an existing task, add threads from connected machines, put them in order and pin the group. On native, promote an existing task, pin or hide it and open its available threads. The group is stored with its owning task. Hiding it preserves the underlying work.
4. **Review progress.** Open **Board** in Tasks. Filter by machine, project, status or PR state. A card shows the source of the status. Opening a chat or review follows its machine. A disconnected machine can still show a dated saved task list. Reading that list does not initiate a connection.
5. **Hand off a review.** From a PR, copy a Ryco review link for the other client. Open it on an authorized device. The client checks the selected revision and account before letting you act. If the branch changed, open the current review explicitly. The stale line or thread selection is cleared. Unpublished review text stays on its device.
6. **Inspect a patch.** From **Files**, build a **Review guide** on demand. It groups loaded files by sensitive paths, behavior, tests and mechanical changes. A stop jumps to the first changed line when one is available, including deletions on the old side. The guide uses path rules, costs no model call and makes no review decisions. Rebuild it when the patch changes.
7. **Delegate deliberately.** With Agent Control enabled, type `/delegate-reviewer`, `/delegate-qa` or `/delegate-implementation` in the desktop or tablet composer. Edit the draft before sending it. A result can be answered in its originating chat. See [specialist presets and limits](../agent-control.md#specialist-presets).

## Correctness and cost

| Surface                  | Change                                                                                                                                                                                                                     | What to check                                                                                                                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR lists and refresh     | A fresh read supersedes an ordinary in-flight read for that checkout and query. Simultaneous fresh reads join each other. The index, row revalidation and fallback during a rate limit respect invalidation.               | Complete a slow old request after a refresh. The refreshed row should survive the late response, eviction and a subsequent pause. A rate limit should survive the button too.                                                                     |
| Issue identity           | Jira links include the site and context path. Linear links include the workspace. Repository issue numbers are scoped to a project. Invalid or ambiguous tracker URLs cannot silently match a task by key alone.           | Two Jira sites can both own ENG-7. Adding one must not open the other's task.                                                                                                                                                                     |
| Issue updates            | The workspace reads configured trackers independently. A failing tracker can be retried while the others remain visible. Successful changes emit scoped hints. Peers re-read data through their own authorized connection. | Add a comment from a second client. The matching list and open detail update. Unrelated projects stay warm. Replacing the client, moving a checkout and withdrawing access invalidate stale read authority.                                       |
| Forge load               | Overlapping reads share work only for equivalent provider, credential, repository and request inputs. The last waiter leaving cancels the shared work. Mutations break joins with older reads.                             | Share one patch read for identical revisions. Different credentials, revisions or paths must not reuse it. GitLab CLI reads remain independent where the account cannot be verified. Azure's shared work is the local diff of authorized commits. |
| Review identity          | GitHub supplies the base commit in addition to the head. Diff and guide identity include the base when available. The node checks revision identity around a diff read and rejects a truncated result.                     | Move the base while leaving the head unchanged. A stale patch or guide must not become the current one. Other providers depend on the identity they expose.                                                                                       |
| Search                   | The state filter reaches the remote query and the cache key. Results are defensively filtered on older nodes. Remote results are bounded and the interface calls out partial coverage.                                     | Try closed issues while an open search finishes. A local match should still allow an expanded search.                                                                                                                                             |
| Task storage             | Native task snapshots serialize index changes and fence late reads and writes across purge and preference changes. Size limits use UTF-8 bytes.                                                                            | Save two machines concurrently, disable storage and allow an old read to finish. Neither copy should reappear.                                                                                                                                    |
| Task reads               | Delegated starts resolve by exact command, chat and message in batches of up to 200. Starting the node keeps task recovery and cleanup eager while loading the larger task implementation on demand.                       | A list with 413 relevant starts uses three status batches. A later turn in the same chat cannot supply another start's status.                                                                                                                    |
| Project and thread lists | Long project pickers virtualize their options, including keyboard navigation. Board and native task subscriptions watch only relevant thread summaries. The inline HTML renderer loads on demand with its space reserved.  | With 600 projects, scroll by keyboard beyond the mounted rows and select the highlighted project. Streaming in an unrelated chat should leave task rows alone.                                                                                    |
| Thread history           | SQLite loads large activity content only when the requested view needs it. Preview reads are split into bounded batches.                                                                                                   | Preserve the preview and history cursor and fetch expanded content when requested. Smaller responses can trade extra queries for less peak memory.                                                                                                |
| Background work          | Query timers recheck active subscribers before reading. A workflow with no remaining active checks can retire a timer that was armed before the last job finished.                                                         | Keep one live subscriber and close the others, then settle the last job. Retries after provider pauses must still run.                                                                                                                            |
| Transfer and privacy     | Native send stays unavailable while transferred files arrive. Draft text survives. Group, board and task views filter private content in sharing mode and avoid opening unavailable targets.                               | Disconnect a machine during a move or open a group while sharing. The client should explain the missing work without exposing a private title.                                                                                                    |

## Boundaries at the end of the first pass

- Current nodes advertise support for scoped issue updates, atomic issue-to-task creation and group changes. Older nodes retain their existing web fallback. The atomic guarantee requires a supporting node.
- The all-machine web board is a read view. Editing and dispatch stay with the owning machine. Group ordering and cross-machine membership editing are on web. A pin changes the group's position. It does not pin every member, complete a task or move a checkout.
- The native cross-repository PR view is opt-in. It uses eligible connected checkouts, reports missing coverage and keeps account-specific results separate. A saved review cannot authorize a write.
- No new authenticated service-worker cache, offline patch archive, draft synchronization, bulk cross-machine writes or assignee field was added. Existing authentication and reconnect rules still decide when a mutation is allowed.
- Specialist focus paths guide the worker. They do not enforce a filesystem boundary. The optional machine limit covers automatic local first starts. Manual Resume, subsequent follow-ups, external roots and linked-node requests are outside that limit.
- Separate desktop thread windows, a new general-purpose workflow engine and changes unique to other products' installers remain outside this implementation.

## Verification notes

### What the performance runs found

I ran the production web and server bundles on one development Mac. Each row is the median of
three separate Chromium launches while other tests were running. Times are indicative. The nine
measured tabs reached the authenticated shell and recorded zero probe errors.

| Measured startup                                  | Shell paint | HTTP encoded bytes | Browser cache hits | WebSocket sent bytes | WebSocket received bytes |
| ------------------------------------------------- | ----------: | -----------------: | -----------------: | -------------------: | -----------------------: |
| Empty browser context, cache disabled             |      664 ms |          2,078,079 |                  0 |                2,188 |                   32,869 |
| Reopen after closing the first tab                |      395 ms |            813,317 |                171 |                2,309 |                   23,864 |
| Open a second tab while the first stays connected |      484 ms |              8,544 |                272 |                2,309 |                   23,864 |

The warm and second-tab runs share the primer's login and browser state. The WebSocket columns
count decoded payload, in each direction, for the measured tab alone. The HTTP column uses the
browser's encoded transfer count. Service workers were blocked. Each measured tab issued ten
recognized single-request RPCs during bootstrap, including two task requests and one project
request. The much smaller transfer in the two-tab run did not give it the shortest paint time.
A three-run sample cannot establish a latency percentile or a production speedup.

The first version of the probe could count a launch with no shell paint as successful. Requiring
the actual paint exposed a startup fault. A machine-load request used an owner guard while the
existing access policy specifies a viewer read. The mismatch could close subscriptions on the
same connection, sometimes before the shell arrived. The handler now uses the declared policy.
A regression test also samples machine load between subscribing to live tasks and receiving
updates on that socket.

### Where work was reduced

- With 413 delegated starts the test observed three bulk status lookups, using batches of up to 200. It checked the exact chat, message and command for every start.
- With 100 synthetic 256 KiB activity payloads, seven warm reads of the full window had a median
  of 19.82 ms before selective loading and 1.63 ms after it. The payload JSON crossing the SQLite
  boundary fell from 26,218,700 to 786,561 bytes. The largest preview batch fell to about 1.84 MB.
  Smaller rows can cost more round trips. The 150 × 24 KiB case went from 3.30 to 3.52 ms.
  These figures describe a local query experiment, separate from browser and network costs.
- The native snapshot fixture used in-memory SQLite with eight machines and read 4,747,096 bytes.
  The first cached commit took 3 ms in each of three runs. Hydrating all eight took 18, 18 and
  19 ms. The busy streaming window recorded two captures and 133,758 bytes per minute compared
  with six captures and 413,274 bytes in the plain window. This checks an existing optimization.
  Device flash, radio wake and native render times are outside this fixture.
- The board browser test used three live machines and one saved machine with simulated transports.
  Twenty filter changes made no additional list calls beyond the three initial live reads. The
  saved row made no connection request.
- Two independent WebSocket connections to the same temporary node and owner session exercised
  simultaneous issue-to-task creation, changes in both directions, checkout scoping, stale
  revisions, group edits, reconnect and deletion. The repository and issue command were local
  fixtures. This used a real node and a simulated forge.

### Source control and build size

The active source-control run used Chromium, a real push to a local bare repository and
controlled forge responses. It recorded two discovery reads 10.74 seconds apart. The median
active cadence was 30.83 seconds. Reopening the PR added zero duplicate observer reads. There
were zero timer reads while hidden and zero after checks settled. The original scenario had
one extra post-settlement read. A timer now checks whether a subscriber still needs that work.

The harness also found an unrelated source of variation. A provider update notification could
cover the Checks tab. This benchmark now disables provider update checks in its disposable
home only. It leaves supplied fixture settings and normal Ryco installations alone.

Frame pacing remains inconclusive. The 12-row status fixture recorded a 133.4 ms p95 frame
interval. In a separate headless control using the production stylesheet, the empty page,
paused rows and active rows all measured 133.4 ms at p95 during concurrent validation. That
does not isolate a Ryco animation cost. Repeat on an idle foreground device before drawing a
responsiveness conclusion. The slow frames did expose two scroll races. The list now preserves
an animated target during delayed frames, with bounded cleanup, and a conversation saves the
live scroll offset on exit even if its final scroll event has yet to fire.

| Web bundle                                                        |        Gzip | Existing limit |
| ----------------------------------------------------------------- | ----------: | -------------: |
| Boot                                                              |   526.9 KiB |      527.0 KiB |
| App shell beyond boot                                             |   440.8 KiB |      443.5 KiB |
| Chat thread route beyond boot                                     |   804.4 KiB |      808.5 KiB |
| First thread including boot and shell, shared chunks counted once | 1,507.2 KiB |    1,511.5 KiB |

Boot is close to its limit. Keep optional readers and onboarding screens off this path. All
bundle budgets and forbidden-module checks passed without raising limits. The production web,
server and desktop build passed, as did 54 server bundle boundary checks.

### Reproducing the checks

Use the [performance harness](../performance-testing.md) and [opt-in tests](../opt-in-tests.md).
After building the web app and server with the pinned Bun version, the relevant commands are

```sh
bun run perf:smoke --iterations 3
bun run perf:smoke --iterations 3 --browser-cache warm
bun run perf:smoke --iterations 3 --clients 2
bun run perf:source-control
RYCO_TEST_WORK_TRACKING_E2E=1 bun run --cwd scripts test:e2e:cross-node -- workTracking.e2e.ts
```

### Verification and remaining limits

The full affected-package gate, `bun run check:changed --tests=affected`, passed all 12
test jobs with 37,101 tests passed and 40 skipped, including 14,221 server tests passed.
An earlier full run had read the new startup regression against the previous handler.
The regression passed in isolation and again in the complete affected run.

The repository formatting, lint, test-cast and type checks passed. Lint reported 748 warnings
and no errors. Package reruns after the final review covered 6,023 web, 4,019 native and
6,110 client-runtime tests. The scripts suite passed 534 tests. Counts from different runs
overlap and should not be added together.

The full Chromium run initially reported failures in 21 files, including modules that did not
load during edits. I repeated the affected files with a fresh Vite cache. The follow-up caught
the PR scroll race and a test that checked focus while the UI library was still wrapping Tab
back into its dialog. Both focus tests now wait only when the library's focus guard is active.
The original focus, Escape and scroll-lock assertions remain. The consolidated rerun passed
all 217 tests in those 21 files. The entire 376-file browser run was not repeated from scratch.

A final review also found two cases missing from the initial test plan.

- With sharing enabled and private tags configured, a hidden chat could still supply its
  last branch, error or status to a task. Web and native now suppress that fallback, including
  when a saved summary is insufficient to decide visibility. The browser test covers turning
  on sharing while the details dialog is already open.
- Invalid or repeated fields on a pinned review link could drop revision constraints.
  The web reader keeps that review blocked until the user chooses the current revision.
  It verifies the project and PR again after leaving and returning to the same link.

Testing used local processes, simulated providers and browser and native models. No real
four-machine Hub, live provider account matrix, phone wake over a cellular network or physical
iOS installation was qualified. The Mac Swift reader was available, but the iOS Simulator SDK
was missing. The widget extension's simulator typecheck now distinguishes that condition from
a Swift source failure. The highest-value device test is to start on one machine, reopen the
review on a phone, force-push while the phone sleeps and revoke access before it resumes.
Check for a fresh revision, preserved unsent text and zero writes while access is absent.
