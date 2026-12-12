# Ryco follow-up implementation and validation

**12 December 2026 · Worktree updated to f20f049ea**

This continues the [product comparison](2026-12-12-ryco-t3-code-synara.md) and
[first implementation pass](2026-12-12-ryco-implementation.md). The changes require updated
clients and, for new RPC methods, an updated Ryco node. No running installation has been updated.

## UI walkthrough

The captures use the same test data on each side. The assignment recording uses simulated
machines and shows a separate save result for each card.

| Before                                                         | After                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Task checklist](../images/work-tracking/checklist-before.png) | [Board across three machines](../images/work-tracking/board-after.png)       |
| [File tree](../images/work-tracking/review-before.png)         | [Review guide for the same change](../images/work-tracking/review-after.png) |

[Watch a two-machine assignment](../images/work-tracking/board-assignment.webm) or
[inspect both save results](../images/work-tracking/board-result.png).

## What you can do now

| Where                                              | Action                                                                                                                                          | What happens when something changes                                                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks → Board on web and desktop                   | Open a live card and edit title, notes, due date, priority, completion and assignee. Filter by assignee or unassigned.                          | The form holds the revision you opened. A conflicting change on a second device leaves the form intact and asks you to reopen it.                               |
| Board → Select tasks                               | Choose up to 50 cards from different machines. Review the list before marking done, reopening, setting priority, assigning or clearing a name.  | The client checks each machine before sending. Each card reports its own outcome. Leaving the board stops unsent edits. A request already in flight can finish. |
| Native Tasks                                       | Edit or clear the assignee on a supported task. Add, remove and reorder linked chats in a group, including chats from other connected machines. | The group keeps its owning machine. Removing a member does not delete the chat. Pinned groups do not change thread settlement.                                  |
| Desktop sidebar → thread menu → Open in new window | Keep a conversation in its own Electron window. Opening it again brings its existing window forward.                                            | Remote windows are bound to their launch account, node and environment. Closing an auxiliary window releases its relay resources.                               |
| PR → Review → Transfer draft                       | Save a copy to the machine. Load it explicitly on another authorized device. Replace or remove it only after checking the version.              | Another save, a force-push, a new base or a changed viewer prevents an old confirmation from overwriting or applying a different review.                        |
| PR → Files → Save patch offline                    | Read a dated patch as plain text, or remove it. On web and desktop look under Saved reviews. On native look under Saved patches.                | The copy expires after seven days at most. It cannot authorize a comment, checkout, submission or merge.                                                        |

### What an assignment means

An assignee is a planning label of up to 80 characters on a Ryco task. It does not invite people, notify
them, grant access, or change the assignee on a linked GitHub, Linear or Jira issue. Nodes advertise
assignment support separately. A batch that would set a name needs support from every target.
Saved or partially loaded lists remain read-only. Batch edits are serial, with a separate result
per task. Successful edits stand if another machine goes offline. Check an unconfirmed result
before repeating it.

### What gets copied

Saving a draft and saving a patch serve different purposes.

- **Draft transfer** copies unpublished review text, the verdict and pending comments to the
  owning Ryco process. This is available to other owner sessions using the same verified review
  identity and project workspace root. It never submits the review. On native,
  confirming **Approve** can publish the summary and current line comments. The node keeps
  at most 50 copies in memory, with at most 100 comments and 128 KiB per draft. A restart
  clears them. Each copy expires after 24 hours. Save again to transfer later edits. See the [handoff guide](../review-draft-handoff.md).
- **Saved patches** contain source code. On a trusted device enable **Keep recent conversations
  on this device** on native or desktop, or **Remember this browser** on hosted web. Choose each
  patch explicitly. On native, clear the search on the repository's PR list, open **Saved patches**
  and select a PR, then choose **Read saved patch**. The serialized copy, including metadata, is limited to 512 KiB.
  Web and desktop retain up to three copies per machine. Native keeps up to four per machine and
  sixteen total. Storage pressure can evict a copy earlier. There is no automatic patch sync.
