# The native iPhone app

`apps/ios` is the iPhone app in SwiftUI. It is meant to replace `apps/mobile`, the Expo app, which
stays and keeps working until this one does everything it does. Read this before you add a screen.

## The idea

The app is two programs in one process:

- **The core**, `packages/mobile-core`: TypeScript, without a UI. It runs the shared client runtime
  (`packages/client-runtime`) that the web, desktop and Expo clients run: pairing, credentials,
  sockets, synchronization, the stores. It runs in JavaScriptCore on a thread of its own.
- **The app**, `apps/ios`: Swift. It shows what the core tells it to and sends back what the person
  did.

They talk over **the bridge**. The dividing line:

| TypeScript decides                                           | Swift owns                              |
| ------------------------------------------------------------ | --------------------------------------- |
| what is shown: which rows, their order, labels, empty states | how it looks, layout, animation         |
| what an action does and whether it is allowed                | gestures, text input, focus, navigation |
| connections, authorization, synchronization                  | the platform: Keychain, network, camera |

If you are about to write an `if` in Swift about threads, machines or permissions, the answer belongs
in the topic's state instead. The rules in "Hosted Hub and PWA Boundaries" of the root `AGENTS.md`
apply: no authentication, relay, synchronization or mutation-readiness rule is written a second time
in Swift, and none is written in `packages/mobile-core` either. That package composes the runtime and
shapes its state for the screen.

```
SwiftUI view ── reads ──> TopicStore ◄── snapshot, deltas ── bridge server ◄── feature ◄── stores
     │                                                                             ▲          ▲
     └── await core.run(Command) ─────────────────────────────> feature handler ───┘          │
                                                                                  packages/client-runtime
     Keychain, storage, URLSession, network path, timers ◄──────── host functions and services ┘
```

## Where things are

```
apps/ios/
  project.yml              the Xcode project (XcodeGen); Ryco.xcodeproj is generated and ignored
  Config/                  one xcconfig per variant, and Local.xcconfig for this machine
  App/                     the app target: AppModel, RootView, one directory per feature area
    <Area>/                  <Area>Routes.swift and the area's screens
    Navigation/              Router, the tab bar, stacks and sheets, RouteRegistry
    Notifications/           alerts and taps on them
    Outside/                 quick actions, Shortcuts, and taking what was shared
    Platform/                RycoPlatform behind the protocols the core asks for
    Support/                 views every feature uses (TopicReader)
  NotificationService/     the extension that opens the alerts the Hub sends
  Widgets/                 the extension with the Live Activity and the widgets
  RycoShare/               the share extension
  Tests/                   unit tests inside the app: routes and navigation
  UITests/                 XCUITest, run by scripts/e2e.ts
  scripts/                 generate, run, test, lend out simulators
  Packages/RycoDesign/     colors, type, components, the gallery; see its README
  Packages/RycoPlatform/   Keychain, SQLite, Secure Enclave, lifecycle, sign-in, in plain Swift;
                           its product RycoPush is what the app shares with the notification
                           extension, RycoGlance what it shares with the widgets, and RycoHandOver
                           what the share sheet and Shortcuts hand to the app
  Packages/RycoTerminal/   the terminal: an engine that reads output as xterm.js does, and its view
  Packages/RycoRuntime/    the JavaScript host and the Swift side of the bridge
    Contract/Generated/      Swift types of every topic and command; never edited by hand
    Contract/                the protocols those types conform to, KeyedList
    Core/                    RycoCore (commands, subscriptions, restart), TopicStore
    Host/                    JavaScriptCore, its thread, fetch, WebSocket, timers, log
    Services/                protocols for platform services, in-memory implementations

packages/mobile-core/
  src/bridge/              how a contract is declared, implemented and served; deltas
  src/contract.ts          every feature's contract, one line each
  src/features.ts          every feature's handlers, one line each
  src/features/<name>/     contract.ts, feature.ts and model/ (plain functions and their tests)
  src/runtime.ts           composes the client runtime
  src/host/                what the native host must provide, and the polyfills on top of it
  scripts/                 build.ts (the bundle), generate-swift.ts
  test/support/fakeHost.ts the whole core in Node against a fake app
```

`apps/mobile` imports the models that moved here (`@ryco/mobile-core/features/...`). When a screen
needs logic that still lives in `apps/mobile/src` and has no React in it, **move** it and change the
Expo app's import. Do not copy it. What React, React Native or Expo touches stays behind as a thin
binding. Logic the web needs too goes to `packages/client-runtime`.

## The bridge

One TypeScript declaration per feature is the only source. `scripts/generate-swift.ts` writes the
Swift types from it. They are generated and not just compared by a test, because writing hundreds of
`Codable` structs by hand is where the mistakes would be made; a test still fails when the checked-in
files are not what the generator writes (`test/swiftContract.test.ts`).

**Names.** Every topic and command belongs to a feature. Its wire name is `<feature>.<key>`, its Swift
type `<Feature><Key>Topic` or `<Feature><Key>Command`. A nested type is `<Feature><Identifier>`, or
without an `identifier` its place: `NotesListTopicStatePhase`. One feature is one directory and one
generated file. All files share one Swift module, so the generator refuses two types of one name, also
across features. After merging a branch with another feature, run it again. Name what a screen mentions with
an `identifier`: the name by place changes when the field moves.

**What Swift cannot say.** The generator refuses it with a sentence that names the place: a literal
without a letter or digit (`"+"`), two names that differ only in punctuation (`"a-b"` and `"aB"`), a field
that may be missing _and_ null (`optionalKey(NullOr(x))`), rows that are no struct with a plain `id`. Cases
called `none`, `some` and `all-cases`, and any name `self`, `init` or `hashValue`, get `Value` behind them (`.noneValue`), because
`.none` on an optional would silently mean nil.

**Topics** are what is on screen. A subscription has parameters and gives:

- `state`: a small struct, sent whole when it changes.
- `lists`: keyed rows. Everything that can grow belongs here. Rows need a stable `id`.

The first message is a snapshot. After it come deltas, at most one per 16 ms:

- `upsert` rows that are new or changed, whole
- `append` text to a field declared `appendable`; streamed text travels this way
- `splice` the order: `{at, remove, insert: [ids]}`

They are applied in that order, and a row no order names any more is dropped. The core computes deltas
by comparing values, so a feature never writes one. Rows that are the same object as before cost
almost nothing: keep them identical (`derived` in `bridge/source.ts`).

**Sequence numbers.** Each message of a subscription has `seq`, one more than the last. When the app
sees a gap, or a delta that does not fit its value, it ignores further deltas, sends `resync` and gets
a new snapshot. Views on rows that are in both keep their identity.

**Row ids** are compared by their bytes, as in TypeScript. Swift's `String` calls "é" in one code point
and in two equal, which are two files. Look rows up with `list[id]`, key a dictionary or set of your own by
`RowID`, and do not send a path as the key of a `Schema.Record`. Values are compared the same way, so a
title that only changed its spelling is drawn again: the generated types' `==` uses `ExactText`, and a type
of your own that decides whether something changed should too.

**A topic that fails** is not over. This holds for every topic, and a feature adds nothing for it:

- `read` or `subscribe` throws, or a list holds an id twice: the core logs it and sends `failed`, once
  however many changes follow. A `CommandFailure` passes its sentence on; anything else becomes "Something
  went wrong. Try again."
- The app cannot read a value: the store fails by itself. `failure.detail` and the log name the row by its
  id and the field: `lists.rows["abc"].kind: ...`. The app never guesses or leaves a row out. That includes
  an enum case it does not know, which only a broken core can send: fingerprints cover every literal, so a
  core with a new case does not start in an older app.
- Then either the next change in the core brings a snapshot by itself, or `store.retry()` does. Every retry
  is answered with the value or a new failure; `isRetrying` lasts until then. For values the app cannot
  read, changes ask at most once a second.
- What was shown before stays in `state` and `lists`, though the lists may hold part of a message that
  turned out not to fit.

`TopicReader` shows all of this, so a screen adds nothing: a spinner while loading, the sentence and "Try
again" when there is nothing to show, and both above the content when a failure comes later. The screen's
closure gets the store and the `state`, never nil. Only code that holds a store itself switches over
`store.status` (`loading`, `failed`, `showing`), as `RootView` does, with `TopicFailureView` and
`.topicFailureBanner(store)`. `state == nil` alone does not mean loading: a view that takes it for that shows
a spinner forever.

**Restart.** After `RycoCore.restart()` every open subscription subscribes again by itself; commands in
flight end with `.notRunning`. Nothing the old core still sends is applied from the moment it is stopped,
although its thread may be busy for longer. `ready` carries an `epoch`, new for each JavaScript context, for
hosts that cannot tell cores apart; `RycoCore` gives each its own inbox instead.

What only the app knows and the core acts on for as long as it holds, such as which tab is in front, goes
through `core.keep(command)` instead of `run`. The last one of each type is sent again to every core that
starts later, before the subscriptions, as signals are. Never `keep` a command that acts once.

**Commands** are what the person did: a payload, then a result or an error. A command declares the
failures a caller handles by name; in Swift they are the cases of a typed error, with a sentence that
can be shown. Everything else arrives as `.unexpected`, also a payload with a number JSON cannot hold
(`Double.nan`), which is never sent. Cancelling the Swift task aborts the handler's
`signal`.

**Signals** are what the app reports unasked: `app-phase`, `network-path` and `upload-progress`.
**Services** are what the core asks of the app: storage, secrets, the device key, the client cache, the
sign-in browser, passkeys, background time, attachments (`host/services.ts`).

**Versions.** `BRIDGE_PROTOCOL_VERSION` is the envelope's. What features carry is covered by a
fingerprint per feature: a core whose fingerprints differ from the app's does not start, and the app
says which feature differs. That happens when you load a core from a URL into an older build. A core that
reports no fingerprints does not start either; only the package's own tests, in a debug build, can allow it.

### Add a topic

