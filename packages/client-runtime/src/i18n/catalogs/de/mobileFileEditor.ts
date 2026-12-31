/** German for the file editor. Machine-translated, awaiting review. */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileFileEditorMessages } from "../en/mobileFileEditor.ts";

export default {
  title: "Datei bearbeiten",
  save: "Speichern",
  saveLabel: "Datei speichern",
  saved: "Gespeichert",
  saving: "Wird gespeichert …",
  loading: "Datei wird gelesen …",
  retry: "Erneut versuchen",
  readFailed: "Die Datei konnte nicht gelesen werden. Deine Änderungen bleiben erhalten.",
  missing: "Dieser Arbeitsbereich ist nicht verfügbar.",
  invalid: "Dieser Dateipfad ist ungültig.",
  offline: "Verbinde dich wieder mit dem Rechner, um deine Änderungen zu speichern.",
  moved:
    "Der Arbeitsbereich hat sich geändert. Kopiere deine Änderungen, bevor du den Editor verlässt.",
  denied: "Du hast keine Berechtigung, diese Datei zu bearbeiten.",
  changed:
    "Die Datei wurde auf dem Rechner geändert. Vergleiche sie vor dem Neuladen mit deinen Änderungen.",
  stale: "Der Inhalt des Editors hat sich geändert. Prüfe deine Änderungen und versuche es erneut.",
  pending: "Warte, bis der Speichervorgang abgeschlossen ist.",
  reload: "Vom Rechner neu laden",
  compare: "Mit Datei auf dem Rechner vergleichen",
  copy: "Meine Änderungen kopieren",
  discardTitle: "Änderungen verwerfen?",
  discardDetail: "Deine Änderungen wurden noch nicht auf dem Rechner gespeichert.",
  discard: "Verwerfen",
  keep: "Weiter bearbeiten",
  lines: { one: "{count} Zeile", other: "{count} Zeilen" },
  unread: "Die Datei wurde noch nicht gelesen.",
  tooLarge:
    "Diese Datei ist zu groß für die Bearbeitung auf dem Telefon. Bearbeite sie am Rechner.",
  draftTooLarge:
    "Der Entwurf ist zu groß, um ihn vom Telefon aus zu speichern. Kopiere deine Änderungen und arbeite am Rechner weiter.",
  notText: "Dies ist keine Textdatei.",
  invalidText:
    "Einige Zeichen lassen sich nicht als Text speichern. Entferne sie vor dem Speichern.",
  mixed: "Die Datei enthält unterschiedliche Zeilenenden. Bearbeite sie am Rechner.",
  version: "Die Dateiversion ist nicht verfügbar. Lade die Datei vor dem Bearbeiten neu.",
  conflict:
    "Die Datei wurde seit dem Öffnen auf dem Rechner geändert. Kopiere deine Änderungen, lade die Datei neu und übertrage deine Änderungen erneut.",
  deleted: "Die Datei wurde auf dem Rechner gelöscht.",
  unsupported: "Diese Datei lässt sich vom Telefon aus nicht speichern.",
  failed: "Die Datei konnte nicht gespeichert werden.",
} as const satisfies TranslationCatalog<typeof mobileFileEditorMessages.source>;