- Hosted web uses the remembered browser's encrypted IndexedDB store. The browser profile can
  read the copies offline. Desktop uses OS-protected storage in the signed-in workspace. Native
  uses its existing SQLite cache. A direct browser without the hosted account store has no offline
  patch archive. Account removal and observed loss of code access clear or hide affected copies.
  A disconnected device cannot discover a new revocation or a changed branch until it reconnects.

### Which comparisons qualify

The node checks the PR URL and number, reviewer, source revision and target branch before
handling a draft. It also checks the target commit when available. Without that commit a push
to the same target branch may go undetected. A saved patch has a stricter requirement.
Both commit IDs must be complete, the file counts must agree when the provider gives a count,
and a patch flagged as partial is ineligible. A provider can silently omit content within
a file. These checks cannot detect every missing hunk.

| Provider     | Relevant behavior                                                                                                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub       | A pinned comparison checks both revisions. Verifying a draft can skip stack and merge checks.                                                                                                                                                             |
| GitLab       | The target is the commit at creation of the diff version. Later branch changes may be visible only after GitLab updates that version. A collapsed or oversized file keeps the rest of the comparison readable online and disqualifies it for offline use. |
| Azure DevOps | Current permissions and reviewer identity are resolved together. A local Git diff uses the exact source and target commits. When the target is pinned, the node checks them again after the read.                                                         |
| Bitbucket    | A short destination hash is insufficient to save offline. The client can still display the live comparison. As on Azure, the account ID distinguishes people with the same display name.                                                                  |
| Forgejo      | Changing a configured secret during a review can stop the operation. Current credentials determine whether cached rows can be reused.                                                                                                                     |

### What changed for performance and reliability

- Board edits reuse the per-task writer and check both the task revision and the accepted
  connection attempt. Selecting a card cannot wake a cold machine to perform a background write.
- Draft verification skips GitHub stack, required-check and merge-capability lookups that are
  unnecessary for checking the review identity.
- The hosted worker precaches the static offline reader. Patches never enter the service-worker
  cache. A data-free notification tells other tabs to reread the local store. Saves and access
  changes share a browser lock. A stale tab must pass the durable grant check before writing.
- The encrypted catalog stays within the storage budget and survives record-count and byte
  pressure. Without that index, otherwise readable conversations could disappear on cold start.
- Desktop loads the workspace review dialog and Electron IPC socket on demand. The production
  build continues to enforce the existing bundle budgets.

## Extra fixes found during validation

- A separate thread window could start with sharing mode off. Desktop windows now share
  the privacy switch and keep tab and pane layouts separate. They check the current privacy
  switch on delayed storage events. Saving private tags sends an empty notification so other
  desktop windows can load the latest tags. A failed read leaves the existing list intact.
  If cross-window notifications are blocked, reload to pick up a changed list.
- A saved patch could outlive a permission downgrade in a second browser tab. Removal and
  writes now share a lock. A waiting save must still have a current session and a grant in
  the encrypted catalog. A replaced node cannot inherit a previous node's patches simply by
  reusing its environment ID.
- Reviewer identity is checked before showing protected review text. Locally typed text binds
  on the first edit. Earlier unbound drafts require explicit adoption. A late submission result
  preserves comments that were edited while the request was in flight.
- A faded check count sometimes took clicks meant for **Fix** on a PR. The count no longer
  captures pointer events. Arrow keys on a worktree badge stay with the badge while focus
  moves into the PR list.
- Vite could reuse a prebuilt dependency after an edit to a Bun patch with unchanged filename
  and lockfile. The optimizer now hashes the declared patch contents. Starting with a copy of
  the stale cache, Vite rebuilt the dependency and all 22 list and send-follow cases passed.
  This affects development and browser tests.
- Browser checks now wait for actual focus, CSS transitions and streamed content. They also
  check that a hidden attachment path never appears during the intermediate renders.