1. Declare it in `src/features/<name>/contract.ts`. Plain JSON only; dates are ISO strings. Name enums
   and nested structs with `.annotate({ identifier })`, and use `Schema.NullOr` for what may be missing.

   ```ts
   export const notesContract = defineFeature("notes", {
     topics: {
       list: topic({
         params: Schema.Struct({ environmentId: Schema.String }),
         state: Schema.Struct({ loading: Schema.Boolean }),
         lists: { rows: list(Note, { appendable: ["text"] }) },
       }),
     },
     commands: {
       remove: command({ payload: NoteReference, result: Empty, errors: ["offline"] }),
     },
   });
   ```

2. Implement it in `feature.ts`. `read` returns the whole current value; `subscribe` starts what the
   topic needs and calls `onChange` when something may be different. Put the shaping in `model/` as
   plain functions with tests.

   ```ts
   export function notesFeature(core: PhoneCore): Feature {
     return implementFeature(notesContract, {
       topics: {
         list: ({ environmentId }) => ({
           read: () => ({ state: { loading: false }, lists: { rows: rowsOf(environmentId) } }),
           subscribe: notesStore.subscribe,
         }),
       },
       commands: { remove: async ({ noteId }, { signal }) => { ... } },
     });
   }
   ```

3. A new feature adds its line to `src/contract.ts` and `src/features.ts`.
4. `bun run --cwd packages/mobile-core generate:swift`, and commit the result. After a rebase that
   conflicts in a generated file, run it again. An Xcode build fails while the files are out of date.
5. Test it through the bridge with `startFakeHost()`.
6. Show it.

   ```swift
   TopicReader(NotesListTopic(environmentId: id)) { notes, state in
     List(notes.lists.rows.rows) { NoteRow(row: $0) }   // NoteRow reads row.value
   }
   ```

   Read `state` from the closure, not `notes.state`. Pass `KeyedRow` to the row's view and read `value`
   there, not in the list: then only a row that changed is drawn again.

A command is called from a task:

```swift
do {
  try await core.run(NotesRemoveCommand(noteId: id))
} catch .failed(.offline, _) { ... } catch { show(error.message) }
```

### Add a preference

What a person chose for this phone is one JSON object under the key `ryco.preferences`, in the format the
Expo app writes; both apps read it through `src/preferences/preferences.ts`.

1. Add a line to `PREFERENCES` there: the key and how a stored value is read. `Preferences` has it then.

   ```ts
   /** Show finished notes. Unset means on. */
   showsDoneNotes: flag,
   ```

   A value that cannot be read is unset. Write the default where it is read, `?? true`, and never store it.
   Do not rename a key: what is stored under it would be forgotten.

2. Read `core.preferences.getPreferencesSnapshot()` in the topic, with `core.preferences.subscribePreferences`
   among its sources, and change it with `core.preferences.updatePreferences({ showsDoneNotes: false })`.
   Values load right after the core starts. From then on a change is handed to the app's storage before the
   call returns; one made earlier is stored once they are loaded, over the stored one and beside the others.

3. If the preference keeps something private, wrap its line in `privateWhileUnreadable(value, read)`. The app's
   storage can fail to answer, and until it did, `value` holds: conversations are not kept, sharing mode is
   on. Nothing already stored is deleted on the strength of it (`isThreadContentTurnedOff`).

There is one store per core, `core.preferences`. Never make a second: each writes the whole object. Do not
put anything in it that belongs to a machine; forgetting the machine would leave it behind.

**What machines answered** and the next start should show at once goes into the client cache instead
(`src/persistence/`): the SQLite file and tables of the Expo app, bounded, removed with the machine, and only
kept while the preference `rememberThreadContent` is on. Project pictures are there.

**The saved lists** are each machine's projects, checkouts and chats without their messages, one row per machine
and chat. Both apps use `environmentSnapshotPersistence.ts` and its codec; an app only wires it
(`savedContent.ts` in this one). They are kept whatever that preference says, and go with the machine, the
account and "Clear cache".

- They are for showing. They open the lists under the machine as it was last seen, marked offline, and never set
  its readiness: only a live list the connection accepted allows a change.
- The native access gate opens as soon as access is confirmed. Chats shows saved or live rows as they
  arrive and defers its empty state for up to 1.5 s while the file is read. A late read cannot replace
  a machine's live list. The Expo gate keeps its own wait for the saved workspace.
- `RootView` opens the tabs immediately on unlock. The Chats tab owns the list subscription.
  `LaunchMark` records the first workspace and first nonempty list separately.
- Nothing of a temporary chat is saved, nor a pointer to one from another chat, nor the checkout only it used
  (`savableThreads.ts`). A pointer to one this phone never knew as temporary cannot be told from any other and
  stays, as an id. That is taken out before a list is written, so a screen that reads a saved list has
  nothing to hide.
- At most 400 chats and 2 MB for each machine (archived ones go first, then the oldest), 32 machines and 16 MB
  in all (the machine written longest ago goes first). A row that cannot be read is dropped, and a file that is
  damaged is started over; that is only done to files kept out of backups (`isReplaceable` in `SQLiteDatabase`).
- A Hub machine's saved lists show without the Hub only as long as the sign-in would still be accepted
  (`isMachineTrustPending`).
- `App/Support/LaunchMark.swift` writes to the log (category `launch`) when the workspace and its first chats
  were on screen, in every build.

**A store that is read once and written back whole** reads through `createStoredLoad`
(`src/persistence/storedLoad.ts`): preferences, drafts and waiting messages. A read that failed says nothing
about what is stored, so nothing is written until one succeeds. It is tried again three times, when the app
comes to the front and before a write, and what came up meanwhile is merged then. If it stays unreadable,
one of `composer.chat`'s `notices` says so. Content that was read but is not valid is dropped and logged
without quoting it.

### The settings

Every page of the app's own settings is one topic, `settings.page`: titles, sections and rows, and what each
row does (a switch, a choice, a step, a menu, a target to open). `SettingsPageView` draws any of them and
sends back what the person did with `settings.change` and the row's id. To add a row, build it in
`features/settings/pages/<page>.ts` with a function of `page.ts`, which takes the row and its action together;
no Swift is needed. The Notifications page is one of them (`pages/notifications.ts`). A new page is a line in `SETTINGS_PAGES`, a file there, an entry in `pages.ts` and a route.

A machine's own settings are such pages too (`pages/machine*.ts`): the topic names the machine, and a provider's
page the instance. `machineSettings.ts` reads what the machine last said, says when it is offline or this phone may
only look, and is the only way to write: the shared permission checks run there. "Update everything"
(`updates.ts`, `pages/updates.ts`) keeps running when its sheet closes. Two more things a page can do: a row with a
`prompt` asks for texts in a sheet that stays open until the core took them (a secret goes in and never comes
back), and a page with `refresh` can be pulled down.

Four pages are forms or jobs rather than lists: an MCP server (`machineMcpServer.ts`), an ACP agent out of the registry
(`machineAcpAgent.ts`), a usage price (`machineUsagePrices.ts`) and importing conversations (`machineImport.ts`). A
form keeps its draft in the core's memory and asks before it is left. A stored secret of an MCP server comes from the machine as
"stored", never as its value; a new one is dropped once it is saved. Signing in to an ACP agent (`acpSignIn.ts`)
runs on the machine: the phone starts it, opens the provider's own page in the browser and never sees a password.

What a machine says about its storage arrives as English sentences. `model/storageText.ts` knows them and says them in
the person's language; one it does not know shows as it came. `test/storageSentences.test.ts` fails when the server's
sentences change.

A page's own state (a search, an open choice) lives as long as somebody looks at it.

- **The look.** `settings.look` has the theme, the text sizes and the language. `App/Support/AppLook.swift`
  puts the theme on the window, so sheets and menus follow, and keeps a copy for the first moment of the
  next start.
- **What the phone says of itself.** `App/Support/PhoneReports.swift` tells the core the preferred languages,
  whether the screen is recorded, the installed voices and crashes. The text catalogs follow the languages
  unless the person chose one.
- **Crashes** are redacted in the core before they are kept (`diagnostics/fatalErrorRecorder.ts`), in one file
  in the caches folder behind the host service `crash-log`.
- **Sharing mode** hides an open chat through `settings.chatPrivacy`: `ThreadScreen` asks before it subscribes
  to anything of the chat.
- **Icons.** The alternate icons are the Expo app's (`apps/mobile/assets/app-icons`), named in `project.yml`
  and in the core's list; `pages/appearance.ts` and `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES` change together.
- **Licenses.** `embed-core.sh` writes `licenses.json` into the app on every build, from the modules it has just
  bundled and the notices marked `iphone` in `third-party-licenses.config.json`. A bundled package without a
  notice fails the build. Whoever adds a Swift package, vendored C, a font or icons adds a notice there;
  `test/thirdPartyLicenses.test.ts` compares it with the app's sources.

### Platform services

`PlatformServices` holds one protocol per service, and `App/Platform/PlatformAdapters.swift` puts
RycoPlatform behind them: SQLite for storage and the client cache, the Keychain for secrets, the Secure Enclave for the device
key, the system's sign-in browser, the app phase and the network path. Tests use `.inMemory()`. A new
service call goes into `HOST_SERVICES` in `host/services.ts`, then into `HostServiceDispatcher`. Calls to
one service are answered in the order they were made. The browser, passkeys and background time wait for
a person or the system, and an upload takes long, so they are not queued and the core can cancel them.
Every other call has a limit in `HOST_CALL_LIMITS_S` and fails with `HostServiceTimeout` after it; time the app
was suspended does not count.

**Attachments.** The app copies a picked file into its Library (`AttachmentStore`) and gives the core a
reference, never the bytes. The core decides whether it fits and asks the app to read, upload or delete it.
A reference is a path below Library, because an update of the app moves the container.
Copies have a queue of their own: one from iCloud or a server may take minutes, and the core's calls to
`attachments` would run into their limit behind it.

**What stays on the phone.** Every secret is this device's alone and readable while it is unlocked; only the
push key and the badge counts are readable after the first unlock, because the notification extension runs
while the phone is locked. An item the Expo app saved without that limit gets it when it is read. The Keychain
outlives the app: `KeyValueStore` marks a store it has just made, and `SecretStore` deletes every secret and
the device key before it hands anything out under that mark. An update from the Expo app brings its store
along, so its secrets stay. The client cache is not in backups, the key-value store (preferences, drafts,
waiting messages) is.

