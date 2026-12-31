# Native iPhone merge train

Branch `ryco/32f65470` started at `a1cd49ac13`. The last code and test revision is `33d12508d3`.
This report follows it. Remove this file before merging into main.

Git confirmed all six remote tips. The Linux checkout has Bun 1.4.3 and no Xcode, so no Swift
build, UI test, launch measurement or device check below has run here.

## Merge history and verification

Each row records a two-parent merge and the checks after its follow-up fixes.
The columns count passing tests from `bun run --cwd <path> test` in
`packages/mobile-core`, `packages/client-runtime`, `apps/mobile` and `scripts`, in that order.
Each step also runs `bun install --frozen-lockfile`, `bun run check` and
`bun run --cwd packages/mobile-core generate:swift` after regenerating the bridge.

| Source                       | Merge     | Core                         | Runtime | Expo            | Scripts        | Check | Generated files rewritten |
| ---------------------------- | --------- | ---------------------------- | ------- | --------------- | -------------- | ----- | ------------------------- |
| temporary                    | 35acb1592 | 3683 + 1 retry, 1 skipped    | 6362    | 1810, 9 skipped | 560, 4 skipped | 13/13 | 0                         |
| saved-lists                  | dddadd3d0 | 3729 + 4 on rerun, 1 skipped | 6362    | 1784, 9 skipped | 560, 4 skipped | 13/13 | 0                         |
| hide-temporary-while-sharing | 686481fb8 | 3735, 1 skipped              | 6366    | 1785, 9 skipped | 560, 4 skipped | 13/13 | 0                         |
| pr-diff                      | 3a3e6efac | 3802, 1 skipped              | 6366    | 1762, 9 skipped | 560, 4 skipped | 13/13 | 0                         |
| thread-more                  | f35fed54b | 3864, 1 skipped              | 6366    | 1740, 9 skipped | 560, 4 skipped | 13/13 | 0                         |
| settings-more                | 73a29223b | 3915, 1 skipped              | 6374    | 1733, 9 skipped | 560, 4 skipped | 13/13 | 0                         |

## Integration decisions

### Temporary chats

- Kept the editor’s accessibility line cap and the new minimum height. Retained device and
  project tools beside Keep, the timer, the live activity token and notification privacy.
  Settings now exist before the composer. Kept the five-simulator pool.
- Widgets, Live Activities and Shortcuts use `outsideTheApp`. It filters descendants and
  removes references to hidden chats before making rows. Added a test for a delegated child.
- Expo and web behaviour is unchanged here. Shared catalogs gained native text.
- On a clean install the script checker reported TS2307 for `@xterm/headless` and two
  consequent TS7006 errors. Its types now resolve from the same server dependency as the
  terminal fixture recorder. All 95 recordings matched the checked-in JSON. The recorder
  skips seed 17 because xterm throws while setting `isWrapped`.
- The Hub machine verification case in `test/hubPlane.test.ts` reported
  `expected 'stale' to be 'ready'` after a socket open error under load. It passed alone
  with `bun run --cwd packages/mobile-core test -- test/hubPlane.test.ts -t "verifies a machine by its fingerprint and safety number"`.
- On Linux, PID 1 leaves exited grandchildren as zombies. The scripts test for stopping
  a process group reported `expected true to be false` for the grandchild. The rerun uses
  a child subreaper to collect orphaned processes. No change to lifecycle code or its test.

### Saved lists

- Kept the integration version of RootView, AppModel, ChatsScreen and TopicReader together.
  The tabs open on unlock with one Chats subscription. The saved branch's extra launch
  screen wait and early second subscription are absent. Kept the missing-chat state for
  expired temporary chats and the saved branch's offline loading state.
- The core no longer waits for SQLite to unlock. Chats defers its empty message during
  restoration. A live list wins over a late read. Only an accepted live shell permits writes.
  Two tests hold the SQLite result behind a promise to cover each arrival order.
- Removed the old home snapshot helper. Work group choices and surfaces outside the app
  strip links with the persistence codec's rule. Kept terminal cleanup alongside cache
  updates and one store for thread pins. Thirty existing test casts moved with three
  persistence suites from Expo to the core.
