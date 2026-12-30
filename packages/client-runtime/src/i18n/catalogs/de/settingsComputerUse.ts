/**
 * German for Einstellungen → Computer-Nutzung eines Geräts. Machine-translated; needs review by a
 * fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsComputerUseMessages } from "../en/settingsComputerUse.ts";

export default {
  "use.copyFailed": "Kopieren fehlgeschlagen. Markiere den Text und kopiere ihn von Hand.",
  "use.loadFailed": "Die Einstellungen für die Computer-Nutzung konnten nicht geladen werden.",
  "use.requestFailed": "Die Anfrage zur Computer-Nutzung ist fehlgeschlagen.",
  "use.title": "Browser- und App-Steuerung",
  "use.description":
    "Lass Agents in Apps auf diesem Computer arbeiten, während du weiterarbeitest. Ein eigener Ryco-Cursor zeigt ihre Aktionen. Native Tools brauchen Agent Control und eine neue Anbieter-Sitzung.",
  "use.enable": "Auf diesem Computer aktivieren",
  "use.enabledDescription":
    "Jederzeit mit ⌘/Strg + Umschalt + Escape stoppen. Ein gestoppter Turn muss neu gestartet werden.",
  "use.disabledDescription":
    "Aus. Agents können Apps und Browser nicht über Ryco einsehen oder bedienen.",
  "use.enableLabel": "Computer-Nutzung auf diesem Computer aktivieren",
  "use.activity.working": "Arbeitet in {target} · {mode}",
  "use.activity.waiting": "Wartet auf einen Agent",
  "use.activity.description": "Aktuelle Aktivität auf diesem Computer.",
  "use.stopAll": "Alle stoppen",
  "use.permissions.title": "Systemberechtigungen",
  "use.permissions.development":
    "Entwicklungs-Build: Erteile {app} die Berechtigungen in den macOS-Einstellungen. Bleibt die Bildschirmaufnahme danach verweigert, starte diesen Build neu.",
  "use.permissions.description":
    "Klicke auf eine Berechtigung, um sie anzufordern. Der Zugriff wird erneut geprüft, wenn du aus den Systemeinstellungen zurückkommst.",
  "use.permissions.windowsTitle": "Nativer Windows-Hilfsprozess",
  "use.permissions.windowsDescription":
    "Windows verwendet andere Schutzmechanismen; macOS-Berechtigungsanfragen gelten hier nicht. Diese Prüfung dient der Diagnose und gewährt keinen Zugriff. Wähle die Zugriffe unten selbst und bestätige Windows-Sicherheitsabfragen manuell.",
  "use.permissions.windowsCheck": "Hilfsprozess prüfen",
  "use.permissions.windowsNotChecked": "Nicht geprüft",
  "use.permissions.windowsResponded": "Hilfsprozess antwortet; Unterstützung nicht validiert",
  "use.permissions.windowsUnavailable": "Hilfsprozess nicht verfügbar",
  "use.permissions.check": "Berechtigungen prüfen",
  "use.permissions.accessibility": "Bedienungshilfen",
  "use.permissions.screenRecording": "Bildschirmaufnahme",
  "use.foreground.title": "Anfragen zur Übernahme im Vordergrund erlauben",
  "use.foreground.description":
    "Fragen, bevor Maus und Tastatur übernommen werden, wenn die Steuerung im Hintergrund nicht verfügbar ist.",
  "browser.title": "Browser-Nutzung",
  "browser.description":
    "Ryco Browser hat ein eigenes Profil. Kopple Chrome, Brave oder Edge, um deine vorhandenen Tabs und Anmeldungen zu nutzen.",
  "browser.descriptionDisabled":
    "Aktiviere oben die Browser- und App-Steuerung, um Ryco Browser einzurichten oder Chrome, Brave und Edge zu koppeln.",
  "browser.showExtensionFolder": "Ordner der Browser-Erweiterung anzeigen",
  "browser.builtIn": "Integriert",
  "browser.connected": "Verbunden",
  "browser.notConnected": "Nicht verbunden",
  "browser.pair": "Koppeln",
  "browser.enableLabel": "Steuerung von {browser} aktivieren",
  "browser.connect.title": "Browser verbinden",
  "browser.connect.step1":
    "Öffne die Erweiterungen, aktiviere den Entwicklermodus und wähle dann „Entpackte Erweiterung laden“.",
  "browser.connect.step2":
    "Wähle den unten angezeigten Ordner der Ryco-Erweiterung. Unter macOS fügst du seinen Pfad mit ⌘ + Umschalt + G in der Ordnerauswahl ein.",
  "browser.connect.step3":
    "Öffne Ryco Browser Control in der Symbolleiste des Browsers und füge die Kopplungskonfiguration ein.",
  "browser.connect.openExtensions": "Browser-Erweiterungen öffnen",
  "browser.connect.showFolder": "Erweiterungsordner anzeigen",
  "browser.connect.copyConfig": "Kopplungskonfiguration kopieren",
  "browser.connect.hideConfig": "Konfiguration ausblenden",
  "browser.connect.folderPath": "Pfad des Erweiterungsordners",
  "browser.connect.copyFolderPath": "Ordnerpfad kopieren",
  "browser.connect.configLabel": "Kopplungskonfiguration des Browsers",
  "browser.connect.copied": "Kopiert.",
  "browser.connect.replaceNote":
    "Die Kopplung ersetzt die vorherige Verbindung. Kopple nach einem Neustart von Ryco erneut.",
  "apps.title": "App-Zugriff",
  "apps.description":
    "Apps fragen bei der ersten Nutzung. Blockierte Apps können weder eingesehen noch gesteuert werden. Eine Änderung des Zugriffs stoppt die laufende Arbeit.",
  "apps.findLabel": "Installierte Apps suchen",
  "apps.findPlaceholder": "Installierte Apps suchen …",
  "apps.find": "Apps suchen",
  "apps.accessLabel": "Zugriff auf {app}",
  "apps.access.ask": "Fragen",
  "apps.access.allow": "Immer erlauben",
  "apps.access.block": "Blockieren",
  "beta.serverNotConnected":
    "Der Ryco-Server dieses Macs ist nicht verbunden. Verbinde ihn erneut und versuch es dann noch einmal.",
  "beta.setupFailed": "Die Einrichtung des Computers ist fehlgeschlagen.",
  "beta.title": "Computer-Nutzung",
  "beta.windows.unavailable": "Die Beta der Computer-Nutzung ist unter Windows nicht verfügbar",
  "beta.windows.description":
    "Die Einstellungen für die Browser- und App-Steuerung unten sind davon unabhängig. Die native Nutzung unter Windows muss noch validiert werden.",
  "beta.description":
    "Wenn „Nur im Hintergrund“ aus ist, darf Cua bei Vollzugriff ohne Nachfrage Apps steuern, die Zwischenablage lesen und den Bildschirm aufnehmen. „Auto“ fragt einmal pro Aufgabe, außer du erlaubst den Zugriff für den ganzen Chat.",
  "beta.badge": "Beta",
  "beta.everyChat.title": "In jedem Chat nutzen",
  "beta.everyChat.on":
    "Agents können diesen Mac in jedem Chat nutzen. Dabei gilt der Zugriffsmodus des jeweiligen Chats.",
  "beta.everyChat.off": "Aus. Starte eine einzelne Aufgabe mit {command}.",
  "beta.everyChat.alsoAgentControl": "Beim Einschalten wird auch Agent Control eingeschaltet.",
  "beta.everyChat.label": "Computer-Nutzung in jedem Chat verwenden",
  "beta.codex.title": "Auch in jedem Codex-Chat",
  "beta.codex.description":
    "Aus: Codex nutzt seine eigene Computer-Use-App und die von Ryco nur, wenn du eine Aufgabe mit {command} startest.",
  "beta.instructions.title": "Anweisungen für Agents",
  "beta.instructions.on":
    "Ryco fügt sie dem System-Prompt des Agents hinzu, wenn er diesen Mac nutzen kann. Änderungen gelten ab der nächsten Nachricht.",
  "beta.instructions.off": "Aus. Ryco fügt keinem Chat Anweisungen zur Computer-Nutzung hinzu.",
  "beta.instructions.edit": "Anweisungen bearbeiten",
  "beta.instructions.cua": "Chats mit Vollzugriff und Auto",
  "beta.instructions.guarded": "Andere Chats und alle Chats mit „Nur im Hintergrund“",
  "beta.instructions.save": "Speichern",
  "beta.instructions.saveLabel": "Speichern: {name}",
  "beta.instructions.reset": "Auf Standard zurücksetzen",
  "beta.instructions.resetLabel": "Auf Standard zurücksetzen: {name}",
  "beta.instructions.saveFailed": "Die Anweisungen konnten nicht gespeichert werden.",
  "beta.setupUnfinished": "Die Einrichtung ist nicht abgeschlossen",
  "beta.off": "Die Computer-Nutzung ist aus",
  "beta.offDescriptionAgentControl":
    "Fragt macOS nach zwei Berechtigungen und schaltet Agent Control ein, das Agents die privaten Tools von Ryco gibt.",
  "beta.offDescription":
    "Fragt macOS nach zwei Berechtigungen. Ryco prüft jede, wenn du zurückkommst.",
  "beta.continueSetup": "Einrichtung fortsetzen",
  "beta.turnOn": "Computer-Nutzung einschalten",
  "beta.helper.title": "Die Computer-Nutzung läuft jetzt als {app}",
  "beta.helper.setUp": "Einrichten",
  "beta.helper.body":
    "Sie ist eine eigene App in den Systemeinstellungen. Erlaube sie einmal; Ryco kannst du aus diesen Listen entfernen.",
  "beta.agentControl.enableFailed": "Konnte nicht eingeschaltet werden.",
  "beta.agentControl.turnOn": "Agent Control einschalten",
  "beta.agentControl.off": "Agent Control ist aus, daher können Agents den Computer nicht nutzen.",
  "beta.permissions.title": "Mac-Berechtigungen",
  "beta.permissions.description":
    "Für {app} erteilt unter Systemeinstellungen → Datenschutz & Sicherheit.",
  "beta.permission.accessibility.label": "Bedienungshilfen",
  "beta.permission.accessibility.detail": "Apps anklicken, darin tippen und sie lesen.",
  "beta.permission.screenRecording.label": "Bildschirmaufnahme",
  "beta.permission.screenRecording.detail": "App-Fenster sehen.",
  "beta.permission.inputMonitoring.label": "Eingabeüberwachung",
  "beta.permission.inputMonitoring.detail":
    "Optional. Damit stoppt die Escape-Taste einen Agent, und eine Übernahme im Vordergrund wird möglich.",
  "beta.permissions.turnOnLabel": "{permission} einschalten",
  "beta.permissions.fixLabel": "{permission} beheben",
  "beta.permissions.turnOn": "Einschalten",
  "beta.permissions.fix": "Beheben",
  "beta.permissions.noInputMonitoring":
    "Ohne Eingabeüberwachung bleiben Agents im Hintergrund. Stoppe sie mit „Stopp“ im Chat oder in der Menüleiste.",
  "beta.stale.title": "macOS listet eventuell noch eine ältere Version von {app}",
  "beta.stale.restart": "Beenden & neu öffnen",
  "beta.stale.body":
    "Wähle in den Systemeinstellungen bei jeder fehlenden Berechtigung {app} aus, entferne es mit −, füge es erneut hinzu und beende und öffne Ryco dann neu.",
  "beta.personal": "Berechtigungen auf dem persönlichen Mac",
  "beta.personalDescription":
    "Prüfe Zugriffe in den Systemeinstellungen. Apps erscheinen nach ihrer ersten Anfrage. Du bestätigst jede macOS-Anfrage selbst.",
  "beta.folders": "Dateien und Ordner",
  "beta.privacyError": "Die Systemeinstellungen konnten nicht geöffnet werden.",
  "beta.profile.title": "Berechtigungen für verwaltete Macs",
  "beta.profile.description":
    "Erstelle ein Datenschutzprofil für eine signierte App. Die IT muss es über die Geräteverwaltung (MDM) verteilen. Der Export ändert keine Berechtigungen auf diesem Mac.",
  "beta.profile.choose": "Berechtigungen zur Vorabfreigabe auswählen",
  "beta.profile.scope":
    "Ausgewählte Berechtigungen gelten nach der Verteilung für die gesamte App, auch außerhalb von Ryco. Nicht ausgewählte Berechtigungen werden ausgelassen. Kamera, Mikrofon, Bildschirmaufnahme und Eingabeüberwachung erfordern weiterhin eine manuelle Zustimmung.",
  "beta.profile.requester": "Wähle im nächsten Dialog die App aus, die Zugriff benötigt.",
  "beta.profile.receiver":
    "Wähle zuerst die anfragende App und dann die App, die sie per Automation steuern darf.",
  "beta.profile.export": "App auswählen und exportieren …",
  "beta.profile.saved":
    "Profil für {app} exportiert. Verteile es über MDM, um die Richtlinie anzuwenden.",
  "beta.profile.error": "Das Datenschutzprofil konnte nicht exportiert werden.",
  "beta.profile.AppleEvents": "Automation",
  "beta.profile.AddressBook": "Kontakte",
  "beta.profile.Calendar": "Kalender",
  "beta.profile.Reminders": "Erinnerungen",
  "beta.profile.SystemPolicyDesktopFolder": "Schreibtisch",
  "beta.profile.SystemPolicyDocumentsFolder": "Dokumente",
  "beta.profile.SystemPolicyDownloadsFolder": "Downloads",
  "beta.profile.SystemPolicyNetworkVolumes": "Netzwerkvolumes",
  "beta.profile.SystemPolicyRemovableVolumes": "Wechselmedien",
  "beta.apps.title": "Immer erlaubte Apps",
  "beta.apps.description":
    "Im geschützten Modus können Agenten diese Apps ohne erneute Nachfrage nutzen.",
  "beta.apps.empty": "Noch keine.",
  "beta.approval.removeLabel": "{name} entfernen",
  "beta.approval.remove": "Entfernen",
  "beta.cua.title": "Gespeicherte Freigaben für den Cua-Treiber",
  "beta.cua.description":
    "„Auto“ fragt in diesen Chats auf diesem Mac nicht mehr nach. Wenn du eine Freigabe entfernst, stoppt die laufende Auto-Aufgabe im jeweiligen Chat. Freigaben für temporäre Chats gelten, bis du Ryco beendest.",
  "beta.cua.unknown": "Chat {id}",
  "beta.backgroundOnly": "Nur im Hintergrund",
  "beta.backgroundOnlyDescription":
    "In jedem Modus den geschützten Treiber nutzen und die Vordergrundsteuerung sperren. Änderungen stoppen laufende Aufgaben.",
  "beta.preview.auto": "Vorschau automatisch anzeigen",
  "beta.preview.autoDescription":
    "Öffnet eine reine Ansichtsvorschau, während ein Agent arbeitet. Sie wird nie dem Modellkontext hinzugefügt.",
  "beta.preview.size": "Vorschaugröße",
  "beta.preview.sizeDescription":
    "Anfangsgröße wählen. Ziehe die Vorschau zum Verschieben oder einen Rand zum Ändern der Größe.",
  "beta.preview.compact": "Kompakt",
  "beta.preview.large": "Groß",
  "beta.cursor.title": "Farbe des Agent-Cursors",
  "beta.cursor.description":
    "Die Farbe des eigenen Cursors des Agents, damit du seine Aktionen von deinen unterscheiden kannst.",
  "beta.cursor.default": "Standard-Cursor",
  "beta.history.title": "Letzte Aktionen",
  "beta.history.description":
    "Begrenzter lokaler Aktivitätsverlauf. Eingegebene Werte und Inhalte der Zwischenablage werden ausgelassen.",
  "beta.history.truncated": "Ältere Aktivität wird teilweise nicht mehr aufbewahrt.",
  "beta.history.olderFailed": "Ältere Aktionen konnten nicht geladen werden.",
  "beta.history.older": "Ältere Aktionen",
  "beta.history.loadFailed": "Die letzten Aktionen konnten nicht geladen werden.",
  "beta.history.refresh": "Aktualisieren",
  "beta.history.load": "Letzte Aktionen laden",
  "beta.history.empty": "Keine Aktionen aufgezeichnet.",
  "beta.stopHint.escape":
    "Escape unterbricht die aktuelle Aktion. „Stopp“ im Chat oder in der Menüleiste beendet die Aufgabe. Deine eigene Eingabe pausiert die Arbeit im Vordergrund.",
  "beta.stopHint.default": "„Stopp“ im Chat oder in der Menüleiste beendet die Aufgabe.",
  "capture.conflict.projectScript": "ein Projektskript",
  "capture.conflict.command": "„{title}“",
  "capture.pressShortcut": "Tastenkürzel drücken …",
  "capture.cancel": "Abbrechen",
  "capture.checkFailed": "Die Fensteraufnahme konnte nicht geprüft werden.",
  "capture.unavailable": "Dieses Tastenkürzel ist nicht verfügbar.",
  "capture.permission.screenRecording": "Bildschirmaufnahme",
  "capture.permission.inputMonitoring": "Eingabeüberwachung",
  "capture.conflict.armed":
    "{chord} führt in Ryco auch {command} aus, und das Aufnahme-Tastenkürzel übernimmt es. Wähle ein anderes Tastenkürzel.",
  "capture.conflict.pending":
    "{chord} führt in Ryco auch {command} aus, was das Aufnahme-Tastenkürzel übernehmen würde, sobald es funktioniert. Wähle ein anderes Tastenkürzel.",
  "capture.conflict.recorded":
    "{chord} führt in Ryco bereits {command} aus. Wähle ein anderes Tastenkürzel.",
  "capture.grantsHint":
    "Das Tastenkürzel funktioniert, sobald die Berechtigungen unten erlaubt sind.",
  "capture.title": "Fensteraufnahme",
  "capture.shortcut": "Aufnahme-Tastenkürzel",
  "capture.shortcutDescription":
    "Drücke es in einer beliebigen App, um das vorderste Fenster an den geöffneten Chat anzuhängen. Das Anhang-Menü kann jedes Fenster auch ohne es aufnehmen.",
  "capture.mode.off": "Aus",
  "capture.mode.bothOptionKeys": "Beide ⌥-Wahltasten",
  "capture.mode.custom": "Eigenes Tastenkürzel",
  "capture.change": "Ändern",
  "capture.permissions.title": "Mac-Berechtigungen",
  "capture.permissions.description":
    "Mit der Bildschirmaufnahme kann {app} Fenster aufnehmen. Das Wahltasten-Kürzel braucht zusätzlich die Eingabeüberwachung. Gefragt wird erst, wenn du es einrichtest.",
  "capture.permissions.setUp": "Einrichten",
  "translucency.window.title": "Durchscheinendes Fenster",
  "translucency.window.reducedBySystem":
    "Pausiert, solange „Transparenz reduzieren“ in den Bedienungshilfen von macOS aktiv ist.",
  "translucency.window.description":
    "Lässt den Schreibtisch unscharf durch das App-Fenster scheinen.",
  "translucency.window.resetName": "durchscheinendes Fenster",
  "translucency.sidebar.title": "Nur Seitenleiste",
  "translucency.sidebar.description":
    "Hält den Inhalt deckend und lässt den Schreibtisch nur durch die Seitenleiste scheinen.",
  "translucency.sidebar.label": "Nur die Seitenleiste durchscheinend",
  "translucency.opacity.title": "Glasdeckkraft",
  "translucency.opacity.description":
    "Wie stark die eigene Farbe des Fensters den Schreibtisch überdeckt.",
  "translucency.opacity.label": "Deckkraft des durchscheinenden Fensters",
  "translucency.opacity.resetName": "Glasdeckkraft",
  "translucency.blur.title": "Schreibtisch-Unschärfe",
  "translucency.blur.unavailable":
    "macOS hat hier eine eigene Unschärfe abgelehnt, daher nutzt das Fenster das Systemmaterial.",
  "translucency.blur.description": "Wie stark der Schreibtisch hinter dem Fenster verschwimmt.",
  "translucency.blur.label": "Unschärfe des durchscheinenden Fensters",
  "translucency.blur.resetName": "Schreibtisch-Unschärfe",
  "permission.status.granted": "Erteilt",
  "permission.status.restricted": "Eingeschränkt",
  "permission.status.notGranted": "Nicht erteilt",
  "permission.status.notRequired": "Nicht nötig",
  "permission.status.checkFailed": "Prüfung fehlgeschlagen",
  "permission.status.notChecked": "Nicht geprüft",
  "keepAwake.mode.off": "Aus",
  "keepAwake.mode.reachable": "Solange erreichbar",
  "keepAwake.mode.reachable-or-working": "Solange erreichbar oder Agents arbeiten",
  "keepAwake.loading": "Wird geladen …",
  "keepAwake.device.mac": "diesen Mac",
  "keepAwake.device.computer": "diesen Computer",
  "keepAwake.deviceSubject.mac": "Dieser Mac",
  "keepAwake.deviceSubject.computer": "Dieser Computer",
  "keepAwake.title.mac": "Diesen Mac am Netzteil wach halten",
  "keepAwake.title.computer": "Diesen Computer am Netzteil wach halten",
  "keepAwake.changeFailed": "Diese Einstellung konnte nicht geändert werden.",
  "keepAwake.state.off":
    "{device} darf im Leerlauf in den Ruhezustand gehen. Laufende Chats pausieren, und Geräte, die ihn erreichen, verlieren den Zugriff, bis er aufwacht.",
  "keepAwake.state.waitingOrWorking":
    "Schaltet sich ein, während Agents arbeiten oder sobald andere Geräte {device} über den Hub, das Netzwerk oder Tailscale erreichen können.",
  "keepAwake.state.waiting":
    "Schaltet sich ein, sobald andere Geräte {device} über den Hub, das Netzwerk oder Tailscale erreichen können.",
  "keepAwake.state.onBattery":
    "Im Akkubetrieb pausiert. Ryco hält {device} wieder wach, sobald er am Netzteil hängt.",
  "keepAwake.state.reachable":
    "Ryco hält {device} wach, damit andere Geräte ihn erreichen können. Der Bildschirm kann trotzdem ausgehen.",
  "keepAwake.state.working":
    "Ryco hält {device} wach, während Agents arbeiten. Der Bildschirm kann trotzdem ausgehen.",
  "keepAwake.state.pluggedIn": "Ryco hält {device} wach, solange er am Netzteil hängt.",
  "launchAtLogin.title": "Beim Anmelden öffnen",
  "launchAtLogin.state.on":
    "Ryco startet im Hintergrund, wenn du dich an {device} anmeldest, damit deine anderen Geräte ihn nach einem Neustart wieder erreichen.",
  "launchAtLogin.state.off":
    "Ryco startet nur, wenn du es öffnest. Nach einem Neustart erreichen deine anderen Geräte {device} erst wieder, wenn du das tust.",
  "launchAtLogin.state.needsApproval":
    "In den Systemeinstellungen unter Allgemein → Anmeldeobjekte ausgeschaltet. Erlaube Ryco dort, damit es beim Anmelden öffnet.",
  "launchAtLogin.openSettings": "Anmeldeobjekte öffnen",
  "launchAtLogin.changeFailed": "Diese Einstellung konnte nicht geändert werden.",
  "launchAtLogin.notAccepted":
    "Das System hat Ryco nicht zu seinen Startobjekten hinzugefügt. Versuch es erneut oder füge Ryco in den Starteinstellungen des Systems hinzu.",
} as const satisfies TranslationCatalog<typeof settingsComputerUseMessages.source>;