**The network.** `fetch` follows a redirect only inside one origin; any other fails, because the request's
proof, headers and body would go along. Images in an agent's text come from `RemoteImages`: https only, no
cookie, sign-in or cache, at most 12 MB.

`device-secrets` is a Keychain service apart from `secrets`: it holds the relay encryption's keys and trust
records, and refuses while the phone is locked. The storage keys and formats of both are the ones
`apps/mobile` writes.

### The composer

`App/Composer/` draws the `composer` feature. The text field is a `UITextView`, and typing never waits for
the core: `ComposerDraftSync` hands the text over when typing pauses, and takes the core's text only when the
draft's `revision` rose. `ComposerView` goes at the bottom of a conversation; `ComposerShrink` hears how
the conversation scrolls and decides when the composer becomes the "Message" bubble.

The core hears of a picked file before the app copies it (`beginAttachments`, then `finishAttachment` for
each). It shows the file at once and holds a send back until the copy is there. The field never locks: text
typed while a send is on its way stays, and an input method's unfinished text is never replaced.

A message goes out, joins the machine's queue or waits in the outbox on this phone; `composer.chat` says
which, and why nothing can be sent. The composer and the outbox ask the same question before each send: is
the machine's shell live, and, through the Hub, does its session allow the command
(`readNodeMethodCapability`)? A session that is not ready keeps the message until it is. A viewer's message
is refused, never kept.

`contextUse` says how full the context window is, or that nobody knows it yet. Claude reports how large its
window is only when a turn ends; until then the window on the model pill counts. The report is an activity, which a long
stretch of subagent work pushes out of what the phone loads, so the machine sends the newest one with every chat
(`contextWindowActivities.ts` in `apps/server`). The topic `composer.context` behind the ring lists the parts only when
they add up to the use, and otherwise calls them what the last request was. The model picker's line about the prompt
cache (`composer.models`, `cache`) opens the same sheet.

A reply has a copy button only when it is the last one with text of a turn that has ended
(`features/thread/model/copyableReplies.ts`). Any other is copied by selecting its text.

The line that sums up an agent's work comes in several lengths (`foldLabelsToFit`), and the row shows the
longest that fits. Never let a line of text the core wrote be cut where it happens to end: send shorter ones.

### What opens from a chat

`App/Thread/Extras/` draws what a chat opens beside its conversation. The rules are in `features/thread`.

- **Find in chat** (`find.ts`). The core searches the loaded messages and asks the machine for older ones; the
  topic `thread.find` names the message, which match in it the reader is at, and a regular expression. A cut
  message is read whole when the reader gets to it. Texts mark every match while they draw, so the cached
  layouts stay as they are, and report where the current one is (`MarkdownView.markdownHighlight`, `FoundText`);
  `ThreadFeedModel.showMatch` scrolls the conversation there. Code and tables scroll sideways to it themselves.
- **Agents** (`agents.ts`). One list of a chat's subagents and of the chats it handed work to. A row with a
  `threadId` opens that chat, the others open in place. A chat that has a parent says so under its header. A subagent
  can be stopped and written to where the agent offers it (`agentActions.ts`); a message that was sent says so, and
  stays in the field when it was not.
- **Side chat** (`features/composer/sideChat.ts`, `ThreadSideChatSheet`). Questions beside the chat, from its menu or
  with `/btw`. It lives in memory for as long as the app runs, and the machine stores nothing of it. While it has
  something in it, a pill over the composer leads back.
- **Goal** (`goal.ts`, `ThreadGoalSheet`). A chip over the composer says how the goal stands, and opens the sheet that
  changes or clears it.
- **Pull request watch** (`pullRequestWatch.ts`, in the details card). The rules are those of
  `client-runtime/state/threads/pullRequestWatch`, which the web uses too.
- **Artifacts** (`artifacts.ts`). The pages and files the agent published, read from the messages: there is no
  request of their own. Asking for older ones reads older messages.
- **Pages** (`ThreadPageScreen`). The core wraps a page in the document of `model/htmlRenderDocument.ts`, where it
  is a sandboxed frame. The web view keeps nothing, its top frame never leaves that document, and one message
  handler takes text from the top frame only. A link opens outside the app when it follows a tap within a
  second. Do not give the web view anything else: a page is another program's work. `PageViewTests` and
  `ThreadExtrasTests.testKeepsAPageInItsFrame` hold a page to that. The page in the conversation (`PageInPlace`) is the
  same view with the same limits; `ThreadActions.page(_:)` keeps the last twelve, because a cell loses its state.
  `ryco.send` only asks: `PageQuestion` shows the whole text, and nothing is sent before the reader has seen its end
  and tapped Send. The core checks the text again (`pageMessages.ts`).
- **Gallery** (`ThreadGallery`). The images of the loaded conversation. It reads the originals of the image on
  screen and of its neighbours, those only when they are small enough to load unasked.
- **Forks** (`fork.ts`, `forkOffer.ts`). A reply has the button when `forkMessageId` is there. A fork's name is
  given to it afterwards, because the machine's request has no field for one.

A saved chat whose Hub machine cannot be connected says why (`connectionReason.ts`). That only reads what the Hub and the
supervisor say; it decides nothing about what may be sent. Where waiting may help (the Hub cannot be reached), the
composer stays open and the message waits on the phone; where it cannot (access was taken back), it is closed.

Their words come from the catalog `mobileThreadExtras`. Swift reads the fixed ones from the topic `thread.words`
as `actions.words`; add one to `features/thread/words.ts`.

### Temporary chats

A chat that deletes itself ([temporary-chats.md](temporary-chats.md)) says so at its top, with the time that is left and
**Keep**; the header's menu has the same Keep. `features/thread/temporary.ts` decides both. The machine alone deletes, so
the text says what it will do: nothing while the agent works, and nothing the phone could promise while the machine is
away: the text then says what this phone last heard, as that. Keep waits for the machine's word: it is not shown as done before, it cannot be pressed twice, and it is off while
the machine is away. A chat that is deleted while it is open says that it is gone.

Nothing of such a chat is written to the phone, and nothing of it leaves the app. `features/chats/temporaryChats.ts` has
the rules; use them for every new place that saves or shows chats:

- `isTemporaryChat(key)` is null for a chat the app does not know (yet). Do not save anything of an unknown chat.
- `createUnsentWorkGate` keeps drafts and waiting messages in memory only. They are written once the chat is kept.
- The phone strips links to temporary chats with `savableThreadLinks` before saving its lists.
  `withoutTemporaryThreads` filters conversation snapshots.
- `outsideTheApp(source)` is what widgets, the Live Activity, shortcuts and the app icon's menu may read.
- `namedInNotifications(chats)` leaves out names that a notification must not say.
- A file picked for a message is copied into the app's folder, because sending reads it. Nothing stored names the copies
  of a temporary chat, so the next launch deletes them.
- `visibleThreadsWhileSharing` hides private and temporary chats while the screen is shared, also behind `@`.

### A new task

`App/Tasks/` draws the `newTask` feature. The form lives in the core under an id the screen makes up
(`formId`), which becomes the id of the chat. Its composer is the ordinary `ComposerView`, addressed with
that id: `unstartedChats.ts` gives the composer a seat for a chat no machine knows yet, so text, attachments,
model and access work as in a chat. Send starts the task through the form; the screen goes to the chat when
`form.started` is set.

Until the chat has messages, the `launch` topic has a card and `ThreadScreen` shows `TaskLaunchCard` in place
of the conversation. A machine that is away takes the task once it is back: it waits in the outbox the
Expo app also uses (`ryco.newTaskOutbox.v1`), the chats list shows it under "Waiting to start", and it is held
while a form edits it. After a restart a waiting task knows its own project and worktree, also before the
machine sent its projects again.

A task can start from one of the project's branches, open pull requests, issues or work items: the `sources`
topic (`sourceBrowser.ts`) is the picker in the workspace sheet, and the route's `sourcePullRequest` opens the
form with one chosen ("Start a chat" on a pull request). The last known list shows at once and is read again
behind it; typing narrows it on the phone and asks the host when nothing there matches. A branch becomes the
base of a new worktree. For anything else the machine first makes the worktree and its chat
(`git.createWorktreeForProject`), and the task's first message goes into that chat; when that fails, the
draft stays. It needs the machine connected, so such a task never waits in the outbox.

