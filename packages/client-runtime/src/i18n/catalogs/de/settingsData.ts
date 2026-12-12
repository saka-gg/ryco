/**
 * German for Einstellungen → Daten & Sicherung. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsDataMessages } from "../en/settingsData.ts";

export default {
  "storage.title": "Speicher",
  "storage.description":
    "Miss, was Ryco auf diesem Gerät speichert, und räume inaktive Checkouts auf. Archive der Anbieter, Zugangsdaten, Repositorys und dauerhafte Anhänge bleiben geschützt.",
  "storage.working": "Arbeitet …",
  "storage.rescan": "Erneut scannen",
  "storage.scan": "Speicher scannen",
  "storage.notScannedTitle": "Noch nicht gescannt",
  "storage.notScannedDescription":
    "Scans teilen sich ein Zeit- und Eintragsbudget. Größen sind scheinbare Bytes; nicht verfügbare Größen und Untergrenzen sind gekennzeichnet.",
  "storage.saveFailed": "Aufbewahrungsrichtlinie konnte nicht gespeichert werden.",
  "storage.sizeUnavailable": "Größe nicht verfügbar",
  "storage.sizeAtLeast": "Mindestens {size}",

  "retention.title": "Aufbewahrungsrichtlinie",
  "retention.description":
    "Gilt stündlich, nachdem das Gerät gestartet ist. Infrage kommen nur archivierte, gestoppte, nicht geteilte Ryco-Checkouts ohne nicht committete Arbeit. Abhängigkeitsordner wie node_modules werden mit entfernt; .env und andere ignorierte Dateien halten einen Checkout. Verwaiste Checkouts erhalten eine Schonfrist von 24 Stunden.",
  "retention.inherits": "Übernimmt die Richtlinie des Geräts",
  "retention.project": "Richtlinie des Projekts",
  "retention.device": "Richtlinie des Geräts",
  "retention.resetName": "Aufbewahrungsrichtlinie des Projekts",
  "retention.resetTooltip": "Richtlinie des Geräts verwenden",
  "retention.resetLabel": "Aufbewahrungsrichtlinie des Geräts verwenden",
  "retention.scopeLabel": "Geltungsbereich der Aufbewahrungsrichtlinie",
  "retention.allProjects": "Alle Projekte",
  "retention.forever": "Für immer",
  "retention.days": { one: "{count} Tag", other: "{count} Tage" },

  "cleanup.title": "Automatisch aufräumen",
  "cleanup.description":
    "Entfernt infrage kommende Checkouts nach Zeitplan. Branches, Nachrichten und Nutzungsverlauf bleiben erhalten.",
  "cleanup.switchLabel": "Automatisches Aufräumen nach Aufbewahrungsrichtlinie",
  "cleanup.enableLabel": "Automatisches Aufräumen aktivieren",
  "cleanup.enableProjectTitle": "Automatisches Löschen für dieses Projekt aktivieren?",
  "cleanup.enableDeviceTitle": "Automatisches Löschen auf diesem Gerät aktivieren?",
  "cleanup.cancel": "Abbrechen",
  "cleanup.enable": "Automatisches Aufräumen aktivieren",
  "cleanup.enableNotice": {
    one: "Infrage kommende Checkouts werden nach {count} Tag entfernt. Nicht committete, nicht verfolgte, geteilte und laufende Arbeit bleibt geschützt, ebenso ignorierte Dateien, die keine Abhängigkeits-Caches sind, etwa .env.",
    other:
      "Infrage kommende Checkouts werden nach {count} Tagen entfernt. Nicht committete, nicht verfolgte, geteilte und laufende Arbeit bleibt geschützt, ebenso ignorierte Dateien, die keine Abhängigkeits-Caches sind, etwa .env.",
  },
  "keep.completedTitle": "Abgeschlossene Checkouts behalten",
  "keep.temporaryTitle": "Temporäre Staging-Daten behalten",
  "keep.completedDescription":
    "Wie lange archivierte, abgeschlossene Checkouts bis zum Aufräumen bleiben.",
  "keep.temporaryDescription":
    "Wie lange abgeschlossene Staging-Zuweisungen von Ryco bis zum Aufräumen bleiben.",
  "keep.completedLabel": "Aufbewahrung abgeschlossener Worktrees",
  "keep.temporaryLabel": "Aufbewahrung temporärer Daten",

  "scan.scannedAt": "Gescannt am {date}",
  "scan.truncated": "Scan-Limit erreicht; einige Größen oder Einträge sind nicht verfügbar.",
  "scan.preview": "Aufräumen ansehen ({count})",
  "scan.nextPage": "Nächste Seite des Bestands",
  "category.repository": "Repository",
  "category.worktree": "Worktree",
  "category.temporary": "temporär",
  "category.history": "Verlauf",
  "category.attachments": "Anhänge",
  "category.protected": "geschützt",
  "history.title": "Gemessener Nutzungsverlauf",
  "history.samples": { one: "{count} aktuelle Messung", other: "{count} aktuelle Messungen" },
  "history.deviceData": "Gerätedaten",
  "history.incomplete": {
    one: "{count} unvollständiger Eintrag",
    other: "{count} unvollständige Einträge",
  },

  "confirm.label": "Aufräumen des Speichers bestätigen",
  "confirm.title": "Diese geprüften Checkouts und Daten löschen?",
  "confirm.irreversible":
    "Das lässt sich nicht rückgängig machen. Branches und Gesprächsverlauf bleiben erhalten.",
  "confirm.expires":
    "Die Vorschau läuft um {time} ab. Der Server prüft vor jedem Entfernen erneut, ob es sicher ist.",
  "confirm.inputLabel": "DELETE eingeben, um das Aufräumen zu bestätigen",
  "confirm.inputPlaceholder": "DELETE zum Bestätigen eingeben",
  "confirm.cancel": "Abbrechen",
  "confirm.delete": "Geprüfte Daten löschen",
  "result.removed": "entfernt",
  "result.protected": "geschützt",
  "result.failed": "fehlgeschlagen",

  "database.title": "Datenbank",
  "database.description": "Chats, Verlauf und Einstellungen dieses Geräts, in einer SQLite-Datei.",
  "database.fileTitle": "Datenbankdatei",
  "database.fileWithWal":
    "Auf der Festplatte, einschließlich des Write-Ahead-Logs von {size}. SQLite verwendet es weiter, nachdem es seine Schreibvorgänge in die Datei übernommen hat.",
  "database.fileNoWal": "Auf der Festplatte; das Write-Ahead-Log ist leer.",
  "database.freeTitle": "Freier Platz in der Datei",
  "database.freeDescription":
    "Bleibt von entfernten Daten übrig. SQLite nutzt ihn für neue Daten, bevor die Datei wächst.",
  "database.shrinkTitle": "Automatisches Verkleinern",
  "database.shrinkIncremental":
    "Freier Platz über 1 MiB wird an die Festplatte zurückgegeben, bis zu 4 MiB pro Minute.",
  "database.shrinkFull": "SQLite gibt bei jedem Entfernen freien Platz an die Festplatte zurück.",
  "database.shrinkNone":
    "Diese Datenbank wurde vor dem automatischen Verkleinern angelegt. Ihr freier Platz wird wiederverwendet, aber die Datei wird nicht kleiner.",
  "database.on": "An",
  "database.off": "Aus",
  "database.compactionTitle": "Verlauf verdichten",
  "database.compactionDescription":
    "Entfernt ältere Kopien von Fortschrittsmeldungen, sobald sie einen Tag alt sind; angezeigt wird ohnehin nur die neueste Kopie.",
  "database.reclaimableTitle": "Geschätzt freizugeben",
  "database.reclaimableUnknown":
    "Freier Platz in der Datei. Eine Schätzung des überholten Verlaufs folgt nach dem ersten Verdichtungsdurchlauf.",
  "database.reclaimableEstimate":
    "Freier Platz plus etwa {size} überholter Verlauf, der noch nicht entfernt ist.",

  "compaction.removed": {
    one: "{count} überholte Fortschrittsmeldung entfernt ({size}).",
    other: "{count} überholte Fortschrittsmeldungen entfernt ({size}).",
  },
  "compaction.nothingRemoved": "Noch nichts entfernt.",
  "compaction.off": "Auf diesem Gerät aus. {removed}",
  "compaction.firstPassRunning": "{removed} Der erste Durchlauf läuft.",
  "compaction.notRun":
    "Noch nicht gelaufen; der erste Durchlauf beginnt 10 Minuten nach dem Start des Geräts.",
  "compaction.upToDate": "{removed} Auf dem neuesten Stand, zuletzt gelaufen am {date}.",
  "compaction.catchingUp":
    "{removed} Holt auf: {percent} des Verlaufs geprüft, zuletzt gelaufen am {date}.",

  "backup.title": "Datenbanksicherungen",
  "backup.description":
    "Kopien von vor Upgrades, um eines rückgängig zu machen. Die neuesten drei jeder Art bleiben erhalten; das Entfernen einer Sicherung gibt ihren Platz frei.",
  "backup.manual": "Manuelle Sicherung ({schema})",
  "backup.beforeUpgrade": "Vor dem Upgrade {from} → {to}",
  "backup.newest": "der Weg zurück vom letzten Upgrade",
  "backup.keep": "Behalten",
  "backup.removeConfirm": "Sicherung entfernen",
  "backup.remove": "Entfernen",
  "backup.removeLabel": "Sicherung vom {date} entfernen",

  "doctor.title": "Datenbankdatei verkleinern",
  "doctor.dev":
    "Etwa {size} könnten an die Festplatte zurückgegeben werden, aber diese Datenbank verkleinert sich nie von selbst. Stoppe diesen Entwicklungsserver und führe `ryco doctor --apply` mit denselben `--base-dir` und `--dev-url` aus, mit denen er gestartet wurde.",
  "doctor.desktop":
    "Etwa {size} könnten an die Festplatte zurückgegeben werden, aber diese Datenbank verkleinert sich nie von selbst. Beende zuerst die Ryco-App und führe dann dies in einem Terminal aus (benötigt Node.js 22.16 oder neuer). Es entfernt überholten Verlauf, schreibt eine verdichtete Kopie und schaltet das automatische Verkleinern ein.",
  "doctor.cli":
    "Etwa {size} könnten an die Festplatte zurückgegeben werden, aber diese Datenbank verkleinert sich nie von selbst. Führe dies in einem Terminal auf dem Gerät aus. Es stoppt dabei den Hintergrunddienst des Geräts und startet ihn danach wieder; beende vorher ein laufendes `ryco serve`.",
  "doctor.copied": "Kopiert",
  "doctor.copy": "Kopieren",

  "run.status.running": "Läuft",
  "run.status.repaired": "Fertig",
  "run.status.compacted": "Verlauf entfernt; die Datei wurde nicht ersetzt",
  "run.status.already-compact": "Nichts zu verkleinern",
  "run.status.refused": "Nicht ausgeführt",
  "run.status.failed": "Fehlgeschlagen",
  "run.status.cancelled": "Abgebrochen",
  "run.line": "{status}: {message}",
  "run.downtime": "Der Server war {seconds} s lang gestoppt.",

  "compact.title": "Datenbank verdichten",
  "compact.finishing": "Wird abgeschlossen; Abbrechen ist nicht mehr möglich.",
  "compact.waiting": "Wartet, bis nichts mehr unterbrochen würde: {busy}",
  "compact.compact": "Die Datenbankdatei ist verdichtet; der letzte Lauf steht unten.",
  "compact.offer":
    "Etwa {size} könnten an die Festplatte zurückgegeben werden. Der Server von Ryco stoppt, während die Datenbank verdichtet wird (bei einer großen einige Minuten), und startet dann wieder; ersetzt wird nur, wenn die verdichtete Kopie ihre Prüfungen besteht.",
  "compact.runDoctor":
    "Stoppe diesen Server und führe den Doctor aus, um die Datenbank zu verdichten.",
  "compact.checking": "Prüft, ob die Datenbank hier verdichtet werden kann …",
  "compact.unreachable":
    "Das Gerät konnte nicht gefragt werden. Versuche es erneut, sobald es verbunden ist.",
  "compact.startFailed": "Das Verdichten konnte nicht starten.",
  "compact.lastRun": "Letzter Lauf: {run}",
  "compact.cancel": "Abbrechen",
  "compact.stopWaiting": "Nicht mehr warten",
  "compact.now": "Jetzt verdichten",
  "compact.progressLabel": "Fortschritt des Verdichtens",

  "file.backupTitle": "Einstellungen sichern",
  "file.backupDescription":
    "Speichere die Einstellungen dieser App und die Einstellungen, die deine Geräte teilen, in einer Datei.",
  "file.export": "Exportieren",
  "file.restoreTitle": "Einstellungen wiederherstellen",
  "file.restoreDescription": "Wähle, was wiederhergestellt wird und auf welchen Geräten.",
  "file.import": "Importieren …",
  "file.inputLabel": "Einstellungsdatei zum Wiederherstellen",
  "file.cancel": "Abbrechen",
  "file.readFailed": "Die Datei konnte nicht gelesen werden.",
  "backupDialog.note":
    "Die Datei enthält nie ein Gerät, ein Konto, eine Verbindung oder Zugangsdaten.",
  "backupDialog.app": "Einstellungen dieser App",
  "backupDialog.appDescription":
    "Darstellung, Farbschemata, Chat, Tastenkürzel und andere Vorlieben dieser App.",
  "backupDialog.devices": "Geteilte Geräteeinstellungen",
  "backupDialog.devicesDescription":
    "Worktree- und Git-Standards, Aufbewahrung, Preise und die anderen Einstellungen, die Geräte teilen. Pfade und Anbieter bleiben außen vor.",
  "restore.done": "Wiederhergestellt. So hat jedes Gerät es übernommen.",
  "restore.intro":
    "Nichts ändert sich, bis du übernimmst. Geräte, Konten und Verbindungen bleiben, wie sie sind.",
  "restore.resultsLabel": "Ergebnisse je Gerät",
  "restore.noDeviceChanged": "Kein Gerät wurde geändert.",
  "restore.appRestored": "Die Einstellungen dieser App sind wiederhergestellt.",
  "restore.app": "Einstellungen dieser App",
  "restore.appDescription":
    "Alles auf einmal wiederhergestellt: Lässt sich eine nicht speichern, ändert sich keine.",
  "restore.appUnchanged": "Sie stimmen mit deinen überein; nichts würde sich ändern.",
  "restore.changesLabel": "Änderungen",
  "restore.devices": "Geräteeinstellungen",
  "restore.devicesDescription": "Die Einstellungen, die deine Geräte teilen.",
  "restore.targetLabel": "Wiederherstellen auf",
  "restore.every": "Jedes Gerät",
  "restore.everyDescription":
    "Auf allen geteilt. Offline-Geräte übernehmen es, sobald sie wieder da sind.",
  "restore.chosen": "Nur diese Geräte",
  "restore.chosenDescription":
    "Als hättest du jedes einzeln geändert: Es behält den Wert als eigenen. Nur Online-Geräte, die du ändern darfst.",
  "restore.devicesGroup": "Geräte",
  "restore.deviceChangesLabel": "Änderungen je Gerät",
  "restore.warningsLabel": "Unverändert gelassen",
  "restore.doneButton": "Fertig",
  "restore.apply": "Übernehmen",
  "restore.nothingRestored": "Nichts wurde wiederhergestellt: {error}",
  "restore.savingFailed": "Speichern fehlgeschlagen.",
  "restore.appRestoredSignIn":
    "Die Einstellungen dieser App wurden wiederhergestellt. Geräteeinstellungen können noch nicht geschrieben werden: Melde dich zuerst an.",
  "restore.signIn":
    "Geräteeinstellungen können noch nicht geschrieben werden: Melde dich zuerst an.",
  "restore.writeFailed": "Das Schreiben ist fehlgeschlagen.",
  "preview.nothing": "keine Änderung",
  "preview.changes": { one: "{count} Änderung", other: "{count} Änderungen" },
  "preview.catchesUp": "übernimmt es, sobald es wieder online ist",
  "preview.offline": "nicht geändert: offline",
  "preview.readOnly": "nicht geändert: nur ein Eigentümer kann es ändern",
  "preview.changesLabel": "Änderungen auf {device}",
  "preview.keepsOwn": "Behält seinen eigenen Wert: {settings}",
  "preview.becomesOwn": "Wird hier zum eigenen Wert: {settings}",
  "preview.edited": "{setting}: {value} (bearbeitet)",
  "preview.change": "{setting}: {from} -> {to}",
  "outcome.line": "{device}: {notes}",
  "outcome.nothing": "nichts zu ändern",
  "outcome.applied": {
    one: "{count} Einstellung übernommen",
    other: "{count} Einstellungen übernommen",
  },
  "outcome.queued": {
    one: "{count} wartet, bis es online ist",
    other: "{count} warten, bis es online ist",
  },
  "outcome.notAppliedOffline": {
    one: "{count} nicht übernommen (offline)",
    other: "{count} nicht übernommen (offline)",
  },
  "outcome.notAppliedReadOnly": {
    one: "{count} nicht übernommen (nur ein Eigentümer kann es ändern)",
    other: "{count} nicht übernommen (nur ein Eigentümer kann es ändern)",
  },
  "outcome.keptOwn": {
    one: "{count} hat seinen eigenen Wert behalten",
    other: "{count} haben ihren eigenen Wert behalten",
  },
  "outcome.needsUpdate": "braucht ein Ryco-Update, um Einstellungen zu teilen",
  "outcome.failed": "{setting} konnte nicht übernommen werden: {detail}",

  "import.title": "Unterhaltungen importieren",
  "import.description":
    "Hole den Verlauf von Codex, Claude Code oder Pi von {device} in Ryco. Neue Turns laufen in separaten nativen Sitzungskopien weiter.",
  "import.wholeProjects": "Ganze Projekte",
  "import.wholeProjectsDescription":
    "Finde jedes Codex-, Claude-Code- und Pi-Projekt auf diesem Gerät, nach Ordnern gruppiert, und lege die Ryco-Projekte an, die sie brauchen.",
  "import.projectsButton": "Projekte importieren …",
  "import.groupLabel": "Lokale Unterhaltungen importieren",
  "import.source": "Quelle",
  "import.sourceDescription":
    "Welcher Agent-Verlauf gelesen wird. Die Originale bleiben unverändert.",
  "import.sourceLabel": "Importquelle",
  "import.storeLabel": "Speicher der Importquelle",
  "import.storePlaceholder": "Speicher wählen",
  "import.searchLabel": "Lokale Unterhaltungen durchsuchen",
  "import.searchPlaceholder": "{device} nach Titel oder Projektordner durchsuchen",
  "import.includeArchived": "Archivierte einschließen",
  "import.find": "Unterhaltungen finden",
  "import.selectLabel": "{title} auswählen",
  "import.archived": "Archiviert",
  "import.folderUnknown": "Ursprünglicher Ordner unbekannt",
  "import.messages": { one: "{count} Nachricht", other: "{count} Nachrichten" },
  "import.inspect": "Vorhandene Kopien prüfen",
  "import.recoveryLabel": "Wiederherstellung für {title}",
  "import.copy": {
    one: "Kopie {id} · {count} Nachricht",
    other: "Kopie {id} · {count} Nachrichten",
  },
  "import.inspectNext": "Nächste Seite prüfen",
  "import.adopt": "Geprüfte Kopie übernehmen",
  "import.searchNext": "Nächste Seite durchsuchen",
  "import.project": "Zum Projekt hinzufügen",
  "import.projectDescription":
    "Importierte Threads kommen in dieses Projekt, auch solche, deren ursprünglicher Ordner verschoben wurde.",
  "import.noProjects":
    "Füge in der Seitenleiste einen Projektordner hinzu und komm dann zum Importieren hierher zurück.",
  "import.projectLabel": "Zielprojekt des Imports",
  "import.projectPlaceholder": "Projekt wählen",
  "import.continue": "Weiter mit",
  "import.continueDescription":
    "Der Agent und das Modell, die neue Turns in importierten Threads übernehmen.",
  "import.providerLabel": "Anbieter-Instanz für den Import",
  "import.providerPlaceholder": "Kein Anbieter",
  "import.modelLabel": "Modell zum Weitermachen",
  "import.modelPlaceholder": "Kein Modell",
  "import.selected": {
    one: "{count} Unterhaltung ausgewählt",
    other: "{count} Unterhaltungen ausgewählt",
  },
  "import.working": "Arbeitet …",
  "import.run": "Auswahl importieren",

  "chats.folderDescription":
    "Wo Chats ohne Projekt ihre Dateien ablegen, ein Ordner pro Chat. Verwende einen absoluten Pfad oder ~/ außerhalb jedes Git-Repositorys; leer lassen für den Standard. Eine Änderung betrifft nur neue Chats: Bestehende Chats bleiben, wo sie sind.",
  "chats.cleanupDescription":
    "Entfernt den Ordner eines Chats, wenn der Chat so lange untätig war und der Ordner noch leer ist. Der Chat bleibt, und sein Ordner kommt zurück, sobald er wieder gebraucht wird. Artefakte liegen woanders und werden nie entfernt.",
  "chats.effective": "Wirksam: {path}",
  "chats.managed": "Von Ryco verwalteter Ordner",
  "chats.unavailable": "Chats nicht verfügbar: {reason}",
  "chats.never": "Nie",
  "chats.after": { one: "Nach {count} untätigen Tag", other: "Nach {count} untätigen Tagen" },
  "chats.unsupported": "Dieses Gerät unterstützt keine Chats.",
  "chats.folderResetName": "Chat-Ordner",
  "chats.folderLabel": "Ordner für Chats",
  "chats.cleanupUnknown": "Aktualisiere dieses Gerät, um leere Chat-Ordner zu entfernen.",
  "chats.cleanupResetName": "Aufräumen leerer Chat-Ordner",
  "chats.cleanupLabel": "Leere Chat-Ordner entfernen",

  "cache.title": "Aktuelle Unterhaltungen auf diesem Gerät behalten",
  "cache.description":
    "Öffne aktuelle Unterhaltungen und Aufgaben direkt nach einem Neustart. Du kannst einzelne PR-Patches bis zu sieben Tage speichern. Beim Abmelden oder Ausschalten werden diese verschlüsselten Kopien gelöscht.",
  "cache.changeFailed": "Diese Einstellung konnte nicht geändert werden.",
} as const satisfies TranslationCatalog<typeof settingsDataMessages.source>;
