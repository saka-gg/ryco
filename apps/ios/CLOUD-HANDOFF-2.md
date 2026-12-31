# Native iPhone app · Agent 2

Branch `ios-native/cloud-2` starts at `a1cd49ac13` on `origin/ryco/32f65470`. No merges. The last code or test commit is `a05c156a0e27`. Run `git rev-parse ios-native/cloud-2` for the tip including this note. Remove this note before merging to main.

## Work in order

1. `65cc17595` and `4da418b87` added English and German catalogs, live tab, route and VoiceOver text, startup defaults, machine details, pairing, access and shared controls. A language change keeps a pending pairing in place without contacting the machine. The generated defaults use the device language before the first core snapshot. The licence title comes through the route title.
2. `724122577` passes the Hub account, machine, revocation and verification text to Swift. The shared runtime still determines status, access and tone.
3. `db3b96950` translates Search, Usage and Statistics. Quota and reset results can be shown again in another language without requesting another reset.
4. `91df10e65` translates project copies, moves between machines and terminal history. `66aeb9feb` fills in German permission and widget strings. The widget and system dialogs need Apple's string catalogs because they run outside the core. Existing Files, remote, Voice and Share catalogs remain in use.
5. `668cad18e` starts Projects with access, location and agent instructions. Expo now re-exports these three models from mobile-core. `e10144fff` registers the translated phone models for lint and describes the catalogs in `docs/i18n.md`.
6. `513a2b6a5` keeps the full mobile Usage catalog out of the web chat bundle by sharing only the five quota labels it needs.
7. `134354848` moved the remaining section and checkout models. `ff71c6842` added workspace usage, archive, restore and deletion review. `439efd908` added Git and project actions. `e6bff2ae4` added machine defaults and account links. Expo imports the moved logic and keeps its existing first-account suggestions. Native preserves explicit unlinks. The shared runtime gained catalogs and optional translated workspace facts. Its web and desktop defaults are unchanged.
8. `fd6aa1ab3` and `3ccb8eade` added repository cloning, tracking, cancellation and resuming an accepted import.
9. `787af7d97`, `4cdfcf4ae`, `87aaead28` and `4b5ed39f0` added the shared project explorer, issues, workflow runs and Jira work items.
10. `8df9357cb` added workspace content search. `c635c75fb` and `577ae6fbd` added guarded file editing. The SVG and HTML preview below is design only.
11. `2a8bffa08` moved the search chips into the catalogs. `6ee205e09` checks the action, checkout, project and live session before applying an archive or restore. The shared workspace action gained an optional callback before apply. Only the native core uses it. `1c33d54ae` stops a cancelled clone or one started on an earlier connection before sending it. `5f359998d` withholds the task link if the owner loses access while waiting.
12. `a05c156a0` finishes the delayed replacement filename search in the existing browser test. The next test starts with no pending call to its mock. Production search timing is unchanged.

No merge conflicts. No changes to the connection or hosted Hub policy directories. No changes to shared test timing, storage, the web phone layout, or the Expo screen flow. Web and Expo callers that omit a translator keep English. The Expo transfer preflight still resolves to a string or null. Native holds a reader for the same result. The translation registry accepts app and mobile-core source paths only. Shared client-runtime translations are covered by catalog and helper tests.

### Project settings for the Mac

Open the project's settings for its exact machine and project ID. Subscribe to `projects.settings` with both drafts null. Show the machine under the project name and the single `unavailable` reason when present. Put the editable project folder above a multiline agent-instructions field. Use the supplied character limit, counter and tone. Keep the saved value at the start of each edit as `previous` and the current input as `draft`. Keep both in the view while the topic changes. Revert discards only that edit.

Ask the question in `confirmFolder` before `projects.changeRoot`. Send `projects.saveInstructions` only for an intentional save. Each command takes the two IDs and that field's previous value and draft. Keep input on failure or conflict. Show the current value for comparison and allow a fresh edit. The core compares against its latest accepted shell before dispatch. Metadata writes include the shell’s update timestamp for the server to check when available. The folder command changes the project path and leaves the files in place.

