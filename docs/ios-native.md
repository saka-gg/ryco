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
     Keychain, storage, URLSession, CryptoKit, timers ◄────────── host functions and services ┘
```

## Where things are

```
apps/ios/
  project.yml              the Xcode project (XcodeGen); Ryco.xcodeproj is generated and ignored
  Config/                  one xcconfig per variant, and Local.xcconfig for this machine
  App/                     the app target: AppModel, RootView, one directory per feature area
  App/Support/             views every feature uses (TopicReader)
  UITests/                 XCUITest, run by scripts/e2e.ts
  scripts/                 generate, run, test
  Packages/RycoRuntime/    the JavaScript host and the Swift side of the bridge
    Contract/Generated/      Swift types of every topic and command; never edited by hand
    Contract/                the protocols those types conform to, KeyedList
    Core/                    RycoCore (commands, subscriptions, restart), TopicStore
    Host/                    JavaScriptCore, its thread, fetch, WebSocket, timers, crypto, log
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
across features. After merging a branch with another feature, run it again.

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
`RowID`, and do not send a path as the key of a `Schema.Record`.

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

Switch over `store.status` (`loading`, `failed`, `showing`) to decide what is on screen. `state == nil`
alone does not mean loading: a view that takes it for that shows a spinner forever.

**Restart.** After `RycoCore.restart()` every open subscription subscribes again by itself; commands in
flight end with `.notRunning`. Nothing the old core still sends is applied from the moment it is stopped,
although its thread may be busy for longer. `ready` carries an `epoch`, new for each JavaScript context, for
hosts that cannot tell cores apart; `RycoCore` gives each its own inbox instead.

**Commands** are what the person did: a payload, then a result or an error. A command declares the
failures a caller handles by name; in Swift they are the cases of a typed error, with a sentence that
can be shown. Everything else arrives as `.unexpected`, also a payload with a number JSON cannot hold
(`Double.nan`), which is never sent. Cancelling the Swift task aborts the handler's
`signal`.

**Signals** are what the app reports unasked: `app-phase` and `network-path`. **Services** are what the
core asks of the app: storage, secrets, the device key, the sign-in browser (`host/services.ts`).

**Versions.** `BRIDGE_PROTOCOL_VERSION` is the envelope's. What features carry is covered by a
fingerprint per feature: a core whose fingerprints differ from the app's does not start, and the app
says which feature differs. That happens when you load a core from a URL into an older build.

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
   conflicts in a generated file, run it again.
5. Test it through the bridge with `startFakeHost()`.
6. Show it.

   ```swift
   TopicReader(NotesListTopic(environmentId: id)) { notes in
     List(notes.lists.rows.rows) { NoteRow(row: $0) }   // NoteRow reads row.value
   }
   ```

   Pass `KeyedRow` to the row's view and read `value` there, not in the list: then only a row that
   changed is drawn again.

A command is called from a task:

```swift
do {
  try await core.run(NotesRemoveCommand(noteId: id))
} catch .failed(.offline, _) { ... } catch { show(error.message) }
```

### Platform services

`PlatformServices` holds one protocol per service. The app starts with `.inMemory()`; replace single
members with real ones in `AppModel`. Until storage and secrets are real, **a pairing is lost when the
app ends**. The network path is a constant too ("online"), so nothing reconnects on a network change yet;
the app phase is real. A new service call goes into `HOST_SERVICES` in `host/services.ts`, then into
`HostServiceDispatcher`. Calls to one service are answered in the order they were made.

### In the JavaScript context

There is no DOM and no Node, only what `host/polyfills` installs. `tsconfig.json` of the package has
neither in its types, lint rejects React and Node imports, and the build fails when a React, React
Native or Expo module ends up in the bundle. The runtime's zustand stores import `zustand`, whose
entry needs React; the web and the Expo app use them as hooks, so the import stays and the bundler and
Vitest alias it to `scripts/zustandVanilla.ts`, the same store without the hook.

The core's console, and uncaught exceptions, are in the system log. So are promises rejected without a
handler, in a debug build only: JavaScriptCore reports them through a private function.

```sh
xcrun simctl spawn <udid> log stream --level debug --predicate 'category == "ryco-core"'
```

In a Development build Safari's Web Inspector (Develop menu) attaches to the context "Ryco core".

## Working on it

Once: `bun install --frozen-lockfile`, `brew install xcodegen`, Xcode 26 or newer. For a phone, copy
`Config/Local.xcconfig.example` to `Config/Local.xcconfig` and set your team, or export
`RYCO_IOS_APPLE_TEAM_ID`.

There is no `expo start`. Each build bundles the core into the app (under a second), so the loop is
build and run:

```sh
node apps/ios/scripts/scratchNode.ts                               # a node with one chat; prints a link
apps/ios/scripts/run.sh --simulator <udid> --pair '<link>'         # build, install, start, pair
apps/ios/scripts/run.sh --device <name> --pair '<link>'            # the same on a phone
apps/ios/scripts/generate.sh && open apps/ios/Ryco.xcodeproj       # or work in Xcode
```

A phone reaches a node on your Mac only when the node listens on the network; use your own node's link
there, not the scratch node's, which listens on 127.0.0.1.

Run `generate.sh` again after adding, moving or removing a Swift file in the app target. Build output
goes to `~/Library/Caches/ryco-native/dd/<checkout>` (`RYCO_IOS_DERIVED_DATA` changes that).

**A core from elsewhere.** A Development build started with `RYCO_CORE_URL` (`run.sh --core-url`)
downloads the core from there instead of using the one inside the app. Any static file server over
`packages/mobile-core/dist` will do. It loads once per start; a server that watches and reloads is not
written yet. `RYCO_PAIRING_URL` pairs at the start. Preview and Production ignore both.

**Variants** are build configurations with a scheme each: Development, Preview, Production.

## Testing

| What                                       | How                                                      |
| ------------------------------------------ | -------------------------------------------------------- |
| Models, features, bridge, polyfills        | `bun run --cwd packages/mobile-core test`                |
| The JavaScript host, stores, the real core | `apps/ios/scripts/test-runtime.sh` (on the Mac, seconds) |
| Screens against a real node                | `node apps/ios/scripts/e2e.ts --simulator <udid>`        |
| The whole TypeScript side, before you push | `bun run check:changed`                                  |

Prefer the first that can fail for the bug you have in mind. `e2e.ts` starts a scratch node with its own
data and an agent that answers without a model, creates chats, runs the UI tests and stops the node.
A test asks `ScratchNode` for a pairing link or for a message "from another device". Screenshots are
attachments; the script exports them and prints where. Look at them there, not by tapping through a
simulator. Give views an `accessibilityIdentifier` of the form `<feature>.<thing>`.

CI does not build the app yet.

## Open

- **Hub sign-in and relay.** The core only pairs directly. Still needed: passkeys, the DPoP signer over
  the `device-key` service, trust records, and passing the host's upgrade headers to the relay socket
  (the host supports them).
- **SHA-256 and HKDF** of the relay's encryption run in JavaScript; the runtime has no native hook for
  them. X25519, Ed25519, P-256 and ChaCha20-Poly1305 use CryptoKit.
- **Chats list**: pins, the message queue, the "woke" marks and hosted machines are not wired in.
- **Thread**: rows are plain text; context hand-offs show a fixed sentence. No composer, no approvals.
- **Which identity the released app gets.** The three variants have ids and URL schemes of their own so
  they install beside the Expo app. Taking over its id would keep people's installs, but its saved
  pairings live in Expo's storage and would have to be migrated.
- Third-party notices for what the bundle contains, an app icon, and localization.