- Expo now imports the codec and persistence code from the core. It omits temporary
  references, orphan checkouts and queued message previews from storage and recovers
  damaged cache files. Its own startup gate is unchanged.
- Three script tests simulated reconnect with a socket only. They missed the second line,
  did not reopen the terminal or stayed at Running instead of Ended. After adding a fresh
  snapshot the catch-up still waited for an unrelated timer. Runs now observe changes to
  `selectEnvironmentShellLive` and recheck capability. The new assertion for immediate
  catch-up failed before that fix and all 11 tests in `src/features/scripts/scripts.test.ts`
  passed after it. The Hub case selecting a machine saw the same stale session during setup
  as above and passed alone. Both launch race tests passed in the full run.

### Sharing privacy

- The shared rule in `client-runtime/state/threads/sharingPrivacy.ts` covers private tags
  and temporary chats. It now also masks stored titles whose source cannot be checked.
  Web and desktop changed across tabs, linked chats, project cards, agents, approvals
  and Undo. Expo also hides mentions, parent links, forks and alert attribution.
  Native chat and notification code uses the same helpers. No actual screen recording
  was tested. Content already in a message or approval is unchanged.
- Kept the deferred web import and sidebar adapter. `RYCO_WEB_SOURCEMAP=hidden bun run build --filter=@ryco/web`
  and `bun run perf:bundle-budget` passed. Boot used 527.0 of 527.6 KiB and chat used
  807.9 of 808.5 KiB gzip. No limits changed. The four changed Chromium files passed
  25 tests and the four changed web unit files passed 46 with the web package's
  `test:browser` and `test` scripts.

### Pull request diffs

- Combined the saved-list runtime with offline reviews. Expo keeps a thin adapter around
  the core's persistence and review authority. The PR atoms stay in mobile-core.
  Review and PRs share one `createSourceControlReads` instance. Pairing again purges
  saved patches. Snapshot removal now carries the reason through the serialized purge.
  The test uses the real clear and forget entry points to prove the native draft survives
  Clear cache and disappears when the machine is forgotten.
- Took the diff branch's `ForgeTestCase.reach`. The diff frame uses the single ShareSheet
  and removes the shared patch on dismissal and on relaunch. Both scratch shell and
  forge support are present.
- Expo imports offline review and viewed-file helpers from the core and gets translated
  offline hints. Shared catalogs and review-guide export changed. No web behaviour change.

### Thread controls

- Retained the shared privacy filters for parents, delegated chats and saved names.
  The header keeps project tools and Keep alongside side chat, goals and watches.
  Kept the options argument for the shared test host and the separate scratch Codex
  fixture alongside the worker hook.
- Reverted the two Swift changes from `828168b274` in `dea56b0a2`. Both files match
  the WIP commit's parent. A core test cannot observe which inline page owns Swift's
  prompt or text still local to the Swift field when a failed send arrives.
- A page sending to Expo now passes the current chat's composer settings and requires
  a loaded chat. Web and native use the same pull request watch logic. The server and
  shared activity model carry context window usage.
  The shared and server test scripts also passed 35 cases in `src/threadActivity.test.ts`
  and 6 in `src/orchestration/Layers/ProjectionSnapshotQuery.boundedReads.test.ts` respectively.

### Settings, automations and Tasks

- Kept both the token selector and the machine's unattended approval control. The shared
  token saving rule still determines whether the selector is offered. Combined task
  capture with the diff screen's navigation and forms. Kept the simulator runner's
  appearance control and integrated the demo ACP agent with the existing scratch tools.
- Retained `78368d30fe`, which adds the long-list regression test. The diagnostic variants
  are absent from the source tip and the archive. There is no speculative Swift fix.
- Web uses the same webhook helper from client-runtime. Expo gets the shared model
  eligibility check, blocks sending with disabled agents, imports Pi conversations with Pi,
  and localizes the New Task notices, link question and MCP errors. A queued task for an
  offline machine still cannot check the current agent state.

### Main and final checks