Follow `groups` in order. Select a checkout by both IDs. Each eligible copy target carries the parameters to open Copy Project. Rename in place. Ask before removing a custom image and echo its revision. For project removal echo the whole `removal.chats` value from the alert. The opaque revision covers the precise chat set. The machine also checks the actual IDs before deleting.

- Hold `projectWorkspaces.section` throughout review. Show the total, partial measurements, Measure again and the actions each row offers. `reviewDelete` opens the sheet from `review`. Show the effect, branch, loss details, summary, blockers and chat count. Toggling conversation deletion refreshes the preview. Offer confirmation only when present. If there is a second question, send `confirmedLoss` only after that alert. Echo the preview token. Keep failures in the sheet and use `retryReview` for a new preview.
- Read `projectToolsSettings.page` for Repository and Actions. Show Git initialization only where offered. Show remote choices when automatic selection is available. Pass the previous preference, with null for automatic. Keep the browser link separate. For actions, display icon, command and setup badge. Capture the checkout path and previous action when opening `editor`. Keep drafts on failure. Ask the removal question before deleting. Native labels and links omit credentials, query and fragment.
- Open `projectNodeSettings.defaults` and `link` in the owner sections only. Increment `attempt` to retry. Use the panel revision for edits and model search. Confirm Jira unlinking. Keep drafts on failure. The core rereads account links before writing. Atlassian has no atomic comparison here, so a concurrent write can still land between calls. Recommend a server revision check.

### Cloning for the Mac

Open `projectClone.form` from Add Project for the selected machine, with an empty URL and null parent. The machine’s preferred folder takes priority over an inferred home. Reuse `projects.browse` for Change. Show the final path, any unavailable or validation message, and the supplied action. Keep the URL in the input only. Never log the draft or persist it. Submit `start` with that machine, URL and the exact parent and destination displayed. Mark a tracking failure as already started. Do not retry a clone automatically.

Replace the sheet with Copy Project using the returned environment, project and copy IDs and null target and resume IDs. Progress continues in the existing copy manager. Done dismisses cancellation. Resume follows the accepted import. Expo uses the moved directory, draft, button and input models. A draft cannot name a parent directory as its repository folder.

### The project page for the Mac

Open `projectExplorer.page` with both IDs. Use its action and tabs in order. Only subscribe to visible content. The tab topics accept `attempt` for pull-to-refresh. Increment it to ask again. Each write echoes the revision actually reviewed, plus the key, issue number or run ID where requested. Keep drafts on a failed or stale write. The core drops late replies after a change of folder or connection. The issue feed is shared between list and detail.

- `projectIssues.list` starts with state open, empty query and searchAll false. Reset expansion when text or filter changes. Open `detail` by row number. Use the existing pull request route for linked changes. Subscribe to `newIssue` for metadata and keep the draft in the view while editing. Lock it while sending. Apply a successful polish result to that draft and open the number returned by create. Only show Comment and Add to Tasks when supplied. Open an existing task page only for a non-null returned ID.
- `projectWorkflows.list` opens `detail` by run ID. Keep expanded jobs in the view. Active runs refresh every 15 seconds in the foreground. Show `log` for one run and job while visible, including tones, the first-error jump and truncation. Send the reviewed job ID for a single rerun and null for all failed jobs. Show the returned notice. No log persistence.
- `projectWorkItems.list` uses the same initial filter and search behavior. Open `detail` by the normalized key. Show the header, fields and rows in order. Use the supplied web links. Confirm a transition with the supplied question. Echo the displayed key and revision for comment, transition and Add to Tasks. Keep server names and status text as received.

Expo imports all three tab models plus the common tab, problem, permission and issue-to-task helpers. The new core actions reuse the existing task writer. No task, pull request or connection implementation changed.

### Find in files for the Mac

