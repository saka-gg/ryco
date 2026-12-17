/**
 * The settings page's shell: sections and groups, navigation, search chrome, the device bar,
 * device cards and pages, the shared row primitives, and the section bodies' own headings.
 *
 * Section, group and device tab names come from the shared section model
 * (`state/settings/settingsSections.ts`, also read by mobile and the command palette), so English
 * has one source; translations name each key.
 */
import {
  SETTINGS_DEVICE_PARTS,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  type SettingsDevicePartId,
  type SettingsGroupId,
  type SettingsPageSectionId,
} from "../../../state/settings/settingsSections.ts";
import { defineMessages } from "../../messages.ts";

type SectionKey =
  | `section.${SettingsPageSectionId}.title`
  | `section.${SettingsPageSectionId}.description`;

const sectionMessages = Object.fromEntries(
  SETTINGS_SECTIONS.flatMap((section) => [
    [`section.${section.id}.title`, section.title],
    [`section.${section.id}.description`, section.description],
  ]),
) as Record<SectionKey, string>;

const groupMessages = Object.fromEntries(
  SETTINGS_GROUPS.map((group) => [`group.${group.id}`, group.title]),
) as Record<`group.${SettingsGroupId}`, string>;

const devicePartMessages = Object.fromEntries(
  SETTINGS_DEVICE_PARTS.map((part) => [`devicePart.${part.id}`, part.title]),
) as Record<`devicePart.${SettingsDevicePartId}`, string>;