- Merged `origin/main` at `c64a34f0e` with two parents in `c2efc65a0`. Git followed
  the move of the Expo New Task test into `features/newTask/model/newTaskModel.test.ts`
  in mobile-core. Verified its default model matches main. Refreshed Open in
  `docs/ios-native.md`. The three restricted connection and hosted Hub paths have no diff
  against the start of this train.
- Frozen install, `bun run check` (13/13) and bridge generation (33 files, zero writes)
  passed again. `RYCO_WEB_SOURCEMAP=hidden bun run build --filter=@ryco/web --filter=@ryco/mobile-core`
  built both targets. `bun run perf:bundle-budget` passed again, with 527.2/527.6 KiB gzip
  for boot and 807.9/808.5 KiB gzip for chat.
- The first `bun run check:changed --tests=affected` reported 39,967 passes, 118 skips
  and six failures. Five streaming Markdown cases timed out at 15,000 or 5,000 ms alongside
  server tests. `bun run --cwd apps/web test -- src/markdown-blocks.test.tsx` passed all
  92 without changing the timeouts.
- The other failure, `src/mcp/nativeConfig/guardedJsonDocument.test.ts`, expected mode
  0640 and got 0600 (`expected 384 to be 416`). A restrictive umask removes group read
  when the server creates the replacement file. The same test on **unmodified main**
  and this branch failed under 0077 and passed all three cases under 0027. Reproduce
  with `(umask 0077 && bun run --cwd apps/server test -- src/mcp/nativeConfig/guardedJsonDocument.test.ts)`.
  Left server permissions unchanged. Track the restrictive-umask case separately.
- Chromium exposed an incomplete fixture in `MessagesTimeline.browser.tsx`. Fork origin
  now reads the sidebar index and threw `Cannot read properties of undefined (reading 'source-thread')`.
  The leaked state then left the quote on thread 2 instead of thread 1. In `35d9e3b39`,
  both missing-source cases use the store's complete empty environment and always restore
  the prior state. Removed two unsafe casts and lowered the web baseline by two. All 58
  cases passed with `bun run --cwd apps/web test:browser -- src/components/chat/MessagesTimeline.browser.tsx src/components/chat/sharingModeNames.browser.tsx`.
- With the timeline fix in place, `bun run check:changed` ran all 11 affected packages
  again with `TURBO_CONCURRENCY=1` and 0027 inside the test process only. The server
  passed 14,765 with 75 skipped. The aggregate still exited 1 with 39,970 passes,
  118 skips and three Markdown timeouts (seeds 11, 17 and the 30 KB case).
- The full `bun run --cwd apps/web test:browser` on the first main merge reported
  3,404 passes, two skips and five failures. Two were the timeline cases above.
  The workspace click timed out after 28,901 ms. Reading position reported
  `expected 3 to be less than or equal to 1`. Both passed on rerun without edits.
  Usage waited 28,373 ms for a button named Cursor and failed again in a four-file run.
  The shared label for that provider key on main is Grok Build. `33d12508d` reads
  the label from the provider table, keeping the pagination and filtering assertions.
  The final rerun on the Automations merge with this change passed all 100 tests
  in `MessagesTimeline`, `ChatView.Workspace`, `ChatView.ReadingPosition` and
  `UsageView`. The whole browser suite was not repeated.

### Web Automations page

Main advanced during validation. Merged `c389ad7d1` in `f571d7067`. Kept its new page,
inline editor, schedule controls and translation paths. Both webhook helper files had
moved in different directions. Verified the duplicate files were identical, then kept
the shared code and tests in client-runtime. No further Expo or iOS code changed.

- Tested the exact merge tree in an isolated checkout. The four package scripts passed
  3,915 core, 6,374 runtime, 1,733 Expo and 560 scripts tests with 1, 0, 9 and 4 skips
  respectively. On the first attempt Expo's `reactCompilerCoverage.test.ts` setup
  exceeded 240,000 ms and skipped 40 tests. The full Expo rerun passed.
- `bun install --frozen-lockfile`, `bun run check` (13/13), bridge generation
  (no rewrites), web and mobile-core builds and the budget check passed. At
  **527.5/527.6 KiB** boot and **808.0/808.5 KiB** chat, review even small additions.
  No budget was increased.
