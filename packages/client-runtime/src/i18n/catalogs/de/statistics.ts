/**
 * German for Die Statistik-Seite: heute, Aktivität, Nutzung und Limits.
 * Machine-translated; needs review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES
 * until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { statisticsMessages } from "../en/statistics.ts";

export default {
  "format.unavailable": "Nicht verfügbar",

  "common.tryAgain": "Erneut versuchen",
  "common.refresh": "Aktualisieren",
  "common.refreshing": "Wird aktualisiert",
  "common.currentEnvironment": "Aktuelle Umgebung",

  "activity.loadFailed": "Ryco-Aktivität konnte nicht geladen werden",
  "activity.intro.machine":
    "Die Aktivität umfasst die Arbeit, die Ryco auf {environment} beobachtet hat, und Sitzungen von Claude Code und Codex, die auf diesem Rechner außerhalb von Ryco liefen, gelesen aus ihren Sitzungsdateien. Diese Sitzungen tragen nur Tokens und Kosten bei. Rycos Subagents werden aus denselben Dateien gezählt, weil Rycos eigene Aufzeichnungen nur die Hauptsitzung zählen.",
  "activity.intro.ryco":
    "Die Aktivität umfasst die Arbeit, die Ryco auf {environment} beobachtet hat.",
  "activity.intro.machineHint":
    "Wähle „Dieser Rechner“, um auch Sitzungen von Claude Code und Codex außerhalb von Ryco zu zählen.",
  "activity.intro.otherSessionsHint":
    "Die Nutzung anderer CLI-Sitzungen erscheint im Tab „Nutzung“ und wird keinem Projekt zugeordnet.",
  "activity.empty.machine": "Noch keine Aktivität",
  "activity.empty.ryco": "Noch keine Ryco-Aktivität",
  "activity.empty.machineDescription":
    "Hier erscheinen Rycos Threads und die Sitzungen von Claude Code und Codex auf diesem Rechner.",
  "activity.empty.rycoDescription":
    "Projekt- und Agent-Aktivität erscheint hier nach deinen ersten abgeschlossenen Turns.",
  "activity.card.activeTime": "Aktive Zeit",
  "activity.card.activeTimeSub": "{tokens} beobachtete Tokens",
  "activity.card.turns": "Turns",
  "activity.card.turnsSub": "Abgeschlossene Agent-Turns",
  "activity.card.chats": "Chats",
  "activity.card.chatsSub": "Gestartete Unterhaltungen",
  "activity.card.toolUses": "Tool-Aufrufe",
  "activity.card.toolUsesSub": "Beobachtete Aufrufe",
  "activity.card.filesChanged": "Geänderte Dateien",
  "activity.card.filesChangedSub": "+{added} / −{removed} Zeilen",
  "activity.rhythm": "Aktivitätsrhythmus",
  "activity.activeDays": "Aktive Tage",
  "activity.currentStreak": "Aktuelle Serie",
  "activity.streakDays": "{days} T",
  "activity.busiestDay": "Aktivster UTC-Tag",
  "activity.projects": "Projekte",
  "activity.codeChanges": "Codeänderungen",
  "activity.files": "Dateien",
  "activity.added": "Hinzugefügt",
  "activity.removed": "Entfernt",
  "activity.sourceControl": "Versionskontrolle · gesamter Zeitraum",
  "activity.worktrees.active": "Aktiv",
  "activity.worktrees.created": "Erstellt",
  "activity.worktrees.archived": "Archiviert",
  "activity.worktrees.openPrs": "Offene PRs",
  "activity.noPullRequests": "Noch keine erfassten Pull Requests.",
  "activity.pullRequestMeta": "{project} · #{number} · {time}",
  "activity.pullRequestState.draft": "Entwurf",
  "activity.pullRequestState.open": "offen",
  "activity.pullRequestState.closed": "geschlossen",
  "activity.pullRequestState.merged": "gemergt",
  "activity.pullRequestState.active": "Offen",
  "activity.pullRequestState.archived": "Archiviert",
  "activity.metric.turns": "Turns",
  "activity.metric.activeMs": "Zeit",
  "activity.metric.files": "Dateien",
  "activity.scope.label": "Zu zählende Sitzungen",
  "activity.scope.ryco": "Ryco",
  "activity.scope.machine": "Dieser Rechner",
  "activity.machine.updateNode":
    "Aktualisiere Ryco auf diesem Gerät, um Sitzungen außerhalb von Ryco einzubeziehen.",
  "activity.machine.openSettings": "Einstellungen öffnen",
  "activity.machine.disabled":
    "Das Zählen von Sitzungen außerhalb von Ryco ist auf diesem Gerät ausgeschaltet.",
  "activity.machine.failed":
    "Sitzungen außerhalb von Ryco konnten auf diesem Gerät nicht gelesen werden. Rycos eigene Aktivität wird weiterhin angezeigt.",
  "activity.machine.reading":
    "Sitzungen von Claude Code und Codex auf diesem Rechner werden gelesen …",
  "activity.machine.readingProgress": "{read} von {total} Dateien · {readBytes} von {totalBytes}",
  "activity.machine.readingLabel": "Sitzungsdateien werden gelesen",
  "activity.readSummary.read": {
    one: "{count} Sitzungsdatei gelesen ({size}) · um {time}",
    other: "{count} Sitzungsdateien gelesen ({size}) · um {time}",
  },
  "activity.readSummary.skippedLines": {
    one: "{count} Zeile übersprungen",
    other: "{count} Zeilen übersprungen",
  },
  "activity.readSummary.unreadableFiles": {
    one: "{count} Datei nicht lesbar",
    other: "{count} Dateien nicht lesbar",
  },
  "activity.readSummary.unreadableFolders": {
    one: "{count} Ordner nicht lesbar",
    other: "{count} Ordner nicht lesbar",
  },

  "tokenCost.title": "Tokens und Kosten",
  "tokenCost.estimatedCost": "Geschätzte Kosten",
  "tokenCost.note":
    "Zu veröffentlichten API-Preisen. Abos und die Abrechnung des Anbieters können abweichen.",
  "tokenCost.totalTokens": "Tokens gesamt",
  "tokenCost.unpriced": "{tokens} Tokens ohne Preis",
  "tokenCost.empty": "Keine Token-Nutzung in diesem Zeitraum.",
  "tokenCost.by.provider": "Tokens und Kosten nach Anbieter",
  "tokenCost.by.model": "Tokens und Kosten nach Modell",
  "tokenCost.by.project": "Tokens und Kosten nach Projekt",
  "tokenCost.bySource": "Tokens und Kosten nach Quelle",
  "tokenCost.more.provider": {
    one: "{count} weiterer Anbieter · {tokens} Tokens",
    other: "{count} weitere Anbieter · {tokens} Tokens",
  },
  "tokenCost.more.model": {
    one: "{count} weiteres Modell · {tokens} Tokens",
    other: "{count} weitere Modelle · {tokens} Tokens",
  },
  "tokenCost.more.project": {
    one: "{count} weiteres Projekt · {tokens} Tokens",
    other: "{count} weitere Projekte · {tokens} Tokens",
  },
  "tokenCost.origin.ryco": "Ryco",
  "tokenCost.origin.outside": "Außerhalb von Ryco",
  "tokenCost.originBar": "Ryco {ryco} Tokens, außerhalb von Ryco {outside} Tokens",
  "tokenCost.breakDownBy": "Aufschlüsseln nach",
  "tokenCost.dimension.provider": "Anbieter",
  "tokenCost.dimension.model": "Modell",
  "tokenCost.dimension.project": "Projekt",
  "tokenCost.row.share": "{share} der Tokens",
  "tokenCost.row.folderShare": "Ordner außerhalb von Ryco-Projekten · {share} der Tokens",
  "tokenCost.row.tokens": "Tokens",
  "tokenCost.row.unpriced": "{tokens} ohne Preis",
  "tokenCost.row.estimated": "geschätzt",

  "environment.all": "Alle Umgebungen",
  "environment.allCount": "Alle Umgebungen ({count})",
  "environment.several": { one: "{count} Umgebung", other: "{count} Umgebungen" },
  "environment.fallback": "Umgebung",

  "charts.projects": "Projekte",
  "charts.noProjectActivity": "Noch keine Projektaktivität.",
  "charts.codeChanges": "Codeänderungen",
  "charts.added": "Hinzugefügt",
  "charts.removed": "Entfernt",

  "today.windowLabel": "Heute, {day}",
  "today.environmentLabel": "Umgebung des Rückblicks",
  "today.notConnected": "Das ausgewählte Gerät ist nicht verbunden",
  "today.notConnectedDescription":
    "Wähle ein verbundenes Gerät, um zu sehen, was heute darauf passiert ist.",
  "today.noDevices": "Keine Geräte verbunden",
  "today.noDevicesDescription": "Verbinde ein Gerät, um zu sehen, was heute darauf passiert ist.",
  "today.loadFailed": "Der heutige Rückblick konnte nicht geladen werden",
  "today.nothingFinished": "Heute ist noch nichts fertig geworden.",
  "today.updated": "Aktualisiert um {time}",
  "today.openTasks": "Aufgaben öffnen",
  "today.finished": "Heute abgeschlossen",
  "today.finishedEmpty": "Noch kein Chat hat einen Turn abgeschlossen.",
  "today.failed": "Heute fehlgeschlagen",
  "today.failedEmpty": "Keine fehlgeschlagenen Turns.",
  "today.from": "Von {devices}.",
  "today.providerTokensNote":
    "Anbieter-Tokens stammen aus den Verläufen der Anbieter und enthalten Sitzungen außerhalb von Ryco.",
  "today.connectedOnly": "Enthält nur verbundene Geräte.",
  "today.showAll": "Alle anzeigen",
  "today.moreNotShown": {
    one: "{count} weiterer nicht angezeigt",
    other: "{count} weitere nicht angezeigt",
  },
  "today.node.earlier": "Die Zahlen stammen von {time}.",
  "today.node.offline": "{device} ist offline.",
  "today.node.unsupported": "{device} braucht ein Ryco-Update für den Rückblick.",
  "today.node.forbidden": "Kein Zugriff auf den Rückblick von {device}.",
  "today.node.failed": "{device}: {error}",
  "today.node.activityMissing": "{device} braucht ein Ryco-Update für Agent-Zeit und Projekte.",
} as const satisfies TranslationCatalog<typeof statisticsMessages.source>;