- A phone assignment or a group edit could silently retry over another device's changes.
  Those edits now keep the revision originally displayed. Clearing the last matching assignee
  also clears the filter, so the board cannot appear empty with “All assignees” selected.
- Pasted tabs and other control characters in an assignee field are shown as spaces before a
  save. A batch that originally had nothing to change on a card keeps showing the live status
  when a second device reopens the task while earlier cards are being saved.
- A second window could replace a newly stashed prompt with an older list. A late image
  completion could also restore a prompt taken in the other window. The stash now checks
  the latest record under a lock before saving, restoring, deleting or attaching images.
  A blocked save leaves the composer intact. Edits made while waiting also stay in the
  composer. Hosted stashes remain in memory.
- A confirmation to discard a draft expires when its text changes. A verdict alone can also
  be discarded. Direct browser tabs and desktop windows reconcile draft changes, including
  pending deletions, under the same lock as the write. When two windows type different text
  for the same review, the first save wins. The second window offers its unsaved text for
  copying. The recovery text never becomes part of a submission automatically.
- At 200% text size the hosted sign-in page could hide part of a button. The primary buttons
  now grow when their labels wrap. The secondary buttons fit the available width. Chromium
  checks the page and all four controls at 320 pixels, plus desktop density at 768 pixels.
  The previous expected failure is now a passing regression test.

## What was exercised

- **Two clients, one node.** Two WebSocket clients connected to a local Ryco server in a temporary
  home. The exercise covered simultaneous creation from the same issue, task updates and
  conflicts, assignments, group edits, reconnects and review draft transfer. A local fixture
  supplied the repository and forge responses. Nothing was posted to a real PR.
- **Two independent nodes.** Two real server processes opened separate temporary homes. Each
  owned the same project ID, issue number and task ID. The board's task writer saved “QA” on
  the first node. A third connection assigned “Design” on the second node before the writer
  could submit its older revision there. The second save reported a conflict, and rereading
  the nodes showed that each kept its own change.
- **Project copy.** Four integration cases ran through the project-copy client and server
  handlers with real Git data. The test simulated Hub forwarding and the encrypted transport.
  Nine additional tests used a macOS node and a Linux node in an isolated Docker VM.
  Pairing, ignored files, unreachable remotes, cancellation and crash recovery passed.
- **Several machines.** The Chromium task fixture had three connected machines and one saved
  list. Twenty filter switches triggered no extra task list calls beyond the initial three
  and no connection to the saved machine. The tests also revoke a machine, replace a session
  and change one card during a batch. Those transports were simulated.
- **Desktop windows.** An isolated Electron instance opened a persisted test thread, handled
  another request for the same window, reloaded, closed and reopened the window and ran with
  the main window closed first. The smoke check saw no preload or IPC failures. A separate
  run of the local Electron build reached a usable shell after 2.06 seconds in a clean profile.
  That run ended at usability, before a separate paint milestone was recorded.
- **Five simultaneous tabs.** On each of HTTPS and plain HTTP, five Chromium tabs performed
  2,000 prompt saves and 10,000 competing restores. Every saved entry was taken exactly once.
  A separate 100-round check on each origin kept both concurrent review edits on different
  PRs. The plain HTTP test exposed delays between IndexedDB commits and browser storage
  notifications. The fallback now waits for a matching random marker. No review or prompt
  data enters IndexedDB through the lock. The [opt-in suite](../opt-in-tests.md) exercises
  both paths with five tabs, concurrent review edits and competing prompt restores.
- **Storage and identity.** Tests cover a delayed browser storage event, stale deletes, loss of
  a code grant, catalog eviction, node replacement, a changed reviewer with the same display
  name, rotation of a Forgejo credential, retargeting and changes during a patch download.
- **Hosted build.** The generated worker listed 192 static files. All were present, including
  the saved-review reader. The list contained no API, RPC, relay or authentication endpoints.