Hold `fileSearch.page` with the machine and exactly one chat or project ID. The other is null. Send the unchanged input to `query` and both switches to `options`. Draw each file header, then the line number and runs, highlighting runs marked match. Open a match in `files.file` with its existing scope, relative path and one-based line as a string. At the end call `more` only when offered. A timed-out empty page waits for a Keep searching tap. Call `retry` for a failed page. Preserve the active input during a reconnect to the same folder. Close the subscription to release the search and results.

Expo and native share grouping, text spans, messages and the existing search controller. Native discards invalid paths and hides server diagnostics. No query or result goes into persistent storage.

### Editing a file for the Mac

Open `fileEditor.page` for exactly one chat or project, with the canonical relative path, machine and a unique stable editor ID. Keep that subscription while the editor is presented, including confirmations and comparisons. Start a plain monospace field from the first editable `draft`. Disable smart punctuation and autocorrect. Keep local text and selection through updates. Apply a new seed only after the first read or a confirmed reload. A hidden or revoked editor must obscure its contents. Close it and release all text if the machine is forgotten.

Send `edit` with that revision, increasing sequence and the full text. Coalesce keystrokes while preserving the newest local value. Ignore older echoes. Send `save` with the latest sequence and text even if the last edit has not arrived yet. Never close while a save is pending. Acknowledgment covers only the submitted text. Dismiss after success only when the sequence still matches and nothing remains dirty.

The core checks the live machine, method access, worktree, file version, byte size including the original BOM and line endings, and the phone’s character limit. A mixed-ending file stays read-only. The server has no separate file-write capability bit. A watch is optional. Its notices and `refresh` compare the disk version without resetting the editor. On conflict, show the disk copy when available beside the draft and keep Copy my edits available. Never force a write. Use the supplied discard question before leaving or reloading a dirty buffer. Echo the exact token for `reload`. A failed read or further typing invalidates replacement.

No editor text is stored on disk by the phone. Cache clearing drops the comparison and preserves the open draft. Forgetting the machine clears the entire session. The existing device purge now distinguishes those two events. Other consumers retain their cleanup behavior. Expo imports the moved model and keeps the original fallback for machine errors.

### SVG and HTML previews · design only

Keep the existing source reader available. Offer Preview and Source when a bounded, successful text read classifies the file as SVG or HTML. Use the machine, workspace, relative path and version to identify the preview. Invalidate it on a change, loss of access, sharing restrictions or leaving the viewer. Keep the last source position. Show a localized failure with a route back to Source if rendering fails. Treat the workspace as untrusted throughout.

- **SVG** should render as an image. Use a static decoder with explicit size, pixel and complexity limits. Disable external resource resolution and script execution. Reject unsupported active content, external references, embedded foreign documents and unsafe expansion. Scale to fit, with zoom and an accessible file name. Preserve transparency on a neutral background in either appearance. Keep Source as the fallback for malformed, oversized or unsupported input.
- **HTML** should use the existing workspace-specific `buildSandboxedHtmlDocument` in `features/thread/model/htmlPreview.ts`. After the Thread merge, share that tested helper and `isAllowedHtmlPreviewNavigation` with Files. Embed the escaped document exactly once inside the empty-sandbox srcdoc frame. Keep the inherited content security policy that denies all fetches by default and permits only inline styles and data images. Supply no base URL, local file grants, injected scripts, message handlers or chat commands. The interactive page viewer has additional privileges and must stay separate.
- On the Mac use a nonpersistent WKWebView with JavaScript, windows, downloads, file access and external navigation disabled. Permit only the wrapper and its internal frame load. Block network and custom-scheme requests, redirects, file links, popup and external browser handoff. Destroy the view and its state on dismissal or loss of scope. A content process failure falls back to Source.
- Require the existing document tests and `PageViewTests` to stay green. Add device-level checks for an escaped attribute, passive image and CSS loads, scripts, form submission, storage, top navigation, refresh, nested frames, popup and bridge requests. Assert zero external traffic and no ambient file access. Cover malformed SVG, oversize and decoder failure, source switching, rotation, dark appearance and VoiceOver. No new renderer has been implemented or verified.

