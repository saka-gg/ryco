/**
 * German for Einstellungen → Projekte & Worktrees. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsProjectsMessages } from "../en/settingsProjects.ts";

export default {
  "editor.title": "Standard-Editor",
  "editor.description":
    "Lege fest, welcher Editor Ordner und Dateien öffnet. „Automatisch“ nimmt deine letzte Auswahl im Menü „Öffnen“.",
  "editor.noneInstalled":
    "Kein installierter Editor gefunden. Installiere eine unterstützte IDE, um einen Standard zu wählen.",
  "editor.auto": "Automatisch (zuletzt verwendet)",
  "threads.title": "Projekte & Threads",
  "threads.mode.name": "Standardmodus für Threads",
  "threads.mode.description": "Der Workspace-Modus, mit dem neue Thread-Entwürfe starten.",
  "threads.mode.local": "Lokal",
  "threads.mode.worktree": "Neuer Worktree",
  "threads.prefix.name": "Präfix für Worktree-Branches",
  "threads.prefix.description":
    "Präfix für erzeugte Branches auf diesem Gerät. Nimm einen Git-Namespace wie team/agent, ohne Schrägstrich am Ende. Leer lassen für kein Präfix. Vorhandene Branches behalten ihren Namen.",
  "threads.prefix.invalidTitle": "Ungültiges Präfix für Worktree-Branches",
  "threads.prefix.invalidDescription":
    "Nimm einen gültigen Git-Namespace mit höchstens 128 Zeichen und ohne Schrägstrich am Ende, oder lass das Feld leer.",
  "threads.changeTypes.name": "Worktree-Branches nach Art der Änderung benennen",
  "threads.changeTypes.description":
    "Erzeugte Worktree-Branches beginnen statt mit dem Präfix mit der Art der Änderung, etwa fix/ oder feat/. Das Präfix benennt weiterhin den vorläufigen Branch eines neuen Worktrees, bis seine erste Nachricht benannt ist.",
  "threads.continue.name": "Threads nach einem Neustart automatisch fortsetzen",
  "threads.continue.description":
    "Wenn Ryco neu startet, während ein Agent arbeitet, automatisch „Mach da weiter, wo du aufgehört hast.“ senden. Threads, die du angehalten hast, Threads, die auf deine Freigabe warten, und Neustarts nach mehr als 30 Minuten werden nicht fortgesetzt.",
  "threads.baseDirectory.name": "Basisordner für neue Projekte",
  "threads.baseDirectory.description":
    "Leer lassen, damit der Dialog „Projekt hinzufügen“ in „~/“ startet.",
} as const satisfies TranslationCatalog<typeof settingsProjectsMessages.source>;