- The eight changed Chromium files and `ChatView.Workspace.browser.tsx` passed 135/135
  via `bun run --cwd apps/web test:browser`.
- Concurrent web unit tests reported eight failures and two unhandled errors. Markdown,
  timeline and saved environment cases timed out. Route selection returned Hub instead
  of LAN, a saved environment spy recorded one extra call, and the runner reported
  `current.suspend is not a function` twice.
  The full serial rerun `bun run --cwd apps/web test -- --no-file-parallelism`
  passed 6,259 with one skip and no unhandled errors. No timeouts were lengthened.
- On the integration branch, `bun run check:changed --base=35d9e3b39` passed for
  the remaining changes, including 13 typechecks, the full web suite (6,259 passed,
  one skipped), related tests in six packages and their disk-based checks. Rebuilt
  the web and core bundles and checked the budgets again. Generation still wrote
  zero files. The earlier whole-branch command with the three timeouts was not
  repeated a third time.

## Unbuilt Swift

Start with the composer height at the largest text size, Keep from the banner and menu,
and the title and draft checks in TemporaryChatTests.
For saved lists, check that the tabs appear independently of list loading and the first
rows show up without a second subscription. Verify the offline and deleted-chat messages.
For diffs, share a patch, cancel, then share again. Check the file is removed after
dismissal, including a relaunch after interruption. Check a line comment remains a draft.
For threads, check the project buttons alongside Goal and Watch, small touch targets,
and the two races below. The fixes for those races are absent from this revision.
For settings, exercise the task sheet over both a chat and a PR, changing machines,
the token selector with unattended approval on and off, and the long Tasks list.
Check webhook visibility while sharing, backgrounding and resuming, including VoiceOver.
A real device, live Hub, ACP login, registry install and full conversation import still
need private testing on a Mac with owner-approved accounts.

These 125 files include imports, contracts and merge resolutions, even files restored to their integration version.