### Remaining work and decisions

- No report of the six merges yet. Keep the restricted areas untouched. Reconcile this branch with integration when notified. Search still shows task and pull request subtitles from those features. Thread can pass a translator to the shared move refusal helper after its merge. Server, provider and runtime error details, host freeze notices and some direct connection descriptions can still be in the source language. Standalone design previews retain English defaults.
- Review waits for the reported merge of `pr-diff`. Merge the updated integration branch here before editing Review. No new SwiftUI screen was written.
- Browserless Hub sign-in needs a separate authentication review. Reuse Expo's shared account flow, including challenge handling, cancellation, session installation, secure storage and sign-out. Keep credentials out of topic snapshots, saved lists and logs. A native passkey prompt also needs the associated domain entitlement and a matching Hub association. Keep browser sign-in until reviewed.
- Should saved project instructions and scripts be cached on the phone? Recommend no additional persistence pending the owner's file protection decision. Should the project page expose scripts? Recommend a link to the existing actions screen. No decision was implemented.

## Part B checks on Linux

- Settings passed `bun run --cwd packages/mobile-core test -- src/features/projects src/features/projectToolsSettings src/features/projectNodeSettings src/features/projectWorkspaces test/swiftContract.test.ts --maxWorkers=2` with 79 passed and one skipped. `bun run --cwd packages/client-runtime test -- src/projectSettings` passed 56, `bun run --cwd apps/mobile test -- src/features/projects` passed eight, and `bun run --cwd scripts test -- oxlint-plugin/translatedFiles.test.ts` passed three. Both mobile typechecks passed. Swift generation after commit reported 37 files and no changes. Verify the generated removal scope in ProjectScreen on Mac.

- Cloning passed `bun run --cwd packages/mobile-core test -- src/features/projectCopy src/features/projectClone test/swiftContract.test.ts --maxWorkers=2` with 51 passed and one skipped, including 15 clone tests and 17 copy tests. The Expo add-project model passed four tests. Both mobile typechecks and `bun run i18n:check` passed. Swift generation produced 38 files.

- The project page passed `bun run --cwd packages/mobile-core test -- src/features/projectExplorer src/features/projectIssues src/features/projectWorkflows src/features/projectWorkItems test/swiftContract.test.ts --maxWorkers=2` with 48 passed and one skipped, and `bun run --cwd apps/mobile test -- src/features/projectExplorer` with 58 passed. Both mobile typechecks, German completeness and the three translated-files checks passed. Web build and bundle checks passed again at 807.3 KiB for the chat route. Initial `bun run check` caught formatting in workflow runs during edits. The file was formatted before rerunning. The new Jira cancellation test initially reported `expected "vi.fn()" to be called once, but got 0 times`. It now waits for the actual list request instead of a view update. All 12 Jira tests passed on repeat.

- `bun run --cwd packages/mobile-core test -- src/features/fileSearch src/features/files test/swiftContract.test.ts --maxWorkers=2` passed 65 tests with one skipped. All 11 search bridge cases passed, including purge, a changed worktree and late replies. `bun run --cwd apps/mobile test -- src/features/files` passed 60 and `bun run --cwd packages/client-runtime test -- src/state/files/contentSearch.test.ts` passed 20. Both mobile typechecks passed. Swift generation produced 43 files.