A task opens on the project's or the machine's own model only if its agent can run there; otherwise on one that can
(`newTaskDefaultModel`, the rule of the web's new drafts). A chosen model whose agent was turned off since blocks Send
and says so.

### The chats list

`App/Chats/` draws the `chats` feature. `model/homeListModel.ts` puts every chat of the chosen machines into
one section: Needs you (the longest wait first), Working (the latest start first), Recent (failures, pins,
then the rest). A chip shows one section.

- A count is a number of chats, never of groups; chip, heading and rows read the same sections, which hold
  every chat on its own. Only on the shelves Snoozed and Hidden, whose chats are in no group, delegated chats
  fold under their parent, and they count there too.
- Under All and By project a work group ([work-groups.md](work-groups.md)) stands in place of its chats.
  `model/homeGroupModel.ts` places groups and knows what they offer, `model/homeGroupRow.ts` words them; which
  chats form a group is decided by the shared `groupWorkRows`. Two constants in `homeGroupModel.ts` say whether a
  group starts open (`GROUPS_START_OPEN`) and whether the search finds groups (`SEARCH_FINDS_GROUPS`). What was
  opened is saved (`model/groupChoices.ts`) until the group finishes or goes on.
- Saved rows can appear before a machine answers. A group is made from the chats that were saved, so a temporary chat counts
  in it only while its machine is there.
- A wait counts from the chat's last change.
- A row under Working never repeats the word: it says for how long (`workOf`). A session can go on after its
  turn is over, and work in the background outlives it, so the time then comes from the message, the session
  or the end of the turn. What a machine that is away last said gets "5 min ago" and no running clock.
- The words are in the `mobileHome` catalog and reach Swift with the topics.
- In the accessibility text sizes the + stands in the header, where it covers nothing.

### Review and source control

`features/review` serves two topics for a chat or for a workspace's uncommitted work: `review.changes`, the files,
and `review.file`, one file's diff. `model/diffDocument.ts` reads the patch. The diff crosses the bridge as one text
and one character per line that says what the line is, not as an object per line, so 5,000 lines cost one decode.
`App/Review/DiffRows.swift` numbers the lines on a worker, and `DiffView.swift` shows them in a UIKit table with the
colors of RycoMarkdown's highlighter. Lines between two hunks come from the file as it is now, and only when it still
matches the patch; otherwise the reader is told that the file has moved on.

`features/sourceControl` serves a checkout's status and its branches. `sourceControl.run` answers with a
`confirmation` instead of acting when a push or a pull request would touch the default branch; the app asks, and runs
it again with the choice.

Status, the uncommitted patch and the first page of branches are saved on the phone by the same code as in the
Expo app (`persistence/mobileQueryCache.ts`, `features/sourceControl/sourceControlReads.ts`): only while "remember
content" is on, and gone with the machine. What is saved shows at once, with its age while the machine is away, and
offers no action before the machine has answered again. The diffs of a chat's turns are not saved.

A pull past the end of a line turns to the next file (`DiffTableView`), but only when the lines already stood at that
edge as the finger came down, so scrolling through a long line never does.

A comment on lines of a chat's changes goes into that chat's message, quoted as text; nothing is sent. "Hide whitespace"
is one preference for every diff on the phone (`diffHidesWhitespace`): a line that differs only in whitespace counts as
unchanged, and a comment is about the lines as they show. Find in a diff (`DiffSearch.swift`) looks through the whole
line, also where it is drawn cut off.

### Tasks

The Tasks tab is the person's own to-do list, which each machine keeps for itself; an agent's runs are
not on it. The `tasks` feature in the core has four topics: `list` (every machine's tasks by due day, or the
tasks whose chats show together), `detail` (one task's sheet), `capture` (the quick "New task") and `undo`.
`App/Tasks/Tasks*.swift` and `App/Tasks/Task*.swift` draw them. The Expo app imports the models and the
services under them (`model/`, `service.ts`), so a rule has one home.

- **What was read is saved** and shows at once, greyed and unchangeable, while its machine is away. Whether a
  machine takes a change is `readNodeMethodCapability`'s answer, never "connected".
- **Text belongs to the field while it is typed.** Swift sends every change (`tasks.write`) and shows what
  `tasks.endEditing` answers. The core saves notes a moment later, a title when its field is left, and
  whatever is left when the sheet's topic ends.
  A sheet that closes while its machine is away keeps what could not be saved, in memory only: it goes out when the
  machine is back, and shows again when the sheet opens before that.
- **The quick capture** can start from a chat's menu or a pull request (`origin`). It then belongs to that machine and
  carries a link, which can be taken off. Nothing is offered when that machine is away, as the link points there.
- **A checked task stays in place for a moment** before it moves to Done; the core times that, and the list
  going away sends it at once.
- **Starting a chat** opens the New Task screen with `localTaskId`. The core fills the form in from the task
  and starts it through the machine's own task start, which links the chat and copies the task's files.
- **Questions** (delete a task or a file) and what went wrong are the core's. `composerQuestionAlert` shows
  them on the stack that is on top: an alert from below a sheet closes the sheet. A screen with a card over
  itself sets `Stage.hasCard` and gives the card the modifier.
- **Its texts are in the `mobileTasks` catalog**, English and German. The fixed labels come as one topic,
  `tasks.words`; `TaskWordsReader` puts them into the environment as `TaskWords`. A new label is a line in
  `words.ts`, one in each catalog, and `generate:swift`. What the core says itself (questions, Undo, what went
  wrong) it says through the `texts` it is given; the Expo app gives it `englishTaskTexts`.
- **A row** swipes right to complete and left to start or open its chat; its Due menu is beside that. A long
  press has all of it, the priority and Delete. A full swipe never deletes: on a finished task Delete is the
  button beside, and like everywhere it asks first.

### Pull requests

`App/PullRequests/` draws the `pullRequests` feature: `list` is the tab, `detail` one pull request with its
sheet and its question. The reads, the rules and the store of unsent reviews are the ones `apps/mobile` uses,
in the same storage format. When the machine is asked is the Expo app's rule: a saved copy shows first, a change reads again what it made
old, and an open pull request on screen is read again while its checks run.

Nothing is sent without a step the core opened: comments, replies, reviews, merges and edits go out
from `detail.sheet`, approving and updating a branch from `detail.confirmation`. `pullRequestActions.ts`
checks the connection, the role and that the revision on screen is still the current one, once when offered and
again when sent. While the same revision is only read again, what is on screen stays, and nothing can be sent.

Resolving a thread, reopening one and running failed checks again have no question, as on the web: a thread's row
changes at the tap and goes back with a sentence when the host refuses. They, replies and
the linked chats are not on the Expo app's screen.

**The changes** are the Files tab and `file`, one file in the same `DiffView` as Review. The list is in the order of
the review guide, under its headings. "Viewed · Next" marks a file and goes to the next one that is not; a mark goes on
to the host after the screen is closed.

- **Comments** stand under their line as cards, and what has no line any more at the end of the file or of the list of
  files. A tap picks a line, a second one a range. A range that starts on the other side is kept to the side it ends on
  (`onSideOf`): hosts count its lines on one side. A new comment goes into the unsent review on this phone, with the
  head it was written on; one about an older head stays readable and is never sent.
- **An unsent review** is somebody's own text. "Clear cache" leaves it, as it leaves composer drafts; forgetting the
  machine and signing out delete it. Sending it, approving and requesting changes always ask first, and a refused one
  keeps its text.
- **Kept for offline** is a choice in the Files tab: at most 512 KB each, four for a machine and sixteen in all,
  for 7 days (`persistence/offlineReviews.ts`). A copy belongs to an account, a pairing and a role, and to one
  revision; anything else never sees it. Clearing the cache, forgetting the machine, pairing again, signing out and
  the storage switch remove it. The list names the kept ones while their machine is away.

The screens' own texts are in the `mobilePullRequests` catalog and come with the topics; the list's fixed ones are
its `words`. Sentences the Expo app shares (`features/pullRequests/model/`: readiness, next steps, questions, tabs,
empty lists) are still English in both apps.

### Files and projects

`App/Files/` draws the `files` feature, `App/Projects/` the `projects` feature. A folder is that of a chat or
of a project (`FilePlace`, `places.ts` in the core). Its list, the texts that were read and the recent files
stay in memory only; nothing of a file is saved on the phone, except in the protected temporary folder that
the share sheet and the system's preview read from, which goes with the screen (`FileExports`), or at the
next start when the app was ended before. A machine that is forgotten, by hand or with the account, and
"clear cache" take the memory along (`registerEnvironmentDevicePurge`). `markdownIsKept(false)` keeps a
rendered file out of the cache that chat replies are in.

A paired machine keeps its connection object while its socket is gone, so `places.ts` also asks for the
machine's `connectionState` before it calls one reachable. What a machine answers to a failed read is sorted
into sentences of our own (`failureMessage`), and never shown: it can hold whole paths. Removing a project
sends back how many chats the question named, and the core refuses when there are more by then.

A text comes as parts of 500 lines. `CodeTextView` puts them into one TextKit 2 text view and colors it with
`RycoCodeColors` of `RycoMarkdown` while it is on screen. A long text is one accessibility element: listing its
paragraphs, as the system does, held the main thread for minutes. `BrokenLines` cuts a very long line into
paragraphs, which the system could not draw as one, and copying leaves the cuts out. A project's file has no
link, so `ProjectFileRoute` is not in the route table and comes up as `ThreadFileRoute` does.

### Remote screens

`App/Devices` and `App/Browser` draw the `devices` and `browser` features: a chat's simulator or emulator, and
a tab of the machine's own browser. Both stand on `App/RemoteScreen`.

**Pictures do not cross the bridge.** The view makes up a `streamId`, connects to `RycoCore.remoteFrames` with it
and subscribes to the topic. The core opens the stream for as long as the topic is open and the app in front, and
passes each frame with `showRemoteFrame(streamId, kind, data)`, bytes and all, from the core's thread straight
to `RemotePicture` (RycoPlatform). H.264 goes to an `AVSampleBufferDisplayLayer`, JPEG and PNG through ImageIO, off
the main thread; of two images that wait only the newer is drawn. Which frame may be decoded, when a new keyframe
is due and when to give up on video is decided in `features/devices/liveVideo.ts`; the view only reports
`drawn` (a first picture, its size, or that the decoder stopped).

**Nothing of it stays.** A frame lives in a layer, never in a file or a log. `RemoteScreenStage` ends the stream
when the screen is left, covers it whenever the app is not active, so the app switcher has nothing to show, and
stands inside `ChatPrivacyGate`, which hides a private chat while the screen is shared or recorded.

**Input.** `RemoteTouchRecognizer` gives one finger to the remote and two to zooming. A device feels the finger
itself (`touch` down, move, up), a page gets clicks and wheels (`tap`, `scroll`). Points run from 0 to 1 over the
unturned picture, so rotation and zoom are the view's business only. The keyboard belongs to a view without
a text (`RemoteKeys`): every letter goes on at once and iOS treats it like a password field. Who may drive is
decided where it always was, by the machine and `deviceDriveAllowed`/`mutationReady` in the core. The core takes no
key and no button before the picture they are meant for shows, and `udid`/`tabId` in the state end the reader's
typing when another device or tab takes the place of the first.

**A tab the agent hands over** is the same screen without address and tabs. The reader signs in on the page itself;
the app has no field for it. A question of the page (`alert`, `prompt`) names the page's address in its title.

While a tab shows here it has the phone's size, and it gets the size it had back afterwards.

### A project's tools

Five features a chat's menu leads to; the last has no screen of its own.

- **Scripts** (`App/Scripts`, `features/scripts`). A command runs in a terminal of its own on the chat's machine.
  The run lives in the core (`runs.ts`), so closing the page ends nothing; it shows the output as plain text,
  tells from the shell's prompt when the command is over, and leads to the chat's terminal the command runs in.
  A terminal closed there takes its run with it. After a lost connection it asks for what was
  missed, once the machine takes terminals again. Runs are not kept over a restart of the app.
- **Notes** (`App/Notes`, `features/notes`). They save themselves. What the machine does not have yet is kept
  in this phone's storage until it does (`ryco.notes.unsaved.v1`), and goes with the machine when it is
  removed. A change made elsewhere never replaces what was typed: the person chooses.
- **Continue elsewhere** (`App/Moves`, `features/continueElsewhere`) and **Copy project** (`App/Projects`,
  `features/projectCopy`) are `packages/client-runtime`'s moves and copies behind a page. Both go on when the page
  closes; `movedChats()` and `projectCopies()` in `RootView` tell how they ended. A copy that an agent asks for is
  approved on the proposal's card, with its destination, and runs from this phone.
- **Hardware keyboard** (`App/Navigation/HardwareKeyboard.swift`, `features/keyboard`). `model.ts` is the one table of
  keys and where each works; `StageView` has them for the screen in front, and iOS lists them while Command is held.
  A new shortcut is a line there, its title in the catalog and a case in `HardwareShortcuts.run`. A chat's files,
  terminal and changes (Command-Shift-F, T and R) are offered on the chat's own screen when its header offers them.

### The terminal

`App/Terminal/` draws the `terminal` feature: a chat's shells, one at a time. `Packages/RycoTerminal` has an
engine of its own (`Engine/`: parser, cells, history, no UIKit) and the view that paints its cells with Core
Text (`View/`). The machine cleans the output it replays by the rules of xterm.js's parser, and the web app and
the desktop draw with xterm.js, so the engine follows xterm.js 6 case by case. The screens its tests expect were
recorded from xterm.js; after a change to `Engine/`, compare more of them than the committed ones:

```sh
bun apps/ios/scripts/terminalFixtures.ts --random 20000 --seed 1 --out /tmp/more.json
RYCO_TERMINAL_FIXTURES=/tmp/more.json swift test --package-path apps/ios/Packages/RycoTerminal
```

A few in twenty thousand differ through faults of xterm.js; the test says which kinds.

- **Who decides.** The controller both phone apps use (`features/terminal/model/terminalController.ts`) opens,
  hydrates and closes shells and says whether the person may type (`writable`). Swift turns keys into bytes,
  because only the engine knows what a program wants for an arrow or a paste.
- **After every reconnect** the shown terminal is asked for again before anything can be typed
  (`reopensAfterReconnect`): a machine that restarted lost its shells and does not say so. One that had ended
  stays as it is, because opening it would start a new shell; coming back from the background still does. The
  Expo app does not ask again on the same connection; there, what is typed after such a restart is refused
  until the screen is opened again.
- **Output** is a list of numbered rows (`outputFeed.ts`): start over, write, clear, forget. `TerminalPlayer`
  reads them off the main thread, in order, and `progress` names the last one read, which lets the controller
  send more. A `TerminalEmulator` is a value: what the view shows is a copy that later output does not touch.
- **`session`** changes when the emulators have to start over. A command names the session it is for and does
  nothing in another. `resize` is the first command of each; a shell starts at the size it is drawn at.
- **What is typed is kept nowhere**, and output only in memory: closing the app forgets it, and the machine has
  it. `secretInput` is on while a password or a code is asked for (`terminalSecretPrompt.ts`, by the prompt's
  words, and during every hand-off): the keyboard becomes a secure one, a paste is not quoted, and the screen
  is covered as soon as the app is not in front. In the background it always is.
- **A hand-off** is the chat's request with `show`. Its terminal is registered on the phone while it waits, also
  when the phone never heard of it; one closed here stays closed until somebody taps Show.
- **UI tests** that leave for the app switcher come back by tapping the app's picture. After
  `app.activate()` the keyboard's own keys work, but `typeText` reaches nobody.

### Notifications

[push-alerts.md](push-alerts.md) is the protocol, and both apps follow it with the same code:
`features/notifications` in the core decides when an alert is due, registers with the Hub and the
machines, says what a tap does and counts the badge. The Expo app imports the same models.

- **The app's own alerts** (`NotificationDevice.present`) and the ones push brings carry the same
  `userInfo` (`AlertThread`). The core is asked whether one shows while the app is in front
  (`notifications.presentation`); the router tells it which chat that is (`notifications.showChat`).
- **Push.** The Hub sends a generic text and a sealed payload. `NotificationService/` opens it with the
  push key and writes the alert (`AlertContent` in RycoPush). When it does not open, the generic text stays
  and everything the Hub put beside it goes, so a tap only opens the app.
- **What the two share** is a keychain group with the push key and the badge counts, and an App Group with
  the excerpts of alerts. Both are named after the variant's bundle id in `Config/Base.xcconfig`, so no
  other app of ours is in them, the Expo app included. The extension is not in the app's own group and
  never sees another secret.
- **A tap** goes to the core with what stood on the alert (`notifications.respond`), waits there or in
  `AppModel` for whatever is not ready, and comes back as a link. What a button does is carried out by
  `actionRunner.ts` once the chat is live and this phone may write there.
- **Approve only takes what was read.** The core writes the whole request itself (`approvalAlert.ts`) and
  compares it with the alert's title and body, byte for byte. A request too long for an alert, cut, or with
  characters that hide or reorder text has no whole form. iOS must also be set to show previews **always**:
  otherwise the text may have been hidden when the button was tapped. If either fails, nothing is approved,
  the chat opens and says why. The extension offers Approve under the same conditions; else Open and Deny.
  `approvalAlert.vectors.json` keeps the Swift and TypeScript text the same.
- **The environment** of the token follows the provisioning profile: `development` is APNs' sandbox. A build
  without the extension or the entitlement has no push, and the core is told so (`CoreConfig.push`).

`simctl push` shows a notification without running the extension, so the tests send it opened, and
RycoPlatform's tests open the sealed ones of `packages/shared/src/pushSeal.vectors.json`. A simulator gets
nothing from the Hub. For a phone:

1. The team needs a paid membership, also only to build for a phone: a free one cannot sign for push. For the variant's id (`RYCO_BUNDLE_ID`), enable **Push Notifications**,
   **App Groups** (`group.<id>`) and **Keychain Sharing** (`<id>.push`); for `<id>.notifications`, App Groups
   and Keychain Sharing. Xcode does it when it signs by itself.
2. The Hub has to send to the id as an APNs topic, with a key of that team. Until then the settings say that
   it cannot send to this app. The machines need no setting.

### Usage

`App/Usage/` draws the `usage` feature: subscription limits, what the providers recorded, and work in Ryco.
Every number, label and bar length comes from the core; `usageDays` and `workDays` are lists, and the charts
are drawn from them. The core asks the machines once the tab was opened, and keeps the last numbers, dimmed,
while they answer again. Coming back to Limits asks again after a while (`usage.setFocused`). A link may name the view:
`ryco-native://usage?tab=activity`.

### Automations

`App/Schedules/` draws the `automations` feature: the list over all machines, one automation with its runs,
and the form. They are reached from Settings and by holding the "+" on Chats. The reads, the saved copies and
the commands are one runtime (`features/automations/runtime.ts`) that `apps/mobile` uses too; `data.ts` keeps it
up to date only while a screen is open. The form lives in the core (`editor.ts`) under the id the screen
makes: Swift sends each edit and draws what comes back. Every change is a proposal the machine applies once the
owner approves it, and so is every run. The switch therefore shows where it was put while the change waits, and
putting it back rejects the change. When the machine refuses, the switch goes back and a notice says why. A form
with something in it asks before the cross closes it (`Stage.asksBeforeClosing`), and it does not save over a
change made elsewhere since it opened (`openedRevision`). `problems.ts` has the sentence for each thing a form
can lack; `words.ts` puts a schedule in words, and says "your time" where its clock is another zone's.

- **A webhook** has a topic of its own (`webhook.ts`). The one call that says how it was last called also returns its
  secret, so the core takes the secret out before it keeps anything, and the topic never has it. A tap on Show or Copy
  asks the machine again and hands the answer to the view that asked. `AutomationWebhookSection` forgets it when the
  screen or the app goes away and while the screen is recorded or shared; the core refuses Show then too. The copy
  stays on this phone and leaves the pasteboard after five minutes. The ready-made snippets (curl, GitHub Actions) are left to the web: nobody
  sets up a workflow file on a phone.
- **"Let runs start without asking"** shows only where the machine offers it, starts off, says what it means, and is taken back
  when the form moves to another machine.
- **The Tasks tab** shows the automations over its list through the `section` topic.

### Search

`App/Search/` draws the `search` feature, one search across chats, messages, pull requests and tasks. The search of
the Chats tab finds chats by title, project and branch at once, and its first line leads here with what was typed. The
screen sends the whole question (`search.ask`) whenever it changes, and the core answers with sections.
A scope is a source with `ask`, `read` and `close` (`features/search/source.ts`). None is opened, and no machine
asked, before something is searched; each then answers when it can, at most 20 results (of messages, 20 from
each machine). A result carries
its target, which the screen opens through the router.

### The Live Activity and the widgets

`features/widgets` in the core decides what they say; `Widgets/` draws it. The Hub's side of a card is
[live-activity-push.md](live-activity-push.md). The Expo app imports the same models.

- **What crosses over** is one JSON file per widget in the App Group (`GlanceStore` in RycoGlance): the entries
  ahead of time, each with its links. The extension has no push key, no keychain group and no way to the Hub.
  When the gate locks or the person signs out, the core ends the cards and clears the files.
- **The core writes only for widgets that are on a screen**, deletes the file of one that no longer is, and runs a card only when Live Activity is on in
  the Notifications settings and allowed in iOS.
- **Tokens** come from `AgentCards` as signals, also of a card that a push or an earlier launch started, and go
  into the registration at the Hub, when it offers that and the person switched it on. They are never logged.
- **A link** is a path of the route table; the extension puts its own app's scheme before it, so a tap can only
  open this variant.
- **The words** are in the extension's own String Catalog: a push brings only counts, and the
  gallery reads its labels from the bundle.
- **Names**: chat titles show also on a locked phone. Where iOS is set to never show previews of Ryco's
  alerts, the core sends the tasks without title and project, and the views say "Task". Turning that on, a
  sign-out, another account and a machine that leaves the list take the names off the card and the widget also
  while no machine is connected; the card starts again once one is. A machine that is only out of reach or
  switched off keeps them until they go out of date.
- **Temporary chats** are in none of it, nor the chats their agents started (`chats/model/lastingThreads.ts`):
  what is written outside the app outlives them. What is left names none of them either, by the rule of what may be
  saved (`savableThreadLinks`), so nothing a work group says of one gets out.
- **Offline** the last timeline stays and goes out of date on its own. The limits go at once when their machine
  leaves the list or this phone loses owner access to it.
- **To see them**: `WidgetRenderTests` draws the card and every family in every state, light and dark, at the
  default and the largest text, and fails when one is cut off. `WidgetTests` uses them on the Home Screen,
  the Dynamic Island and the Lock Screen.
- `AgentActivityAttributes` has to keep its name, because the Hub's start push names it.

### From outside the app

Everything below opens the app with a path of the route table, so the core decides where it leads and
what happens while the workspace is locked (see "Links").

- **The share sheet.** `RycoShare/` takes text, links, images, videos and files (HEIC becomes JPEG), shows them
  with a field for a note, and writes them into a folder of their own in the App Group (`ShareInbox` in
  RycoHandOver), files by copy and never through memory. It then opens `tasks/new?share=<id>`, through the
  application object among its responders, because iOS gives a share extension no other way. It has no keychain
  group, no account and no network code.
- **A share is never lost on the way.** Every finished folder waits until a form has it, whether or not iOS opened
  the app: `IncomingShares` offers the oldest one when the app comes to the front and when the gate opens, one after
  the other. It opens New Task, or joins the one that is being written. The form gets it by `newTask.receiveShare`:
  text joins the prompt, files become attachments, nothing is sent. The core answers whether it took it; one that has
  no room stays for the next form. The folder goes once a form has it, and after a day in any case; what the sheet
  never finished goes after an hour. If iOS does not open the app, the sheet says that the share waits.
- **Quick actions.** New chat and Search stand in `App/Info.plist` and work before the first start. The core adds
  the chat that needs the person most (`shortcuts.outside`): one with a question before one that failed. It is named
  unless iOS shows no notification previews or thread content is not remembered; then it says "A chat needs you".
- **Shortcuts and Siri.** `App/Outside/ChatIntents.swift` has "Start a chat", which hands its prompt over as a
  share, so it stands in no link, and "Open chat", which picks from the titles the app saved in the App Group
  (`KnownChats`). Both files are readable only while the phone is unlocked. The titles and the quick action are
  removed when the gate locks, those of a machine that was removed before it answered go at the next start, and
  they leave out what sharing mode hides, temporary chats and the chats their agents started (`lastingThreads`). No phrase and no donation names a chat.

The texts iOS shows without the core running (the share sheet, the names of actions) are in string catalogs beside
the Swift files, in English and German. They follow the phone's language, not the one chosen in Settings.

### The Hub

`hostedHub/` signs in, keeps the relay connections and owns their recovery, for this app and for
`apps/mobile` alike. A Hub machine is then an environment like a paired one: `chats`, `thread` and the
others do not know the difference. Only the Hub's own lifecycle reconnects it; the code that reconnects
paired machines skips it.

What such a machine takes from this phone is decided in one place, for both apps:
`readNodeMethodCapability` (`connection/nodeMethodCapability.ts`) asks the machine's own session through
the shared hosted policy. A feature that sends a change asks it, and never reads "connected" as "may
change".

The end of an account, and a machine the Hub no longer lists, remove what this phone stored of it: saved
answers, drafts and waiting messages. The controller says when an account ended
(`subscribeHostedAccountEnded`): a sign-out, a deleted account, another Hub, a sign-in that was cancelled or
refused. Never derive it from the account status. A session that only expired removes nothing. Neither
does a launch whose first check finds the session gone; after a launch without the Hub, that answer does.
Another account's first listing removes the machines it does not have. Which machines those are is in the
stored roster (`rosterStorage.ts`, the row the Expo app uses), so it also holds for a machine taken away
while the app was closed.

Each variant's xcconfig names its Hub, by its public origin and its passkey relying party (`RYCO_HUB_URL`
and `RYCO_HUB_RELYING_PARTY`), the same as the Expo app's; `scripts/ios-hub-config.test.ts` compares them.
`Config/Local.xcconfig` can name another. With both empty, `hub.session` says `unavailable` with
`not-configured`; `scripts/e2e.ts` builds the app that way, so no test reaches the public Hub. A Production
build without an https Hub fails. A Development build also takes both from the environment it is started
with. The origin has to be https, with a certificate the phone trusts.

Sign-in happens on the Hub's own page, in the system's browser, so every method that page offers works,
passkeys too, without an entitlement. The browser calls back with the address
`NATIVE_HANDOFF_CALLBACK_URIS` has for the variant. Those are the Expo app's: a Hub accepts no others, and
iOS gives the callback only to the app that opened the page, whoever registered the scheme. The app itself
registers `ryco-native`, and shares no Keychain or app group with the Expo app.

The `hub` feature is what the screens show:

| Topic              | Screen                                                                     |
| ------------------ | -------------------------------------------------------------------------- |
| `hub.session`      | Sign-in and the account: what to show, the buttons, why it failed          |
| `hub.account`      | The ways to sign in, the devices, and the question open about one of them  |
| `hub.machines`     | The Hub's machines, each with its trust and why it cannot be used          |
| `hub.machine`      | One machine's page, with the actions it offers                             |
| `hub.security`     | What protects the connection to it, and what to do when something is off   |
| `hub.verification` | Verifying it: by an approval code, or by its fingerprint and safety number |

Every change to the account is a question of `hostedAccountModel.ts`, shared with the Expo app: a row opens it with
`openAccountPrompt`, the app hands over what is typed, and only the core says whether it may start and what came of
it. What was typed is never in the state; new recovery codes and an authenticator's key are, so never log it. The Hub
itself is chosen on the settings page `hub`; `model/changeHub.ts` checks it and forgets the old one, for both apps.

A machine is always named by its node id and its environment id together. Safety numbers are shown and
never logged. `test/hubPlane.test.ts` runs all of it against a Hub and nodes inside the process.

**Coming back.** iOS suspends an app in the background: nothing runs, the sockets die, and the phone may
sleep, which stops the host's timers as well (`JSEngine` makes up for it on the first thing that reaches the
core). When the app is back, the Hub's one owner checks the access again, and every machine somebody wants
gets a fresh relay attempt. An attempt that fails is not the end: `hostedConnectionCoordinator` starts the
machine over after 2 seconds, then later and later, up to a minute, for as long as a screen wants it, and
only while the app is in front: what comes due in a background stay waits for the return. With more machines
than connections, `hostedWorkspaceDiscovery` lets them take turns. Two things stop that: an answer that says
no (access revoked, a machine that is too old), and a security check that failed, which includes every
pairing that ended. The code that judged marks such a failure (`HostedRelayFailure.securityVerdict`); a
missing answer is none. That machine is not asked again, whether the app leaves and returns or not, until
the Hub lists it differently or the person asks, and nothing calls it "reconnecting". Meanwhile the header says
"Reconnecting…" instead of "0 online", and the line over the chats does too; when it goes wrong, the line
offers "Try again" (`chats.retryConnections`, `hostedHub/workspaceRecovery.ts`). The pill beside "Hub nodes"
speaks of the relay connection to the one machine whose settings are chosen; with none chosen it speaks of
the account, and it is gone while the machine list is current. `test/hubSuspension.test.ts` suspends
the core in every way we know of.

