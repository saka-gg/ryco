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
  "common.saving": "Wird gespeichert …",
  "common.thisNode": "Dieses Gerät",
  "common.useDeviceDefault": "Geräte-Standard verwenden",
  "common.resetToDefault": "Auf Standard zurücksetzen",
  "common.useDeviceDefaultFor": "Geräte-Standard für {setting} verwenden",
  "common.inherit": "Übernehmen",
  "defaults.title": "Projekt-Standards",
  "defaults.description": "Gilt für neue Threads und Worktrees in jedem Projekt auf diesem Gerät.",
  "defaults.overrides": "Abweichungen pro Projekt",
  "defaults.unsupported":
    "Aktualisiere den Ryco-Server dieses Geräts, um übernommene Projekt-Standards einzustellen.",
  "defaults.saveFailed": "Projekt-Standards konnten nicht gespeichert werden.",
  "defaults.reload": "Neu laden",
  "scope.label": "Geltungsbereich der Projekt-Standards",
  "scope.all": "Alle Projekte",
  "scope.removed": "Projekt entfernt",
  "model.title": "Anfangsmodell und Aufwand",
  "model.description": "Das Modell und der Denkaufwand, mit denen neue Threads beginnen.",
  "model.name": "das Anfangsmodell",
  "worktreeRoot.title": "Worktree-Stammordner",
  "worktreeRoot.description":
    "Wo neue Worktrees angelegt werden. Gib einen absoluten Pfad oder ~/ an; leer lassen für den Standard. Bestehende Checkouts behalten ihre Pfade.",
  "worktreeRoot.descriptionProject":
    "Wo neue Worktrees angelegt werden. Gib einen absoluten Pfad oder ~/ an; leer lassen, um ihn zu übernehmen. Bestehende Checkouts behalten ihre Pfade.",
  "worktreeRoot.name": "den Worktree-Stammordner",
  "worktreeRoot.inherited": "Übernommen: {path}",
  "worktreeRoot.effective": "Wirksam: {path}",
  "worktreeRoot.managed": "Von Ryco verwalteter Ordner",
  "worktreeRoot.inheritPlaceholder": "Geräte-Standard übernehmen",
  "worktreeRoot.inputLabel": "Worktree-Stammordner",
  "worktreeRoot.saveFailed":
    "Der Worktree-Stammordner konnte nicht gespeichert werden. Versuche es noch einmal.",
  "submodules.title": "Worktree-Submodule",
  "submodules.description":
    "Wie neue Worktrees Submodule initialisieren. Abweichungen eines Projekts haben Vorrang vor der Konfiguration des Repositorys und dem Geräte-Standard.",
  "submodules.ariaLabel": "Initialisierung der Worktree-Submodule",
  "submodules.unsupported":
    "Dieses Gerät unterstützt keine einstellbaren Submodule. Aktualisiere es, um diese Einstellung zu ändern.",
  "submodules.inherit":
    "Nutzt die Konfiguration des Repositorys, wenn vorhanden, sonst den Geräte-Standard.",
  "submodules.saveFailed":
    "Die Initialisierung der Submodule konnte nicht gespeichert werden. Versuche es noch einmal.",
  "submodules.option.recursive.label": "Rekursiv",
  "submodules.option.recursive.description": "Alle Submodule initialisieren, auch verschachtelte.",
  "submodules.option.top-level.label": "Nur oberste Ebene",
  "submodules.option.top-level.description":
    "Direkte Submodule initialisieren; verschachtelte bleiben uninitialisiert.",
  "submodules.option.none.label": "Keine",
  "submodules.option.none.description":
    "Nicht initialisieren; nutze ein Setup-Skript oder initialisiere von Hand.",
  "cleanup.title": "Aufräumvorschläge",
  "cleanup.description":
    "Vorschläge erscheinen auf der Seite jedes Projekts unter Workspaces, wo ein Projekt sie auch ändern kann. Sie brauchen immer deine Freigabe: Laufende Arbeit, Hintergrundaufgaben, offene Terminals, angeheftete Threads und unerledigte Ziele werden nie vorgeschlagen, und nichts wird entfernt, nur weil ein Pull Request gemergt wurde.",
  "cleanup.archive.title": "Archivieren inaktiver Unterhaltungen vorschlagen",
  "cleanup.archive.description": "Nach so vielen Tagen ohne Aktivität.",
  "cleanup.archive.ariaLabel": "Vorschlag für inaktive Unterhaltungen",
  "cleanup.remove.title": "Löschen abgeschlossener Workspaces vorschlagen",
  "cleanup.remove.description":
    "Sobald jede Unterhaltung eines Workspaces so lange archiviert ist. Gelöscht wird erst, wenn du es geprüft hast.",
  "cleanup.remove.ariaLabel": "Vorschlag für abgeschlossene Workspaces",
  "cleanup.off": "Aus",
  "cleanup.days": { one: "{count} Tag", other: "{count} Tage" },
  "cleanup.saveFailed": "Die Einstellungen für Vorschläge konnten nicht gespeichert werden",
  "cleanup.errorOccurred": "Ein Fehler ist aufgetreten.",
  "cleanup.hintProject": "Dieses Projekt · {values}",
  "cleanup.hintDevice": "Geräteeinstellung · {values}",
  "cleanup.deviceOption": "Geräteeinstellung ({days})",
  "cli.title": "Befehlszeile",
  "cli.command": "Terminal-Befehl",
  "cli.shadowed":
    "Ein anderes {name} unter {path} wird in einem neuen Terminal zuerst ausgeführt. Entferne es, um das dieser App zu nutzen.",
  "cli.notInstalled":
    "Führe `{name}` in einem beliebigen Terminal aus (Kopplung, Hub, Threads und mehr), mit dem Gerät dieser App.",
  "cli.installed": "Installiert unter {path}. Öffne ein neues Terminal, um ihn zu nutzen.",
  "cli.notOnPath":
    "Installiert unter {path}, das noch nicht in deinem PATH liegt. Füge den Ordner zu deinem PATH hinzu, um `{name}` auszuführen.",
  "cli.readFailed": "Der Zustand des Terminal-Befehls konnte nicht gelesen werden.",
  "cli.failed": "Etwas ist schiefgelaufen.",
  "cli.install": "Installieren",
  "cli.remove": "Entfernen",
  "cli.installAria": "Befehl {name} installieren",
  "cli.removeAria": "Befehl {name} entfernen",
  "threads.mode.resetName": "neue Threads",
  "threads.prefix.resetName": "Präfix für Worktree-Branches",
  "threads.changeTypes.resetName": "Branch-Namen nach Art der Änderung",
  "threads.continue.resetName": "Fortsetzen nach einem Neustart",
  "threads.baseDirectory.resetName": "Basisordner für neue Projekte",
  "editor.resetName": "Standard-Editor",

  "workspaces.description":
    "Der Haupt-Checkout und seine Worktrees. Die Karte zeigt sie auf allen Geräten, mit ihren Threads und den Automationen, die dort laufen.",
  "workspaces.newWorktree": "Neuer Worktree",
  "workspaces.none": "Noch keine Worktrees",
  "workspaces.count": { one: "{count} Worktree", other: "{count} Worktrees" },
  "workspaces.archivedCount": { one: "{count} archiviert", other: "{count} archiviert" },
  "workspaces.needsCare": {
    one: "{count} braucht Aufmerksamkeit",
    other: "{count} brauchen Aufmerksamkeit",
  },
  "workspaces.emptyDescription":
    "Mit Worktrees arbeiten Threads gleichzeitig an mehreren Branches, ohne den Haupt-Checkout anzufassen.",
  "workspaces.openMap": "Karte öffnen",
  "workspaces.archiveFailed": "„{title}“ konnte nicht archiviert werden",
  "workspaces.suggestions.intro": "Vorgeschlagene Bereinigung – nichts ändert sich, bis du wählst.",
  "workspaces.suggestions.allArchived": {
    one: "{count} Unterhaltung archiviert, {time}",
    other: "Alle {count} Unterhaltungen archiviert, {time}",
  },
  "workspaces.suggestions.delete": "Löschen …",
  "workspaces.suggestions.inactiveSince": "Inaktiv seit {time}",
  "workspaces.suggestions.archive": "Archivieren",
  "workspaces.disk.label": "Auf der Festplatte",
  "workspaces.disk.labelSize": "Auf der Festplatte · {size}",
  "workspaces.disk.measuring": "Wird gemessen …",
  "workspaces.disk.listLabel": "Speicherbedarf nach Workspace",
  "workspaces.disk.mainCheckout": "Haupt-Checkout",
  "workspaces.disk.workspace": "Workspace",
  "workspaces.disk.archived": "Archiviert",
  "workspaces.disk.unavailable": "Nicht verfügbar",
  "workspaces.disk.note":
    "Der Haupt-Checkout enthält die Git-Daten des Repositorys; Worktrees zählen nur ihre eigenen Dateien.",
  "workspaces.disk.measured": "Gemessen {time}.",
  "workspaces.disk.measureAgain": "Erneut messen",
  "workspaces.followDevice.title": "Der Geräteeinstellung folgen",
  "workspaces.followDevice.description":
    "Die Werte dieses Projekts verwerfen und wieder die des Geräts verwenden.",
  "workspaces.followDevice.action": "Geräteeinstellung verwenden",
} as const satisfies TranslationCatalog<typeof settingsProjectsMessages.source>;