- `bun run --cwd packages/mobile-core test -- src/features/fileEditor src/features/fileSearch src/features/files test/swiftContract.test.ts src/persistence/savedContent.test.ts src/persistence/environmentDevicePurge.test.ts --maxWorkers=2` passed 101 with one skipped. Two new purge checks first retained a draft during an incomplete edit to the cleanup hook. All 21 editor bridge tests then passed, including cache clearing, forgetting a machine, role loss and concurrent typing. The Expo Files suite passed 60 and the translated-files checks passed three.
- `bun run --cwd packages/mobile-core test -- src/features/thread/model/htmlPreview.test.ts src/features/thread/model/htmlRenderDocument.test.ts --maxWorkers=1` passed 55 existing tests. The sandboxed workspace document is distinct from an interactive page. No WKWebView test ran.
- After committing the editor, `bun run --cwd packages/mobile-core generate:swift` reported 44 files, zero written and zero removed. `bun run i18n:check` reported German complete. `bun run --cwd packages/mobile-core build` produced a 4,507 KB bundle, 1,389 KB compressed.

### Final review

The first Part B run of `check:changed` reported `ryco(no-untranslated-text)` on the Expo whole-word chip. I stopped that run during typechecking, cataloged both symbols, and reran lint and the German check. The chip labels stay Aa and ab.

Seven new tests reproduced the issues found in review. Four mismatched archive previews each called apply once. A clone went through on a replaced shell and a cancelled clone resolved. A task returned the ID `linked` after loss of ownership. After the fixes, `bun run --cwd packages/mobile-core test -- src/features/projectWorkspaces src/features/projectIssues src/features/projectClone src/features/projectExplorer src/features/projectWorkItems --maxWorkers=2` passed 56 tests. `bun run --cwd packages/client-runtime test -- src/projectSettings/workspaceActions.test.ts` passed three. Both package typechecks passed.

The last `RYCO_WEB_SOURCEMAP=hidden bun run --cwd apps/web build` and `bun run perf:bundle-budget` passed. Boot measured 526.7 of 527.6 KiB gzip, chat 807.4 of 808.5 KiB gzip. All forbidden-module checks passed. The mobile-core build produced 4,508 KB, 1,389 KB compressed. The Swift generator checked 44 files without changes.

### Affected packages

`bun run check:changed --base b26f205944 --tests=affected` covered the 127 files changed since the initial push of `b26f205944`. The earlier language changes were checked separately from the integration base. This run used a clean environment with signing disabled for fixture commits, the Linux child subreaper, a subshell with umask 0027, one package at a time and the worker override set to three. No timeout or budget changed. It returned exit 1. Formatting passed on 11,075 files. Lint reported zero errors and 1,145 warnings. The cast check passed with one package below baseline. All 13 typechecks passed.

- Client runtime passed 6,363 tests. Expo passed 1,798 with nine skipped, including all 47 compiler checks in 143.5 seconds. Scripts passed 560 with four skipped.
- Mobile core passed 3,830 with one skipped and one failure. In `src/features/files/files.test.ts:155`, the file browser expected one search call and got two. The preceding cancellation test left a debounced replacement pending on the shared mock. `bun run --cwd packages/mobile-core test -- src/features/files/files.test.ts --maxWorkers=1` passed 34 before and 34 after adding the assertion on the second request and clearing it.
- Desktop passed 1,908, skipped 28 and failed one. The fake driver's mid-action crash test in `src/cuaDriverHost.lifecycle.test.ts:609` reported `Computer request timed out` after 300 ms.
- Web passed 6,262 with one skipped. Three cases timed out at 5,000 ms and two Markdown streaming cases at 15,000 ms.
- Server passed 14,763 and skipped 75. The file-mode case passed under the subshell mask.

Each failed desktop and web file ran separately with one worker and the original timeouts. `bun run --cwd apps/desktop test -- src/cuaDriverHost.lifecycle.test.ts --maxWorkers=1` passed 80. The following used `bun run --cwd apps/web test -- <file> --maxWorkers=1`.

- `src/hostedHub/capabilityEnvironment.test.ts` passed 11.
- `src/hostedHub/nodeRouteRestore.integration.test.ts` timed out at 5,000 ms on the first isolated run. Both tests passed on the second.
- `src/lib/threadDetailPrewarm.test.ts` passed eight.
- `src/markdown-blocks.test.tsx` passed 92.