export const settingsMessages = defineMessages("settings", {
  ...sectionMessages,
  ...groupMessages,
  ...devicePartMessages,

  "page.title": "Settings",
  "page.close": "Close settings",
  "page.closeTooltip": "Close <kbd>Esc</kbd>",
  "page.loading": "Loading settings",
  "page.thisApp": "This app",
  "nav.label": "Settings sections",
  "nav.thisDevice": "this",

  "search.placeholder": "Search settings",
  "search.clear": "Clear search",
  "search.noMatchTitle": "No settings match “{query}”",
  "search.noMatchDescription": "Try a shorter word, or look through the sections on the left.",
  "search.resultCount": { one: "{count} setting", other: "{count} settings" },

  "deviceBar.label": "Device values shown",
  "deviceBar.valuesFor": "Values for",
  "deviceBar.allDevices": "All devices",
  "deviceBar.more": "More",
  "deviceBar.search": "Search devices",
  "deviceBar.otherDevices": "Other devices",
  "deviceBar.noMatch": "No devices match.",
  "deviceBar.onDevice": "On {device}",

  "notice.sharedRowsNoAccess":
    "Your access to {device} does not allow changing its settings. Shared settings below change every device you can.",
  "notice.sharedRowsOffline":
    "{device} is offline. Shared settings below change every device you can reach, and {device} when it reconnects. Its own settings show then.",
  "notice.chooseDeviceTitle": "Choose a device",
  "notice.chooseDeviceDescription": "Pick a device above to see the settings it keeps.",
  "notice.deviceOffline": "{device} is offline",
  "notice.deviceConnecting": "Connecting to {device}…",
  "notice.deviceNotConnected": "{device} isn't connected",
  "notice.availableOnReconnect": "Its settings will be available when it reconnects.",
  "notice.connectToManage": "Connect to {device} to manage its settings.",
  "notice.noAccessTitle": "No settings you can change",
  "notice.noAccessDescription": "Your access to {device} does not allow changing its settings.",
  "notice.offlineBanner":
    "{device} is offline. Its own settings show again when it reconnects; shared settings you change meanwhile reach it then.",

  "device.kind.this-computer": "This computer",
  "device.kind.hub": "Hub device",
  "device.kind.remote": "Remote environment",
  "device.kind.ssh": "SSH environment",
  "device.roleLine": "{kind} · {installation}",
  "device.status.online": "Online",
  "device.status.connecting": "Connecting",
  "device.status.offline": "Offline",
  "device.status.offlineLastSeen": "Offline · Last seen {time}",
  "device.thisComputer": "(this computer)",
  "device.version": "v{version}",
  "device.versionUnknown": "Version unknown",
  "device.updateReady": "update ready",
  "device.providerCount": { one: "{count} provider", other: "{count} providers" },
  "device.listLabel": "Devices",
  "device.emptyTitle": "No devices yet",
  "device.emptyDescription": "Devices this app connects to show up here.",
  "device.fact.version": "Version",
  "device.fact.providers": "Providers",
  "device.fact.providersSetUp": "{count} set up",
  "device.fact.runsAs": "Ryco runs as",
  "device.tabsLabel": "{device} settings",
  "device.shownWhenConnected": "Shown when {device} is connected.",
  "device.ownerOnly": "Only an owner of {device} can see and change this.",
  "device.accessElsewhere":
    "Network access, pairing links and authorized clients are set on {device} itself. Its Security tab shows who can reach it.",
  "device.onHub": "On the Hub",
  "device.hubDetailsTitle": "Device details",
  "device.hubDetailsDescription":
    "See {device}'s version and when it was last seen, rename it or remove its access.",
  "device.openOnHub": "Open on Hub",

  "row.resetTooltip": "Reset to default",
  "row.resetLabel": "Reset {setting} to default",

  "heading.keys": "Keys",
  "heading.preview": "Preview",
  "heading.tabs": "Tabs",
  "heading.devices": "Devices",
  "heading.askBefore": "Ask before",
  "heading.openIn": "Open in",
  "heading.pullRequests": "Pull requests",
  "heading.chats": "Chats",
  "heading.thisDeviceDefaults": "This device's defaults",
  "heading.settingsFile": "Settings file",
  "heading.logs": "Logs",
  "heading.logsFolder": "Logs folder",
  "heading.sleep": "Sleep",
  "heading.startup": "Startup",
  "heading.statistics": "Statistics",

  "restore.action": "Restore defaults",
  "restore.deviceTitle": "Restore this device's defaults",
  "restore.deviceDescription":
    "Reset the settings this device keeps on this page's sections to their defaults. This app's settings stay.",
  "restore.appTitle": "Restore this app's defaults",
  "restore.appDescription":
    "Reset this app's settings to their defaults. Devices keep theirs. Back up first to keep a copy.",

  "statistics.title": "Usage and activity",
  "statistics.description": "Tokens, cost and activity over time.",
  "statistics.open": "Open statistics",
  "select.placeholder": "Choose…",

  "notifications.title": "Notifications",
  "notifications.alertsTitle": "Thread alerts",
  "notifications.alertsDescription":
    "Get alerted when a thread on any connected machine finishes, fails, or needs you. Works while Ryco is open on this device.",
  "notifications.allow": "Allow notifications",
  "notifications.blocked":
    "Notifications are blocked in this browser. Badges and sound still work.",
  "notifications.unsupported":
    "This browser can't show notifications here. Badges and sound still work.",
  "notifications.mode.off": "Off",
  "notifications.mode.notifications": "Notifications",
  "notifications.mode.sound": "Sound",
  "notifications.mode.notifications-and-sound": "Notifications and sound",
  "notifications.inAppTitle": "In-app alerts",
  "notifications.inAppDescription":
    "Show a toast with Open thread when another thread finishes or needs you while Ryco is in front.",
  "notifications.inAppLabel": "Show in-app alerts for other threads",
  "heading.behavior": "Behavior",
  "heading.confirmations": "Confirmations",
  "restore.confirm": "Restore default settings?\nThis will reset: {settings}.",
  "restore.setting.theme": "Theme",
  "restore.setting.timestampFormat": "Time format",
  "restore.setting.language": "Language",
  "restore.setting.diffWordWrap": "Diff line wrapping",
  "restore.setting.diffIgnoreWhitespace": "Diff whitespace changes",
  "restore.setting.changeRequestLinkTarget": "Pull request links",
  "restore.setting.followUpBehavior": "Follow-up while working",
  "restore.setting.sendShortcut": "Send shortcut",
  "restore.setting.claudeResumeReview": "Claude resume review",
  "restore.setting.usageLimitWarnings": "Usage-limit warnings",
  "restore.setting.chatWidth": "Chat width",
  "restore.setting.openChatTabs": "Open chat tabs",
  "restore.setting.deviceAutoShowFloating": "Float devices agents open",
  "restore.setting.whatsNewAfterUpdate": "What's new after updates",
  "restore.setting.gitStatusPollIntervalMs": "Remote Git status",
  "restore.setting.sourceControlRefreshMode": "PR & workflow updates",
  "restore.setting.responseStreamingMode": "Response streaming",
  "restore.setting.enableProviderUpdateChecks": "Provider update checks",
  "restore.setting.lowerAgentProcessPriority": "Lower agent CPU priority",
  "restore.setting.devicesEnabled": "Use simulators",
  "restore.setting.agentDevicesEnabled": "Agents can use simulators",
  "restore.setting.continueThreadsAfterRestart": "Continue after restart",
  "restore.setting.autoResumeLimitedThreads": "Auto-resume limited threads",
  "restore.setting.snoozeLimitedThreads": "Snooze limited threads",
  "restore.setting.handOffLimitedThreads": "Switch accounts when a thread hits a limit",
  "restore.setting.newThreadsAvoidLimitedAccounts": "New threads skip accounts out of usage",
  "restore.setting.newThreadsProviderFallback": "Other providers for new threads",
  "restore.setting.usageFallbackProviders": "Fallback provider order",
  "restore.setting.promptSuggestions": "Suggest next prompt",
  "restore.setting.threadTitleMaxWords": "Generated title length",
  "restore.setting.statisticsOutsideSessions": "Count sessions outside Ryco",
  "restore.setting.defaultThreadEnvMode": "New thread mode",
  "restore.setting.addProjectBaseDirectory": "Add project base directory",
  "restore.setting.confirmThreadArchive": "Archive confirmation",
  "restore.setting.confirmThreadDelete": "Delete confirmation",
  "restore.setting.confirmThreadUnpin": "Unpin confirmation",
  "restore.setting.notifyOnTurnCompleteWhenUnfocused": "Thread alerts",
  "restore.setting.threadNotificationSound": "Alert sound",
  "restore.setting.threadNotificationToasts": "In-app alerts",
  "restore.setting.dictationSource": "Dictation",
  "restore.setting.dictationLanguage": "Dictation language",
  "restore.setting.dictationOpenRouterModel": "OpenRouter transcription model",
  "restore.setting.readAloudVoice": "Read aloud voice",
  "restore.setting.readAloudRate": "Read aloud speed",
  "restore.setting.readAloudSkipCode": "Skip code when reading aloud",
  "restore.setting.textGenerationModelSelection": "Git writing model",
  "restore.setting.commitMessageInstructions": "Commit message instructions",
  "restore.setting.pullRequestInstructions": "Pull request instructions",
  "restore.setting.gitWritingStyle": "Writing style",
  "restore.setting.pullRequestTemplates": "Pull request templates",
});