```text
apps/ios/App/AppModel.swift
apps/ios/App/Chats/ChatsList.swift
apps/ios/App/Chats/ChatsScreen.swift
apps/ios/App/Composer/ComposerAttachButton.swift
apps/ios/App/Composer/ComposerDictation.swift
apps/ios/App/Composer/ComposerFooter.swift
apps/ios/App/Composer/ComposerModel.swift
apps/ios/App/Composer/ComposerModelChoice.swift
apps/ios/App/Composer/ComposerModelPicker.swift
apps/ios/App/Composer/ComposerSideChatPill.swift
apps/ios/App/Composer/ComposerTuningDial.swift
apps/ios/App/Composer/ComposerView.swift
apps/ios/App/Composer/Editor/ComposerEditor.swift
apps/ios/App/Connection/MachineAccessScreen.swift
apps/ios/App/Connection/MachineScreen.swift
apps/ios/App/Hub/HubTypes.swift
apps/ios/App/MachineSettings/MachineSettingsRoutes.swift
apps/ios/App/Navigation/RootTabs.swift
apps/ios/App/Navigation/Router.swift
apps/ios/App/Navigation/StageView.swift
apps/ios/App/Platform/BuildConfiguration.swift
apps/ios/App/PullRequests/PullRequestActionBar.swift
apps/ios/App/PullRequests/PullRequestCards.swift
apps/ios/App/PullRequests/PullRequestDetailRow.swift
apps/ios/App/PullRequests/PullRequestFileScreen.swift
apps/ios/App/PullRequests/PullRequestList.swift
apps/ios/App/PullRequests/PullRequestParts.swift
apps/ios/App/PullRequests/PullRequestRoutes.swift
apps/ios/App/PullRequests/PullRequestScreen.swift
apps/ios/App/PullRequests/PullRequestSheet.swift
apps/ios/App/Review/ChangesScreen.swift
apps/ios/App/Review/DiffCards.swift
apps/ios/App/Review/DiffCommentSheet.swift
apps/ios/App/Review/DiffContent.swift
apps/ios/App/Review/DiffFrame.swift
apps/ios/App/Review/DiffRows.swift
apps/ios/App/Review/DiffScreen.swift
apps/ios/App/Review/DiffSearch.swift
apps/ios/App/Review/DiffView.swift
apps/ios/App/RootView.swift
apps/ios/App/RycoApp.swift
apps/ios/App/Schedules/AutomationWebhookSection.swift
apps/ios/App/Schedules/ScheduleDetailScreen.swift
apps/ios/App/Schedules/ScheduleEditorScreen.swift
apps/ios/App/Schedules/ScheduledScreen.swift
apps/ios/App/Schedules/ScheduledSection.swift
apps/ios/App/Search/SearchScreen.swift
apps/ios/App/Settings/SettingsPageView.swift
apps/ios/App/Settings/SettingsPromptView.swift
apps/ios/App/Settings/SettingsRowView.swift
apps/ios/App/Support/AppLook.swift
apps/ios/App/Support/LaunchMark.swift
apps/ios/App/Support/ShareSheet.swift
apps/ios/App/Support/TopicReader.swift
apps/ios/App/Tasks/NewTaskPickers.swift
apps/ios/App/Tasks/TaskCaptureView.swift
apps/ios/App/Tasks/TasksList.swift
apps/ios/App/Tasks/TasksScreen.swift
apps/ios/App/Thread/Extras/PageModel.swift
apps/ios/App/Thread/Extras/PageQuestion.swift
apps/ios/App/Thread/Extras/PageView.swift
apps/ios/App/Thread/Extras/ThreadAgentsSheet.swift
apps/ios/App/Thread/Extras/ThreadArtifactsSheet.swift
apps/ios/App/Thread/Extras/ThreadContextSheet.swift
apps/ios/App/Thread/Extras/ThreadGoalSheet.swift
apps/ios/App/Thread/Extras/ThreadPageScreen.swift
apps/ios/App/Thread/Extras/ThreadSideChatSheet.swift
apps/ios/App/Thread/Extras/ThreadTopBar.swift
apps/ios/App/Thread/Extras/ThreadViewer.swift
apps/ios/App/Thread/Extras/ThreadWatchSheet.swift
apps/ios/App/Thread/Feed/ThreadFeed.swift
apps/ios/App/Thread/Header/ThreadBanners.swift
apps/ios/App/Thread/Header/ThreadDetailsCard.swift
apps/ios/App/Thread/Header/ThreadHeader.swift
apps/ios/App/Thread/Rows/MessageAttachments.swift
apps/ios/App/Thread/Rows/MessageRow.swift
apps/ios/App/Thread/Rows/PageInPlace.swift
apps/ios/App/Thread/Rows/PlanRow.swift
apps/ios/App/Thread/ThreadActions.swift
apps/ios/App/Thread/ThreadComposerSlot.swift
apps/ios/App/Thread/ThreadDialogs.swift
apps/ios/App/Thread/ThreadScreen.swift
apps/ios/App/Voice/ReplyReaderBar.swift
apps/ios/Packages/RycoDesign/Sources/RycoDesign/Components/RycoButtonStyles.swift
apps/ios/Packages/RycoDesign/Sources/RycoDesign/Components/RycoControls.swift
apps/ios/Packages/RycoDesign/Sources/RycoDesign/Components/RycoText.swift
apps/ios/Packages/RycoDesign/Sources/RycoDesign/Gallery/GalleryComponents.swift
apps/ios/Packages/RycoDesign/Sources/RycoDesign/Tokens/RycoPalette.swift
apps/ios/Packages/RycoDesign/Tests/RycoDesignTests/ComponentTests.swift
apps/ios/Packages/RycoPlatform/Sources/RycoPlatform/Storage/AppDatabases.swift
apps/ios/Packages/RycoPlatform/Sources/RycoPlatform/Storage/SQLiteDatabase.swift
apps/ios/Packages/RycoPlatform/Tests/RycoPlatformTests/StorageTests.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/AutomationsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ComposerContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ConnectionContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/HubContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/PullRequestsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ReviewContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/SearchContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/SettingsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/TasksContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ThreadContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Core/RycoCore.swift
apps/ios/Tests/DiffViewTests.swift
apps/ios/Tests/HubTypesTests.swift
apps/ios/Tests/Thread/PageViewTests.swift
apps/ios/UITests/AccessTests.swift
apps/ios/UITests/AutomationsTests.swift
apps/ios/UITests/ForgeTestCase.swift
apps/ios/UITests/HomeTestCase.swift
apps/ios/UITests/MachineSettingsTests.swift
apps/ios/UITests/NewTaskTests.swift
apps/ios/UITests/PullRequestDiffTests.swift
apps/ios/UITests/PullRequestsTests.swift
apps/ios/UITests/ReviewTests.swift
apps/ios/UITests/SavedListsTests.swift
apps/ios/UITests/ScratchNode.swift
apps/ios/UITests/SettingsMoreTests.swift
apps/ios/UITests/SettingsTests.swift
apps/ios/UITests/TasksTests.swift
apps/ios/UITests/Thread/TemporaryChatTests.swift
apps/ios/UITests/Thread/ThreadExtrasTests.swift
apps/ios/UITests/Thread/ThreadMoreTests.swift
apps/ios/UITests/UITestCase.swift
apps/ios/UITests/WorkGroupsTests.swift
```

