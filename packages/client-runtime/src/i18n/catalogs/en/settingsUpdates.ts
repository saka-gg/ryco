/** Settings → Updates and About: update tracks, nightly builds, relaunching and the about rows. */
import { defineMessages } from "../../messages.ts";

export const settingsUpdatesMessages = defineMessages("settingsUpdates", {
  "toolbar.check": "Check for updates",
  "toolbar.checking": "Checking…",
  "toolbar.updateAll": "Update all",
  "toolbar.updating": "Updating…",
  "toolbar.progress": "Updating · {done} of {total} done",
  "outcome.dismiss": "Dismiss",

  "devices.title": "Devices",
  "devices.emptyTitle": "No devices connected",
  "devices.emptyDescription": "Devices this app connects to show up here with their updates.",
  "device.update": "Update",
  "device.updateLabel": "Update {device}",

  "automatic.title": "Update automatically",
  "automatic.description":
    "Install provider CLI updates on their own once nobody has used Ryco for 2 minutes and no agent on this computer is working. Only versions this Ryco release has checked and rates supported, at least 2 days after their release, one at a time. A CLI service node installed with npm or pnpm also updates Ryco itself, 2 days after a release, and restarts only once nobody has used it for 5 minutes and no agent, terminal command, clone or cleanup is running. Other updates still wait for you.",
  "automatic.checksOff": "Acts only on devices whose provider update checks are on.",
  "automatic.unknownSetting": "Update this device to install updates automatically.",
  "automatic.thisNode": "This node",
  "automatic.deviceNote": "{device}: {note}",
  "automatic.desktopNote.installOnQuit":
    "This desktop app also downloads its own updates in the background and installs one when you quit it. It never restarts by itself.",
  "automatic.desktopNote.restart":
    "This desktop app also downloads its own updates in the background. One installs only when you choose Restart.",

  "track.nightly.label": "Nightly",
  "track.nightly.description":
    "Ryco Nightly follows nightly builds. It is its own app with its own data, so Ryco keeps your stable workspace untouched.",
  "track.stable.label": "Stable",
  "track.stableFromNightly.description":
    "Nightly builds now come as a separate app, Ryco Nightly. This copy moves to the next stable release when it is out.",
  "track.stable.description":
    "Ryco follows stable releases. Nightly builds come as a separate app, Ryco Nightly, with its own data.",

  "nightly.description": "Ryco Nightly is the nightly build as a separate app.",
  "nightly.copyConfirmation":
    "Ryco Nightly's chats and settings are replaced by a copy of Ryco's when it starts. Ryco stays as it is. Ryco's node identity and sessions are not copied; schedules and chat goals come over paused.",
  "nightly.checkFailed": "Could not check for Ryco Nightly.",
  "nightly.actionFailed": "It did not work.",
  "nightly.isNightly": "This is Ryco Nightly, with its own data next to Ryco's.",
  "nightly.copied": "Ryco's data was copied in on {date}. Ryco itself was not changed.",
  "nightly.copyFailed": "The last copy of Ryco's data did not happen: {error}",
  "nightly.copyFailedUnknown": "The last copy of Ryco's data did not happen: it failed.",
  "nightly.notInstalled":
    "Try nightly builds as a separate app, Ryco Nightly, with its own data. Ryco stays as it is.",
  "nightly.running": "Ryco Nightly is open. Quit it to start it with a copy of Ryco's data.",
  "nightly.installed":
    "Open Ryco Nightly as it is, or start it with a copy of Ryco's chats and settings.",
  "nightly.switchBack": "Switch back to Ryco",
  "nightly.stableMissing": "Ryco is not in Applications.",
  "nightly.get": "Get Ryco Nightly",
  "nightly.open": "Open Ryco Nightly",
  "nightly.copyAndOpen": "Copy my data and open",

  "relaunch.failedTitle": "Ryco could not restart",
  "relaunch.failedDescription": "Your saved change applies the next time Ryco starts.",
  "relaunch.unavailable": "Desktop restart is unavailable.",
  "relaunch.waitingTitle": "Ryco restarts when its agents finish",
  "relaunch.waitingDescription": {
    one: "{count} agent turn is still running. Your change is saved and applies when Ryco restarts; dismiss this to restart later yourself.",
    other:
      "{count} agent turns are still running. Your change is saved and applies when Ryco restarts; dismiss this to restart later yourself.",
  },
  "relaunch.waitingDescriptionUnknown":
    "Agent turns may still be running. Your change is saved and applies when Ryco restarts; dismiss this to restart later yourself.",
  "relaunch.dialogTitle": "Restart while agents are working?",
  "relaunch.dialogDescription": {
    one: "{count} agent turn is still running on this computer. Applying this change restarts Ryco, which stops it.",
    other:
      "{count} agent turns are still running on this computer. Applying this change restarts Ryco, which stops them.",
  },
  "relaunch.dialogDescriptionUnknown":
    "Agent turns may still be running on this computer. Applying this change restarts Ryco, which stops them.",
  "relaunch.cancel": "Cancel",
  "relaunch.afterFinish": "Restart after they finish",
  "relaunch.now": "Restart now",
  "relaunch.restarting": "Restarting…",
  "about.title": "About",
  "about.version": "Version",
  "about.currentVersion": "Current version of the application.",
  "about.updateAvailable": "Update available.",
  "about.download": "Download",
  "about.install": "Install",
  "about.checking": "Checking…",
  "about.downloading": "Downloading…",
  "about.upToDate": "Up to Date",
  "about.checkForUpdates": "Check for Updates",
  "about.linkFailed": "Could not open link",
  "about.linkFailedDescription": "Failed to open external link.",
  "about.downloadFailed": "Could not download update",
  "about.downloadFailedDescription": "Download failed.",
  "about.installFailed": "Could not install update",
  "about.installFailedDescription": "Install failed.",
  "about.checkFailed": "Could not check for updates",
  "about.checkUnavailable": "Automatic updates are not available in this build.",
  "about.checkFailedDescription": "Update check failed.",
  "about.updateTrack": "Update track",
  "about.thisApp": "This app",
  "whatsNew.title": "What's new",
  "whatsNew.description": "The release notes for {app} {version} and earlier releases.",
  "whatsNew.open": "Release notes",
  "whatsNew.afterUpdatesTitle": "What's new after updates",
  "whatsNew.afterUpdatesDescription":
    "Show the release notes the first time Ryco opens after an update.",
  "whatsNew.afterUpdatesLabel": "Show what's new after updates",
  "providers.title": "Provider updates",
  "providers.name": "Check providers for updates",
  "providers.description":
    "Check installed provider CLIs for newer versions. Disable if you install providers with Nix or another package manager.",
  "providers.resetName": "provider update checks",
  "whatsNew.afterUpdatesResetName": "what's new after updates",
});