**Relay encryption runs in JavaScript.** `docs/relay-e2ee-protocol.md`, 14.7, lets only the server and the
desktop app install native primitives, so the core does not call `installE2eeNativePrimitives` and the host
offers it no cryptography. RycoPlatform's `RelayCrypto` is unused until the specification says otherwise.

**The Keychain** works in the simulator without a team: Xcode gives a build signed ad hoc the identifier
the Keychain asks for. It does not when signing is off, so never build with `CODE_SIGNING_ALLOWED=NO`:
pairing then fails, because its credential cannot be saved. `App/Ryco.entitlements` names the app's own
access group. It stays first when others join it, because the Keychain writes new items to the first one.
Keychain items outlive the app; `RYCO_ERASE_SAVED_STATE=1` starts a
Development build as a new install. The device key, which signs for the Hub, needs a Secure Enclave; the
simulator on a Mac with Apple silicon has one.

### In the JavaScript context

There is no DOM and no Node, only what `host/polyfills` installs. `tsconfig.json` of the package has
neither in its types, lint rejects React and Node imports, and the build fails when a React, React
Native or Expo module ends up in the bundle. The runtime's zustand stores import `zustand`, whose
entry needs React; the web and the Expo app use them as hooks, so the import stays and the bundler and
Vitest alias it to `scripts/zustandVanilla.ts`, the same store without the hook.