## Mac verification

Use Xcode 27, XcodeGen, the pinned Bun and a Bash shell at the repository root.
The UI test runner borrows its simulator through `apps/ios/scripts/simulator.ts`.
Repeat the affected flows in German, in both appearances and at the largest text size.
Use a scratch account for device checks and keep identifying screenshots out of Git.

```bash
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false
bun install --frozen-lockfile
bash apps/ios/scripts/generate.sh
bash apps/ios/scripts/test-runtime.sh
node apps/ios/scripts/e2e.ts --only RycoUITests/TemporaryChatTests --only RycoUITests/ShellTests
swift test --package-path apps/ios/Packages/RycoDesign
swift test --package-path apps/ios/Packages/RycoPlatform
node apps/ios/scripts/e2e.ts
```

### Cold launch

In a Mac-only test change, extend the ordinary control in
`TemporaryChatTests.testWritesNothingOfItDown`. Verify the title and draft are on disk,
the sent message is visible in the conversation but absent from the saved list, and no
temporary title, draft or message is on disk. Do not expect the saved list to hold messages.

```bash
node apps/ios/scripts/e2e.ts --only RycoUITests/SavedListsTests --only RycoUITests/TemporaryChatTests/testWritesNothingOfItDown
node apps/ios/scripts/simulator.ts bash
source apps/ios/scripts/env.sh
bash apps/ios/scripts/run.sh --variant Preview
xcrun simctl spawn "$RYCO_IOS_SIMULATOR" log show --last 2m --predicate 'category == "launch"'
exit
```

With 60 chats, 12 groups and 7 machines, compare medians of six alternating cold starts
per build, reachable and offline. Record both workspace and chats. Use the same time origin
on both builds. LaunchMark measures from process start, while the old notes timed from
the first app code. Their first list medians were 793 ms for one machine, 1012 ms for
all machines with the wait, and 941 ms offline with the wait. No new times yet.

### Reviews

```bash
node apps/ios/scripts/e2e.ts --only RycoUITests/PullRequestDiffTests --only RycoTests/DiffViewTests
node apps/ios/scripts/e2e.ts --only RycoUITests/PullRequestsTests --only RycoUITests/ReviewTests --only RycoUITests/SourceControlTests
```

### Two deferred Swift races

1. Give inline pages A and B one `ThreadActions`. Hold A's prompt open, then let B ask.
   Check only B receives a cancellation, A still owns the prompt and the queue stays
   empty. Confirm A and assert exactly one message.
2. Send “First?” in a side chat. Observe its empty draft at revision N. Delay delivery
   of the failed send at N+1, type “Second” locally at N and release N+1. Assert that
   the field and the draft published back to the core both contain `Second\n\nFirst?`
   exactly once. Revisit the fixes only with tests that fail before them.

```bash
node apps/ios/scripts/e2e.ts --only RycoTests/PageViewTests --only RycoUITests/ThreadMoreTests
node apps/ios/scripts/e2e.ts --only RycoUITests/ThreadCardTests --only RycoUITests/ThreadHeaderTests
node apps/ios/scripts/e2e.ts --only RycoUITests/ThreadExtrasTests --only RycoUITests/ThreadFeedTests
node apps/ios/scripts/e2e.ts --only RycoUITests/ComposerTests --only RycoUITests/VoiceTests
```

