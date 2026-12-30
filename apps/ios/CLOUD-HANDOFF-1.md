# Native iPhone merge train

Branch `ryco/32f65470` started at `a1cd49ac13`. The last code revision is `82e185f743`.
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

## Unbuilt Swift

Start with the composer height at the largest text size, Keep from the banner and menu,
and the title and draft checks in TemporaryChatTests.
For saved lists, check that the tabs appear independently of list loading and the first
rows show up without a second subscription. Verify the offline and deleted-chat messages.
For diffs, share a patch, cancel, then share again. Check the file is removed after
dismissal, including a relaunch after interruption. Check a line comment remains a draft.

These 57 files include imported changes, manually resolved files and generated contracts.

```text
apps/ios/App/Chats/ChatsList.swift
apps/ios/App/Composer/ComposerModel.swift
apps/ios/App/Composer/ComposerView.swift
apps/ios/App/Composer/Editor/ComposerEditor.swift
apps/ios/App/Connection/MachineAccessScreen.swift
apps/ios/App/Navigation/RootTabs.swift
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
apps/ios/App/RycoApp.swift
apps/ios/App/Schedules/ScheduleEditorScreen.swift
apps/ios/App/Search/SearchScreen.swift
apps/ios/App/Support/LaunchMark.swift
apps/ios/App/Support/ShareSheet.swift
apps/ios/App/Thread/Extras/ThreadViewer.swift
apps/ios/App/Thread/Header/ThreadBanners.swift
apps/ios/App/Thread/Header/ThreadHeader.swift
apps/ios/App/Thread/Rows/MessageRow.swift
apps/ios/App/Thread/ThreadScreen.swift
apps/ios/Packages/RycoPlatform/Sources/RycoPlatform/Storage/AppDatabases.swift
apps/ios/Packages/RycoPlatform/Sources/RycoPlatform/Storage/SQLiteDatabase.swift
apps/ios/Packages/RycoPlatform/Tests/RycoPlatformTests/StorageTests.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/AutomationsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ComposerContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/PullRequestsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ReviewContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/SearchContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/SettingsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ThreadContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Core/RycoCore.swift
apps/ios/Tests/DiffViewTests.swift
apps/ios/UITests/AutomationsTests.swift
apps/ios/UITests/ForgeTestCase.swift
apps/ios/UITests/HomeTestCase.swift
apps/ios/UITests/PullRequestDiffTests.swift
apps/ios/UITests/PullRequestsTests.swift
apps/ios/UITests/ReviewTests.swift
apps/ios/UITests/SavedListsTests.swift
apps/ios/UITests/ScratchNode.swift
apps/ios/UITests/Thread/TemporaryChatTests.swift
apps/ios/UITests/WorkGroupsTests.swift
```

## Mac verification

Use Xcode 27, XcodeGen, the pinned Bun and a Bash shell at the repository root.
The E2E runner borrows its simulator through `apps/ios/scripts/simulator.ts`.

```bash
bun install --frozen-lockfile
bash apps/ios/scripts/generate.sh
bash apps/ios/scripts/test-runtime.sh
node apps/ios/scripts/e2e.ts --only RycoUITests/TemporaryChatTests --only RycoUITests/ShellTests
node apps/ios/scripts/e2e.ts
```

## Owner decisions still open

- Keep creation of temporary chats out of New Task for Expo parity.
- Default to hiding chat titles on the Lock Screen and exclude temporary chats from Hub counts.
- Keep device protection until first unlock for now. Review stronger protection alongside
  background writes. Prefer removing prompts, scripts and goals from the saved list once
  offline consumers have a separate way to read them.

### Cold launch

In a Mac-only test change, extend the ordinary control in
`TemporaryChatTests.testWritesNothingOfItDown`. Verify the title and draft are on disk,
the sent message is visible in the conversation but absent from the saved list, and no
temporary title, draft or message is on disk. Do not expect the saved list to hold messages.

```bash
swift test --package-path apps/ios/Packages/RycoPlatform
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

Keep unsent reviews when clearing cache. They are user-authored drafts.
