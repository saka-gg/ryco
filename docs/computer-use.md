# Desktop Computer Use beta

Ryco's macOS Computer Use beta ports Synara 0.9.1's Cua runtime, native input mechanics, isolated browser tools, and view-only chat preview. The guarded input driver is pinned to Cua 0.40.1 with Ryco’s native revision 42, which adds per-key focus checks for window-targeted background scrolling. Its base is Synara 1.0.4's revision 40 patch (Synara PR #1915), ported by Ryco onto 0.40.1 (see `apps/desktop/patches/cua-driver/README.md`). Attribution and MIT licenses are in `docs/licenses/`.

[Window capture](window-capture.md) into the composer runs the same native helper with its own pending store. It shares the macOS grants but does not need this beta turned on.

The macOS build also bundles the official Cua Driver 0.85.0. In guarded mode Ryco uses this binary for app and window lists, display size, cursor position and desktop overviews. It runs with a separate private socket, no overlay and a five-tool read-only manifest. Keyboard-focus queries, window element references, browser sessions and all input stay with the guarded driver. If the observer fails its identity check the guarded driver handles reads. A transport failure ends the affected read without replaying it. No standalone CuaDriver.app installation is required.

For the standalone npm CLI, see [Computer Use readiness](computer-use-cli.md).
The setup steps below require a local Desktop session.

## Turn it on

