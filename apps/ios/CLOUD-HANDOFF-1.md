# Native iPhone merge train

Branch `ryco/32f65470` started at `a1cd49ac13`. The last code revision is `7b23c3d1ee`.
This report follows it. Remove this file before merging into main.

Git confirmed all six remote tips. The Linux checkout has Bun 1.4.3 and no Xcode, so no Swift
build, UI test, launch measurement or device check below has run here.

## Merge history and verification

Each row records a two-parent merge and the checks after its follow-up fixes.
The columns count passing tests from `bun run --cwd <path> test` in
`packages/mobile-core`, `packages/client-runtime`, `apps/mobile` and `scripts`, in that order.
Each step also runs `bun install --frozen-lockfile`, `bun run check` and
`bun run --cwd packages/mobile-core generate:swift` after regenerating the bridge.

| Source    | Merge     | Core                      | Runtime | Expo            | Scripts        | Check | Generated files rewritten |
| --------- | --------- | ------------------------- | ------- | --------------- | -------------- | ----- | ------------------------- |
| temporary | 35acb1592 | 3683 + 1 retry, 1 skipped | 6362    | 1810, 9 skipped | 560, 4 skipped | 13/13 | 0                         |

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

## Unbuilt Swift

Start with the composer height at the largest text size, Keep from the banner and menu,
and the title and draft checks in TemporaryChatTests.

These 23 files include imported changes, manually resolved files and generated contracts.

```text
apps/ios/App/Composer/ComposerModel.swift
apps/ios/App/Composer/ComposerView.swift
apps/ios/App/Composer/Editor/ComposerEditor.swift
apps/ios/App/Connection/MachineAccessScreen.swift
apps/ios/App/Platform/BuildConfiguration.swift
apps/ios/App/Review/DiffScreen.swift
apps/ios/App/RycoApp.swift
apps/ios/App/Schedules/ScheduleEditorScreen.swift
apps/ios/App/Search/SearchScreen.swift
apps/ios/App/Support/ShareSheet.swift
apps/ios/App/Thread/Extras/ThreadViewer.swift
apps/ios/App/Thread/Header/ThreadBanners.swift
apps/ios/App/Thread/Header/ThreadHeader.swift
apps/ios/App/Thread/Rows/MessageRow.swift
apps/ios/App/Thread/ThreadScreen.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/AutomationsContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ComposerContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/SearchContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ThreadContract.swift
apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Core/RycoCore.swift
apps/ios/UITests/AutomationsTests.swift
apps/ios/UITests/ScratchNode.swift
apps/ios/UITests/Thread/TemporaryChatTests.swift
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
