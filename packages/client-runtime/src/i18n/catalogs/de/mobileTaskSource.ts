/**
 * German for the phone app's task sources. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileTaskSourceMessages } from "../en/mobileTaskSource.ts";

export default {
  "kind.branch": "Branch",
  "kind.pr": "Pull Request",
  "kind.issue": "Issue",
  "kind.workItem": "Jira",
  "search.branch": "Branches suchen",
  "search.pr": "Offene Pull Requests suchen",
  "search.issue": "Offene Issues suchen",
  "search.workItem": "Jira-Vorgänge suchen",
  title: "Starten von",
  entry: "Branch, Pull Request, Issue …",
  entryDetail: "Im Repository nach etwas zum Bearbeiten suchen",
  change: "Quelle ändern",
  location: "Worktree für {source}",
  locationDetail: "Beim Senden wird dafür ein neuer Worktree angelegt.",
  creating: "Worktree wird angelegt …",
  saved: "Zuletzt bekannte Liste. Wird neu gelesen …",
  savedOffline: "Zuletzt bekannte Liste. Verbinde den Rechner wieder, um sie neu zu lesen.",
  savedFailed: "Die Liste konnte nicht neu gelesen werden: {reason}",
  "empty.branch": "Keine Branches",
  "empty.pr": "Keine offenen Pull Requests",
  "empty.issue": "Keine offenen Issues",
  "empty.workItem": "Keine offenen Jira-Vorgänge",
  emptyDetail:
    "Hier gibt es nichts, wovon du starten kannst. Wähle eine andere Art oder schreib die Aufgabe selbst.",
  noMatch: "Nichts passt zu „{query}“",
  noMatchDetail: "Versuch es mit weniger oder anderen Wörtern.",
  failed: "Die Liste konnte nicht gelesen werden",
  failedDetail: "Der Rechner hat nicht geantwortet.",
  jiraLink: "{reason} Prüfe die Jira-Verknüpfung in Ryco auf deinem Computer.",
  offline: "Der Rechner ist nicht verbunden",
  offlineDetail: "Seine Liste erscheint hier, sobald er wieder da ist.",
  retry: "Erneut versuchen",
  "blocked.action": "von einem Pull Request, Issue oder Jira-Vorgang starten",
  "blocked.agentOff":
    "Der Agent dieses Modells ist auf dem Rechner ausgeschaltet. Wähle ein anderes Modell.",
  "blocked.files": "Hänge Dateien an, sobald der Chat gestartet ist.",
  "blocked.unavailable":
    "Dieser Rechner kann dafür keinen Worktree anlegen. Aktualisiere Ryco dort oder wähle einen Branch.",
  "task.notice": "Startet einen Chat für die Aufgabe",
  "task.unlink": "Verknüpfung lösen",
  "link.title": "Verlinkter Text bereit",
  "link.replaceMessage":
    "Deine Aufgabe enthält eigenen Text, Anhänge oder eine Auswahl. Ihren Text durch den verlinkten ersetzen?",
  "link.useMessage":
    "Deine Aufgabe enthält eigenen Text, Anhänge oder eine Auswahl. Dort starten, wo der Link hinzeigt?",
  "link.keep": "Meine behalten",
  "link.replace": "Ersetzen",
  "link.use": "Link verwenden",
  "lost.title": "„{source}“ wurde nicht gestartet",
  "lost.discard": "Aufgabe verwerfen",
  "pull.startChat": "Chat starten",
  "pull.copyBranch": "Branchnamen kopieren",
  "pull.copyLink": "Link kopieren",
  "pull.copyCommit": "Commit-ID kopieren",
  "pull.copyPath": "Pfad kopieren",
  "pull.copied": "Kopiert",
} as const satisfies TranslationCatalog<typeof mobileTaskSourceMessages.source>;