1. In **Settings → Computer Use**, choose **Turn on Computer Use**. It turns on Agent Control for this Mac if it is off (Computer Use's tools come through it), makes Computer Use available in every chat, and walks you through the two macOS permissions it needs: Accessibility, then Screen Recording. Grant them yourself in System Settings; Ryco notices each grant and moves on. Setup never sends a prompt.
2. Optional: turn on **Input Monitoring** in the same list. It adds the physical **Escape** stop and allows foreground takeover. Without it, agents work only in the background, and **Stop** in chat and **Stop computer use** in the menu bar still end a task.
3. Each permission shows a live badge and a **Fix** button that opens setup for that one pane. If macOS still lists an older build after an update or rebuild, settings says so: remove it from the list with −, add it again, then use **Quit & Reopen**.

Enable **Background only** to keep Escape available while refusing explicit foreground takeover, including on Full Access turns. Changing this setting stops active tasks. Turning it off restores the usual foreground request and Input Monitoring checks. This setting cannot prevent an app from raising its own windows. Password managers and macOS permission dialogs still require manual interaction.

The permissions belong to **Ryco Computer Use**, a small helper app inside Ryco with the Ryco icon (see below), so System Settings lists it, not Ryco. If you allowed Ryco itself before, Ryco says once that Computer Use now runs as Ryco Computer Use and opens its setup when you choose **Set up**; settings shows the same note until it is allowed. You can then remove Ryco from those lists.

After that, any chat from this Mac can use the computer; you don't need a command. `/computer-use` followed by a task still works, also when **Use in every chat** is off. A chat that cannot use the computer (unsupported provider, external OpenCode, Agent Control off, setup not finished) is sent without it; a `/computer-use` task reports what blocks it instead. Turning Computer Use off leaves Agent Control on for its other uses.

Codex brings its own Computer Use app, so **Use in every chat** leaves Codex chats to it. Start a Codex task with `/computer-use` to use Ryco's for that task, or turn on **Also in every Codex chat**.

### Instructions for agents

A session that can use the computer gets a short text about it: which tools to start with, and what to ask you first. It goes into the agent's system prompt (Claude, Copilot, OpenCode), the developer instructions (Codex) or, as Cursor's protocol has neither, the host context sent once with the session's first prompt. It is never part of your message. Longer guidance stays behind `computer_help`.

**Settings → Computer Use → Instructions for agents** edits the text or turns it off, so nothing is sent. There are two: one for Full Access and Auto chats, which use Cua's own tools, and one for the guarded `computer_*` tools. A change applies from a chat's next message, which restarts its session. The instructions only guide the agent: permissions, app approvals and the modes' limits are enforced without them. The setting is `computerInstructions` on the node; the built-in texts are in `packages/shared/src/computerInstructions.ts`.

Drag the view-only preview anywhere in the chat above the composer. Resize it from any edge or corner. Hover or focus to expand, shrink or hide it. Use **Show Computer** to bring it back.

Choose **Place below sidebar** or drag the preview to the far right below the sidebar icons. The preview fits between the icons and the composer. If space runs out, it moves into the chat until there’s room again. Choose **Return to chat** or drag it away to move it freely.

Use **Stop** in the preview to end Computer authority for the task. Hiding the preview only stops its capture subscription. With Input Monitoring, physical **Escape** interrupts the current input and requires a fresh observation before another action.

The bundle macOS grants these permissions to is decided in one place (`apps/desktop/src/computerUse/permissionTarget.ts`): Ryco Computer Use when the build carries it, otherwise Ryco itself.

### Ryco Computer Use

Like OpenAI's Codex Computer Use and Cursor's Cursor Computer Use, Computer Use runs in its own signed app: **Ryco Computer Use** (**Ryco Nightly Computer Use**, **Ryco Computer Use (Dev)** for dev builds), bundle id `<Ryco's bundle id>.computer-use`, in `Ryco.app/Contents/Helpers`. It has no Dock icon and no window. Ryco starts it through LaunchServices when something needs the grants (a permission check, the Escape listener, the Cua driver, a window capture) and closes it 30 seconds after its last program ends, or when Ryco quits or crashes. It is not a login item. The Cua driver and Ryco's Swift helper run as its children, so macOS attributes their Accessibility, Screen Recording and Input Monitoring use to it. It serves only the Ryco app it belongs to (checked by code signature and path), starts only Ryco's own helpers, and relays Ryco's connections to the driver, which accepts host commands only from its parent. Releases sign it with Ryco's Developer ID, so its grants survive updates; ad hoc builds keep the caveat below. `bun run dev:desktop` builds it and keeps one copy beside the dev launcher. If the bundle is missing, Computer Use runs under Ryco as before; `RYCO_COMPUTER_USE_HELPER_APP=0` forces that for diagnosis. The design is in `docs/superpowers/specs/2026-11-07-computer-use-helper-app.md`.

Codex, Claude, Cursor and Copilot use their private session MCP integration. Managed OpenCode Computer tasks launch a dedicated server process; externally configured OpenCode servers and Grok are unavailable. Remote environments and hosted/mobile clients do not acquire control of the local desktop.

A queued task carries a frozen generation. Stop, changing **Use in every chat**, desktop/backend restart, and revoked turn authority invalidate older work. Turning a preference back on does not revive stopped tasks. Provider sessions rediscover the catalog when Computer availability changes.

## Original Cua Driver on a personal Mac

When Computer Use is available on this Mac, the chat's access mode determines how Ryco uses the bundled Cua Driver 0.85.0. This applies both to `/computer-use` and to **Use in every chat**.

- **Full Access** starts the driver without a separate task prompt. It does not save an approval for Auto.
- **Auto** asks before the first Cua action in a task. Choose **Allow for this task** to be asked again next task, or **Always allow in this chat** to remember the choice on this Mac across restarts. In a temporary chat, **Allow for this chat** lasts only until Ryco quits. **Cancel** declines the task.
- Other access modes use the guarded driver. **Background only** selects the guarded driver in every mode. Changing it stops running work.

To make Auto ask again, go to **Settings → Computer Use → Saved Cua Driver approvals** and remove the chat. This also stops its current Auto task. **Stop** by itself ends the task and leaves saved approvals in place. macOS permissions still apply in every mode.

The original mode uses the bundled binary’s `mcp --direct --legacy-mcp` registry under its standard authorization policy. Ryco discovers the platform’s tools and passes their schemas and arguments through its private MCP connection. Start with `list_windows` and `get_window_state`, then use `click`, `scroll`, `drag`, `type_text` or the other advertised tools. Cua can refuse operations under its own policy. Platform support and the tool inventory vary.

Only one original task can use the desktop at a time. A private driver process owns its references and browser state. Stop, turn retirement and desktop lifecycle changes terminate the task. Escape applies when Input Monitoring is available. Termination cannot retract dispatched input or guarantee release of held keys and buttons. Verify the last action before retrying.

**Access scope.** Full Cua tools include clipboard, recording, browser and app control. Ryco’s per-app and clipboard prompts, protected-target filtering, input interruption protocol and activity history belong to guarded mode. Use guarded mode when you need those protections. The original process starts without the foreground flag. An app may still activate itself.

**Personal Mac permissions** opens individual Privacy & Security panes for Automation, Contacts, Calendars, Reminders and Files and Folders. macOS lists apps after they request access. Decide each system prompt yourself. Ryco does not automatically grant system permissions.

## Managed Mac permissions

For a Mac enrolled in user-approved mobile device management (MDM), open **Settings → Computer Use → Managed Mac permissions → Choose permissions to preapprove**. Start with the narrowest set the app needs. The toggles select grants for one export and start off. **Choose app and export…** opens the macOS picker for the requesting signed app. For Automation, choose the receiving app in the second picker. Ryco checks each signature and includes the bundle identifier and designated code requirement.

Review the resulting `.mobileconfig` with the device administrator. Deployment through the device channel grants these permissions to the selected app across the Mac, even outside Ryco. To change a deployed policy, have the administrator replace or remove it. Unselected services are omitted. Exporting another file does not revoke a deployed grant.

Apple's [Privacy Preferences Policy Control schema](https://github.com/apple/device-management/blob/release/mdm/profiles/com.apple.TCC.configuration-profile-policy.yaml) requires MDM for this payload and disallows manual installation. On a personal Mac use **System Settings → Privacy & Security**. Ryco never presses Allow in a system dialog. The profile does not grant camera, microphone, Screen Recording, Input Monitoring or Full Disk Access.

## Guarded interaction and preview

On an enabled Computer Use turn, the private MCP tool list includes all of Ryco’s guarded desktop and browser actions. Use `computer_click` with `count: 2` for a double click or `button: "right"` for a secondary click. `computer_scroll` takes pixel deltas and an observed target. `computer_drag` takes a start and end target. `computer_press_key` also handles chords. Use `computer_help` with the tool name for exact argument schemas.

The tool list is curated. Driver administration, raw mouse-down/up, unrestricted scripts, direct browser debugging commands and trajectory replay are outside this interface. They cannot participate in Ryco's per-action approval and interruption protocol. Use `computer_run` for bounded steps.

Native actions address an exact process/window and observed element reference. Tools include semantic text editing, selection, clicks, keys, scrolling, drag, window controls, menus, clipboard, bounded batches, and on-demand help. Driver-owned browser tools support navigation, DOM actions, dialogs, uploads and downloads within the thread's workspace. Their isolated profile is separate from Ryco Browser and paired personal profiles. `computer_paste` pastes text, or an image or file from the task's workspace, through a preserved clipboard: the driver keeps every clipboard representation (up to 16 MiB, 32 items, 128 formats) and restores it afterwards unless you copied something newer; a clipboard it cannot preserve is refused before anything changes. If a restore cannot finish, the driver puts the saved clipboard back after two minutes and refuses new pastes until then. Paste asks for the target app's approval, not the separate clipboard consent, because the agent never sees the saved clipboard; like browser uploads, it runs without a prompt under full access.

### App approval

The first time an agent acts in an app, Ryco asks: **Allow Ryco to use Safari?** with **Always allow**, **Allow for this chat** and **Don't allow**. Always allow lasts until you remove the app under **Always allowed apps** in settings; Allow for this chat lasts for that chat; Don't allow refuses that app for the rest of the turn. Calls for the same app share one dialog. Browser tools name the browser they act on ("Allow Ryco to use Google Chrome?"), from the process the target was bound from; launching the driver's own isolated browser asks nothing, and its first action asks for it by name. Chrome, Brave and Edge share one identity across names, paths and bundle ids, the same one legacy app denial uses, so a native Chrome window and Chrome's browser route share one approval. An action whose app cannot be named (a coordinate on whatever is under it, a key press with no window) asks **Allow Ryco to use your Mac in this chat?** without Always allow. Password managers, System Settings and macOS security prompts are refused without a dialog, and Ryco itself is never a target.

The backend decides (`ComputerApprovalGate`); the desktop only shows the dialog. Always-allowed apps are stored in `computer-app-approvals.json` next to the audit log, and only a dialog answer adds one. Clipboard access asks separately on every call. Full-access turns skip app approval. Foreground use additionally requires an explicit human visible-use request; full access alone does not grant it. It also needs Input Monitoring: without it, or while its listener has failed, foreground calls are refused (`foreground_needs_input_monitoring`) with a message that points to Settings → Computer Use.

An app dialog left unanswered closes after five minutes, a clipboard dialog after 30 seconds, and no input is sent; the agent may ask once more about that app in the turn, and a second unanswered dialog ends asking about it. One tool call waits 30 seconds for an answer; the agent calls again to keep waiting, and an answer given in between is kept for that call. Dialogs appear one at a time, and a dialog's five minutes start when it appears. When no dialog can be shown (no Ryco window, too many open), the agent may retry twice before the turn stops asking. Lock, sleep and user-session changes pause input and clear Allow for this chat answers, and answers given before the interruption that no call collected yet; Always allow stays. An answer to a dialog that was still open counts.

With Input Monitoring granted, the Escape and human-input listener must be ready before input: if it does not report ready within ten seconds it is restarted with backoff, and input stays paused until it is ready. Without Input Monitoring, tasks run in the background only, without the Escape stop. Unknown action effects are reported as uncertain and must not be replayed automatically.

Several chats can use the computer at the same time. Each one gets its own cursor, and chats working in different apps run side by side: reading a window, taking a screenshot or reading the accessibility tree never waits for another chat's typing or clicks in another app. Two chats that need the same app take turns: the second waits up to 45 seconds for the first to finish its turn, then reports that the app is busy and that nothing was sent. The Cua driver itself only lets text and value changes addressed to an accessibility element run at the same moment in different windows; other clicks and keys from different chats alternate one action at a time, which is quick enough that both make progress. Foreground use, menus, the clipboard, drags, launching apps, window and app visibility changes, and Space reservations still use the whole desktop and run alone. Stop in one chat ends only that chat's work, unless that chat is in the middle of whole-desktop work such as a foreground action, which interrupts every chat. Because the driver has one input gate, stopping a chat in the middle of an action also cuts off any action another chat is sending at that exact moment; that chat is asked to look at its window again before it continues. Physical Escape still interrupts every chat. The design is in `docs/superpowers/specs/2026-11-06-computer-use-parallel-sessions.md`.

The floating preview follows the exact window or browser tab, uses a native JPEG stream when available, and falls back to one-second target stills. Each visible chat gets its own live stream of its own window, up to four at once; a fifth visible chat takes over the stream that was updated longest ago, and that chat shows stills until a stream frees up. You can drag, expand, dock, hide or stop it. Replacement targets clear old pixels; same-target capture gaps keep the last image. Hidden or background app tabs release capture demand. Preview pixels stay local and are never attached to model context.

Settings include automatic preview, preview size, cursor color and on-demand, paginated local activity history. Typed values and clipboard contents are omitted. The desktop and backend share the same bounded, sanitized audit reader.

### OpenAI's Computer Use in Codex chats

Codex chats load your `~/.codex/config.toml`. With the ChatGPT/Codex desktop app installed, that
brings OpenAI's own Computer Use, which Codex models often prefer. It is a separate tool with its own
helper app, permissions and cursor; Ryco neither hides nor controls it. When it asks to use an app,
Ryco shows its request in the chat (**Codex Computer Use**: Allow for this chat, Always allow,
Deny). Full access allows the app for that chat without asking, like Ryco's own Computer Use, and
never grants Always allow on your behalf; see [Codex: Questions from MCP servers](providers/codex.md#questions-from-mcp-servers-computer-use-and-others).
Other providers use Ryco's Computer Use.

## Build and validation

`bun run build:desktop` builds the Swift helpers (including Ryco Computer Use) and provisions the verified Cua artifact on macOS. Source builds require the Rust version pinned in `packages/shared/src/cuaDriverRelease.json`; install it with `rustup toolchain install 1.97.1`. The build selects that toolchain without changing your default. `RYCO_CUA_ARTIFACT_DIR` can point to an existing checksum/provenance-verified artifact. Explicit artifacts fail verification if stale. Managed cached artifacts are verified on reuse and rebuilt from the pinned source when missing or invalid. Distribution packages stage and sign both native executables.

Automated host, backend, tool, queue-authority, packaging and browser tests do not prove live macOS TCC behavior. Qualify permissions, Escape, background input and focus restoration using the exact signed app build and disposable targets. Never treat imported upstream results as Ryco qualification.

## Legacy controls and existing browser profiles

The separate browser/legacy section retains the prior Poracode controller for other platforms and the explicit browser-extension pairing flow. On macOS, native model tools use the new beta runtime; legacy paired browser controls retain their own opt-in policy.

The remaining sections describe the legacy controller and paired browser integration, including their separate tool names, permissions and validation commands.

### Existing browser profiles

Enable Chrome, Brave or Edge, then click **Pair**. **Open browser Extensions** opens the selected browser's extension manager. Choose **Show extension folder**, then **Copy folder path** to avoid searching through folders. Enable Developer mode and choose Load unpacked; on macOS use ⌘ + Shift + G in the folder chooser to paste the path. **Copy pairing configuration**, open **Ryco Browser Control** in the browser toolbar, and paste it there.

Canceling the browser’s debugging session (including taking over with DevTools) disconnects Ryco and disables automatic reconnection. Use the extension’s pairing flow to reconnect explicitly.

Pairing is scoped to that browser profile and replaces the previous connection for that browser. Pair again after restarting Ryco. The extension uses the browser's debugger API, so the browser may display its own debugger indicator. It works with the profile's existing sign-ins. Firefox and Safari are not supported by this extension.

Chrome's supported app-assisted install flow on macOS/Windows requires a published Web Store extension and user confirmation. Ryco's development extension is currently unpacked; this guide keeps Developer mode and installation under the user's control. See [Chrome distribution requirements](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions).

Permission checks use a separate, fresh helper process and do not capture screenshots or interrupt active native input. App-discovery failures are reported separately. In development, the settings panel identifies the current app bundle so permissions can be granted to the correct build. An installed Ryco build and a development launcher may have separate macOS permissions.

### What the agent can do

| Native apps                                                    | Browsers                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Discover installed/running apps and windows                    | List existing tabs or open an isolated/background tab                             |
| Capture one approved window and inspect its accessibility tree | Read a bounded page snapshot with element references and capture screenshots      |
| Click, double/right click, type, press keys, scroll and drag   | Click, hover, fill inputs, select options, type, press navigation keys and scroll |
| Find accessible controls, set their values and invoke actions  | Navigate, reload, go back/forward, show or close a tab                            |
| Launch apps; request explicit foreground activation            | Use the same browser controller for built-in and paired profiles                  |

Native actions display an independent animated cursor and a target badge. Browser actions display a cursor inside the page and a desktop activity badge. Background control does not move your physical pointer. Hidden/occluded targets can remain behind your work when the operating system and target app support it; show a browser tab to watch its page cursor.

A menu-bar item with the Ryco glyph shows one calm status line for every Computer Use session, legacy and beta alike: which apps agents are using ("Ryco is using Safari", "Ryco is using Safari and Notes", "Ryco is controlling 3 apps" when one has foreground control), never the individual actions. With several sessions it lists each app, and it offers **Stop computer use**. A session leaves the list one minute after its last action, when its task ends, or on stop. The legacy on-screen badge announces the same line once when it changes and fades after five seconds; the cursor fades eight seconds after the last action. On macOS, native window capture also opens a real ScreenCaptureKit stream: macOS 14 and newer show the purple sharing indicator with a live preview of the selected window and a stop control. Ending sharing in macOS stops all computer use and revokes the active turns; the agent cannot restart it within the stopped turn. Release, Ryco's stop shortcut, app shutdown, and one minute of inactivity end the native stream. Desktop and browser control share the same compact cursor.

**Stop all**, or **⌘/Ctrl + Shift + Escape** while enabled, cancels control. If another app owns that shortcut, use Stop all. Changing access also cancels current work. Stopped turns must be restarted. Concurrent turns cannot interleave actions in a claimed target; claims last 60 seconds after their last use or until the agent calls `release`.

For uninterrupted use, leave **Allow foreground takeover requests** off. Built-in Ryco browser opens stay in the background workspace; agent `show` and `visible:true` do not open separate windows. Use the preview beneath Overview or open the workspace Browser panel to watch, and choose **Pop out** manually for a separate window. For external browsers, `show` and `visible:true` require the same explicit foreground permission as native activation. On macOS, background keyboard input uses the app's existing keyboard window and never sets `AXMain`, `AXFocused`, or raises the window. If a different window needs text, use `find_elements` + `set_element_value`; unsupported background input is refused. The macOS cursor overlay uses a non-activating panel.

Background support varies by app and operating system. Refused native operations remain refused; Ryco never silently switches to your physical mouse/keyboard. Foreground use requires enabling **Allow foreground takeover requests** and accepting a separate per-turn dialog. macOS Chromium/Electron native scroll and drag can be refused; use the browser connection for page interactions.

### Boundaries and current limits

- Both observation and input require a current provider turn and local opt-in. App denial is shared between canonical native Chrome/Brave/Edge identities and their extension routes. Ryco and macOS permission-management apps are excluded from native targets.
- Native window/process identity is rechecked before actions. Browser element references are scoped to the observed document and turn. Navigation invalidates them.
- Browser tools expose bounded actions, not arbitrary JavaScript or CDP commands. The built-in browser has no Ryco preload, denies downloads and site permissions, and does not launch external URL schemes; its manual element picker (a user action, not an agent tool) also works over CDP from the main process. The current snapshot targets the main document and open shadow roots. The built-in Ryco browser also offers waits (element, text, URL, load, network idle), bounded console/network diagnostics (credentials, URL query values and known secret formats redacted), viewport and color-scheme emulation, and automatic answers to page dialogs that agent actions open; paired external browsers support waits for element, text, URL and load only, and get the same per-action dialog answers (below) through the extension. While an agent action runs, Ryco temporarily replaces the current page's `alert`, `confirm` and `prompt` with fixed code, so dialogs that page opens during the action do not show native windows; pages can notice this. Dialogs from a page the action loads (navigation, reload, a followed link), from iframes, or from page code that kept a reference to the original functions can still show a native dialog. As soon as you use the tab, the action stops, or it runs out of time, the page's own functions are back; in a paired external browser Ryco cannot see your input in the page, so they come back when the action ends or runs out of time (the code also removes itself after that budget if the browser stops answering). A page can notice and tamper with that code during the action, including what it reports to the agent, and answers given just before the page navigated away are not reported. Tabs the agent opened in the built-in browser never show a page dialog at all, shown in the Browser panel or not, and whoever triggers it: Electron answers it at once (alerts closed; confirmations and prompts cancelled; leave-page warnings keep the page), and the agent sees what it said in its next result for that tab. Dialogs in your own project tabs stay yours. In a paired external browser a dialog the per-action answers miss (iframes, saved references, a page the action loads, leave-page warnings) still blocks the action until its request times out. Agents can upload files from their thread's own workspace into Ryco browser pages (relative paths to regular files, no links, at most 32 files and 256 MiB per upload): the backend copies them into a private desktop folder outside the workspace, the page receives only those copies, and Ryco deletes them when the page navigates, crashes or its tab closes. A file picker that an agent click opens in a background tab waits for the agent's upload instead of opening a native panel, as long as the agent's debugger session in that tab lasts: stopping the agent, a browser command that times out, or opening DevTools on the tab ends it, and a picker the page opens after that can show a native panel. Tabs you can see keep the normal picker. Iframe content and downloads are not implemented.
- This policy governs these Ryco tools. It is not an OS sandbox around a provider's separately enabled shell, MCPs or other automation tools, nor does it constrain what an already approved terminal/scripting application could do.
- The bridge listens only on loopback, rejects web origins and requires an ephemeral backend credential passed privately through desktop bootstrap. Tokens are rotated on backend restart and never included in provider tool arguments. Browser pairing tokens remain local to the explicitly paired extension.
- Native control has been exercised on macOS. The upstream helper includes Windows and Linux implementations, but Ryco's native behavior on those systems still needs platform qualification. This is not a guarantee of complete Codex/Claude feature parity. On Windows, Settings shows the macOS beta as unavailable and provides a diagnostic check of whether the legacy native helper responds, not a permission grant. Windows does not use macOS Accessibility or Screen Recording requests; decide any Windows security prompts yourself. These settings do not enable the beta or change access policy.

Locked use remains a future feature. Native control requires an unlocked desktop; granting Screen Recording and Accessibility does not enable operation through the macOS lock screen.

#### Capturing a simulator phone

Xcode 27 replaces Simulator with **Device Hub**, under `Xcode.app/Contents/Applications/DeviceHub.app`. Use `apps` with `query: "Device"` (or `query: "Simulator"` for older Xcode), then `windows` and `observe` on the window for the intended device. Installed-app search covers both Xcode directory layouts, including renamed Xcode bundles. In Device Hub, use **Open in New Window** for a phone-only capture. A device window must be open; a booted headless device alone is not a desktop window. Avoid showing the same device in both the main hub and a detached window: Device Hub can expose the other view's accessibility coordinates. If clicks are refused or coordinates fall outside the window, reopen the intended view and list its windows/elements again. Ryco refuses ambiguous targets rather than clicking another window.

Observation returns the window image even when its accessibility tree is unavailable, provided the window identity and geometry still match. A sparse accessibility tree is not evidence of a blank phone screen. Use `accessibility: false` for screenshot-only observation and `max_dimension: 2400` (up to 3200) when small phone text needs more detail. Convert image coordinates to window coordinates by dividing by the returned screenshot `scale`.

`screenshotStatus` distinguishes `captured`, `unavailable`, and `not_requested`. If requested pixels are unavailable, the tool reports an error and retains any available text and failure notes; the agent must not claim visual verification. Screenshots are freshly requested from the same window filter as the live macOS sharing session, so the agent never receives a cached frame from before its latest action. The preview runs at five frames per second without audio; screenshots retain Retina detail. Only one window is shared at a time. If native sharing cannot start, capture reports a failure instead of silently falling back to an unindicated capture path. macOS 13 keeps a live sharing stream but uses its older screenshot API for still images. This captures the simulator window, not a direct connection to a physical iPhone.

Device Hub ignores process-targeted mouse clicks. Ryco routes a single background left click to an unambiguous, enabled accessibility control at that point instead. Ambiguous or unsupported clicks are refused; use `find_elements` with `invoke_element` or `set_element_value`, or explicitly request foreground input. Always inspect the resulting screen after input.

Browser element actions check visibility and whether the target is covered or has moved before delivering input. Fill/select also respect disabled and read-only controls. A replaced browser connection requires a fresh observation even if it reuses tab identifiers.

### Development and validation

On macOS, a permission toggle applies to a code identity, not just an app name. If permissions remain denied after granting them and restarting, check the app's signature with `codesign --verify --deep --strict /Applications/Ryco.app`. Invalid or unsealed Electron bundles can be attributed to an executable path instead of Ryco's bundle identity. Packaged Ryco diagnoses invalid app/helper signatures without changing the permission result or requesting access.

Non-notarized macOS artifacts are locally (ad hoc) signed after packaging, including their native helpers. They still require the unsigned-install procedure and are not Developer ID signed. Ad hoc signatures do not provide a durable identity across code updates; use Developer ID signing for distribution that preserves identity across versions. After replacing an invalid build with a correctly signed one, macOS may require the user to remove the old permission entry and add the current app again. Ryco does not automate these permission changes.

The helper's source commit and Apache-2.0 license are in `apps/desktop/native/computer-use-helper/UPSTREAM.md` and `LICENSE`. Install Rust 1.98.1 with `rustup toolchain install 1.98.1 --profile minimal`. `bun run build:desktop` builds and stages the helper and extension; macOS produces an Apple Silicon (`arm64`) helper. Native executables, Cargo intermediates, and Swift module caches persist under `~/.ryco/cache/native-builds`, outside cloud-synced checkouts. Identical worktrees share checksum-verified artifacts; source, architecture, compiler/SDK, and build-setting changes invalidate the relevant artifacts. Set `RYCO_NATIVE_BUILD_CACHE_DIR` to relocate this cache, or delete it to force a cold rebuild. `bun run dev:desktop` uses `build:native:dev` to build for the current architecture, so on macOS it needs a native `arm64` Node and Bun rather than ones running under Rosetta. `RYCO_DESKTOP_ARCH` explicitly selects `arm64` or `x64` on Linux and Windows; macOS accepts only `arm64` and refuses Intel (`x64`) and universal builds. A first build for new inputs still needs compilation, and Cua source provisioning still needs its pinned toolchain and network access. Set `CARGO_TARGET_DIR` when invoking the helper build script directly to override this location (relative paths resolve from the helper source directory). Source and lockfile are pinned, and startup verifies protocol version 3.

Use Bun 1.4.0 and `bun install --frozen-lockfile`. Focused automated checks:

```sh
bun run --cwd apps/desktop test src/computerUse
bun run --cwd apps/server test src/agentControl/Mcp/computerTools.test.ts
bun run --cwd apps/web test:browser src/components/settings/ComputerUseSettings.browser.tsx src/components/settings/ComputerBetaSettings.browser.tsx
```

Live tests use temporary profiles and disposable local fixtures. Run the native and simulator suites sequentially: independent helper processes share macOS capture/accessibility resources and concurrent live runs can time out. Within Ryco, the computer-use controller decides which of its own calls may run at the same time.

```sh
bun run --cwd apps/web test:browser:install
bun apps/desktop/scripts/computer-use-native-smoke.ts
bun apps/desktop/scripts/computer-use-simulator-smoke.ts <booted-simulator-UDID>
node apps/desktop/scripts/computer-use-smoke.mjs browser
node apps/desktop/scripts/computer-use-smoke.mjs integration
```

The native test requires macOS and granted native permissions. The integration test exercises real MV3 extension pairing and background form control, bridge authentication, revocation, token rotation, and overlay movement without pointer/focus takeover. It does not connect to personal browser profiles.

The simulator test requires an iOS 26+ simulator with exactly one matching Device Hub/Simulator window open. Select a dedicated test device explicitly using its UDID from `xcrun simctl list devices booted`. The test installs a disposable SwiftUI fixture, verifies 20 background taps against the visible counter, enters Unicode text, checks fresh screenshots at two resolutions, and removes the fixture afterward. It leaves the device running. For local Expo development, `NODE_OPTIONS=--dns-result-order=ipv4first` prevents a localhost server from binding only IPv6 while advertising IPv4 bundle URLs.
