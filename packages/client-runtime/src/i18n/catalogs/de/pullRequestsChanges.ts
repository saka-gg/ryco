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
} as const satisfies TranslationCatalog<typeof pullRequestsChangesMessages.source>;