### Tasks scrolling and settings

The branch note reports that the list jumps to the end when scrolling up. There is
no bottom scroll in `TasksList`. Both versions bind a typed `ScrollPosition` to a
`LazyVStack` with `.scrollTargetLayout()`. SwiftUI might keep a row anchored while
earlier variable-height rows are measured. The new `ScheduledSection` may instead
shift those rows when its empty stack gains content. The row views and keyed list
are unchanged. Whether the old version jumps remains unverified.

Use disposable checkouts of the settings merge and its first parent. Run the same
25-task case against both, preserving the app's English launch arguments. The
scheduled button only exists after the merge, so use Today as a common return
marker. Check No date is in view before attempting to scroll back.

```bash
m=73a29223b
d=$(mktemp -d)
f=apps/ios/UITests/TasksTests.swift
git worktree add --detach "$d/pre" "$m^1"
git worktree add --detach "$d/post" "$m"
{
  echo 'extension TasksTests {'
  sed -n '/^  func testScrollsBackUpALongList()/,/^  }$/p
          /^  private func scrollToTop()/,/^  }$/p' "$d/post/$f"
  echo '}'
} >> "$d/pre/$f"
for w in pre post
do
  (
    set -e
    cd "$d/$w"
    perl -pi -e '
      if (/^  (?:private )?func (?:testScrollsBackUpALongList|scrollToTop)\(/ .. /^  }$/) {
        s/app\.buttons\["tasks\.scheduled\.all"\]/app.staticTexts["Today"].firstMatch/g;
        s/^    app\.swipeUp\(velocity: \.fast\)/    XCTAssertTrue(last.exists \&\& last.isHittable)\n$&/;
      }' "$f"
    bun install --frozen-lockfile
    bash apps/ios/scripts/generate.sh
    node apps/ios/scripts/e2e.ts --only RycoUITests/TasksTests/testScrollsBackUpALongList
  )
done
```

If only the new one jumps, omit the scheduled section and then try a fixed-height
placeholder. If both jump, test removing the target layout, using an untyped position,
and removing the binding separately. Check that inserting rows above a visible task
keeps it in view and tapping the tab still goes to the top. Do not commit variants.
If the case passes, also reproduce with the full set of tasks from the due-day test.
Back in the unmodified integration checkout, run these suites.

```bash
node apps/ios/scripts/e2e.ts --only RycoUITests/TasksTests
node apps/ios/scripts/e2e.ts --only RycoUITests/AutomationsTests --only RycoUITests/NewTaskTests
node apps/ios/scripts/e2e.ts --only RycoUITests/SettingsMoreTests --only RycoUITests/MachineSettingsTests --only RycoUITests/SettingsTests
node apps/ios/scripts/e2e.ts --only RycoUITests/PullRequestsTests/testCapturesATaskFromIt
```

## Questions for the owner

- Should temporary drafts survive closing the app, or should New Task offer temporary chats?
  Keep drafts memory-only and leave creation out of New Task for Expo parity.
- Keep Lock Screen titles hidden and temporary chats out of Hub counts? I recommend both.
- Change device protection or the saved fields? Keep protection until first unlock while
  background writes are needed. Remove prompts, scripts and goals once offline consumers
  can get them separately.
- Should Clear cache keep unsent reviews? Keep them as user-authored drafts.
- May a message wait on the phone during a temporary Hub outage? Keep local queuing with
  a visible status. Dispatch still requires live authorization.
- Offer Continue as thread for side chats? Defer until there is a cross-client decision.
- Should copying a webhook secret work during sharing? I recommend disabling Copy while
  sharing, consistent with hiding the value.
- Carry unattended approval to another project on the same machine? Ask again when the
  project changes. This would need coordination with Expo.
- Mask MCP commands, arguments and URLs that look like tokens? Prefer dedicated secure
  fields for secrets, with a warning and redacted previews for these free-form fields.
