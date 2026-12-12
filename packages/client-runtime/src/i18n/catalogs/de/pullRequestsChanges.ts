/**
 * German for Pull Requests: die Tabs Dateien, Checks und Commits.
 * Machine-translated; needs review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES
 * until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { pullRequestsChangesMessages } from "../en/pullRequestsChanges.ts";

export default {
  "fileStatus.added": "Hinzugefügt",
  "fileStatus.deleted": "Gelöscht",
  "fileStatus.modified": "Geändert",
  "fileStatus.renamed": "Umbenannt",

  "offline.title": "Gespeicherte Reviews",
  "offline.description":
    "Schreibgeschützte Kopien auf diesem Gerät. Der Branch kann sich seit dem Speichern geändert haben. Die Kopien verfallen nach sieben Tagen.",
  "offline.access": "Zugriff auf gespeicherte Reviews fehlgeschlagen.",
  "offline.date": "Gespeichert am {date}",
  "offline.all": "Alle gespeicherten Reviews",
  "offline.patch": "Gespeicherter Patch",
  "offline.search": "Gespeicherte Reviews suchen",
  "offline.loading": "Gespeicherte Reviews werden geöffnet…",
  "offline.empty":
    "Speichere bei bestehender Verbindung einen vollständigen Patch im Tab „Dateien“.",
  "offline.remove": "Gespeicherte Kopie von „{title}“ entfernen",
  "offline.verifying": "Review wird geprüft…",
  "offline.save": "Patch offline speichern",
  "offline.changed":
    "Das Review hat sich geändert oder konnte nicht geprüft werden. Aktualisiere es vor dem Speichern.",
  "offline.limit": "Nur vollständige Patches bis 512 KiB können gespeichert werden.",
  "offline.saved": "Sieben Tage auf diesem Gerät gespeichert.",
  "offline.failed":
    "Review konnte nicht gespeichert werden. Prüfe den Speicherplatz und stelle die Verbindung erneut her.",

  "guide.title": "Review-Leitfaden",
  "guide.outdated": "Veraltet",
  "guide.wait": "Warte auf den aktuellen Patch…",
  "guide.changed":
    "Der Vergleich hat sich geändert. Erstelle den Leitfaden für die neuen Zeilen erneut.",
  "guide.rebuild": "Leitfaden neu erstellen",
  "guide.help":
    "Nach Dateinamen gruppiert. Wähle eine Datei, um zur ersten geänderten Zeile zu springen.",
  "guide.sensitive": "Zuerst prüfen",
  "guide.behavior": "Code und Konfiguration",
  "guide.tests": "Tests",
  "guide.mechanical": "Doku, generierte Dateien und Metadaten",
  "guide.more": "Weitere Dateien anzeigen",

  "tools.diffLayout": "Diff-Layout",
  "tools.unified": "Einheitlich",
  "tools.unifiedDiff": "Einheitlicher Diff",
  "tools.split": "Geteilt",
  "tools.splitDiff": "Geteilter Diff",
  "tools.hideTree": "Dateibaum ausblenden",
  "tools.showTree": "Dateibaum einblenden",
  "tools.fileTree": "Dateibaum",
  "tools.showingCommit": "Zeigt Commit {sha}",
  "tools.showingAll": "Zeigt alle Commits",
  "tools.commitPosition": "{index}/{total}",
  "tools.allCommits": "Alle Commits",
  "tools.commits": "Commits",
  "tools.viewOptionsCommit": "Ansichtsoptionen, Commit {sha}",
  "tools.viewOptions": "Ansichtsoptionen",
  "tools.view": "Ansicht",
  "tools.layout": "Layout",

  "review.button": "Review",
  "review.labelPending": "Review, {count} ausstehend",

  "submit.title": "Review abschließen",
  "submit.error.transfer":
    "Der geladene Entwurf gehört zu einem anderen Konto oder Stand. Aktualisiere das Review oder verwirf den Entwurf vor dem Absenden.",
  "transfer.open": "Entwurf übertragen",
  "transfer.hidden":
    "Der Entwurf bleibt verborgen, bis Konto und Arbeitskopie bestätigt sind. Aktualisiere das Review oder wechsle zum ursprünglichen Konto.",
  "transfer.legacy":
    "Dieser ältere Entwurf hat kein bestätigtes Konto. Prüfe den Text und das unten angezeigte Konto, bevor du ihn verwendest.",
  "transfer.adopt": "Entwurf mit diesem Konto verwenden",
  "transfer.help":
    "Teile eine Kopie mit deinen anderen Sitzungen mit Eigentümerrechten auf diesem Rechner. Es wird nichts veröffentlicht. Die Kopie verfällt nach 24 Stunden oder beim Neustart.",
  "transfer.inspect": "Erneut prüfen",
  "transfer.save": "Auf Rechner speichern",
  "transfer.load": "Hier laden",
  "transfer.remove": "Kopie löschen",
  "transfer.discard": "Lokal verwerfen",
  "transfer.confirm": "Bestätigen",
  "transfer.cancel": "Abbrechen",
  "transfer.close": "Schließen",
  "transfer.empty": "Keine Kopie auf diesem Rechner.",
  "transfer.available": "Entwurf verfügbar.",
  "transfer.outdated":
    "Die Kopie gehört zu einem älteren Stand. Lösche oder ersetze sie durch einen neuen Entwurf.",
  "transfer.saved": "Kopie gespeichert. Weitere Änderungen bleiben auf diesem Gerät.",
  "transfer.loaded":
    "Entwurf geladen. Prüfe ihn vor dem Absenden. Die Kopie bleibt auf dem Rechner.",
  "transfer.removed": "Kopie auf dem Rechner gelöscht. Lokale Entwürfe bleiben erhalten.",
  "transfer.failed":
    "Die Übertragung ließ sich nicht verifizieren. Verbinde dich erneut und prüfe die Kopie.",
  "transfer.changed":
    "Der lokale Entwurf wurde geändert. Deine Änderungen bleiben erhalten. Prüfe die Kopie erneut.",
  "transfer.edited": "Kopie gespeichert. Die letzten Änderungen sind noch lokal.",
  "transfer.busy": "Rechner wird abgefragt…",
  "transfer.overwrite": "Die Kopie auf dem Rechner durch deinen lokalen Entwurf ersetzen?",
  "transfer.replace":
    "Den lokalen Entwurf durch die Kopie vom Rechner ersetzen? Deine lokalen Änderungen gehen verloren.",
  "transfer.delete": "Die Kopie auf diesem Rechner für alle deine Geräte löschen?",
  "transfer.discardLocal":
    "Den Entwurf auf diesem Gerät mit allen ausstehenden Kommentaren verwerfen?",
  "transfer.discarded": "Lokaler Entwurf verworfen.",
  "submit.storageFailed":
    "Dieses Fenster konnte die Review-Entwürfe nicht speichern. Kopiere deine Änderungen vor dem Neuladen oder Schließen.",
  "submit.conflict":
    "Ein anderes Fenster hat die Rezension zuerst gespeichert. Meinen ungespeicherten Text anzeigen",
  "submit.dismissConflict": "Ungespeicherten Text ausblenden",
  "transfer.conflict": "Ein anderes Gerät hat die Kopie geändert. Prüfe sie erneut.",
  "transfer.stale": "Konto oder Stand geändert. Aktualisiere das Review und prüfe deinen Entwurf.",
  "transfer.too-large": "Entwürfe dürfen höchstens 128 KiB und 100 Kommentare enthalten.",
  "transfer.invalid": "Prüfe vor dem Speichern die Zusammenfassung und die Kommentarpositionen.",
  "transfer.full": "Der Rechner enthält bereits 50 Kopien. Lösche zuerst eine davon.",
  "submit.summaryLabel": "Zusammenfassung des Reviews",
  "submit.summaryPlaceholder": "Zusammenfassung schreiben (optional)",
  "submit.verdict": "Bewertung",
  "submit.event.comment": "Kommentieren",
  "submit.event.approve": "Freigeben",
  "submit.event.request_changes": "Änderungen anfordern",
  "submit.authorOnlyComment":
    "Du hast diesen Pull Request eröffnet. Du kannst ihn kommentieren, aber weder freigeben noch Änderungen anfordern.",
  "submit.pendingComments": "Ausstehende Kommentare <num>· {count}</num>",
  "submit.removeOutdated": "{count} veraltete entfernen",
  "submit.outdatedPrefix": "Veraltet · ",
  "submit.removePending": "Ausstehenden Kommentar zu {location} entfernen",
  "submit.alsoSubmits": {
    one: "Sendet auch {count} Kommentar aus dem Review, das du auf {host} begonnen hast.",
    other: "Sendet auch {count} Kommentare aus dem Review, das du auf {host} begonnen hast.",
  },
  "submit.discard": "Verwerfen",
  "submit.discardReview": "Review verwerfen?",
  "submit.discardComments": {
    one: "{count} Kommentar verwerfen?",
    other: "{count} Kommentare verwerfen?",
  },
  "submit.submit": "Review senden",
  "submit.approved": "Freigegeben",
  "submit.changesRequested": "Änderungen angefordert",
  "submit.submitted": "Review gesendet",
  "submit.failed": "Das Review konnte nicht gesendet werden.",
  "submit.error.no-head":
    "Der Head des Pull Requests ist noch nicht bekannt. Aktualisiere und versuche es erneut.",
  "submit.error.body-required": "Erkläre, was sich ändern muss, bevor du Änderungen anforderst.",
  "submit.error.empty": "Schreib vor dem Senden einen Kommentar oder eine Zusammenfassung.",

  "tree.filter": "Dateien filtern",
  "tree.clearFilter": "Filter leeren",
  "tree.fileCount": { one: "{count} Datei", other: "{count} Dateien" },
  "tree.noMatch": "Keine Dateien passen zu „{query}“",
  "tree.viewedProgress": "<strong>{viewed}</strong> von {total} angesehen",
  "tree.filesViewed": "Angesehene Dateien",
  "tree.changedFiles": "Geänderte Dateien",

  "marks.conversationsUnresolved": {
    one: "{count} Unterhaltung, {unresolved} ungelöst",
    other: "{count} Unterhaltungen, {unresolved} ungelöst",
  },
  "marks.conversationsResolved": {
    one: "{count} gelöste Unterhaltung",
    other: "{count} gelöste Unterhaltungen",
  },
  "marks.changedSinceViewed": "Seit dem Ansehen geändert",
  "marks.viewedPath": "{path} angesehen",
  "marks.viewed": "Angesehen",
  "marks.markViewed": "Als angesehen markieren",
  "marks.viewedLabel": "Angesehen<sr> {path}</sr>",

  "header.collapse": "{path} einklappen",
  "header.expand": "{path} ausklappen",
  "header.renamedFrom": "Umbenannt von {path}",
  "header.more": "Mehr zu {path}",
  "header.copyPath": "Pfad kopieren",
  "header.openFailed": "Die Datei konnte nicht geöffnet werden",
  "header.viewAtHead": "Im Head-Commit ansehen",

  "composer.sendFailed": "Der Kommentar konnte nicht gesendet werden.",
  "composer.commentOn": "Kommentar zu {target}",
  "target.line": "Zeile {line}",
  "target.lines": "Zeilen {start}–{end}",
  "composer.suggest": "Vorschlagen",
  "composer.suggestHint": "Ersatztext für diese Zeilen vorschlagen",
  "composer.suggestUnavailable": "Vorschläge gelten nur für hinzugefügte oder unveränderte Zeilen",
  "composer.cancel": "Abbrechen",
  "composer.commentNow": "Jetzt kommentieren",
  "composer.addToReview": "Zum Review hinzufügen",
  "composer.startReview": "Review beginnen",

  "pending.label": "Ausstehender Kommentar",
  "pending.outdated": "Veraltet · auf einem früheren Commit geschrieben",
  "pending.editPlaceholder": "Kommentar bearbeiten",
  "pending.edit": "Ausstehenden Kommentar bearbeiten",
  "pending.delete": "Ausstehenden Kommentar löschen",
  "pending.save": "Speichern",

  "chip.selected": "Ausgewählt: {target}",
  "chip.comment": "Kommentieren",
  "chip.askAgent": "Agent fragen",

  "outdated.count": {
    one: "{count} veraltete Unterhaltung",
    other: "{count} veraltete Unterhaltungen",
  },

  "viewed.markFailed": "Die Datei konnte nicht als angesehen markiert werden",
  "viewed.unmarkFailed": "Die Markierung der Datei konnte nicht entfernt werden",

  "stream.loading": "Diff wird geladen",
  "stream.oversized.title": "Diff zu groß zum Anzeigen",
  "stream.oversized.detail":
    "Der Host erzeugt keinen Diff dieser Größe. Sieh ihn dir stattdessen dort an.",
  "stream.emptyCommit.title": "Dieser Commit ändert keine Dateien",
  "stream.empty.title": "Keine Dateiänderungen",
  "stream.empty.detail": "In diesem Diff gibt es nichts zu reviewen.",
  "stream.error.title": "Der Diff konnte nicht geladen werden",
  "stream.error.detail": "Beim Laden des Diffs ist etwas schiefgegangen.",
  "stream.retry": "Erneut versuchen",
  "stream.unavailable.title": "Diff hier nicht verfügbar",
  "stream.unavailable.detail":
    "Ryco kann Diffs von {host} noch nicht lesen. Sieh dir die Änderungen dort an.",
  "stream.openFailed": "Der Diff konnte nicht geöffnet werden",
  "stream.openOnHost": "Auf {host} öffnen",

  "files.commentsUnsupported": "Zeilenkommentare sind für diesen Host nicht verfügbar",
  "files.commentsOffForCommit":
    "Kommentare sind ausgeschaltet, solange ein einzelner Commit angezeigt wird",
  "files.stillLoading": "Der Pull Request wird noch geladen",
  "files.stillLoadingSentence": "Der Pull Request wird noch geladen.",
  "files.cannotReview": "Du kannst diesen Pull Request nicht reviewen",
  "files.you": "Du",
  "files.copiedPath": "Pfad kopiert",
  "files.orphaned.title": "{file} wurde in einem neuen Push geändert",
  "files.orphaned.description":
    "Dein Kommentar wurde als veralteter ausstehender Kommentar behalten.",
  "files.commentSent": "Kommentar gesendet",
  "files.treeLabel": "Dateien",
  "files.find": "Im Diff suchen",

  "checkState.failure": "Fehlgeschlagen",
  "checkState.cancelled": "Abgebrochen",
  "checkState.action-required": "Wartet auf Aktion",
  "checkState.running": "Läuft",
  "checkState.pending": "In der Warteschlange",
  "checkState.unknown": "Wartet",
  "checkState.success": "Bestanden",
  "checkState.neutral": "Neutral",
  "checkState.skipped": "Übersprungen",

  "checksOverall.passing": "Checks bestanden",
  "checksOverall.failing": "Checks fehlgeschlagen",
  "checksOverall.pending": "Checks laufen",
  "checksOverall.none": "Keine Checks",

  "checks.thisHost": "diesem Host",
  "checks.required": "Erforderlich",
  "checks.otherChecks": "Weitere Checks",
  "checks.runsFailed":
    "Die Workflow-Läufe konnten nicht geladen werden, daher fehlen Schritte und Logs.",
  "checks.loading": "Checks werden geladen",
  "checks.unsupported": "Ryco kann Checks von {host} noch nicht lesen.",
  "checks.loadFailed": "Die Checks dieses Pull Requests konnten nicht geladen werden.",
  "checks.none": "Für den neuesten Commit wurden keine Checks gemeldet.",

  "summary.failing": "{num} fehlgeschlagen",
  "summary.action-required": "{num} warten auf Aktion",
  "summary.passed": "{num} bestanden",
  "summary.running": "{num} laufen",
  "summary.skipped": "{num} übersprungen",
  "summary.required": "{num} erforderlich",
  "summary.rerunFailed": "Fehlgeschlagene erneut ausführen",
  "summary.rerunHint": {
    one: "Den fehlgeschlagenen Job erneut ausführen",
    other: "Die {count} fehlgeschlagenen Jobs erneut ausführen",
  },

  "rerun.requestFailed": "Die Anfrage zum erneuten Ausführen ist fehlgeschlagen.",
  "rerun.permissionDenied.title": "GitHub hat das erneute Ausführen abgelehnt",
  "rerun.permissionDenied.description":
    "Das Token braucht Schreibzugriff auf Actions in diesem Repository.",
  "rerun.notRerunnable.title": "Erneutes Ausführen noch nicht möglich",
  "rerun.notRerunnable.description":
    "GitHub führt einen Workflow erst erneut aus, wenn alle seine Jobs fertig sind.",
  "rerun.failed": "Erneutes Ausführen fehlgeschlagen",
  "rerun.startedJob": "{job} wird erneut ausgeführt",
  "rerun.startedFailedJobs": {
    one: "{count} fehlgeschlagener Job wird erneut ausgeführt",
    other: "{count} fehlgeschlagene Jobs werden erneut ausgeführt",
  },

  "runs.actions": "Aktionen für {name}",
  "runs.rerunFailed": "Fehlgeschlagene Jobs erneut ausführen",
  "runs.openRunFailed": "Der Workflow-Lauf konnte nicht geöffnet werden",
  "runs.openOn": "Auf {host} öffnen",
  "runs.openInBrowser": "Im Browser öffnen",
  "runs.fixWithAgent": "Mit Agent beheben",
  "runs.fixWithAgentHint": "Öffnet einen Agent-Thread auf dem Branch mit diesem Log",
  "runs.rerunJob": "Job erneut ausführen",
  "runs.openJobFailed": "Der Job konnte nicht geöffnet werden",
  "runs.steps": "Schritte von {name}",

  "statuses.label": "Checks",
  "statuses.openFailed": "{name} konnte nicht geöffnet werden",

  "log.loadFailed": "Das Log konnte nicht geladen werden.",
  "log.retry": "Erneut versuchen",
  "log.loading": "Log wird geladen",
  "log.noStepOutput": "Keine Ausgabe für diesen Schritt.",
  "log.jobLog": "Job-Log",
  "log.stepLog": "Schritt-Log",
  "log.noOutput": "Keine Ausgabe.",
  "log.lastLines": "Letzte {shown} von {total} Zeilen",
  "log.showStep": "Nur diesen Schritt anzeigen",
  "log.showFull": "Ganzes Log anzeigen",
  "log.truncated": "Der Host hat dieses Log gekürzt.",
  "log.openInFiles": "{location} in Dateien öffnen",

  "commits.loadFailed": "Die Commits dieses Pull Requests konnten nicht geladen werden.",
  "commits.none": "Keine Commits.",
  "commits.loading": "Commits werden geladen",
  "commits.today": "Heute",
  "commits.yesterday": "Gestern",
  "commits.undated": "Ohne Datum",
  "commits.copiedSha": "SHA kopiert",
  "commits.noChecksReported": "Keine Checks gemeldet",
  "commits.noMessage": "(keine Nachricht)",
  "commits.showChangesIn": "Änderungen in {sha} anzeigen",
  "commits.copySha": "SHA kopieren",
  "commits.copyShaOf": "SHA {sha} kopieren",
  "commits.showChanges": "Änderungen anzeigen",
  "commits.openFailed": "Der Commit konnte nicht geöffnet werden",
  "commits.unknownSha": "unbekannt",
  "commits.someone": "Jemand",
  "commits.forcePushed": "{actor} hat {before} <arrow>→</arrow><sr>zu</sr> {after} force-gepusht",
} as const satisfies TranslationCatalog<typeof pullRequestsChangesMessages.source>;