After the test fix, `bun run check:changed --base 5f359998d --tests=affected` exited 0 with the worker override set to two. All 13 typechecks, formatting, lint and cast checks passed. The two affected suites ran in full. Mobile core passed 3,831 with one skipped across 341 test files. Expo passed 1,798 with nine skipped. The seven-package run was not repeated as a whole. All previously failing cases passed on the reruns above.

## Earlier verification on Linux

The pinned Bun 1.4.3 installed with `bun install --frozen-lockfile`. `bun run i18n:check` reported German complete. `bun run --cwd packages/mobile-core build` produced a 4,346 KB bundle, 1,338 KB compressed. After the commits, `bun run --cwd packages/mobile-core generate:swift` reported 34 files, 0 written, 0 removed.

Focused tests used `bun run --cwd packages/mobile-core test -- src/features/<feature>`. Counts overlap the package runs.

| Area                                             | Result                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Connection including navigation language changes | 107 passed                                                                                                          |
| Hub                                              | 257 passed. One account remained in `starting` during the check. That test passed alone and in the full suite.      |
| Search and Usage                                 | 83 passed. After shared selector changes, 59 Usage, 25 client-runtime and 17 Expo statistics tests passed.          |
| Project transfers and terminal                   | 145 passed. The transfer API regression check brought the focused continue-elsewhere run to 16 passing tests.       |
| Projects                                         | 20 passed, including read-only machines, disconnection, changed values, clear, length limits and German validation. |
| Outside the app                                  | Five string catalogs parsed. All 82 entries have German text.                                                       |

### Repository checks and reruns

- `bun run check` passed. All 10,996 files formatted, zero lint errors, 1,140 warnings and all 13 typecheck tasks passed. An early check caught a preflight return type change, since fixed and tested. This installation could not resolve the terminal fixture's `@xterm/headless` types from the iOS directory. I linked the already installed server dependency into ignored `apps/ios/node_modules/@xterm/headless` for the checks. No change to the manifest or lockfile. A fresh isolated install may need the same local link.
- `RYCO_WEB_SOURCEMAP=hidden bun run --cwd apps/web build` and `bun run perf:bundle-budget` passed after shrinking chat from 809.6 to 807.3 KiB gzip, under the unchanged 808.5 KiB limit. All forbidden-module checks passed.
- `bun run --cwd scripts test` first reported `expected true to be false` for the grandchild process in `perf/serverLifecycle.test.ts`, also when run alone. This container retained the exited process as a zombie. The unmodified suite ran under a Linux child subreaper with one worker and passed 560 tests, four skipped.
- `bun run --cwd packages/mobile-core test -- --maxWorkers=2` passed 3,678 tests, one skipped, across all 326 files. The final targeted runs also covered the two additional Projects cases and the Usage defaults.
- `bun run --cwd packages/client-runtime test -- --maxWorkers=2` first reported missing German reset labels during edits. The six catalog checks passed after the catalogs were complete. The subsequent full run via `check:changed` passed 6,362 tests in 451 files.
- `bun run --cwd apps/mobile test -- --maxWorkers=2` timed out in the 240,000 ms React Compiler coverage hook, as did a file-only attempt while other suites were active. The full Expo run under `check:changed` then passed 1,805 tests with nine skipped. All 47 compiler checks passed in 223.4 seconds with the original timeout.
- `bun run check:changed --base a1cd49ac13` compares with the assigned integration tip. The default comparison with main would include the rest of the integration branch. Git signing was disabled for fixture commits through the requested environment variables. The combined command returned exit 1 in web and server. Desktop passed 1,909 tests with 28 skipped. Web finished with 6,254 passes, one skip and 13 failures. Twelve timed out at five or fifteen seconds. A Hub-linked pairing assertion after a timeout reported one unexpected mock call. Repeating each file separately with `bun run --cwd apps/web test -- <file> --maxWorkers=1` passed every case with no changes to the tests.
  - `src/environments/runtime/service.addSavedEnvironment.test.ts` passed 40.
  - `src/components/chat/MessagesTimeline.test.tsx` passed 23.
  - `src/lib/threadDetailPrewarm.test.ts` passed eight.
  - `src/markdown-blocks.test.tsx` passed 92.