- **Native builds.** Expo exported production Hermes bundles for iOS and Android. All 79 iOS
  assets and 81 Android assets were present and nonempty. These bundles still need a native
  application for a device run.

## Verification results

The runs overlap. Counts are given separately so a test that ran twice counts only once
within its suite. The package checks used `bun run check:changed --tests=affected`.
Optional suites were run separately.

| Check                      | Result                                                                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint and types | Passed with Bun 1.4.3. Lint reported 748 warnings and zero errors.                                                                                                                                                                                                                                    |
| Full affected packages     | All 12 test jobs passed. 37,267 tests passed in 3,040 files and 41 tests skipped. This includes 14,261 server, 6,147 client-runtime, 6,045 web, 4,072 mobile and 1,798 desktop tests.                                                                                                                 |
| Chromium                   | All 381 files covered. 3,249 cases passed across the latest run of each file, including two optional long-conversation measurements.                                                                                                                                                                  |
| Builds                     | Web, hosted web, server and desktop passed. All 54 production server bundle checks passed.                                                                                                                                                                                                            |
| Opt-in integrations        | Nine Docker project-copy cases, both work-tracking scenarios and four relay-copy tests passed. Seven additional tests used the installed Codex app-server for tool discovery and the bundled Claude CLI with local API replies for compaction. No paid inference or live PR publication was involved. |

The full Chromium run spanned active edits. Nine tests in four files failed. The saved-review
reader failed to load on a running test server, a focus assertion ran before keyboard focus
settled, a sign-in control had the wrong desktop height and a dialog test sampled a fixed
150 ms after dismissal. The latter now checks that the background is clear while the original
dialog and its closing animation are still visible. A clean-cache rerun of eight files passed
all 107 tests, including the former expected failure for large text. The totals use the latest
result for each file. Later checks covered 60 composer and stash cases and 153 layout,
privacy, board and settings cases. Those counts overlap.

A storage boundary test flagged direct access to browser storage in the lock helper.
Both callers now supply their existing storage adapter and the helper explicitly rejects
hosted mode. A regression test checks that a blocked operation never runs. The web suite
passed after the change.

The desktop privacy fixture timed out once when it loaded the entire web settings graph
for each simulated window. It now isolates the React hook and keeps the storage adapter
and manual switch real. Separate tests exercise tag updates through that hook. All 17
focused checks and the complete 6,045-test web suite passed.

One separate scripts rerun timed out on a 32 MiB transfer to a paused reader. The test
now consumes the return stream through EOF, bounds both socket waits and cleans up the
paused reader on failure. The scripts suite passed all 534 enabled tests. All five proxy
tests passed in ten subsequent runs.

The Copilot memory test saw one event remain reachable mid-turn in one full run. Six
isolated retries passed. The test originally sent its marker with concurrent callbacks.
It now waits for all tracked events before sending the marker, checks for that exact marker
and keeps the requirement of zero retained events. The independent measurement used
2,000 simulated tool calls with 20,000 bytes per result through the real adapter. It found
zero retained result objects mid-turn and zero after completion with the session still open.
The updated test passed in the full 14,261-test server run.

### Startup and caching

Medians from three Chromium launches per scenario against the production server and web
builds on one Mac follow. All nine measured tabs reached the authenticated shell. No probe
errors or failed bootstrap requests were recorded.

| Measured tab                                | Shell paint | HTTP transfer in bytes | HTTP cache hits | WebSocket sent bytes | WebSocket received bytes |
| ------------------------------------------- | ----------: | ---------------------: | --------------: | -------------------: | -----------------------: |
| Empty context with HTTP cache disabled      |      426 ms |              2,088,710 |               0 |                2,188 |                   33,027 |
| Reopened after closing the first tab        |      312 ms |                797,055 |             177 |                2,343 |                   24,022 |
| Second tab while the first stayed connected |      244 ms |                  8,597 |             279 |                2,309 |                   24,022 |

