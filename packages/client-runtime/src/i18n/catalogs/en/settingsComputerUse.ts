/**
 * Settings → a device's Computer use page, window capture and the desktop window and power rows.
 *
 * Permission states, keep-awake modes and the device noun are keyed by id
 * (`permission.status.notGranted`, `keepAwake.device.mac`).
 */
import { defineMessages } from "../../messages.ts";

export const settingsComputerUseMessages = defineMessages("settingsComputerUse", {
  "use.copyFailed": "Could not copy. Select the text and copy it manually.",
  "use.loadFailed": "Computer-use settings could not be loaded.",
  "use.requestFailed": "Computer-use request failed.",
  "use.title": "Browser and app control",
  "use.description":
    "Let agents work in apps on this computer while you keep working. An independent Ryco cursor shows their actions. Native tools require Agent Control and a new provider session.",
  "use.enable": "Enable on this computer",
  "use.enabledDescription":
    "Stop any time with ⌘/Ctrl + Shift + Escape. A stopped turn must be restarted.",
  "use.disabledDescription": "Off. Agents cannot inspect or operate apps or browsers through Ryco.",
  "use.enableLabel": "Enable computer use on this computer",
  "use.activity.working": "Working in {target} · {mode}",
  "use.activity.waiting": "Waiting for an agent",
  "use.activity.description": "Current activity on this computer.",
  "use.stopAll": "Stop all",
  "use.permissions.title": "Native permissions",
  "use.permissions.development":
    "Development build: grant permissions to {app} in macOS Settings. If Screen Recording stays denied after granting it, restart this build.",
  "use.permissions.description":
    "Click a permission to request it. Access is checked again when you return from System Settings.",
  "use.permissions.windowsTitle": "Windows native helper",
  "use.permissions.windowsDescription":
    "Windows uses different OS safeguards; macOS permission requests do not apply. This check is diagnostic, not an access grant. Choose access yourself below and handle Windows security prompts manually.",
  "use.permissions.windowsCheck": "Check helper",
  "use.permissions.windowsNotChecked": "Not checked",
  "use.permissions.windowsResponded": "Helper responded; support not qualified",
  "use.permissions.windowsUnavailable": "Helper unavailable",
  "use.permissions.check": "Check permissions",
  "use.permissions.accessibility": "Accessibility",
  "use.permissions.screenRecording": "Screen recording",
  "use.foreground.title": "Allow foreground takeover requests",
  "use.foreground.description":
    "Ask before taking over your mouse and keyboard when background control is unavailable.",
  "browser.title": "Browser Use",
  "browser.description":
    "Ryco Browser has a separate profile. Pair Chrome, Brave, or Edge to use your existing tabs and sign-ins.",
  "browser.descriptionDisabled":
    "Enable browser and app control above to configure Ryco Browser or pair Chrome, Brave, and Edge.",
  "browser.showExtensionFolder": "Show browser extension folder",
  "browser.builtIn": "Built in",
  "browser.connected": "Connected",
  "browser.notConnected": "Not connected",
  "browser.pair": "Pair",
  "browser.enableLabel": "Enable {browser} control",
  "browser.connect.title": "Connect your browser",
  "browser.connect.step1": "Open Extensions, enable Developer mode, then choose Load unpacked.",
  "browser.connect.step2":
    "Select the Ryco extension folder shown below. On macOS, paste its path with ⌘ + Shift + G in the folder chooser.",
  "browser.connect.step3":
    "Open Ryco Browser Control in the browser toolbar and paste the pairing configuration.",
  "browser.connect.openExtensions": "Open browser Extensions",
  "browser.connect.showFolder": "Show extension folder",
  "browser.connect.copyConfig": "Copy pairing configuration",
  "browser.connect.hideConfig": "Hide configuration",
  "browser.connect.folderPath": "Extension folder path",
  "browser.connect.copyFolderPath": "Copy folder path",
  "browser.connect.configLabel": "Browser pairing configuration",
  "browser.connect.copied": "Copied.",
  "browser.connect.replaceNote":
    "Pairing replaces the previous connection. Pair again after restarting Ryco.",
  "apps.title": "App access",
  "apps.description":
    "Apps ask on first use. Blocked apps cannot be inspected or controlled. Changing access stops current work.",
  "apps.findLabel": "Find installed apps",
  "apps.findPlaceholder": "Find installed apps…",
  "apps.find": "Find apps",
  "apps.accessLabel": "Access to {app}",
  "apps.access.ask": "Ask",
  "apps.access.allow": "Always allow",
  "apps.access.block": "Block",
  "beta.serverNotConnected": "This Mac's Ryco server is not connected. Reconnect, then try again.",
  "beta.setupFailed": "Computer setup failed.",
  "beta.title": "Computer Use",
  "beta.windows.unavailable": "Computer Use beta is unavailable on Windows",
  "beta.windows.description":
    "The browser and app control settings below are separate. Native Windows behavior still needs platform validation.",
  "beta.description":
    "With Background only off, Full Access lets Cua control apps, read the clipboard and record the screen without asking. Auto asks once per task unless you allow access for the whole chat.",
  "beta.badge": "Beta",
  "beta.everyChat.title": "Use in every chat",
  "beta.everyChat.on": "Agents can use this Mac in any chat, subject to that chat’s access mode.",
  "beta.everyChat.off": "Off. Start a single task with {command}.",
  "beta.everyChat.alsoAgentControl": "Turning it on also turns on Agent Control.",
  "beta.everyChat.label": "Use Computer Use in every chat",
  "beta.codex.title": "Also in every Codex chat",
  "beta.codex.description":
    "Off: Codex uses its own Computer Use app, and Ryco’s only when you start a task with {command}.",
  "beta.instructions.title": "Instructions for agents",
  "beta.instructions.on":
    "Ryco adds these to the agent’s system prompt when it can use this Mac. Changes apply from the next message.",
  "beta.instructions.off": "Off. Ryco adds no Computer Use instructions to any chat.",
  "beta.instructions.edit": "Edit instructions",
  "beta.instructions.cua": "Full Access and Auto chats",
  "beta.instructions.guarded": "Other chats, and all chats with Background only",
  "beta.instructions.save": "Save",
  "beta.instructions.saveLabel": "Save: {name}",
  "beta.instructions.reset": "Reset to default",
  "beta.instructions.resetLabel": "Reset to default: {name}",
  "beta.instructions.saveFailed": "Could not save the instructions.",
  "beta.setupUnfinished": "Setup isn't finished",
  "beta.off": "Computer Use is off",
  "beta.offDescriptionAgentControl":
    "Asks macOS for two permissions and turns on Agent Control, which gives agents Ryco's private tools.",
  "beta.offDescription": "Asks macOS for two permissions. Ryco checks each one when you come back.",
  "beta.continueSetup": "Continue setup",
  "beta.turnOn": "Turn on Computer Use",
  "beta.helper.title": "Computer Use now runs as {app}",
  "beta.helper.setUp": "Set up",
  "beta.helper.body":
    "It is its own app in System Settings. Allow it once; you can remove Ryco from those lists.",
  "beta.agentControl.enableFailed": "Could not turn it on.",
  "beta.agentControl.turnOn": "Turn on Agent Control",
  "beta.agentControl.off": "Agent Control is off, so agents can't use the computer.",
  "beta.permissions.title": "Mac permissions",
  "beta.permissions.description": "Granted to {app} in System Settings → Privacy & Security.",
  "beta.permission.accessibility.label": "Accessibility",
  "beta.permission.accessibility.detail": "Click, type and read apps.",
  "beta.permission.screenRecording.label": "Screen Recording",
  "beta.permission.screenRecording.detail": "See app windows.",
  "beta.permission.inputMonitoring.label": "Input Monitoring",
  "beta.permission.inputMonitoring.detail":
    "Optional. Lets the Escape key stop an agent and allows foreground takeover.",
  "beta.permissions.turnOnLabel": "Turn on {permission}",
  "beta.permissions.fixLabel": "Fix {permission}",
  "beta.permissions.turnOn": "Turn on",
  "beta.permissions.fix": "Fix",
  "beta.permissions.noInputMonitoring":
    "Without Input Monitoring, agents stay in the background. Stop them with Stop in chat or in the menu bar.",
  "beta.stale.title": "macOS may still list an older {app}",
  "beta.stale.restart": "Quit & Reopen",
  "beta.stale.body":
    "In System Settings, select {app} under each missing permission, remove it with −, add it again, then quit and reopen Ryco.",
  "beta.personal": "Personal Mac permissions",
  "beta.personalDescription":
    "Review access in System Settings. Apps appear after they request permission. You decide each macOS prompt.",
  "beta.folders": "Files and Folders",
  "beta.privacyError": "Could not open System Settings.",
  "beta.profile.title": "Managed Mac permissions",
  "beta.profile.description":
    "Create a privacy profile for one signed app. Your administrator must deploy it through device management (MDM). Exporting a profile changes no permissions on this Mac.",
  "beta.profile.choose": "Choose permissions to preapprove",
  "beta.profile.scope":
    "Selected permissions apply to the entire app after deployment, including outside Ryco. Unselected permissions are omitted. Camera, microphone, Screen Recording and Input Monitoring still require manual approval.",
  "beta.profile.requester": "Choose the app that needs access in the next dialog.",
  "beta.profile.receiver":
    "Choose the app that needs access, then the one app it may control through Automation.",
  "beta.profile.export": "Choose app and export…",
  "beta.profile.saved":
    "Exported the profile for {app}. Deploy it through MDM to apply the policy.",
  "beta.profile.error": "Could not export the privacy profile.",
  "beta.profile.AppleEvents": "Automation",
  "beta.profile.AddressBook": "Contacts",
  "beta.profile.Calendar": "Calendars",
  "beta.profile.Reminders": "Reminders",
  "beta.profile.SystemPolicyDesktopFolder": "Desktop folder",
  "beta.profile.SystemPolicyDocumentsFolder": "Documents folder",
  "beta.profile.SystemPolicyDownloadsFolder": "Downloads folder",
  "beta.profile.SystemPolicyNetworkVolumes": "Network volumes",
  "beta.profile.SystemPolicyRemovableVolumes": "Removable volumes",
  "beta.apps.title": "Always allowed apps",
  "beta.apps.description": "In guarded mode, agents can use these apps without asking again.",
  "beta.apps.empty": "None yet.",
  "beta.approval.removeLabel": "Remove {name}",
  "beta.approval.remove": "Remove",
  "beta.cua.title": "Saved Cua Driver approvals",
  "beta.cua.description":
    "Auto skips the prompt in these chats on this Mac. Removing approval stops any active Auto task in that chat. Temporary chat approvals expire when Ryco quits.",
  "beta.cua.unknown": "Chat {id}",
  "beta.backgroundOnly": "Background only",
  "beta.backgroundOnlyDescription":
    "Use the guarded driver in every mode and block foreground takeover. Changing this stops active tasks.",
  "beta.preview.auto": "Show preview automatically",
  "beta.preview.autoDescription":
    "Open a view-only preview while an agent works. It is never added to model context.",
  "beta.preview.size": "Preview size",
  "beta.preview.sizeDescription":
    "Choose a starting size. Drag the preview to move it or pull any edge to resize it.",
  "beta.preview.compact": "Compact",
  "beta.preview.large": "Large",
  "beta.cursor.title": "Agent cursor color",
  "beta.cursor.description":
    "The color of the agent's own cursor, so you can tell its actions from yours.",
  "beta.cursor.default": "Default cursor",
  "beta.history.title": "Recent actions",
  "beta.history.description":
    "Bounded local activity history. Typed values and clipboard contents are omitted.",
  "beta.history.truncated": "Some older activity is no longer retained.",
  "beta.history.olderFailed": "Could not load older actions.",
  "beta.history.older": "Older actions",
  "beta.history.loadFailed": "Could not load recent actions.",
  "beta.history.refresh": "Refresh",
  "beta.history.load": "Load recent actions",
  "beta.history.empty": "No actions recorded.",
  "beta.stopHint.escape":
    "Escape interrupts the current action. Stop in chat or the menu bar ends the task. Your own input pauses foreground work.",
  "beta.stopHint.default": "Stop in chat or the menu bar ends the task.",
  "capture.conflict.projectScript": "a project script",
  "capture.conflict.command": "“{title}”",
  "capture.pressShortcut": "Press shortcut…",
  "capture.cancel": "Cancel",
  "capture.checkFailed": "Could not check window capture.",
  "capture.unavailable": "This shortcut is not available.",
  "capture.permission.screenRecording": "Screen Recording",
  "capture.permission.inputMonitoring": "Input Monitoring",
  "capture.conflict.armed":
    "{chord} also runs {command} in Ryco, and the capture shortcut takes it over. Choose another shortcut.",
  "capture.conflict.pending":
    "{chord} also runs {command} in Ryco, which the capture shortcut would take over once it works. Choose another shortcut.",
  "capture.conflict.recorded": "{chord} already runs {command} in Ryco. Choose another shortcut.",
  "capture.grantsHint": "The shortcut starts working once the permissions below are allowed.",
  "capture.title": "Window capture",
  "capture.shortcut": "Capture shortcut",
  "capture.shortcutDescription":
    "Press it in any app to attach the frontmost window to the chat you have open. The attachment menu can capture any window without it.",
  "capture.mode.off": "Off",
  "capture.mode.bothOptionKeys": "Both ⌥ Option keys",
  "capture.mode.custom": "Custom shortcut",
  "capture.change": "Change",
  "capture.permissions.title": "Mac permissions",
  "capture.permissions.description":
    "Screen Recording lets {app} capture windows. The Option-key shortcut also needs Input Monitoring. Nothing is asked until you set it up.",
  "capture.permissions.setUp": "Set up",
  "translucency.window.title": "Translucent window",
  "translucency.window.reducedBySystem":
    "Paused while Reduce transparency is on in macOS Accessibility settings.",
  "translucency.window.description": "Let the desktop show through the app window, blurred.",
  "translucency.window.resetName": "translucent window",
  "translucency.sidebar.title": "Sidebar only",
  "translucency.sidebar.description":
    "Keep the content opaque and let the desktop through the sidebar alone.",
  "translucency.sidebar.label": "Translucent sidebar only",
  "translucency.opacity.title": "Glass opacity",
  "translucency.opacity.description": "How much of the window's own color covers the desktop.",
  "translucency.opacity.label": "Translucent window opacity",
  "translucency.opacity.resetName": "glass opacity",
  "translucency.blur.title": "Desktop blur",
  "translucency.blur.unavailable":
    "macOS refused a custom blur here, so the window uses the system material.",
  "translucency.blur.description": "How strongly the desktop behind the window is blurred.",
  "translucency.blur.label": "Translucent window blur",
  "translucency.blur.resetName": "desktop blur",
  "permission.status.granted": "Granted",
  "permission.status.restricted": "Restricted",
  "permission.status.notGranted": "Not granted",
  "permission.status.notRequired": "Not required",
  "permission.status.checkFailed": "Could not check",
  "permission.status.notChecked": "Not checked",
  "keepAwake.mode.off": "Off",
  "keepAwake.mode.reachable": "While reachable",
  "keepAwake.mode.reachable-or-working": "While reachable or agents work",
  "keepAwake.loading": "Loading…",
  "keepAwake.device.mac": "this Mac",
  "keepAwake.device.computer": "this computer",
  "keepAwake.deviceSubject.mac": "This Mac",
  "keepAwake.deviceSubject.computer": "This computer",
  "keepAwake.title.mac": "Keep this Mac awake while plugged in",
  "keepAwake.title.computer": "Keep this computer awake while plugged in",
  "keepAwake.changeFailed": "Unable to change this setting.",
  "keepAwake.state.off":
    "{device} may sleep when idle. Running chats pause and devices that reach it lose access until it wakes.",
  "keepAwake.state.waitingOrWorking":
    "Turns on while agents work, or once other devices can reach {device} through the Hub, the network, or Tailscale.",
  "keepAwake.state.waiting":
    "Turns on once other devices can reach {device} through the Hub, the network, or Tailscale.",
  "keepAwake.state.onBattery":
    "Paused on battery power. Ryco keeps {device} awake again when it is plugged in.",
  "keepAwake.state.reachable":
    "Ryco keeps {device} awake so other devices can reach it. The display can still sleep.",
  "keepAwake.state.working":
    "Ryco keeps {device} awake while agents work. The display can still sleep.",
  "keepAwake.state.pluggedIn": "Ryco keeps {device} awake while it is plugged in.",
  "launchAtLogin.title": "Open at login",
  "launchAtLogin.state.on":
    "Ryco starts in the background when you sign in to {device}, so your other devices can reach it again after a restart.",
  "launchAtLogin.state.off":
    "Ryco starts only when you open it. After a restart, your other devices cannot reach {device} until you do.",
  "launchAtLogin.state.needsApproval":
    "Turned off in System Settings → General → Login Items. Allow Ryco there to open it at login.",
  "launchAtLogin.openSettings": "Open Login Items",
  "launchAtLogin.changeFailed": "Unable to change this setting.",
  "launchAtLogin.notAccepted":
    "The system did not add Ryco to its startup items. Try again, or add Ryco in the system's startup settings.",
});
