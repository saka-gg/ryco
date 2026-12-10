# Native mobile delivery status

**Current as of 2026-10-29.** This is
the concise delivery ledger for the native app. Older design specifications and implementation
plans remain useful as historical records, but this file is authoritative when their status
language disagrees. Delivery states below are explicit; the distinction between merged and open
work is load-bearing.

## Delivered on `main`

- A dedicated Expo/React Native app with native navigation, thread/inbox surfaces, composer,
  approvals, settings, project selection, and the baseline review/diff flow.
- Direct-node and hosted-Hub connection planes over the shared client runtime. Direct/saved nodes
  multi-connect through the supervision map; the hosted plane now acquires connections from
  mounted thread/provider/VCS scopes and retains at most three by scope plus LRU. Hosted operation
  never constructs direct node HTTP URLs.
- The [unified cross-node workspace](./unified-workspace.md): all eligible machines contribute to
  Inbox and Projects without a selected-machine application mode; physical resource keys and
  mutations remain environment-scoped; Mobile and Desktop retain at most three live environments,
  and cached list hydration never acquires one.
- **Native identity v2 is merged**, not on a blocker branch. `6ff51502c` landed 2026-08-13 via
  PRs #352/#353 (polish in #354 the next day): additive v2 contracts, DPoP-mint transport, and
  the full-screen access gate — the workspace navigator mounts only after a revalidated native
  Hub session or a saved direct node with readable credential material. Since 2026-11 a retained
  Hub sign-in also opens it: the stored session credential plus the Hub's confirmation of that
  session within the last 72 hours show the saved, read-only workspace before the Hub has answered
  and while it cannot be reached (`apps/mobile/src/hostedHub/retainedSessionAccess.ts`). It grants
  no connection and no mutation authority, and ends when the Hub says the session is gone. A Hub must explicitly
  advertise the `nativeIdentity` v2 capability or the protocol stays dark and direct pairing
  remains available. Browser identity v1 stays cookie/CSRF; native session material is staged in
  SecretKV and published as a bearer credential only after a durable write/read-back;
  recovery-code sessions are withheld until acknowledgement; browser cookies are never converted
  into native credentials. Ten follow-up commits (`66bd4125b`…`0ef6918fd`) hardened entitlements,
  local sign-out, native iOS confirmations, anti-bot binding, verified-email transitions and the
  identity action hierarchy. The old onboarding sheet is gone.
- Hosted account security, native DPoP sessions, relay E2EE trust state (the §13 pin store with
  crash-atomic promotion and the `anyNodeVerified` marker), and the account email
  verification-link handoff.
- The read-only workspace file browser from PR #330 (merged 2026-08-12, `dc2af6431`):
  tree/search/source browsing, raster/SVG/sandboxed-HTML previews, and deep-link parsing.
- A shared regular-width workspace inspector (`features/workspace/ThreadWorkspaceLayout`): on
  iPad-sized windows the focused workspace tool (Files, Terminal) opens in one column beside the
  conversation, one tool at a time. Phones keep full-screen drill-in routes.
- The thread terminal (`threads/:environmentId/:threadId/terminal`): a full PTY on the node through
  xterm.js in a contained WebView (a generated, hash-pinned document with every network and
  storage class denied), reached from the thread header. Multiple sessions as tabs (up to eight
  started on the device), an accessory row with arrows first, one-shot Ctrl, paste with bracketed
  paste when the program asks for it, and safe error copy. Direct and hosted terminal events go
  through the shared admission path, hosted ones fenced by the session generation. Input is gated
  on the shared mutation readiness and the node's operator rule: viewers, non-owner direct
  pairings and hosted sessions that have not accepted a current snapshot only watch. Sessions keep
  running when the screen goes away; the background suspends the view and the foreground
  re-hydrates it from the node's bounded snapshot rather than replaying buffered output. A mounted
  terminal counts toward the hosted warm set as a mounted thread view does. Terminal content is
  memory-only on the device.