Reopening transferred about 62% fewer HTTP bytes than a cold launch. The second tab reused
the first tab's browser context and session. Both warm cases included a primed server. The
service worker was disabled. The WebSocket measurements count decoded payload. Each tab
sent ten recognized startup requests including two for tasks and one for projects. No HTTP
requests were needed in the median visible or hidden idle sample. Other tests ran at the
same time. These samples indicate cache reuse and do not establish a production latency gain.
In an earlier set of trials during this work, the same scenarios transferred 2,088,374,
856,030 and 8,597 bytes, with median shell paint times of 323, 313 and 243 ms. Cold
startup was particularly sensitive to the other work on the machine.

The PR workload pushed to a local bare Git repository. In two runs, the two discovery
reads were 10.15 and 10.82 seconds apart. Active checks had median intervals of 30.83
and 29.28 seconds. In both runs, reopening the PR added zero duplicate reads. Timer reads
while hidden and after settlement were both zero. With twelve active status rows,
the 95th percentile frame interval was 116.7 and 133.4 ms respectively. The
[first run's controls](2026-12-12-ryco-implementation.md#source-control-and-build-size)
showed similarly slow headless frames even on an empty page. Foreground frame pacing
still needs a device measurement.

The native storage fixture hydrated eight simulated machines with 2,000 threads each. It
read 4,747,096 bytes. The first state update took 3 ms, all eight took 18 ms, and a cached
thread opened in 0.46 ms. One simulated minute of streaming wrote 133,758 bytes with two
captures in a busy window and 413,274 bytes with six captures in the comparison window.
The benchmark runs against the test database on the development Mac.

### Long conversations

Seven Chromium trials opened a 150-turn chat in a 760 by 900 pixel viewport. Median time
to the first visible row was 191 ms on open and 102 ms on switching back. At reveal,
the estimated scroll range was 99.5% of the settled height. The benchmark follows a row
while scrolling 120 times by 240 pixels. It observed 118 steps per trial. All observed
row movements matched the step size. The other two inputs could not be measured.

The older metric reported 15 apparent jumps and a maximum difference of 166 pixels.
In a frame-by-frame trace, the row on each of those 15 frames moved exactly 240 pixels.
As the list discovered new row heights, it corrected the internal scroll offset. The
benchmark now records both the offset corrections and visible movement. This exercise
does not check frame smoothness, trackpad momentum or touch scrolling.

### Production web size

| JavaScript after gzip                                             |  First pass |     Current | Existing limit |
| ----------------------------------------------------------------- | ----------: | ----------: | -------------: |
| Boot                                                              |   526.9 KiB |   525.4 KiB |      527.0 KiB |
| App shell beyond boot                                             |   440.8 KiB |   431.9 KiB |      443.5 KiB |
| Chat route beyond boot                                            |   804.4 KiB |   807.7 KiB |      808.5 KiB |
| First thread including boot and shell, shared chunks counted once | 1,507.2 KiB | 1,496.9 KiB |    1,511.5 KiB |

The complete first-thread path shrank by 10.3 KiB. The chat route alone grew by 3.3 KiB.
Boot and chat have less than 3 KiB each to spare. All size and forbidden-module checks
passed with the existing limits. The [performance guide](../performance-testing.md) and
[opt-in tests](../opt-in-tests.md) include reproduction commands.

## What remains unverified

The native suite ran against the application logic and simulated platform services.
No physical iPhone or iOS Simulator was available. The Mac had command-line tools without
the iOS Simulator SDK. There was no live multi-machine Hub run, signed installer test or
live account matrix. In particular, device sleep, a real cellular handover and revocation
while the phone is away still warrant device testing. No installed clients or servers were
changed.

This work follows the Ryco recommendations from the comparison. It keeps existing automations,
provider installation and delegation policy. It does not introduce a separate workflow engine
or apply changes specific to the other products' installers.