The core's console, and uncaught exceptions, are in the system log. A payload that cannot be read is
logged by its command and fields, never its values (`bridge/unreadable.ts`): log no decode error directly. So are promises rejected without a
handler, in a debug build only: JavaScriptCore reports them through a private function.

```sh
xcrun simctl spawn <udid> log stream --level debug --predicate 'category == "ryco-core"'
```

In a Development build Safari's Web Inspector (Develop menu) attaches to the context "Ryco core".

## The shell

`RootView` shows what the core's `access.gate` topic says: the launch surface while saved pairings are
read, the first run (`App/Access/`) while the phone is locked, then the tabs. Each tab has its own
navigation stack, and each sheet has one too. `Router` is the only way to go somewhere.

The routes, their links, detents and presentation are one table,
`packages/mobile-core/src/features/navigation/model/routeTable.ts`, which the Expo app uses too. The
generator writes its names and presentations to Swift. All of its routes open already; most show a
placeholder.

### Build a screen

1. Find the route in `App/<Area>/<Area>Routes.swift`. Its properties are the link's parameters.
2. Write the screen in a file of its own in that directory and name it in the route:

   ```swift
   struct ProjectIssueRoute: AppRoute {
     static let name = NavigationRouteName.projectIssue
     static let title = "Issue"

     var environmentId: String
     var projectId: String
     var number: String

     var screen: some View { IssueScreen(environmentId: environmentId, projectId: projectId, number: number) }
   }
   ```