- The agent's device (`threads/:environmentId/:threadId/device`): while a thread's agent has an iOS
  simulator or Android emulator attached, a pill above the composer names it and opens the viewer,
  full screen on a phone and in the workspace inspector beside the thread on a regular-width iPad.
  The picture is live H.264 video with live touch (drag, scroll, long press) wherever the
  connection can stream it: the node's frame socket on a direct connection, the relay channel's
  frame tunnel ([relay frame tunnel](./relay-frame-tunnel.md)) on a hosted one. React Native keeps
  the connection; a generated, network-denied WebView document
  (`apps/mobile/scripts/build-device-stream-renderer.mts`) only decodes with WebCodecs (the
  decoder web's pane uses, `@ryco/client-runtime/deviceVideo`) and reports touches. Without video
  (an older node, a WebView without WebCodecs) the viewer falls back to paced screenshots, JPEG
  where the node encodes it, through the sampler and one-preview lease web's hosted preview uses.
  Either way the stream stops when the screen or app is not in front. A picker chooses among the
  node's booted devices when there are several. The node's owner drives (live touch, Home, and
  Back/Recents on Android, Rotate on iOS; the node's device input rule and the shared mutation
  readiness); everyone else watches. A grabber at the top hides the controls; shake-to-show needs
  a motion sensor module and a new build.
- Since 2026-08-16: Expo/React Native upgrades, deterministic-clock E2EE pairing tests, queued
  messages steering into active turns (`8244e7b92`), and the shared Agent Control queue state
  with proposal approval surfaces (`caf8af36c`, `022d2430c`).
- The interface language ([docs/i18n.md](./i18n.md#mobile)): the shared catalogs and runtime,
  with the device's languages from `expo-localization` and Settings → Appearance → Language as the
  override. The Settings list, Appearance and Chats (auto-settle) pages are translated; the other
  Settings pages and the rest of the app still show English.
- iOS-first simulator/development-client workflows. Android code exists in several platform
  seams, but Android product QA is not complete.

## Node-provenance series

Plan: `docs/superpowers/plans/2026-08-19-mobile-node-provenance-model.md`. The objective: a node
stops being a mode the user is in and becomes an attribute of a row — the test is "if the user
has to know which machine something is on before they can see it, it is wrong." Three things stay
explicit by design: E2EE first contact (one deliberate verification per node, ever), role
(viewer/operator/owner), and machine sleep as a row fact, never a mode.

| Wave | PR   | State     | What it does                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ---- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | #387 | on `main` | Outbox drain gates on the message's own environment; per-environment WS status slots beside the unchanged global.                                                                                                                                                                                                                                                                                          |
| 2    | #388 | on `main` | Per-environment SQLite snapshot cache + persisted Hub node roster: a sleeping machine's projects, worktrees and threads stay rendered, visibly stale from Hub directory presence. Explicit sign-out purges cached content; session expiry deliberately does not.                                                                                                                                           |
| 3a   | #390 | on `main` | Opening a thread re-targets the single hosted connection to its node (debounced and cancel-safe). Unselectable nodes open read-only from cache with one of five bounded reasons; the E2EE status pill settles transients behind a 500 ms threshold with "Not verified"/"Legacy" always breaking through.                                                                                                   |
| 4    | #391 | on `main` | Demotes node out of the interface: no "Nodes" home mode, projects group by project with machines as row provenance, same-repo rows can merge across machines behind the repository-grouping preference, and per-row role/trust markers use the established vocabulary.                                                                                                                                     |
| 3b   | #397 | on `main` | Demand-driven hosted multi-connect: mounted thread/provider/VCS scopes are refcounted, connection lifetime is retained scopes plus LRU under a named maximum of three, non-retained background connections are released, wake-up is staggered, and `delivery-unknown` stays per environment and appears on its own rows. #392's capacity assessment discharged the gate for this exact bound and sequence. |

Two facts the series established that any future work must respect:

- **Relay-socket state does not track node reachability.** Killing a node never surfaces at the
  app's WS layer — the socket terminates at the Hub, which stays healthy. Row liveness comes from
  Hub directory presence (`node.presence.online`), and cached-row staleness is cache provenance
  alone, never transport state. Wave 2's adversarial review found a critical bug from exactly
  this conflation.
- **Aggregation is client-side by necessity.** Relay E2EE makes the Hub forward opaque bytes; it
  cannot see thread titles, project names or approval state. No design may assume the Hub
  composes the inbox, and push notifications later must be contentless-push-plus-client-fetch or
  a locally decrypting notification service extension.

## Recent conversations on this device

The snapshot cache also keeps bounded recent conversation text next to each environment's shell,
so a thread opened right after a cold start shows its last messages before the relay, handshake
and window have completed. A launch reads only each environment's thread list; a thread's text is
read from the device when the thread opens (its screen, a notification tap, a finger on its row). This is a device-local exception to the native app otherwise keeping
only shell metadata. It is separate from the hosted browser client's opt-in storage described in
[the hosted Hub client](./hosted-hub-client.md).

- **What is stored:** the messages (ids, turn ids, role, text and timestamps) and the approval or
  question cards still open (their request ids and the fields the cards show, no attachments) of up
  to 32 recently active conversations per environment, limited to a bounded number of recent messages and a
  bounded amount of text per conversation. The text of one environment also has its own size cap,
  an equal share of the cache's total budget, inside the per-environment record cap, so recent
  conversations alone do not push other environments' cached shells out of the cache. When a cap is
  reached the least recently active conversations are dropped first; the shell is never trimmed to
  make room. Attachments, terminal output, credentials and relay material are never stored.
- **The setting:** Settings, Stored on this device, "Keep recent conversations on this device".
  It is on by default and per device. Turning it off removes the stored text of every environment
  immediately and stops it being stored; the cached shells stay.
- **At rest:** the text lives in the app's local SQLite database, one row per conversation beside
  the environment's thread rows.
  It relies on the operating system's data protection for the app's storage (iOS file protection;
  Android app-private storage), which keeps the files encrypted and unreadable until the device is
  first unlocked after a restart. Once it has been unlocked the app can read them again, also
  while the device is locked later. There is no app-level encryption key.
- **Backups:** the database is ordinary app storage, so operating-system device backups and
  transfers (iCloud and computer backups on iOS; Android Auto Backup and device-to-device
  transfer) can include the stored text, as they include the cached shells and the queued messages
  the app keeps in its SQLite storage. Credentials and relay key material live in the platform
  secure store, not in this database. The app itself never sends the stored text anywhere.
- **Purges:** explicit Hub sign-out, node revocation, removing an environment, clearing a device's
  cache, and turning the setting off remove the text from the app's database, together with the
  shell where the shell is removed. Session expiry does not purge, as for the shell. A copy that an
  operating-system backup already holds is outside the app's reach.
- **Display only:** stored text is shown as last-known state under the existing cached-view
  presentation and is replaced when the thread's live window arrives. It is never a replay
  baseline, a session or a dispatch queue, and it does not make a thread writable: mutations still
  wait for a live connection, and a saved card cannot be answered until the thread's live window
  has arrived.

## Read aloud

A settled assistant reply has "Read aloud" in its footer: it reads the reply with the iPhone's
system voices, turns into "Stop" while that reply is read, with pause and resume beside it.
Starting another reply stops the current one, and leaving the thread stops a reply of it, as on
web. Starting dictation stops reading, and no reply starts while dictation records. A reply shown
as its head is read whole (it is loaded first).

- **One player:** the shared `@ryco/client-runtime/read-aloud` player, segmenting
  (`speakableSegments`) and the controller around it (`createReadAloudController`: reply keys
  scoped to the thread, the person's settings and locale, stopping on leaving a thread) are the
  same code web uses. The app supplies only the engine (`apps/mobile/src/features/readAloud/`).
- **Settings:** Settings, Appearance, Read aloud: the voice (the installed iOS voices by language,
  the app's language first; "System default" follows the iPhone's language), the speed (0.75× to
  2×; 1× is iOS's default speech rate, and the speed scales it as expo-speech does, so 2× is iOS's
  maximum) and "Skip code". They are device-local preferences with web's defaults. A stored voice
  this iPhone does not have reads in the system default voice.
- **Audio:** the app's own module `apps/mobile/modules/ryco-read-aloud` (AVSpeechSynthesizer). A
  reply is spoken content the person started, so it plays with the iPhone set to silent (audio
  session `.playback`, mode `.spokenAudio`). It lowers other apps' music (`.duckOthers`) and
  pauses their spoken audio such as a podcast (`.interruptSpokenAudioAndMixWithOthers`) instead
  of stopping music outright; shortly after reading pauses, stops or ends the session is handed
  back with `.notifyOthersOnDeactivation`, so music comes back up. It never ends a session
  dictation set up.
- **Interruptions:** a call, Siri or an app that takes the audio pauses the reply; when iOS says
  the interruption ended with "should resume", the reply resumes, but only if the interruption
  paused it, not the person. Unplugged headphones pause it for the person to resume. The app has no
  background audio mode and does not get one, so going to the background (or locking the screen)
  pauses the reply; the person resumes it on return.
- **Where:** iOS only. Android, Expo Go and development clients built before the module was added
  do not show the control or the settings. **The module needs a native rebuild** (`pod install`
  and a new development client or app build); no npm dependency was added.

## Open delivery slices

| Slice                    | Repository state   | What remains                                                                                                                                                            |
| ------------------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General thread inspector | Files and terminal | Review and source control still open as their own routes; move them into the shared inspector when they gain regular-width layouts.                                     |
| Mobile source control    | Not on `main`      | Branch/status/actions and the full native review workflow need a scoped PR and current validation.                                                                      |
| Mobile terminal          | iOS simulator QA   | Android device QA, physical-device relay QA and hardware-keyboard QA. Sessions started elsewhere beyond eight keep a tab but share renderer slots.                      |
| Agent notifications      | Push client built  | Local alerts while the app runs; background push (`docs/push-alerts.md`) is built but off until the Hub advertises push. Needs a paid team, a device and the Hub route. |
| Live Activity            | Not on `main`      | Native lifecycle, Hub push-token support, device QA — under the contentless-push constraint above.                                                                      |
| Tablet inspector         | Files and terminal | The split layout is shared by workspace tools; review and source control are not in it yet. Home surfaces are width-neutral single columns.                             |
| iPad keyboard            | Built, untested    | Thread jumps, the command palette and Return-to-send (`KEYBINDINGS.md`) need iPad hardware-keyboard QA; New Task's prompt still inserts a line on Return.               |
| Find in files            | Web only           | The node's `projects.searchContent` and the client runtime's `createWorkspaceContentSearch` are shared; a native screen remains.                                        |
| Agent's device viewer    | Built, no QA yet   | Live H.264 video instead of paced screenshots on direct routes, shake to show controls (a native sensor module), keyboard input, and the node-browser viewer.           |
| Read aloud               | Built, no QA yet   | Needs a native rebuild; on an iPhone: silent mode, a call and Siri during a reply, another app's music, backgrounding and unplugged headphones. Not on Android.         |
| Android                  | Unqualified        | Exercise image/SVG/HTML preview, WebView isolation, navigation, native modules, and relay lifecycle on Android.                                                         |
| Store distribution       | Not complete       | Apple Developer/App Store Connect/TestFlight work remains separate from simulator and Personal Team development.                                                        |

## File-browser acceptance still open (from PR #330)

- Exercise a real `?line=N` file deep link on iOS.
- Qualify the preview paths on Android.
- Decide whether raster zoom/pan and HTML pull-to-refresh belong in the first follow-up.
- Clear render failures when changing preview modes, not only after pull-to-refresh.
- Preserve `expo-image`'s memory-only cache policy for node-owned raster bytes.
- Replace raw filesystem read errors with bounded messages so absolute node paths cannot leak.
- Treat physical-device relay E2EE qualification as a separate release gate; simulator QA does
  not satisfy it.
