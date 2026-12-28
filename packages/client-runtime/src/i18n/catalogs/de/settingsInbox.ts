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
  "temporary.title": "Temporäre Chats",
  "temporary.description":
    "Was einen neuen löscht. Er wird endgültig gelöscht, und jeder Chat kann eine eigene Regel haben.",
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
  "autoSettle.housekeeping": "Aufräumen",
  "autoSettle.title": "Inaktive Aufgaben automatisch erledigen",
  "autoSettle.description":
    "Inaktive Aufgaben nach ihrer letzten Nachricht oder ihrem letzten Turn nach „Erledigt“ verschieben. Laufende Arbeit, eingereihte Nachrichten, offene Rückfragen, offene Pull Requests und aktiv gehaltene Aufgaben sind ausgenommen.",
  "autoSettle.withNote": "{description} {note}",
  "autoSettle.off": "Aus",
  "autoSettle.afterDays": { one: "Nach {count} Tag", other: "Nach {count} Tagen" },
  "autoSettle.thisDevice": "Dieses Gerät",
  "autoSettle.updateFailed": "Die Regel konnte nicht geändert werden",
  "autoSettle.unexpectedError": "Ein unerwarteter Fehler ist aufgetreten.",
  "autoSettle.tooOld":
    "Dieses Gerät ist zu alt, um die Regel zu speichern; dort gilt die Regel jeder App.",
  "autoSettle.noteShared":
    "Auf {device} festgelegt, damit jedes Gerät seine Aufgaben gleich auflistet.",
  "autoSettle.noteSharedReadOnly":
    "Auf {device} festgelegt, damit jedes Gerät seine Aufgaben gleich auflistet. Ändern kann sie nur sein Eigentümer, solange er verbunden ist.",
  "autoSettle.noteDeviceOnly": {
    one: "{devices} speichert diese Regel noch nicht, daher gilt sie nur auf diesem Gerät.",
    other: "{devices} speichern diese Regel noch nicht, daher gilt sie nur auf diesem Gerät.",
  },
  "autoSettle.resetName": "automatisches Erledigen inaktiver Aufgaben",
  "confirm.archiveResetName": "Bestätigung beim Archivieren",
  "confirm.unpinResetName": "Bestätigung beim Lösen",
} as const satisfies TranslationCatalog<typeof settingsInboxMessages.source>;