3. Run `scripts/generate.sh`, because there is a new file.

The shell gives a screen its navigation stack, background, title (`navigationTitle` in the screen wins),
and in a sheet the detents and a Close button. A sheet you present yourself puts RycoDesign's
`RycoDismissButton` (Close, Cancel or Done) in its toolbar. A tab's first screen is `App/<Area>/<Area>Screen.swift`.

Go to a screen with `RouteLink(ProjectIssueRoute(...)) { ... }` in a list, or `router.open(...)` with
`@Environment(Router.self)`. `router.close()` goes back or closes the sheet. A push from inside a sheet
stays in the sheet. A route with `isPlace` (a chat, a project) closes the sheets and replaces an open one
of its kind. `@Environment(Stage.self)` has the stack's `scrollsToTop`, which counts taps on the open
tab, and the `parameters` a link gave the tab.

### Run a command

`core.attempt(command, orSay: "Not saved")` runs it and answers nil when it failed; `core.send` does not wait.
Both say so in one notice at the top of the screen (`App/Support/CoreNotices.swift`), unless the failure is
on screen already. A `try?` around a command needs a comment that says why nobody has to know.

Copy a pairing link, a code or a safety number with `copyText` or `UIPasteboard.putPrivately`: it stays on this phone
and is gone after five minutes.

Subscribe with `TopicReader`, or once in `onAppear`: `onAppear` and `task` also run on the way back from
another screen, and a new store starts empty.

### Add a route

1. Add it to the route table, then `bun run --cwd packages/mobile-core generate:swift`.
2. Add its struct to the area's routes file.
3. Add its line to `App/Navigation/RouteRegistry.swift`; the compiler asks for it.

`Tests/NavigationTests.swift` opens every route from a link.

### Links

`ryco-native://threads/<environment>/<thread>` and every other path of the table. The core reads them
(`navigation.resolveLink`) and says what happens while the phone is locked: a workspace link waits for the
first machine. Try one with
`xcrun simctl openurl <udid> '<link>'`.

A pairing link, opened or scanned, only asks. `connection.reviewPairing` puts the question into the
`connection.pairing` topic, with the host it leads to, and nothing is contacted before
`connection.confirmPairing` names that question. The machine is asked who it is before it gets the token:
if this phone knows it under another address, a second question names both, and only its answer changes the
saved address. Leaving the screen is a no, until the machine has the token. When the saved machines cannot be read, nothing is paired. The token never enters a topic.
The rules are in `features/connection/model/pairingFlow.ts`. A simulator has no camera: a Development build
takes `RYCO_SCANNED_CODE` from the environment for what it would have read, or `RYCO_SCANNED_CODE_URL` for
where to get it at that moment.

`ryco-native://debug/design`, or the palette in Settings, opens RycoDesign's gallery in a Development build.

### When a connection misbehaves

The core keeps the last 600 things that happened to its connections in memory: phases of the app, network
changes, sockets with their close codes, each attempt and what became of it. No address, name, id, token,
safety number or text is in it; machines are `m1`, `m2` (`diagnostics/connectionLog.ts`). In a Development
build `ryco-native://debug/connection-log` writes it to a file. Read it before you start the app again,
because a new start begins a new log. On a phone, with the app still running:

```sh
xcrun devicectl device process launch --device <name> --payload-url 'ryco-native://debug/connection-log' \
  dev.ryco.app.native
xcrun devicectl device copy from --device <name> --domain-type appDataContainer \
  --domain-identifier dev.ryco.app.native --source Library/Caches/connection-log.txt --destination .
```

Opening the link on the phone itself, from Notes for example, does the same as the first command. Leave out
`--terminate-existing`: it would end the app, and the log with it.

## Working on it

Once: `bun install --frozen-lockfile`, `brew install xcodegen`, Xcode 26 or newer. For a phone, copy
`Config/Local.xcconfig.example` to `Config/Local.xcconfig` and set your team, or export
`RYCO_IOS_APPLE_TEAM_ID`.

There is no `expo start`. Each build bundles the core into the app (under a second), so the loop is
build and run:

```sh
node apps/ios/scripts/scratchNode.ts                               # a node with one chat; prints a link
apps/ios/scripts/run.sh --pair '<link>'                            # build, install, start, pair
apps/ios/scripts/run.sh --device <name> --pair '<link>'            # the same on a phone
apps/ios/scripts/generate.sh && open apps/ios/Ryco.xcodeproj       # or work in Xcode
```

**Simulators are shared.** All checkouts on the Mac use five, and `run.sh` and `e2e.ts` take whichever is
free, wait if none is, and give it back when they end. To keep one for longer, as for looking around after
`run.sh`, run a shell inside the helper; what you start there uses the simulator it holds:

```sh
node apps/ios/scripts/simulator.ts zsh
```

A lock is a directory in `~/Library/Caches/ryco-native/locks/` that names the holder's process; one left by
a process that died is taken over. `--simulator <udid>` picks one; any other than the shared five has no lock.

Without `--core-url` a phone needs no Mac afterwards: the core is in the app, and through the Hub it reaches
its machines from anywhere.

`--build-only` stops after building and signing. Xcode signs by itself, for the phones the team already
knows: open the project in Xcode once with a new one connected. A locked
phone gets the app but cannot start it; the script says so.
The Development build is "Ryco Native" (`dev.ryco.app.native`) and stands beside the Expo app.

A phone reaches a node on your Mac only when the node listens on the network; use your own node's link
there, not the scratch node's, which listens on 127.0.0.1.

Run `generate.sh` again after adding, moving or removing a Swift file in the app target. Build output
goes to `~/Library/Caches/ryco-native/dd/<checkout>-<hash of its path>` (`RYCO_IOS_DERIVED_DATA` changes that), for a
phone to `~/Library/Caches/ryco-native/dd/device`. To read the path yourself, source `scripts/env.sh`
from bash: in zsh it gives the wrong one, the same for several checkouts.

**A core from elsewhere.** A Development build started with `RYCO_CORE_URL` (`run.sh --core-url`)
downloads the core from there instead of using the one inside the app. Any static file server over
`packages/mobile-core/dist` will do. It loads once per start; a server that watches and reloads is not
written yet. `RYCO_PAIRING_URL` pairs at the start. Preview and Production ignore all of these.

**Variants** are build configurations with a scheme each: Development, Preview, Production.

## Testing

| What                                       | How                                                      |
| ------------------------------------------ | -------------------------------------------------------- |
| Models, features, bridge, polyfills        | `bun run --cwd packages/mobile-core test`                |
| The JavaScript host, stores, the real core | `apps/ios/scripts/test-runtime.sh` (on the Mac, seconds) |
| Screens against a real node                | `node apps/ios/scripts/e2e.ts`                           |
| The Hub's screens against a real Hub       | `node apps/ios/scripts/e2e-hub.ts` (opt-in)              |
| The whole TypeScript side, before you push | `bun run check:changed`                                  |

Prefer the first that can fail for the bug you have in mind. `e2e.ts` starts a scratch node with its own
data and an agent that answers without a model, creates chats, runs the app's unit and UI tests and stops
the node; `--only RycoUITests/ShellTests` runs a part; repeat the flag
or separate names with commas for more. Checkouts can run it at the same time. A UI test
starts with `launchFresh()`. For what no node can bring about, such as a storage that does not answer,
`changeCore(of:with:)` puts a script behind the core that changes what it hears or says.
A test asks `ScratchNode` for a pairing link, a chat of its own, a second node with the
same repository or a message "from another device". The
words the agent understands (`[steps]`, `[long 300]`, `[approve]`, `[ask]`, `[todo]`, …) are listed at the top of
`scripts/scratchAgent.ts`; they work in the chat too, so a test can put any row or card on screen. That agent
runs in place of the server's Grok Build worker, which `scripts/scratchAgentHook.ts` swaps in the scratch node's processes.
The node has two made-up simulators (`scripts/scratchDevices.ts`): a stand-in for `ssh` answers as a Mac whose devices
play a recorded H.264 clip. Stand-ins for `xcrun` and `adb` keep this Mac's own simulators away from every scratch node,
also in its shells (`scripts/scratchShell.ts`). `[serve]` has the agent start a web page (`scripts/scratchPage.ts`) for the node's
real browser, which is downloaded once into `~/Library/Caches/ryco-native/tools`. `ScratchNode.record(of:)` says
what the simulators and the page were asked to do.
`resetAutomations()` puts the automations of `scripts/scratchAutomations.ts` on the node, which restarts it: call
it before the app starts, and take them away again after the test.
`ScratchNode.addRepository` adds a project with a history and a remote on disk (`scripts/scratchRepository.ts`),
where `[change]` changes files of every kind.
`ScratchNode.startScene` brings about a whole day on up to three machines (`scripts/busyDay.ts`: `busy`,
`quiet`, `one`, `empty`, and `many` with hundreds of chats); `HomeTests` runs on them.

For pull requests the test asks for the node with a forge (`forgeNodePairingLink`): a second node whose `gh`
is `scripts/scratchForge.ts`, a stand-in that answers from a file and never reaches a network. Its pull requests
and issues are listed there, and the project is a real checkout: Git's remote is a repository beside it, so the
machine can make a worktree from a pull request. `setForge(_:_:)` has it refuse something, or be slow, until a test
says otherwise, and `setForgeOnline(_:)` stops that node. A call it does not know fails, and the script prints it at
the end. `ForgeTestCase` holds what those tests share.
`scratchNode.ts --forge` starts one by hand.

