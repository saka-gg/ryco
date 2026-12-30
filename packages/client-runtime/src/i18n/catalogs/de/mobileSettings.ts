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
  "appearance.iconsUnsupported": "Dieses Gerät unterstützt keine anderen Symbole.",
  "row.selected": "Ausgewählt",
  "inbox.byMachine": "Automatisch erledigen je Rechner",
  "inbox.editing": "In Bearbeitung",
  "inbox.machine": "Rechner",
  "inbox.machineError": "{machine}: {error}",
  "inbox.applyAll": "Auf allen Rechnern verwenden",
  "inbox.applyAllDetail":
    "Überträgt die oben gewählte Regel auf alle Rechner. Offline-Rechner übernehmen sie, sobald sie sich wieder verbinden.",
  "inbox.applying": "Wird angewendet …",

  "diagnostics.crashAtStartup": "{when} · beim Start",
  "diagnostics.crashWhileRunning": "{when} · im Betrieb",
  "diagnostics.thisLaunch": "Dieser Start",
  "diagnostics.emergencyLaunch": "Auf die mitgelieferte Version zurückgefallen",
  "diagnostics.emergencyLaunchDetail": "Das heruntergeladene Update ist nicht gestartet.",
  "diagnostics.recentCrashes": "Letzte Abstürze",
  "diagnostics.reading": "Wird gelesen …",
  "diagnostics.noCrashes": "Keine Abstürze aufgezeichnet",
  "diagnostics.startupLogOff":
    "Updates sind in diesem Build aus, daher gibt es kein Protokoll des Update-Systems.",
  "diagnostics.appLogUnreadable": "Das Absturzprotokoll der App konnte nicht gelesen werden",
  "diagnostics.startupLogUnreadable":
    "Das Protokoll der Abstürze beim Start konnte nicht gelesen werden",
  "diagnostics.unreadableDetail": "Hier fehlen möglicherweise Abstürze.",
  "diagnostics.report": "Bericht",
  "diagnostics.copyReport": "Absturzbericht kopieren",
  "diagnostics.copyReportDetail":
    "Version, Update und die Abstürze oben, mit auf Namen gekürzten Dateipfaden und ohne Abfrageteile von Webadressen.",
  "diagnostics.clear": "Löschen",
  "diagnostics.footer":
    "Abstürze bleiben auf diesem Gerät, bis du sie kopierst. Die App bewahrt ihre eigenen bis zu sieben Tage auf, außerhalb von Gerätesicherungen; vom Update-System erfasste Abstürze beim Start bleiben etwa einen Tag.",
  "diagnostics.copyReportDetailNative":
    "Version und die Abstürze oben, ohne Dateipfade, zitierten Text, Adressen, Schlüssel und Codes.",
  "diagnostics.footerNative":
    "Abstürze bleiben auf diesem Gerät, bis du sie kopierst. Die App bewahrt sie bis zu sieben Tage auf, außerhalb von Gerätesicherungen.",
  "about.version": "Version",
  "about.unknown": "Unbekannt",
  "about.build": "Build",
  "about.build.development": "Entwicklung",
  "about.build.preview": "Vorschau",
  "about.build.production": "Produktion",
  "about.information": "Informationen",
  "about.onDevice": "Auf dem Gerät",
  "about.privacy": "Datenschutz",
  "about.privacyValue": "Arbeitsdaten bleiben auf dem Rechner",
  "about.licenses": "Open-Source-Lizenzen",
  "licenses.unavailable": "Lizenzen nicht verfügbar",
  "licenses.unavailableDetail": "Dieser Build enthält keine Open-Source-Lizenzhinweise.",
  "licenses.searchPlaceholder": "Nach Name oder Lizenz suchen",
  "licenses.searchLabel": "Open-Source-Lizenzen durchsuchen",
  "licenses.intro":
    "Ryco ist mit diesen Open-Source-Paketen und -Bibliotheken gebaut. Tippe auf eines, um seine Lizenz zu sehen.",
  "licenses.noMatch": "Keine Treffer",
  "licenses.noMatchDetail": "Suche nach Paketname oder Lizenz, etwa MIT.",
  "licenses.noticeUnavailable": "Lizenz nicht verfügbar",
  "licenses.noticeUnavailableDetail": "Dieser Build enthält diesen Lizenzhinweis nicht.",
  "licenses.sourceHint": "Öffnet die Website des Projekts",
  "licenses.source": "Quellcode des Projekts",
  "hub.title": "Hub",
  "hub.compatible": "Kompatibel",
  "hub.needsAttention": "Braucht Aufmerksamkeit",
  "hub.buildConfigured": "Im Build konfiguriert",
  "hub.notChecked": "Nicht geprüft",
  "hub.notConfigured": "Nicht konfiguriert",
  "hub.unavailable": "Nicht verfügbar",
  "hub.previewFailed": "Ryco konnte die Vorschau der Hub-Anmeldung nicht öffnen.",
  "hub.changeFailed":
    "Ryco konnte den Hub nicht sicher wechseln. Das aktuelle Profil bleibt aktiv.",
  "hub.domain": "Domain",
  "hub.domainTitle": "Hub-Domain",
  "hub.domainMessage":
    "Gib die Domain deines Hubs ein. Ryco prüft vor dem Speichern, ob sie genutzt werden kann.",
  "hub.checkAndSave": "Prüfen und speichern",
  "hub.useDefault": "Standard verwenden",
  "hub.checkFailed": "Ryco konnte diesen Hub nicht prüfen. Versuche es noch einmal.",
  "hub.refused.required": "Gib die vollständige Hub-Domain ein.",
  "hub.refused.invalid-url": "Gib eine gültige, vollständige Hub-URL ein.",
  "hub.refused.invalid-host": "Gib eine gültige, vollständige Hub-URL ein.",
  "hub.refused.https-required": "Hub-Domains müssen HTTPS verwenden.",
  "hub.refused.credentials-not-allowed":
    "Die Hub-URL darf keinen Benutzernamen und kein Passwort enthalten.",
  "hub.refused.origin-only": "Gib nur die Adresse des Hubs ein, ohne Pfad, Abfrage oder Fragment.",
  "hub.refused.placeholder-host": "Ersetze den Platzhalter durch deine echte Hub-Domain.",
  "hub.compatibility": "Kompatibilität",
  "hub.accountAndSecurity": "Konto und Sicherheit",
  "hub.account": "Konto",
  "hub.preview": "Hub-Anmeldung in der Vorschau",
  "hub.opening": "Wird geöffnet …",
  "hub.simulator": "Simulator",
  "hub.noHardwareKey":
    "Dieser Hub ist kompatibel, aber dieses Gerät konnte den hardwaregestützten Schlüssel nicht erzeugen, den seine Sitzung braucht. Direkt verbundene Rechner funktionieren weiter.",
  "hub.noHardwareKeyWithPreview":
    "Dieser Hub ist kompatibel, aber dieses Gerät konnte den hardwaregestützten Schlüssel nicht erzeugen, den seine Sitzung braucht. Direkt verbundene Rechner funktionieren weiter. Die Vorschau öffnet einen isolierten Browser, damit du den Passkey-QR-Code testen kannst; im Simulator verbindet sie keine Hub-Rechner.",
  "workspace.context": "Kontext",
  "workspace.preferredMachine": "Bevorzugter Rechner",
  "workspace.lastReady": "Zuletzt bereit",
  "workspace.projectAndWorktree": "Projekt und Worktree",
  "workspace.currentContext": "Aktueller Kontext",
  "workspace.sending": "Senden",
  "workspace.usageLimits": "Nutzungslimits",
  "workspace.usageLimitWarnings": "Warnungen zum Nutzungslimit",
  "workspace.usageLimitWarningsDetail":
    "Banner zu Nutzungslimits in Chats anzeigen. Wenn aus, erscheint ein Limit, das einen Chat stoppt, weiterhin als eine Zeile mit seiner Rücksetzzeit, und das Angebot eines anderen Anbieters für einen neuen Chat bleibt sichtbar. Gilt für dieses Gerät.",
  "storage.loading": "Einstellungen werden geladen …",
  "storage.title": "Auf diesem Gerät gespeichert",
  "storage.groupByRepository": "Nach Repository gruppieren",
  "storage.keepConversations": "Letzte Unterhaltungen auf diesem Gerät behalten",
  "storage.savedPatches":
    "Du kannst auch einzelne PR-Patches bis zu sieben Tage speichern. Beim Ausschalten werden gespeicherte Patches gelöscht.",
  "storage.default": "Standard",
  "accounts.intro":
    "Eine Anmeldung läuft auf dem Rechner, auf dem der Anbieter läuft, und wird dort abgeschlossen, auch wenn du diese Ansicht verlässt.",
  "accounts.loading": "Anbieter werden geladen …",
  "accounts.none": "Keine Anbieter",
  "accounts.noMachine": "Kein Rechner verbunden",
  "accounts.noMachineDetail": "Verbinde einen Rechner, um seine Anbieterkonten zu sehen.",
  "accounts.offline": "Nicht verbunden: {machines}.",
  "accounts.availableWhenConnected": "Verfügbar, sobald {machine} verbunden ist",
  "accounts.disabled": "Deaktiviert",
  "accounts.unavailable": "Nicht verfügbar",
  "accounts.notInstalled": "Nicht installiert",
  "accounts.ownCredentials": "Eigene Zugangsdaten",
  "accounts.ownCredentialsDetail":
    "Meldet sich mit Zugangsdaten aus seiner Umgebung an, etwa von einem CLIProxyAPI-Hub.",
  "accounts.signedIn": "Angemeldet",
  "accounts.ready": "Bereit",
  "accounts.signInUnknown": "Anmeldung unbekannt",
  "accounts.notSignedIn": "Nicht angemeldet",
  "accounts.tapToSignIn": "Tippe, um dich anzumelden.",
  "accounts.signInOnMachine": "Melde dich mit der eigenen CLI auf {machine} an.",
  "accounts.forbidden": "Nur ein Besitzer dieses Rechners kann dessen Anbieter anmelden.",
  "list.title": "Einstellungen",
  "change.failed": "Die Einstellung wurde nicht geändert",
  "change.failedDetail": "Das ließ sich nicht ändern. Versuche es noch einmal.",
  "change.notOffered": "Das ist nicht mehr verfügbar. Versuche es noch einmal.",
  "change.notConnected": "Verbinde diesen Rechner, bevor du seine Einstellungen änderst.",
  "confirm.cancel": "Abbrechen",
  "notifications.alerts": "Hinweise",
  "notifications.threadAlerts": "Thread-Hinweise",
  "notifications.threadAlertsDetail":
    "Du bekommst einen Hinweis, wenn ein Thread fertig wird, fehlschlägt oder dich braucht, während Ryco geöffnet ist.",
  "notifications.blocked": "Erlaube Mitteilungen für Ryco in den iOS-Einstellungen.",
  "notifications.openSystemSettings": "iOS-Einstellungen öffnen",
  "notifications.sound": "Ton bei Hinweisen",
  "notifications.kinds": "Hinweise erhalten bei",
  "notifications.kind.approval": "Freigaben",
  "notifications.kind.approvalDetail": "Ein Befehl oder eine Dateiänderung wartet auf dich.",
  "notifications.kind.input": "Fragen",
  "notifications.kind.inputDetail": "Der Agent fragt dich etwas.",
  "notifications.kind.planReady": "Pläne",
  "notifications.kind.planReadyDetail": "Ein Plan kann geprüft werden.",
  "notifications.kind.completed": "Fertig",
  "notifications.kind.completedDetail": "Ein Turn ist fertig.",
  "notifications.kind.failed": "Fehlgeschlagen",
  "notifications.kind.failedDetail": "Ein Turn ist fehlgeschlagen.",
  "notifications.kind.stopped": "Gestoppt",
  "notifications.kind.stoppedDetail": "Ein Turn wurde gestoppt, während Ryco im Hintergrund war.",
  "notifications.background": "Wenn Ryco geschlossen ist",
  "notifications.background.personalTeam":
    "Nicht in diesem Build: Ein Build mit Personal Team kann keine Push-Nachrichten empfangen.",
  "notifications.background.unavailable": "Nicht in diesem Build.",
  "notifications.background.signedOut":
    "Melde dich bei deinem Hub an, um Hinweise zu bekommen, während Ryco geschlossen ist.",
  "notifications.background.hubUnsupported": "Dein Hub sendet noch keine Hinweise im Hintergrund.",
  "notifications.background.buildUnsupported":
    "Dein Hub kann diesem Build keine Hinweise im Hintergrund senden.",
  "notifications.background.unreachable":
    "Dein Hub war nicht erreichbar. Ryco versucht es wieder, wenn du in die App zurückkommst.",
  "notifications.background.off":
    "Hinweise über deinen Hub auch dann auf diesem iPhone zeigen, wenn Ryco geschlossen ist.",
  "notifications.background.noToken":
    "Dieses iPhone hat noch kein Push-Token. Ryco versucht es wieder, wenn du in die App zurückkommst.",
  "notifications.background.noKey":
    "Ryco konnte den Schlüssel für Hinweise auf diesem iPhone nicht erzeugen.",
  "notifications.background.turningOn": "Wird eingeschaltet …",
  "notifications.background.enrolling": "Wartet, bis dieses iPhone bei deinem Hub angemeldet ist.",
  "notifications.background.failed":
    "Hinweise im Hintergrund ließen sich nicht einschalten. Ryco versucht es wieder, wenn du in die App zurückkommst.",
  "notifications.background.outdated":
    "Aktualisiere Ryco für Hinweise im Hintergrund auf: {machines}.",
  "notifications.background.outdatedPartly":
    "Aktualisiere Ryco für Hinweise im Hintergrund auf: {machines}. Bereits an für {others}.",
  "notifications.background.onNowhere":
    "An. Jeder Rechner kommt dazu, sobald Ryco sich mit ihm verbindet.",
  "notifications.background.on": "An für {machines}.",
  "widgets.delegatedBy": "von „{title}“",
  "notifications.lockScreen": "Sperrbildschirm",
  "notifications.liveActivity": "Live-Aktivität",
  "notifications.liveActivityDetail":
    "Laufende Aufgaben und solche, die dich brauchen, auf dem Sperrbildschirm und in der Dynamic Island. Die Titel sind auch auf einem gesperrten iPhone zu sehen.",
  "notifications.liveActivityBlocked":
    "Erlaube Live-Aktivitäten für Ryco in den iOS-Einstellungen.",
  "notifications.liveActivityStart": "Starten, wenn eine Aufgabe beginnt",
  "notifications.liveActivityStartDetail":
    "Beginnt auf einem deiner Rechner eine Aufgabe, während Ryco geschlossen ist, zeigt der Sperrbildschirm die Zahl der laufenden Aufgaben, ohne Titel.",
  "machines.unnamed": "ein Rechner",
  "machines.two": "{first} und {second}",
  "machines.more": "{first}, {second} und {count} weitere",
  "cache.title": "Cache-Speicher",
  "cache.total": "Cache auf diesem iPhone",
  "cache.totalDetail":
    "Gespeicherte Aufgaben-Metadaten und der geschätzte Arbeitsspeicher für Projektbilder. Offene Ansichten und der Mehrbedarf von SQLite sind nicht enthalten.",
  "cache.loading": "Lädt …",
  "cache.refresh": "Speichernutzung neu berechnen",
  "cache.readFailed": "Der Cache-Speicher konnte nicht gelesen werden.",
  "cache.clearFailed": "Dieser Cache konnte nicht geleert werden. Versuche es noch einmal.",
  "cache.cleared": "Cache für {machine} geleert.",
  "cache.empty": "Keine Rechnerdaten im Cache.",
  "cache.tasks": "Aufgaben & Projekte",
  "cache.tasksDetail": "Aufgabenübersichten: {threads} · Projekte: {projects} · im Gerätespeicher",
  "cache.pullRequests": "Offline gesicherte Pull Requests",
  "cache.pullRequestsDetail": "Ihre Änderungen, bis zu 7 Tage · oben mitgezählt",
  "cache.images": "Bilder",
  "cache.imagesDetail": "Projektbilder · Arbeitsspeicher",
  "cache.clear": "Cache leeren",
  "cache.clearing": "Wird geleert …",
  "cache.clearQuestion": "Cache für {machine} leeren?",
  "cache.clearDetail":
    "Entfernt die von diesem Rechner geladenen Aufgabenübersichten, gespeicherten Pull Requests und Projektbilder von diesem iPhone. Originale, Nachrichtenentwürfe, eingereihte Nachrichten und noch nicht gesendete Pull-Request-Reviews bleiben erhalten. Von verbundenen Rechnern lädt die App neue Daten, während du sie benutzt.",
  "cache.footer":
    "Bilder bleiben nur im Arbeitsspeicher. Laufende Aufgaben bleiben verfügbar, solange die Verbindung steht. Der Cache kann wieder wachsen, wenn ein Rechner Änderungen sendet oder du Inhalte erneut öffnest.",
  "readAloud.title": "Vorlesen",
  "readAloud.footer":
    "Antworten werden mit den Stimmen dieses iPhones vorgelesen, auch wenn es stummgeschaltet ist. Weitere Stimmen fügst du in den iOS-Einstellungen unter „Bedienungshilfen“ → „Gesprochene Inhalte“ → „Stimmen“ hinzu.",
  "readAloud.voice": "Stimme",
  "readAloud.speed": "Geschwindigkeit",
  "readAloud.skipCode": "Code überspringen",
  "readAloud.skipCodeDetail": "Codeblöcke auslassen, statt sie vorzulesen.",
  "readAloud.voices": "Stimme zum Vorlesen",
  "readAloud.voicesFooter": "Der Systemstandard folgt der Sprache dieses iPhones.",
  "readAloud.systemVoice": "Systemstandard",
  "readAloud.enhanced": "Erweitert",
  "readAloud.premium": "Premium",
  "sharing.title": "Freigabemodus",
  "sharing.footer":
    "Threads mit einem eingeschalteten Tag verschwinden im Freigabemodus aus der Startseite, dem Posteingang, der Suche und der Live-Aktivität. Ihre Hinweise nennen nur „Privater Thread“.",
  "sharing.noTags":
    "Noch kein Thread hat ein Tag. Gib Threads Tags und wähle dann hier, welche Tags verborgen werden.",
  "sharing.captured":
    "An, solange der Bildschirm dieses iPhones aufgenommen, gespiegelt oder geteilt wird.",
  "sharing.detail":
    "Schaltet sich von selbst ein, solange der Bildschirm dieses iPhones aufgenommen, gespiegelt oder geteilt wird. Schalte ihn hier ein, um Threads auch sonst zu verbergen.",
  "sharing.hideTag": "„{tag}“ verbergen",
  "sharing.hiddenTitle": "Beim Teilen verborgen",
  "sharing.hiddenDetail":
    "Dieser Chat bleibt verborgen, solange dein Bildschirm geteilt oder aufgenommen wird.",
  "sharing.showAnyway": "Trotzdem anzeigen",
  "nodeStorage.title": "Speicher des Rechners · {machine}",
  "nodeStorage.scan": "Speicher scannen",
  "nodeStorage.working": "Läuft …",
  "nodeStorage.scanDetail": "Begrenzter Scan dieses Rechners auf Anforderung, nie beim Start.",
  "nodeStorage.notReady":
    "Verbinde dich als Besitzer des Rechners und warte auf die Synchronisierung.",
  "nodeStorage.saveFailed": "Die Aufbewahrungsregel konnte nicht gespeichert werden.",
  "nodeStorage.nodePolicy": "Standardregel des Rechners",
  "nodeStorage.projectPolicy": "Regel des Projekts",
  "nodeStorage.inheritedPolicy": "Vom Rechner übernommene Regel",
  "nodeStorage.automatic": "Automatisch aufräumen",
  "nodeStorage.on": "An",
  "nodeStorage.off": "Aus",
  "nodeStorage.enableQuestion": "Automatisches Aufräumen einschalten?",
  "nodeStorage.enableDetail":
    "Dieser Rechner entfernt nach der Aufbewahrungszeit geeignete Checkouts von Ryco, die archiviert, gestoppt und nicht geteilt sind, samt Ordnern mit Abhängigkeiten wie node_modules. Nachrichten, Branches und Nutzungsverlauf bleiben. Nicht committete und nicht verfolgte Arbeit, .env und andere ignorierte Dateien, Submodule, Archive und Zugangsdaten bleiben geschützt.",
  "nodeStorage.enable": "Aufräumen einschalten",
  "nodeStorage.checkouts": "Fertige Checkouts",
  "nodeStorage.staging": "Fertige Zwischendaten",
  "nodeStorage.forever": "Für immer behalten",
  "nodeStorage.days": "{days} Tage",
  "nodeStorage.cycle": "Zum Wechseln tippen: für immer, 7, 30, 90, 365 Tage.",
  "nodeStorage.inherit": "Regel des Rechners verwenden",
  "nodeStorage.scanLimited":
    "Der Scan hat seine Grenze erreicht. Mindestwerte und nicht verfügbare Größen sind gekennzeichnet.",
  "nodeStorage.sizes": "Größen sind scheinbare Bytes.",
  "nodeStorage.scope": "Speicher von",
  "nodeStorage.nodeDefault": "Standard des Rechners",
  "nodeStorage.nextPage": "Nächste Seite der Übersicht",
  "nodeStorage.preview": "Aufräumen prüfen ({count})",
  "nodeStorage.retention":
    "Das stündliche Aufräumen lässt Branches und Verlauf unberührt. Verlassene Worktrees haben 24 Stunden Schonfrist. Bei temporären Daten werden nur fertige Zwischendaten von Ryco entfernt.",
  "nodeStorage.sample": "{when} · {size} · unvollständige Einträge: {count}",
  "nodeStorage.review": "Aufräumen überprüfen",
  "nodeStorage.expires":
    "Gültig bis {time}. Der Server prüft jeden Pfad vor dem Entfernen noch einmal.",
  "nodeStorage.delete": "Geprüfte Daten löschen",
  "nodeStorage.deleteQuestion": "Geprüfte Daten löschen?",
  "nodeStorage.deleteDetail":
    "Entfernt die aufgelisteten Checkouts und Daten. Das lässt sich nicht rückgängig machen. Branches, Nachrichten und Nutzungsverlauf bleiben.",
  "nodeStorage.deleteConfirm": "Löschen",
  "nodeStorage.cancel": "Aufräumen abbrechen",
  "storageLabel.history": "Datenbank des Rechners und Sitzungsverlauf",
  "storageLabel.databaseBackups": "Sicherungen der Datenbank",
  "storageLabel.attachments": "Dauerhafte Anhänge",
  "storageLabel.taskFiles": "Dateien von Aufgaben",
  "storageLabel.logs": "Protokolle des Rechners",
  "storageLabel.protected": "Archive der Anbieter, Zugangsdaten und anderes",
  "storageText.failed": "Das hat nicht geklappt. Scanne neu und versuche es noch einmal.",
  "storageText.unavailable":
    "Der Pfad fehlt oder ist nicht lesbar. Größe und Sicherheit sind unbekannt.",
  "storageText.incomplete":
    "Die Prüfung ist unvollständig, weil ihr Limit erreicht ist oder ein symbolischer Link, ein Laufwerk oder ein nicht lesbarer Eintrag im Weg ist.",
  "storageText.providerUnverified":
    "Die Ordner der Anbieter für Verlauf und Export ließen sich auf diesem Rechner nicht prüfen. Hier wird nichts gelöscht.",
  "storageText.providerOverlap":
    "Überschneidet sich mit einem Ordner eines Anbieters für Archiv, Export, Daten oder Zugangsdaten. Geschützt.",
  "storageText.inventoryBounds":
    "Zu viele Einträge. Wem das gehört und ob es benutzt wird, lässt sich nicht sicher feststellen.",
  "storageText.projectMissing": "Das zugehörige Projekt fehlt oder ist nicht eindeutig. Geschützt.",
  "storageText.unverified":
    "Wurde angelegt, aber die Zugehörigkeit ließ sich nicht prüfen. Sieh selbst nach, hier wird nichts gelöscht.",
  "storageText.stagingInUse": "Die temporären Daten werden noch benutzt.",
  "storageText.cachesPurging": "Entfernt. Die Cache-Ordner werden im Hintergrund gelöscht.",
  "storageText.interrupted":
    "Das Aufräumen wurde unterbrochen oder der Checkout ist schon weg. Sieh auf der Festplatte nach, bevor du es noch einmal versuchst. Von selbst passiert nichts.",
  "storageText.repositoryRoot": "Der Hauptordner eines Repositorys ist immer geschützt.",
  "storageText.manualWorktree": "Selbst angelegte und übernommene Worktrees sind geschützt.",
  "storageText.worktreeOverlap":
    "Der Checkout überschneidet sich mit einem anderen Worktree. Geschützt.",
  "storageText.sharedWorktree": "Mehrfach eingetragene Worktrees sind geschützt.",
  "storageText.turnPending": "Eine Antwort soll gleich beginnen und wartet noch auf den Anbieter.",
  "storageText.goalPending": "Ein Ziel wird noch mit dem Anbieter abgeglichen.",
  "storageText.sharedHistory":
    "Worktrees, in denen mehrere Sitzungen gearbeitet haben, sind geschützt.",
  "storageText.sessionActive":
    "Die Sitzung muss archiviert und beendet sein, ohne offene Arbeit oder Arbeit im Hintergrund.",
  "storageText.runtimeActive": "Der Anbieter läuft noch oder lässt sich nicht sicher zuordnen.",
  "storageText.terminalActive":
    "Ein Terminal oder ein anderer Prozess benutzt diesen Checkout noch.",
  "storageText.stagingUnfinished": "Die temporären Daten wurden noch nicht als fertig gemeldet.",
  "storageText.gracePeriod": "Neue verlassene Checkouts bleiben zur Sicherheit 24 Stunden.",
  "storageText.repositoryMissing": "Das zugehörige Repository fehlt.",
  "storageText.identityChanged": "Die Zugehörigkeit des Worktrees hat sich geändert.",
  "storageText.notRegistered": "Git kennt genau diesen Checkout nicht mehr.",
  "storageText.branchMoved":
    "Der Branch hat sich geändert, nachdem sein Merge geprüft wurde. Prüfe noch einmal.",
  "storageText.outsideStaging":
    "Die temporären Daten liegen außerhalb des Ordners, den Ryco dafür hat.",
  "storageText.stagingRepository": "Der temporäre Ordner enthält ein Repository. Geschützt.",
  "storageText.stagingChanged":
    "Die fertigen temporären Daten haben sich geändert. Fremde oder unfertige Arbeit ist geschützt.",
  "storageText.cacheLimits":
    "Die Cache-Ordner sind zu groß, um sie ganz zu prüfen (2.000.000 Einträge, 30 Sekunden).",
  "storageText.eligibleSession":
    "Die Sitzung ist archiviert und beendet, der Checkout gehört Ryco und hat keine Änderungen.",
  "storageText.eligibleAbandoned": "Verlassene Daten von Ryco, die keine Sitzung mehr benutzt.",
  "storageText.repositoryNote":
    "Das Repository und seine Git-Daten sind geschützt. Checkouts von Ryco darin zählen extra.",
  "storageText.repositoryBounds":
    "Es gibt zu viele Checkouts darin, um die Größe des Repositorys zu bestimmen.",
  "storageText.noRecord":
    "Ryco hat nicht vermerkt, dass es ihn angelegt hat. Vorhandene und übernommene Checkouts sind geschützt.",
  "storageText.history": "Verlauf, Nutzungszahlen und die Archive der Anbieter bleiben.",
  "storageText.backups": "Damit lässt sich ein Update zurücknehmen. Die neuesten drei bleiben.",
  "storageText.attachments": "Dauerhafte Anhänge von Nachrichten sind geschützt.",
  "storageText.taskFiles": "Dateien von Aufgaben sind geschützt.",
  "storageText.logs": "Protokolle können Sitzungsverlauf enthalten. Geschützt.",
  "storageText.outside": "Gehört nicht zu Rycos Daten und wird nie gescannt oder entfernt.",
  "storageText.selectionSize": "Wähle einen bis zwanzig Einträge.",
  "storageText.selectionChanged":
    "Die Auswahl hat sich geändert oder enthält Geschütztes. Scanne neu und prüfe noch einmal.",
  "storageText.noLongerOwned":
    "Der Eintrag gehört nicht mehr Ryco oder das Aufräumen wurde unterbrochen.",
  "storageText.configurationChanged":
    "Die Ordner der Anbieter haben sich geändert. Prüfe noch einmal.",
  "storageText.settingsBusy": "Die Einstellungen werden gerade geändert. Prüfe danach noch einmal.",
  "storageText.relocating": "Der Checkout wird oder wurde verschoben. Prüfe seinen jetzigen Pfad.",
  "storageText.lifecycleChanged": "Während der Prüfung hat sich etwas geändert. Prüfe noch einmal.",
  "storageText.policyChanged": "Die Aufbewahrung wurde geändert. Prüfe noch einmal.",
  "storageText.ownershipChanged": "Die Zugehörigkeit hat sich während der Prüfung geändert.",
  "storageText.retention": "Die Aufbewahrungsfrist ist noch nicht vorbei.",
  "storageText.changedBeforeRemoval":
    "Die Aufbewahrung oder die Ordner der Anbieter haben sich vor dem Entfernen geändert.",
  "storageText.providerProtects": "Die Ordner der Anbieter schützen diese Daten.",
  "storageText.providerIdentity": "Ein Ordner eines Anbieters hat sich vor dem Entfernen geändert.",
  "storageText.cachesChanged":
    "Die Cache-Ordner haben sich nach der Prüfung geändert. Prüfe noch einmal.",
  "storageText.removedWithCaches":
    "Der geprüfte Checkout ist entfernt. Seine Cache-Ordner (node_modules und ähnliche) werden im Hintergrund gelöscht. Eintrag in Git, Branches, Nachrichten und Nutzung bleiben. „Arbeitsbereich wiederherstellen“ legt den Checkout wieder an.",
  "storageText.removed":
    "Die geprüften Daten sind entfernt. Eintrag in Git, Branches, Nachrichten und Nutzung bleiben. „Arbeitsbereich wiederherstellen“ legt einen Checkout wieder an.",
  "storageText.previewMissing":
    "Die Vorschau fehlt oder gehört zu einer anderen Verbindung. Prüfe noch einmal.",
  "storageText.batchInterrupted":
    "Das Löschen wurde unterbrochen, bevor dieses Ergebnis feststand. Es wird nichts erneut gelöscht. Scanne neu und sieh nach.",
  "storageText.previewInterrupted":
    "Die Vorschau ist abgelaufen oder das Löschen wurde unterbrochen. Scanne neu.",
  "storageText.previewExpired":
    "Die Vorschau ist vor diesem Eintrag abgelaufen. Prüfe noch einmal.",
  "storageText.mergedPullRequest": "Sein Branch ist über den Pull Request #{number} gemergt.",
  "storageText.mergedInto": "Sein Branch ist in {ref} enthalten.",
  "storageText.cachesToo": "Seine Cache-Ordner ({names}) werden mit gelöscht.",
  "storageText.cachesTooMore":
    "Seine Cache-Ordner ({names} und {count} weitere) werden mit gelöscht.",
} as const satisfies TranslationCatalog<typeof mobileSettingsMessages.source>;
