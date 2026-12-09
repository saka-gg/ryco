/**
 * German for the settings page's shell. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then). Ryco addresses the reader as "du".
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsMessages } from "../en/settings.ts";

export default {
  "section.appearance.title": "Darstellung",
  "section.appearance.description": "Wie diese App aussieht.",
  "section.keybindings.title": "Tastatur",
  "section.keybindings.description": "Tastenkürzel und wie Tasten reagieren.",
  "section.notifications.title": "Benachrichtigungen",
  "section.notifications.description": "Wann Ryco dich auf sich aufmerksam macht.",
  "section.account.title": "Konto",
  "section.account.description":
    "Deine Hub-Identität, Anmeldung und Wiederherstellung, auf dem Hub.",
  "section.chat.title": "Chat & Eingabe",
  "section.chat.description": "Senden, Streaming und das Eingabefeld.",
  "section.inbox.title": "Posteingang & Threads",
  "section.inbox.description": "Erledigen, Bestätigungen und archivierte Threads.",
  "section.projects.title": "Projekte & Worktrees",
  "section.projects.description": "Neue Threads, Worktrees und wo Projekte sich öffnen.",
  "section.source-control.title": "Git & Pull Requests",
  "section.source-control.description": "Commits, Pull Requests und Diffs.",
  "section.providers.title": "Anbieter & Modelle",
  "section.providers.description": "Coding-Agents, ihre Modelle und wo sie laufen.",
  "section.usage.title": "Nutzung & Kosten",
  "section.usage.description": "Limits, Preise und Statistiken.",
  "section.plugins.title": "Plugins & MCP",
  "section.plugins.description": "Was jeder Agent über den Chat hinaus erreicht.",
  "section.agent-control.title": "Agent Control",
  "section.agent-control.description":
    "Lokale Codex- oder Claude-Clients steuern Ryco, mit begrenztem, widerrufbarem Zugriff.",
  "section.devices.title": "Alle Geräte",
  "section.devices.description":
    "Jedes Gerät, das diese App erreicht. Öffne eines für seine eigenen Einstellungen.",
  "section.device.title": "Gerät",
  "section.device.description": "Auf diesem Gerät gespeicherte Einstellungen.",
  "section.updates.title": "Updates",
  "section.updates.description": "Ryco und seine Anbieter auf jedem Gerät.",
  "section.data.title": "Daten & Sicherung",
  "section.data.description": "Importe, Speicher und deine Einstellungsdatei.",
  "section.diagnostics.title": "Diagnose",
  "section.diagnostics.description": "Logs, Traces und Ressourcenverlauf.",
  "section.about.title": "Info & Hilfe",
  "section.about.description": "Version, Tour und Dokumentation.",

  "group.you": "Du",
  "group.work": "Arbeit",
  "group.agents": "Agents",
  "group.devices": "Geräte",
  "group.system": "System",

  "devicePart.overview": "Übersicht",
  "devicePart.access": "Zugriff",
  "devicePart.security": "Sicherheit",
  "devicePart.computer-use": "Computer-Nutzung",
  "devicePart.simulators": "Simulatoren",
  "devicePart.power": "Energie",

  "page.title": "Einstellungen",
  "page.close": "Einstellungen schließen",
  "page.closeTooltip": "Schließen <kbd>Esc</kbd>",
  "page.loading": "Einstellungen werden geladen",
  "page.thisApp": "Diese App",
  "nav.label": "Bereiche der Einstellungen",
  "nav.thisDevice": "dieses",

  "search.placeholder": "Einstellungen durchsuchen",
  "search.clear": "Suche leeren",
  "search.noMatchTitle": "Keine Einstellung passt zu „{query}“",
  "search.noMatchDescription": "Versuche ein kürzeres Wort oder sieh dir die Bereiche links an.",
  "search.resultCount": { one: "{count} Einstellung", other: "{count} Einstellungen" },

  "deviceBar.label": "Angezeigte Gerätewerte",
  "deviceBar.valuesFor": "Werte für",
  "deviceBar.allDevices": "Alle Geräte",
  "deviceBar.more": "Mehr",
  "deviceBar.search": "Geräte durchsuchen",
  "deviceBar.otherDevices": "Weitere Geräte",
  "deviceBar.noMatch": "Kein Gerät passt.",
  "deviceBar.onDevice": "Auf {device}",

  "notice.sharedRowsNoAccess":
    "Dein Zugriff auf {device} erlaubt keine Änderung seiner Einstellungen. Die geteilten Einstellungen unten ändern jedes Gerät, bei dem du das darfst.",
  "notice.sharedRowsOffline":
    "{device} ist offline. Die geteilten Einstellungen unten ändern jedes erreichbare Gerät und {device}, sobald es wieder verbunden ist. Dann erscheinen auch seine eigenen Einstellungen.",
  "notice.chooseDeviceTitle": "Gerät auswählen",
  "notice.chooseDeviceDescription":
    "Wähle oben ein Gerät, um die Einstellungen zu sehen, die es speichert.",
  "notice.deviceOffline": "{device} ist offline",
  "notice.deviceConnecting": "Verbindung zu {device} wird hergestellt …",
  "notice.deviceNotConnected": "{device} ist nicht verbunden",
  "notice.availableOnReconnect":
    "Seine Einstellungen sind verfügbar, sobald es wieder verbunden ist.",
  "notice.connectToManage": "Verbinde dich mit {device}, um seine Einstellungen zu verwalten.",
  "notice.noAccessTitle": "Keine Einstellungen, die du ändern kannst",
  "notice.noAccessDescription":
    "Dein Zugriff auf {device} erlaubt keine Änderung seiner Einstellungen.",
  "notice.offlineBanner":
    "{device} ist offline. Seine eigenen Einstellungen erscheinen wieder, sobald es verbunden ist; geteilte Einstellungen, die du bis dahin änderst, erreichen es dann.",

  "device.kind.this-computer": "Dieser Computer",
  "device.kind.hub": "Hub-Gerät",
  "device.kind.remote": "Entfernte Umgebung",
  "device.kind.ssh": "SSH-Umgebung",
  "device.roleLine": "{kind} · {installation}",
  "device.status.online": "Online",
  "device.status.connecting": "Verbindet",
  "device.status.offline": "Offline",
  "device.status.offlineLastSeen": "Offline · Zuletzt gesehen {time}",
  "device.thisComputer": "(dieser Computer)",
  "device.version": "v{version}",
  "device.versionUnknown": "Version unbekannt",
  "device.updateReady": "Update bereit",
  "device.providerCount": { one: "{count} Anbieter", other: "{count} Anbieter" },
  "device.listLabel": "Geräte",
  "device.emptyTitle": "Noch keine Geräte",
  "device.emptyDescription": "Geräte, mit denen sich diese App verbindet, erscheinen hier.",
  "device.fact.version": "Version",
  "device.fact.providers": "Anbieter",
  "device.fact.providersSetUp": "{count} eingerichtet",
  "device.fact.runsAs": "Ryco läuft als",
  "device.tabsLabel": "Einstellungen von {device}",
  "device.shownWhenConnected": "Wird angezeigt, sobald {device} verbunden ist.",
  "device.ownerOnly": "Nur Eigentümer von {device} können das sehen und ändern.",
  "device.accessElsewhere":
    "Netzwerkzugriff, Kopplungslinks und autorisierte Clients werden auf {device} selbst eingestellt. Sein Tab „Sicherheit“ zeigt, wer es erreichen kann.",
  "device.onHub": "Auf dem Hub",
  "device.hubDetailsTitle": "Gerätedetails",
  "device.hubDetailsDescription":
    "Sieh die Version von {device} und wann es zuletzt gesehen wurde, benenne es um oder entziehe ihm den Zugriff.",
  "device.openOnHub": "Auf dem Hub öffnen",

  "row.resetTooltip": "Auf Standard zurücksetzen",
  "row.resetLabel": "{setting} auf Standard zurücksetzen",

  "heading.keys": "Tasten",
  "heading.preview": "Vorschau",
  "heading.tabs": "Tabs",
  "heading.devices": "Geräte",
  "heading.askBefore": "Nachfragen vor",
  "heading.openIn": "Öffnen in",
  "heading.pullRequests": "Pull Requests",
  "heading.chats": "Chats",
  "heading.thisDeviceDefaults": "Standardwerte dieses Geräts",
  "heading.settingsFile": "Einstellungsdatei",
  "heading.logs": "Logs",
  "heading.logsFolder": "Log-Ordner",
  "heading.sleep": "Ruhezustand",
  "heading.statistics": "Statistiken",

  "restore.action": "Standardwerte wiederherstellen",
  "restore.deviceTitle": "Standardwerte dieses Geräts wiederherstellen",
  "restore.deviceDescription":
    "Setzt die Einstellungen, die dieses Gerät in den Bereichen dieser Seite speichert, auf ihre Standardwerte zurück. Die Einstellungen dieser App bleiben.",
  "restore.appTitle": "Standardwerte dieser App wiederherstellen",
  "restore.appDescription":
    "Setzt die Einstellungen dieser App auf ihre Standardwerte zurück. Geräte behalten ihre. Sichere vorher, um eine Kopie zu behalten.",

  "statistics.title": "Nutzung und Aktivität",
  "statistics.description": "Tokens, Kosten und Aktivität im Zeitverlauf.",
  "statistics.open": "Statistiken öffnen",
  "select.placeholder": "Auswählen …",

  "notifications.title": "Benachrichtigungen",
  "notifications.alertsTitle": "Thread-Hinweise",
  "notifications.alertsDescription":
    "Werde benachrichtigt, wenn ein Thread auf einem verbundenen Rechner fertig wird, fehlschlägt oder dich braucht. Funktioniert, solange Ryco auf diesem Gerät geöffnet ist.",
  "notifications.allow": "Benachrichtigungen erlauben",
  "notifications.blocked":
    "Benachrichtigungen sind in diesem Browser blockiert. Badges und Ton funktionieren weiterhin.",
  "notifications.unsupported":
    "Dieser Browser kann hier keine Benachrichtigungen zeigen. Badges und Ton funktionieren weiterhin.",
  "notifications.mode.off": "Aus",
  "notifications.mode.notifications": "Benachrichtigungen",
  "notifications.mode.sound": "Ton",
  "notifications.mode.notifications-and-sound": "Benachrichtigungen und Ton",
  "notifications.inAppTitle": "Hinweise in der App",
  "notifications.inAppDescription":
    "Zeigt eine Meldung mit „Thread öffnen“, wenn ein anderer Thread fertig wird oder dich braucht, während Ryco im Vordergrund ist.",
  "notifications.inAppLabel": "Hinweise in der App für andere Threads zeigen",
} as const satisfies TranslationCatalog<typeof settingsMessages.source>;