`e2e-hub.ts` does the same against a Hub you started for it: it enrolls the scratch node there, signs in on
the Hub's page, verifies the machine both ways and chats over the encrypted relay. It wants the Hub's
address, an account with a password and a command that approves the node, as arguments or from the
environment; the top of the file lists them. Without it those tests are skipped. For a Hub on your Mac it
makes the certificate too (`--create-certificate`): the simulator trusts that one, and only during the run;
the script takes no other.

A simulator never suspends an app. `leaveAndComeBack` in `UITestCase` does what iOS does: it goes to the home
screen, stops the app's process from outside, waits, lets it go on and opens the app, for a few lengths of
time. `TEST_RUNNER_RYCO_E2E_AWAY=26:1200` in the environment of either script replaces them, in seconds in
the background and frozen. The connection log of each return is attached to the results. A stopped process
still has the Mac's clock, so a phone that sleeps is only covered by the core's and `RycoRuntime`'s tests.

Screenshots are attachments; the script exports them and prints where. Look at them there, not by
tapping through a simulator. Give views an `accessibilityIdentifier` of the form `<feature>.<thing>`.

CI does not build the app yet.

## Voice

`features/voice` in the core has three topics, and `App/Voice` and `App/Composer/ComposerDictation.swift` show them.

- **Dictation** (`voice.dictation`): the core owns the phase, the language, where the words go in the draft and what a
  failure says; Swift owns the microphone (`RycoPlatform/Dictation`). `OnDeviceSpeech.swift` is the only place that
  makes a recognizer or a request, and it sets `requiresOnDeviceRecognition`, so a language the phone cannot recognize
  by itself is refused rather than sent to Apple. The language is the keyboard's; only a keyboard without one (emoji)
  falls back to the person's own languages. Sound is never written to a file. Typing, sending or leaving the app ends
  it and keeps the words, and closes the microphone without waiting for the core.
- **Read aloud** (`voice.reader`): the core turns the reply into speakable pieces, and Swift speaks one at a time and
  reports how it ended. `SpokenLanguage.swift` picks the voice's language per piece, so an English paragraph in a
  German reply sounds English. One reply is read at a time; closing its chat stops it, as sharing mode does when it hides
  the chat, and the background or a call pauses it. The app has no background audio mode; instead `ScreenAwake.swift`
  keeps the phone from locking itself while it reads or listens.
- **Haptics while a reply streams** (`voice.streamTicks`): the core counts ticks, already limited in rate, and none
  while somebody dictates; Swift plays them, but not in Low Power Mode. iOS itself mutes them with System Haptics off.

Both ends are small protocols (`DictationService`, `ReplySpeaking`), because a simulator hears nothing. A Development
build takes a script for its ears from `RYCO_DICTATION`, one step per line (`App/Voice/ScriptedVoice.swift` lists them),
and `RYCO_SILENT_VOICE=1` lets it read without a sound. `[speech]` in the scratch node answers with a reply worth
reading: German with an English paragraph, emoji, a table and a wide line of code.

## Open

- **Remote screens**: a tab handed over by a machine behind the Hub shows still pictures one after the other, not
  the live stream (the Hub's connection has no `openHandoffFrameSource`). Only a desktop app hands tabs over, so
  that path has core tests and no UI test. The app is portrait only, so a turned device is drawn small.
- **A project's tools**: the keyboard has no command palette, which the Expo app has on an iPad only. What a
  move or copy says about a refusal comes from `packages/client-runtime` in English.
- **Hub**: email and password sign-in without the browser is only in `apps/mobile`. A passkey prompt of the app's own
  would need the `webcredentials:` entitlement and an entry on the Hub; the browser's needs neither.
- **Live Activity and widgets**: never tried against the Hub's push, which takes a real iPhone. It needs the
  App Group on the app's id and on `<id>.widgets`, and Push Notifications on the app's id, in the team's
  account; a Hub that lists the app's id as a topic, has an APNs key that may send to
  `<id>.push-type.liveactivity`, and answers `liveActivities` (and `liveActivityStart`); then Background
  alerts and Live Activity on in the settings. The minimal Dynamic Island, which takes a second app's
  activity, and the widgets placed on the Lock Screen were never seen on a device. The Expo app still has its own Swift and its own feed (`src/liveActivity`,
  `modules/ryco-widgets`). A push of the Hub
  brings its own counts, and those do not leave temporary chats out.
- **Notifications**: whether an alert that arrives in front shows is asked of the running core; while it still
  starts, every one shows. Approve needs previews to be shown always, and iPhones with Face ID come set to
  "When Unlocked"; most people therefore get Open and Deny.
- **Chats list**: the undo notice belongs to the Chats tab and
  the archive; other screens that archive or pin should share it.
- **Temporary chats** ([temporary-chats.md](temporary-chats.md)): the app cannot start one, as the Expo app cannot. What is
  typed or waiting in one is lost when the system ends the app, since none of it is written down.
- **From outside the app**: a phone build needs the App Group `group.<id>` on `<id>.share`. A form closed after it
  took a share loses it as it loses any task that was not sent, with the files it still showed as arriving. The app
  is also declared in German, so the system's own buttons and dates are German on a German phone while much of
  the app is still English.
- **Tasks** (`App/Tasks`): a task's file only shows its name, as in the Expo app.
- **Automations** (`App/Schedules`): a machine on the Hub that is asleep is not woken up to be asked. A webhook's
  ready-made snippets are only on the web.
- **Thread**: a side chat cannot be continued as a chat of its own, which only the web offers. The text of a page does not
  follow the phone's text size, as on the web. Why a machine refused a pull request watch, and the rows of the
  automatic fixes, are in English.
- **Pull requests** (`App/PullRequests`): moving an unsent review between devices is only in `apps/mobile`. A copy kept from a machine on the Hub cannot be read after a start at which the Hub does not
  answer, as in the Expo app.
- **Files** (`App/Files`): editing a file, find in all files (`ThreadFileSearchRoute`), and SVG and HTML as
  they look instead of as source. A machine reads out texts up to 512 KB; larger ones say so.
- **Projects** (`App/Projects`): a project's settings, its scripts, cloning a repository and copying a project
  to another machine. `ProjectExplorerRoute` shows the files; its issues, workflow runs and work items are
  missing.
- **Terminal** (`App/Terminal`): characters that need composing (Chinese, Japanese, Korean) cannot be typed, taps
  do not reach a program as mouse clicks, scrolling a full-screen program has no momentum, links in the output
  are plain text, and terminals cannot be renamed. What is typed in the first moment after coming back to the
  app, before the machine was asked again, is dropped, as in the Expo app. VoiceOver reads what is on screen but does not announce new output.
- **Which identity the released app gets.** The three variants have ids and URL schemes of their own so
  they install beside the Expo app. Taking over its id would keep people's installs, but its saved
  pairings live in Expo's storage and would have to be migrated.
- **Images in an agent's text load by themselves**, as in the other clients. A text that an agent was talked
  into can put what it read into an image's address, and showing it tells that server. `REMOTE_IMAGES` in
  `features/thread/commands.ts` set to `"ask"` makes every one wait for a tap; whether to is a product decision.
- **Approvals arrive cut.** A machine sends at most 180 characters of what it asks about (`truncateDetail` in
  `apps/server`), so the end of a longer command is on no client. The card says so; the fix is the server's.
- **Contrast in light appearance**: `foregroundTertiary` (#8e8e93, about 2.9:1) and `placeholder` (#a3a3a3,
  about 2.3:1) are below 4.5:1. They come from the approved design.
- **App Transport Security is off** (`NSAllowsArbitraryLoads`): a machine paired over the local network is
  reached over plain http at any address. The App Store asks for the reason.
- **The privacy manifest names no collected data** (`App/PrivacyInfo.xcprivacy`). What the Hub keeps about an
  account has to be declared there and in App Store Connect first.
- **English text in Swift** that says a state or a failure, and so belongs in the core: `App/Thread/ThreadActions.swift`
  (titles of failures, "It is no longer in this chat."), `App/Thread/ThreadScreen.swift` (a deleted chat),
  `App/Thread/Rows/MessageAttachments.swift`, `App/Thread/Requests` ("More below", "Submit", "Decline"),
  `App/Composer/ComposerAttachmentStrip.swift` (upload states), `App/Connection/AddDeviceSheet.swift`,
  `AddMachineScreen.swift`, `MachineScreen.swift` and `PairingScanner.swift`, `App/Hub/HubMachineScreen.swift` (a machine
  nobody lists), `App/NodeSecurity/NodeVerificationScreen.swift` (no camera),
  `App/Support/TopicReader.swift`,
  `App/RootView.swift`, `App/AppModel.swift`, `App/Navigation/StageView.swift`,
  `App/Tasks/NewTaskScreen.swift` and `NewTaskPickers.swift` (no machine),
  `App/Settings/ProviderSignInView.swift`. They stay English when the
  person chooses another language. So do labels and buttons, on the newest screens these: the new task's form, its
  pickers and its Workspace sheet (`App/Tasks/NewTaskScreen.swift`, `NewTaskPickers.swift`, `NewTaskWorkspace.swift`), "Retry", "Edit
  task", "Remove" and "Waiting to start" (`TaskLaunchCard.swift`).
- **Bytes from a machine cross the bridge as base64.** Uploads go from the file, but an attachment that is
  opened and an image in the workspace are read through JavaScript whole; the host has no file for them yet.
- **Languages**: only Settings, the chats list, Tasks, Pull requests, the sources of a new task, Automations, Review,
  source control, find, agents, artifacts, forks, read aloud and dictation have text catalogs, so with the phone in
  German the rest is English, and a chat's menu mixes both: the tabs and their names for VoiceOver, a chat, Statistics, Search, Machines, the Hub account, pairing and
  access, a machine's own page, node verification and the title of the licenses. In Settings the
  defaults for new tasks (`newTaskDefaults.ts`) and the provider sign-in sheet are English too.
  What the Expo app shares of the Pull requests screens is English too.
- **Review and source control**: staging single files, comparing branches, publishing a repository and notes have no
  screen yet. Find in a diff skips unchanged stretches that are not opened.
- **Largest text sizes**: the machine picker lists about three machines before it has to be scrolled.
