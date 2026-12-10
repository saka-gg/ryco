/**
 * German for the phone app's Settings tab. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileSettingsMessages } from "../en/mobileSettings.ts";

export default {
  "list.machines": "Rechner",
  "list.appearance": "Darstellung",
  "list.notifications": "Benachrichtigungen",
  "list.chats": "Chats",
  "list.agents": "Agents",
  "list.providerAccounts": "Anbieterkonten",
  "list.newTaskDefaults": "Standards für neue Aufgaben",
  "list.perMachine": "Pro Rechner",
  "list.archived": "Archiviert",
  "list.storage": "Speicher & Cache",
  "list.diagnostics": "Diagnose",
  "list.about": "Info",
  "summary.noHub": "Kein Hub",
  "summary.noHubDetail": "Rechner direkt koppeln oder einen Hub einrichten",
  "summary.machinesNone": "Keine",
  "summary.machinesOnline": "{count} online",
  "summary.machinesSomeOnline": "{connected} von {total} online",
  "appearance.loading": "Darstellung wird geladen …",
  "appearance.text": "Text",
  "appearance.baseFont": "Grundschriftgröße",
  "appearance.code": "Code",
  "appearance.codeFont": "Schriftgröße für Code",
  "appearance.wrapCode": "Lange Codezeilen umbrechen",
  "appearance.feel": "Haptik",
  "appearance.haptics": "Haptik beim Streamen einer Antwort",
  "appearance.hapticsDetail":
    "Ein leichtes Ticken, während der Agent in der geöffneten Aufgabe schreibt.",
  "appearance.baseFontDecrease": "Grundschriftgröße verkleinern",
  "appearance.baseFontIncrease": "Grundschriftgröße vergrößern",
  "appearance.codeFontDecrease": "Schriftgröße für Code verkleinern",
  "appearance.codeFontIncrease": "Schriftgröße für Code vergrößern",
  "appearance.points": "{size} pt",
  "row.selected": "Ausgewählt",
  "inbox.byMachine": "Automatisch erledigen je Rechner",
  "inbox.editing": "In Bearbeitung",
  "inbox.machine": "Rechner",
  "inbox.machineError": "{machine}: {error}",
  "inbox.applyAll": "Auf allen Rechnern verwenden",
  "inbox.applyAllDetail":
    "Überträgt die oben gewählte Regel auf alle Rechner. Offline-Rechner übernehmen sie, sobald sie sich wieder verbinden.",
  "inbox.applying": "Wird angewendet …",
} as const satisfies TranslationCatalog<typeof mobileSettingsMessages.source>;