- Server passed 14,762 tests, skipped 75 and failed one. `src/mcp/nativeConfig/guardedJsonDocument.test.ts` expected file mode `0640` and got `0600` under this machine's `0077` mask, including in isolation. All three passed with `(umask 0027; bun run --cwd apps/server test -- src/mcp/nativeConfig/guardedJsonDocument.test.ts --maxWorkers=1)`. The subshell leaves the machine's mask intact. The implementation and test are unchanged from main. Recommend checking mode preservation under a restrictive mask in a separate server change.
- All six groups of tests that read the repository from disk passed, with 905 tests passed and 34 skipped. They overlap the totals above. The full combined command was not repeated after the isolated reruns.

## Unbuilt Swift

`xcodebuild` is unavailable here. A Swift tree-sitter parse found no syntax errors in all 48 changed files. Static checks matched both generated startup initializers against all 83 connection and 18 navigation fields, plus the 13 design labels. Check startup and language switching first, then the Hub test fixture and shared component defaults. Paths below are relative to `apps/ios`.

- `App/AppModel.swift`
- `App/Connection/AddDeviceSheet.swift`
- `App/Connection/AddMachineScreen.swift`
- `App/Connection/MachineAccessScreen.swift`
- `App/Connection/MachineEditors.swift`
- `App/Connection/MachineParts.swift`
- `App/Connection/MachineScreen.swift`
- `App/Connection/MachinesScreen.swift`
- `App/Connection/PairingScanner.swift`
- `App/Hub/HubMachineScreen.swift`
- `App/Navigation/AppRoute.swift`
- `App/Navigation/HardwareKeyboard.swift`
- `App/Navigation/RootTabs.swift`
- `App/Navigation/StageView.swift`
- `App/NodeSecurity/NodeSecurityScreen.swift`
- `App/NodeSecurity/NodeVerificationScreen.swift`
- `App/RootView.swift`
- `App/Support/CoreCommands.swift`
- `App/Support/CoreNotices.swift`
- `App/Support/TopicReader.swift`
- `App/Usage/UsageCharts.swift`
- `App/Usage/UsageScreen.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoControls.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoListSection.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoMachines.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoPresentations.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoQRCode.swift`
- `Packages/RycoDesign/Sources/RycoDesign/Components/RycoTrust.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/BridgeContracts.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ConnectionContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/FileEditorContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/FileSearchContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/HubContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/NavigationContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectCloneContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectExplorerContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectIssuesContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectNodeSettingsContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectToolsSettingsContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectWorkItemsContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectWorkflowsContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectWorkspacesContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/ProjectsContract.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/StartupTexts.swift`
- `Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated/UsageContract.swift`
- `Tests/HubTypesTests.swift`
- `Widgets/AgentWidget.swift`
- `Widgets/UsageWidget.swift`

## Mac verification

Use Xcode 27 with XcodeGen. From the repository root in Bash, with the simulator pool available, run

```sh
xcodebuild -version
bun install --frozen-lockfile
bun run --cwd packages/mobile-core generate:swift
bash apps/ios/scripts/generate.sh
source apps/ios/scripts/env.sh
apps/ios/scripts/test-runtime.sh
swift test --package-path apps/ios/Packages/RycoDesign
apps/ios/scripts/run.sh --build-only
node apps/ios/scripts/e2e.ts
```

Check live switching between German and English on a pairing confirmation and machine list, the startup failure screen, tab and machine VoiceOver names, search clearing, Hub verification, Usage labels, permissions and widgets. Check both appearances and the largest accessibility text size with seven machines and sixty chats. Use an authorized test setup for Hub checks. No simulator, device, Xcode or Swift package test ran here.
