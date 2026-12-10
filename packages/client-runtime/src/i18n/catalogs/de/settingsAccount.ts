/**
 * German for Einstellungen → Konto. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsAccountMessages } from "../en/settingsAccount.ts";

export default {
  "failure.configuration_invalid.headline": "Hub-Konfiguration ist ungültig",
  "failure.configuration_invalid.detail":
    "Die Adresse, mit der dieses Backend gestartet wurde, wurde abgelehnt. Prüfe sie und starte neu.",
  "failure.identity_unavailable.headline": "Der Hub-Schlüssel dieses Rechners ist nicht lesbar",
  "failure.identity_unavailable.detail":
    "Der Schlüsselbund des Systems ist gesperrt oder nicht verfügbar. Entsperre ihn und versuche es erneut.",
  "failure.identity_store_unavailable.headline":
    "Für den Hub-Schlüssel dieses Rechners lässt sich kein Schlüsselspeicher öffnen",
  "failure.identity_store_unavailable.detail":
    "Beim Start von Ryco hat kein Zugangsdatenspeicher des Systems geantwortet. Entsperre oder starte ihn (unter Linux einen Secret Service wie GNOME Keyring) oder erlaube in den erweiterten Optionen die Ausweichlösung mit geschützter Datei, und starte Ryco dann neu.",
  "failure.identity_origin_mismatch.headline": "Bei einem anderen Hub registriert",
  "failure.identity_origin_mismatch.detail":
    "Der Schlüssel dieses Rechners gehört zu einem anderen Hub. Verlasse diesen Hub, um dich hier zu registrieren.",
  "failure.enrollment_unavailable.headline": "Registrierung wurde abgelehnt",
  "failure.enrollment_unavailable.detail":
    "Jemand hat diese Anfrage auf dem Hub abgelehnt. Sprich mit dieser Person, bevor du es erneut versuchst.",
  "failure.enrollment_expired.headline": "Registrierung abgelaufen",
  "failure.enrollment_expired.detail": "Die Anfrage ist abgelaufen, bevor sie freigegeben wurde.",
  "failure.authentication_failed.headline": "Der Hub hat den Schlüssel dieses Rechners abgelehnt",
  "failure.authentication_failed.detail":
    "Prüfe den Status dieses Geräts auf dem Hub. Wurde es dort entfernt, verlasse den Hub und registriere dich erneut.",
  "failure.connection_replaced.headline":
    "Ein anderer Prozess hat sich als dieser Rechner verbunden",
  "failure.connection_replaced.detail":
    "Zwei Ryco-Kopien können keine Hub-Identität teilen. Beende die andere und versuche es dann erneut.",
  "failure.protocol_invalid.headline": "Die Hub-Verbindung ist wiederholt fehlgeschlagen",
  "failure.protocol_invalid.detail":
    "Ryco hat nach wiederholten Protokollfehlern aufgehört, es erneut zu versuchen. Aktualisiere Ryco und den Hub.",
  "failure.network_unavailable.headline": "Hub nicht erreichbar",
  "failure.tls_unavailable.headline": "Hub nicht sicher erreichbar",
  "failure.authentication_timeout.headline": "Der Hub hat nicht geantwortet",
  "failure.server_draining.headline": "Der Hub startet neu",
  "failure.rate_limited.headline": "Der Hub begrenzt die Anfragen",
  "failure.heartbeat_timeout.headline": "Der Hub antwortet nicht mehr",
  "failure.slow_consumer.headline": "Die Verbindung ist zurückgefallen",
  "failure.internal_error.headline": "Die Hub-Verbindung ist fehlgeschlagen",
  "selfHealing.identity_unavailable":
    "Entsperre den Schlüsselbund des Systems, um dich schneller wieder zu verbinden.",
  "selfHealing.connection_replaced":
    "Eine andere Ryco-Kopie verwendet die Hub-Identität dieses Rechners. Beende sie, um dich hier zu verbinden.",
  "selfHealing.authentication_failed":
    "Wurde dieser Rechner auf dem Hub entfernt, verlasse den Hub und registriere dich erneut.",

  "status.notConnected": "Nicht verbunden",
  "status.off": "Ausgeschaltet",
  "status.offDetail": "Dieser Rechner bleibt registriert.",
  "status.readyToEnrol": "Bereit zur Registrierung",
  "status.readyToEnrolDetail":
    "Starte die Registrierung und gib diesen Rechner dann auf deinem Hub frei.",
  "status.awaitingApproval": "Wartet auf Freigabe auf dem Hub",
  "status.awaitingApprovalDetail": "Vergleiche vor der Freigabe jedes Feld unten.",
  "status.connecting": "Verbindet",
  "status.authenticating": "Authentifiziert",
  "status.connected": "Verbunden",
  "status.activeSessions": { one: "{count} aktive Sitzung", other: "{count} aktive Sitzungen" },
  "status.retrying": "Wird automatisch erneut versucht.",
  "status.retryingNow": "Wird jetzt erneut versucht.",
  "status.retryingIn": "Wird in {time} automatisch erneut versucht.",
  "status.reconnecting": "Verbindet neu",
  "status.nextAttemptNow": "Wird jetzt erneut versucht",
  "status.nextAttemptIn": "Nächster Versuch in {time}",
  "status.attempt": "Versuch {attempt}",
  "status.countdownSeconds": "{seconds} s",
  "status.countdownMinutes": "{minutes} min",
  "status.revoked": "Auf dem Hub widerrufen",
  "status.revokedDetail":
    "Es gibt keinen weiteren Versuch. Verlassen löscht den Schlüssel dieses Rechners, damit du dich erneut registrieren kannst.",
  "status.incompatible": "Inkompatible Hub-Version",
  "status.incompatibleDetail":
    "Es gibt keinen weiteren Versuch. Aktualisiere Ryco oder den Hub, damit beide dasselbe Protokoll sprechen.",
  "status.stopping": "Wird beendet",

  "trust.verified": "Verschlüsselt · Lokal verifiziert",
  "trust.accountTrusted": "Verschlüsselt · Über das Konto vertraut",
  "trust.thisDevice": "Dieses Gerät",
  "trust.connected": "Verbunden",
  "trust.online": "Online",
  "trust.offline": "Offline",
  "trust.directReady": "Direktzugriff bereit",
  "trust.identityConflict": "Identität geändert · Gesperrt",
  "trust.securing": "Dieses Gerät wird abgesichert …",
  "trust.revoked": "Dieses Gerät wurde auf dem Hub widerrufen · Melde dich erneut an",
  "trust.needsVerification": "Verifizierung nötig",

  "advanced.show": "Erweiterte Optionen zeigen",
  "advanced.hide": "Erweiterte Optionen ausblenden",
  "advanced.summary":
    "Schlüsselverwahrung, Start-Zuständigkeit, CLI-Flags und begrenzte Relay-Diagnose.",
  "advanced.fallback.title": "Geschützte Schlüssel-Ausweichlösung",
  "advanced.fallback.status":
    "Eine Änderung dieser Starteinstellung startet Ryco neu. Ein vorhandener Schlüssel wird nie verschoben oder exportiert.",
  "advanced.fallback.label": "Hub-Schlüssel in geschützter Datei erlauben",
  "advanced.fallback.loading": "Lokale Startkonfiguration und Identitätsstatus werden geladen.",
  "advanced.fallback.windows":
    "Unter Windows nicht verfügbar. Ryco braucht auf diesem Host den Zugangsdatenspeicher des Systems.",
  "advanced.fallback.locked":
    "Gesperrt, solange dieser Rechner Hub-Identitätsdaten hält. Verlasse den Hub, bevor du es änderst.",
  "advanced.fallback.unreadableOn":
    "Die Identitätsverwahrung ist nicht lesbar, daher lässt sich eine aktivierte Ausweichlösung nicht ausschalten.",
  "advanced.fallback.unreadableOff":
    "Aktiviere das nur zur Wiederherstellung, wenn eine vorhandene dateibasierte Identität nicht gelesen werden kann.",
  "advanced.fallback.default":
    "Ryco bevorzugt weiterhin den Zugangsdatenspeicher des Systems. Das erlaubt nur die gehärtete POSIX-Datei als Ausweichlösung, wenn dieser Speicher nicht verfügbar ist.",
  "advanced.startup.title": "Wer den Start verantwortet",
  "advanced.startup.description":
    "Die Desktop-App verwaltet die Hub-Startwerte ihres mitgelieferten Servers und startet ihn neu, um sie anzuwenden. Exportierte Hub-Umgebungsvariablen überschreiben dieses Panel nicht.",
  "advanced.startup.status":
    "Die Hub-Adresse bleibt außerhalb der normalen Servereinstellungen, der Diagnose und der Support-Ausgabe.",
  "advanced.cli.title": "CLI-Entsprechungen",
  "advanced.cli.description":
    "Verwende diese Flags für ein Ryco-Gerät ohne Oberfläche. Explizite Flags überschreiben passende Umgebungsvariablen.",
  "advanced.cli.status":
    "Verwende RYCO_HUB_NODE_NAME statt --hub-node-name, wenn du Umgebungsvariablen bevorzugst. Boolesche Flags unterstützen auch die Form --no-....",
  "advanced.diagnostics.title": "Relay-Diagnose",
  "advanced.diagnostics.description":
    "Nur begrenzte lokale Zähler. Hub-Adresse, Schlüssel, Tickets, Projekte, Pfade und Inhalte erscheinen hier nicht.",
  "advanced.diagnostics.openGuide": "Relay-Anleitung öffnen",
  "advanced.diagnostics.protocol": "Protokoll",
  "advanced.diagnostics.channels": "Kanäle",
  "advanced.diagnostics.queue": "Relay-Warteschlange",
  "advanced.diagnostics.reconnect": "Neu verbinden",
  "advanced.diagnostics.loading": "Wird geladen",
  "advanced.diagnostics.notNegotiated": "Nicht ausgehandelt",
  "advanced.diagnostics.attemptIn": "Versuch {attempt}, {seconds} s",
  "advanced.diagnostics.attempt": "Versuch {attempt}",
  "advanced.diagnostics.notScheduled": "Nicht geplant",

  "action.enable": "Aktivieren",
  "action.disable": "Ausschalten",
  "action.enroll": "Registrierung starten",
  "action.cancel-enrollment": "Abbrechen",
  "action.open-hub": "Hub öffnen",
  "action.retry": "Jetzt erneut versuchen",
  "action.leave": "Diesen Hub verlassen",
  "action.restart": "Ryco neu starten",
  "action.working": "Wird ausgeführt …",
  "dialog.cancel": "Abbrechen",

  "error.readStatus": "Der Hub-Status konnte nicht gelesen werden.",
  "error.readConfig": "Die Hub-Startkonfiguration konnte nicht gelesen werden.",
  "error.readIdentity": "Der Einrichtungsstatus des nativen Kontos konnte nicht gelesen werden.",
  "error.secureSetup":
    "Die automatische sichere Einrichtung wurde nicht abgeschlossen. Versuche es erneut, wenn der Hub erreichbar ist.",
  "error.clearSession": "Die Sitzung des nativen Kontos konnte nicht gelöscht werden.",
  "error.refreshMachines": "Das Rechnerverzeichnis dieses Kontos konnte nicht aktualisiert werden.",
  "error.approvalMismatch":
    "Dieser Freigabecode passt nicht zu diesem Desktop-Client, Rechner, Konto oder dem aktuellen Sicherheitsstatus des Geräts.",
  "error.introduce":
    "Dieser Desktop-Client konnte dem Rechner nicht vorgestellt werden. Prüfe, ob er online ist, und versuche es erneut.",
  "error.githubLastMethod":
    "Füge eine weitere primäre Anmeldemethode hinzu, bevor du GitHub trennst.",
  "error.githubUnavailable": "Der Zugriff auf das GitHub-Konto ist vorübergehend nicht verfügbar.",
  "error.enableFailed":
    "Ryco konnte die Hub-Verbindungseinstellung nicht speichern, daher wurde die Registrierung nicht gestartet.",
  "error.restartUnavailable": "Der Desktop-Neustart ist nicht verfügbar.",
  "error.generic": "Das hat nicht funktioniert.",
  "error.saveOrigin": "Die Hub-Adresse konnte nicht gespeichert werden.",
  "error.nodeNameLength": "Verwende höchstens 100 Zeichen.",
  "error.saveNodeName": "Der Hub-Gerätename konnte nicht gespeichert werden.",
  "error.saveKeyStorage":
    "Die Einstellung zur Schlüsselspeicherung konnte nicht gespeichert werden.",
  "error.guideNotOpened": "Die Relay-Anleitung ließ sich nicht öffnen.",
  "error.openGuide": "Die Relay-Anleitung konnte nicht geöffnet werden.",
  "confirm.allowFileStore":
    "Speicherung in einer geschützten Datei erlauben, wenn der Zugangsdatenspeicher des Systems nicht verfügbar ist? Ryco startet neu. Vorhandene Schlüssel werden nicht verschoben.",
  "confirm.stopFileStore":
    "Hub-Schlüssel nicht mehr in einer geschützten Datei speichern? Ryco startet neu.",
  "origin.empty": "Gib eine Hub-Adresse ein.",
  "origin.too_long": "Diese Adresse ist zu lang.",
  "origin.not_a_url": "Das sieht nicht nach einer Adresse aus.",
  "origin.insecure_scheme": "Eine Hub-Adresse muss https verwenden.",
  "origin.has_credentials": "Entferne Benutzername und Passwort aus der Adresse.",
  "origin.has_path": "Verwende nur die Adresse des Hubs, ohne Pfad.",
  "origin.invalid": "Diese Adresse kann nicht verwendet werden.",

  "hub.title": "Hub",
  "hub.connection": "Verbindung",
  "hub.connectAccountBelow":
    "Verbinde unten dein Ryco-Konto. Ryco registriert diesen Computer dann automatisch bei diesem Hub.",
  "hub.loading": "Wird geladen …",
  "hub.connectionDescription":
    "Erreiche diesen Computer von überall, auch hinter NAT oder CGNAT, ohne einen Port zu öffnen.",
  "hub.stale": "{status} · zuletzt vor {seconds} s geprüft",
  "hub.readyForAccount": "Bereit für die Kontoeinrichtung",
  "hub.restartRequired": "Gespeicherte Hub-Einstellungen gelten nach dem Neustart von Ryco.",
  "enrollment.compare":
    "Vergleiche vor der Freigabe jedes Feld mit dem Freigabebildschirm des Hubs.",
  "enrollment.label": "Bezeichnung",
  "enrollment.platform": "Plattform",
  "enrollment.version": "Version",
  "enrollment.algorithm": "Algorithmus",
  "enrollment.fingerprint": "Fingerabdruck",
  "enrollment.expires": "Läuft ab",
  "enrollment.deviceCode": "Gerätecode",
  "enrollment.copy": "Kopieren",
  "enrollment.approveAt":
    "Gib ihn auf {origin} frei: Öffne deine Rechner, wähle „Gerät registrieren“ und gib den Gerätecode ein.",
  "enrollment.approveOnHub":
    "Gib ihn auf deinem Hub frei: Öffne deine Rechner, wähle „Gerät registrieren“ und gib den Gerätecode ein.",
  "enrollment.codeRoutesOnly":
    "Der Gerätecode leitet die Anfrage nur weiter. Er beweist nicht, welchen Rechner du freigibst.",
  "enrollment.fingerprintDiffers":
    "Weicht der Fingerabdruck auf dem Hub auch nur um ein Zeichen ab, lehne ihn dort ab und brich hier ab.",
  "account.title": "Ryco-Konto",
  "account.checking": "Native Kontoeinrichtung dieses Macs wird geprüft …",
  "account.finishDescription":
    "Du bist angemeldet. Schließe die Einrichtung ab, um diesen Mac beim Hub zu registrieren und das lokale Vertrauen automatisch zu verifizieren.",
  "account.readyDescription":
    "Du bist angemeldet. Ryco wählt die sichere Verbindung dieses Geräts automatisch; der Gerätestatus dieses Macs steht oben.",
  "account.signedOutDescription":
    "Melde dich in deinem Browser an. Ryco übernimmt das Gerät dieses Macs und verifiziert sein lokales Vertrauen automatisch.",
  "account.failedDescription":
    "Die automatische sichere Einrichtung wurde nicht abgeschlossen. Gerät und Vertrauensstatus bleiben erhalten, während du es erneut versuchst.",
  "account.status.nodeSetupNeeded": "Angemeldet · Geräteeinrichtung nötig",
  "account.status.complete": "Sichere Einrichtung abgeschlossen",
  "account.status.attention": "Einrichtung braucht Aufmerksamkeit",
  "account.status.signedOut": "Nicht angemeldet",
  "account.finishing": "Einrichtung wird abgeschlossen …",
  "account.finish": "Einrichtung abschließen",
  "account.manage": "Konto verwalten",
  "account.signOut": "Abmelden",
  "account.openingBrowser": "Browser wird geöffnet …",
  "account.retrySetup": "Sichere Einrichtung erneut versuchen",
  "account.connect": "Konto verbinden",
  "machines.title": "Arbeitsbereich-Rechner",
  "machines.description":
    "Verbinde, öffne und verwalte jeden Rechner einzeln. Zwischengespeicherte Listen bleiben bis zur Verbindung schreibgeschützt.",
  "machines.summary": "{online} online · {connected} verbunden",
  "machines.refresh": "Aktualisieren",
  "machines.verify": "Verifizieren",
  "machines.verifyIndependently": "Unabhängig verifizieren",
  "machines.addDirect": "Direktzugriff hinzufügen",
  "machines.addingDirect": "Direktzugriff wird hinzugefügt …",
  "machines.removeDirect": "Direktzugriff entfernen",
  "machines.open": "Öffnen",
  "machines.disconnect": "Trennen",
  "machines.connect": "Verbinden",
  "machines.codePlaceholder": "Füge den Freigabecode ein, den genau dieses Gerät zeigt",
  "machines.codeLabel": "Freigabecode des Rechners",
  "github.linkedDescription":
    "Verwende diese GitHub-Identität, um dich bei Ryco anzumelden. Der Repository-Zugriff bleibt getrennt.",
  "github.description":
    "Verbinde GitHub als weitere Anmeldemöglichkeit. Ryco fordert keinen Repository-Zugriff an.",
  "github.disconnect": "Trennen",
  "github.connect": "GitHub verbinden",
  "github.disconnectTitle": "GitHub trennen?",
  "github.disconnectDescription":
    "GitHub funktioniert dann nicht mehr als Anmeldemethode für Ryco. Ryco lehnt die Änderung ab, wenn es deine einzige primäre Anmeldemethode ist. Der Repository-Zugriff ist davon getrennt.",
  "github.disconnectConfirm": "GitHub trennen",
  "address.title": "Hub-Adresse",
  "address.description": "Die Adresse des Hubs, den du oder dein Team betreibt.",
  "address.locked":
    "Gesperrt, solange dieser Rechner registriert ist. Verlasse diesen Hub, um sie zu ändern.",
  "address.useSuggestion": "{origin} verwenden",
  "address.saveAndRestart": "Speichern und neu starten",
  "name.title": "Gerätename",
  "name.description":
    "Wähle den Namen, der auf dem Freigabebildschirm des Hubs vorgeschlagen wird. Lass ihn leer für einen stabilen automatischen Namen.",
  "name.lockedPending":
    "Gesperrt, solange die Registrierung aussteht. Brich die Registrierung ab, um den vorgeschlagenen Namen zu ändern.",
  "name.lockedEnrolled":
    "Benenne das Gerät nach der Registrierung in den Geräteeinstellungen oder in seinen Hub-Details um. Der Name gilt in all deinen Apps.",
  "name.placeholder": "Automatisch: Rechnername · Gerätecode",
  "name.label": "Hub-Gerätename",
  "name.saving": "Wird gespeichert …",
  "access.title": "Wer sich verbinden kann",
  "access.description":
    "Wird auf dem Hub verwaltet, nicht hier. Sitzungen über den Hub tragen eine Rolle: Betrachter lesen, Bediener bearbeiten Dateien und nutzen Terminals, Besitzer ändern zusätzlich Zugangsdaten und Serverrichtlinien.",
  "leave.title": "Diesen Hub verlassen?",
  "leave.description":
    "Das löscht den Hub-Schlüssel dieses Rechners. Du kannst dich danach erneut registrieren, aber er tritt als neuer Rechner bei und braucht eine neue Freigabe.",
  "leave.notRevoked":
    "Auf dem Hub wird dabei {not} widerrufen. Der alte Eintrag bleibt dort, bis ein Besitzer ihn entfernt.",
  "leave.not": "nichts",
  "leave.keep": "Behalten",
  "leave.confirm": "Schlüssel dieses Rechners löschen",
  "stepUp.title": "Diese Kontoänderung bestätigen",
  "stepUp.description":
    "Gib einen aktuellen Code aus deiner Authenticator-App ein. Die ausstehende GitHub-Autorisierung wird wiederverwendet; Ryco öffnet den Browser nicht erneut.",
  "stepUp.codeLabel": "Authenticator-Code",
  "stepUp.confirm": "Bestätigen",
} as const satisfies TranslationCatalog<typeof settingsAccountMessages.source>;
