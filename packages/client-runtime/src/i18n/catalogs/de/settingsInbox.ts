/**
 * German for Einstellungen → Posteingang & Threads. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsInboxMessages } from "../en/settingsInbox.ts";

export default {
  "confirm.archiveTitle": "Archivieren bestätigen",
  "confirm.archiveDescription":
    "Vor dem Archivieren eines Threads einen zweiten Klick auf die Archivieren-Aktion verlangen.",
  "confirm.archiveLabel": "Archivieren von Threads bestätigen",
  "confirm.deleteTitle": "Löschen bestätigen",
  "confirm.deleteDescription":
    "Vor dem Löschen eines Threads nachfragen. Rückgängig machen geht in jedem Fall noch ein paar Sekunden lang.",
  "confirm.deleteLabel": "Löschen von Threads bestätigen",
  "confirm.unpinTitle": "Lösen bestätigen",
  "confirm.unpinDescription":
    "Nachfragen, bevor ein Thread aus dem angehefteten Bereich entfernt wird.",
  "confirm.unpinLabel": "Lösen angehefteter Threads bestätigen",
  "retention.title": "Aufbewahrung",
  "retention.archive":
    "Archivierte Unterhaltungen bleiben unbegrenzt erhalten. Du kannst sie jederzeit wiederherstellen.",
  "retention.permanentDelete":
    "Löschen entfernt eine Unterhaltung samt Anhängen und Terminalverlauf. Ein paar Sekunden lang kannst du es rückgängig machen, danach ist sie endgültig weg.",
  "archived.title": "Archivierte Threads",
  "archived.emptyTitle": "Keine archivierten Threads",
  "archived.emptyDescription": "Archivierte Threads erscheinen hier.",
  "archived.readOnlyTitle": "Archivierter Thread ist schreibgeschützt",
  "archived.unavailable": "Diese Aktion ist nicht verfügbar.",
  "archived.unarchive": "Wiederherstellen",
  "archived.delete": "Löschen …",
  "archived.unarchiveFailed": "Thread konnte nicht wiederhergestellt werden",
  "archived.errorOccurred": "Ein Fehler ist aufgetreten.",
  "archived.dates": "Archiviert {archived} · Erstellt {created}",
} as const satisfies TranslationCatalog<typeof settingsInboxMessages.source>;
