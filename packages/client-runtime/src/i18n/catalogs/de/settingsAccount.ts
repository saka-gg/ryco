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
  "nearby.title": "Von einem anderen Gerät hinzufügen",
  "nearby.description":
    "Ryco auf einem anderen deiner Computer in diesem Netzwerk findet diesen und fügt ihn seinem Konto hinzu. Du stimmst hier zuerst zu.",
  "nearby.open": "Auffindbar machen",
  "nearby.stop": "Beenden",
  "nearby.findable": "In diesem Netzwerk auffindbar",
  "nearby.findableFor":
    "Noch {minutes} Min. auffindbar. Wähle auf dem anderen Computer auf der Startseite „Add device“.",
  "nearby.failed": "Ryco hat nicht geantwortet. Versuche es erneut.",
  "nearby.compare":
    "Stimme nur zu, wenn der andere Computer diesen Code zeigt. Sein Konto kann dann Dateien, Terminals und Agenten dieses Computers nutzen.",
  "nearby.agree": "Gleicher Code, hinzufügen",
  "nearby.refuse": "Nicht meiner",
  "nearby.request.asking": "{name} ({address}) möchte diesen Computer seinem Konto hinzufügen.",
  "nearby.request.adding": "Ein Code vom Hub wird geholt …",
  "nearby.request.approving": "Du hast zugestimmt. Wähle jetzt „Add device“ auf {name}.",
  "nearby.request.added": "Dieser Computer gehört jetzt zum Konto von {name}.",
  "nearby.request.failed":
    "Dieser Computer wurde nicht hinzugefügt. Versuche es von {name} aus erneut.",
  "nearby.allowTitle": "Im lokalen Netzwerk auffindbar",
  "nearby.allowDescription":
    "Nur solange dieser Computer kein Konto hat, und nur für eine Ryco-App, die nach Geräten sucht. Er nennt dann seinen Namen und seine Ryco-Version.",
  "account.title": "Ryco-Konto",
  "account.checking": "Kontoeinrichtung dieses Computers wird geprüft …",
  "account.finishDescription":
    "Du bist angemeldet. Schließe die Einrichtung ab, um diesen Computer beim Hub zu registrieren und das lokale Vertrauen automatisch zu verifizieren.",
  "account.readyDescription":
    "Du bist angemeldet. Ryco wählt die sichere Verbindung dieses Geräts automatisch; der Gerätestatus dieses Computers steht oben.",
  "account.signedOutDescription":
    "Melde dich in deinem Browser an. Ryco nimmt diesen Computer in dein Konto auf und verifiziert sein lokales Vertrauen automatisch.",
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

  "stepUp.unresolved":
    "Der Hub hat diese Änderung jedes Mal abgelehnt. Er beantwortet einen fehlenden Authenticator-Code und andere Ablehnungen gleich. Waren deine Codes aktuell, blockiert also etwas anderes: Melde dich erneut mit einem Passkey an oder versuche es später noch einmal.",
  "stepUp.action.set-password": "Passwortänderung bestätigen",
  "stepUp.action.remove-password": "Entfernen des Passworts bestätigen",
  "stepUp.action.revoke-totp": "Entfernen der Zwei-Faktor-Authentifizierung bestätigen",
  "stepUp.action.request-email-verification": "E-Mail-Änderung bestätigen",
  "stepUp.action.add-passkey": "Hinzufügen eines Passkeys bestätigen",
  "stepUp.action.regenerate-recovery-codes": "Neue Wiederherstellungscodes bestätigen",
  "stepUp.action.connect-github": "Verbinden mit GitHub bestätigen",
  "stepUp.action.disconnect-github": "Trennen von GitHub bestätigen",
  "stepUp.action.delete-account": "Löschen des Kontos bestätigen",
  "stepUp.prompt.first":
    "Der Hub verlangt vor dieser Änderung einen Code aus deiner Authenticator-App.",
  "stepUp.prompt.firstInferred":
    "Der Hub hat diese Änderung ohne Begründung abgelehnt. Meist verlangt er einen Code aus deiner Authenticator-App.",
  "stepUp.prompt.retry":
    "Dieser Code wurde nicht akzeptiert. Codes wechseln alle 30 Sekunden – gib den aktuell angezeigten ein.",
  "stepUp.prompt.retryInferred":
    "Das hat nicht funktioniert. Der Hub beantwortet einen falschen Code und andere Ablehnungen gleich, es liegt also vielleicht gar nicht am Code. Du kannst den aktuell angezeigten Code versuchen.",
  "validation.tooLong": "Verwende höchstens {max} Zeichen.",
  "posture.none.title": "Passkey hinzufügen",
  "posture.none.description":
    "Passkeys sind die schnellste und phishing-sicherste Art, dich anzumelden. Ohne einen bist du auf dein Passwort oder einen Wiederherstellungscode angewiesen.",
  "posture.none.action": "Passkey hinzufügen",
  "posture.one.title": "Zweiten Passkey hinzufügen",
  "posture.one.description":
    "Mit nur einem bleiben dir nach dem Verlust dieses Geräts nur dein Passwort oder ein Wiederherstellungscode.",
  "posture.one.action": "Weiteren Passkey hinzufügen",
  "passkeys.unnamed": "Unbenannter Passkey ({id}…)",
  "passkeys.backup.synced": "Mit deinem Passwortmanager synchronisiert",
  "passkeys.backup.eligible": "Synchronisierbar, noch nicht gesichert",
  "passkeys.backup.deviceOnly": "Nur an dieses Gerät gebunden",
  "password.issue.empty": "Gib ein Passwort ein.",
  "password.issue.confirmEmpty": "Gib das Passwort zur Bestätigung erneut ein.",
  "password.issue.mismatch": "Die beiden Passwörter stimmen nicht überein.",
  "email.issue.empty": "Gib eine E-Mail-Adresse ein.",
  "email.issue.invalid": "Gib eine gültige E-Mail-Adresse ein.",
  "email.code.sessionEnded": "Deine Sitzung ist beendet. Melde dich erneut an.",
  "email.code.failed": "Der Hub konnte das nicht abschließen. Versuche es gleich noch einmal.",
  "panel.githubUnavailable": "Die GitHub-Verbindung ist vorübergehend nicht verfügbar.",
  "panel.signedOut.title": "Nicht angemeldet",
  "panel.signedOut.description":
    "Melde dich beim Hub an, um Passkeys, Zwei-Faktor-Authentifizierung und Wiederherstellungscodes zu verwalten.",
  "panel.error.passkeyNeeded": "Passkey erforderlich",
  "panel.error.failed": "Das hat nicht funktioniert",
  "panel.githubIncomplete": "GitHub-Verbindung wurde nicht abgeschlossen",
  "panel.checking.title": "Kontosicherheit wird geprüft",
  "panel.checking.description":
    "Liest, welche Ausweich-Anmeldemethoden auf diesem Hub eingerichtet sind.",
  "panel.stale.unavailable": "Kontosicherheit nicht verfügbar",
  "panel.stale.outdated": "Kontosicherheit ist eventuell veraltet",
  "panel.stale.unavailableDescription":
    "Ryco konnte den aktuellen Stand von Passwort, Authenticator und E-Mail nicht lesen.",
  "panel.stale.outdatedDescription":
    "Diese Einstellungen nutzen den letzten Stand, den Ryco erfolgreich vom Hub gelesen hat.",
  "panel.retry": "Erneut versuchen",
  "identity.title": "Verbundene Konten",
  "identity.github": "GitHub",
  "identity.githubLogin": "GitHub · @{login}",
  "identity.connected": "Verbunden: {connected}",
  "identity.connectedLastUsed": "Verbunden: {connected} · zuletzt verwendet: {lastUsed}",
  "identity.unknownTime": "unbekannt",
  "identity.disconnectDescription":
    "Du kannst dich dann nicht mehr mit GitHub anmelden. Ryco lehnt die Änderung ab, wenn GitHub deine einzige verbleibende Anmeldemethode ist.",
  "deleteAccount.title": "Konto löschen",
  "deleteAccount.rowTitle": "Dieses Hub-Konto löschen",
  "deleteAccount.rowDescription":
    "Beendet jede Sitzung, entfernt deine Geräte und deinen Zugriff auf Rechner und löscht das Konto. Chats und Projekte auf deinen Rechnern bleiben dort.",
  "deleteAccount.open": "Konto löschen …",
  "deleteAccount.dialogTitle": "Dein Hub-Konto löschen?",
  "deleteAccount.dialogDescription":
    "Das lässt sich nicht rückgängig machen. Gib zur Bestätigung die E-Mail-Adresse deines Kontos ein oder, falls es keine hat, seinen Benutzernamen.",
  "deleteAccount.identifierLabel": "E-Mail-Adresse oder Benutzername des Kontos",
  "deleteAccount.keep": "Konto behalten",
  "deleteAccount.confirm": "Konto löschen",
  "passkeys.title": "Passkeys",
  "passkeys.add": "Passkey hinzufügen",
  "passkeys.rowTitle": "Passkeys dieses Kontos",
  "passkeys.rowDescription":
    "Melde dich mit Fingerabdruck, Gesicht oder Geräte-PIN an. Füge für jedes Gerät, das du nutzt, einen hinzu, und behalte mindestens zwei, damit dich der Verlust eines Geräts nicht aussperrt.",
  "passkeys.stale":
    "Diese Liste konnte nicht aktualisiert werden und ist eventuell nicht mehr aktuell.",
  "passkeys.usableCount": {
    one: "{count} nutzbarer Passkey",
    other: "{count} nutzbare Passkeys",
  },
  "passkeys.syncedCount": "{count} mit einem Passwortmanager synchronisiert",
  "passkeys.loading.title": "Passkeys werden geladen …",
  "passkeys.loading.description": "Liest die hinterlegten Anmeldedaten.",
  "passkeys.empty.title": "Noch keine Passkeys",
  "passkeys.empty.description": "Füge einen hinzu, um dich ohne Passwort anzumelden.",
  "passkeys.revoked": "Widerrufen",
  "passkeys.revokedDescription":
    "Widerrufen. Mit diesem Passkey kannst du dich nicht mehr anmelden.",
  "passkeys.revokedReason":
    "Widerrufen – {reason}. Mit diesem Passkey kannst du dich nicht mehr anmelden.",
  "passkeys.backup.unknown": "Der Hub hat nicht gemeldet, ob dieser Passkey gesichert ist.",
  "passkeys.added": "Hinzugefügt: {time}",
  "passkeys.lastUsed": "Zuletzt verwendet: {time}",
  "passkeys.neverUsed": "Nie verwendet",
  "passkeys.revokeLabel": "{label} widerrufen",
  "passkeys.revoke": "Widerrufen",
  "passkeys.addDialog.title": "Passkey hinzufügen",
  "passkeys.addDialog.description":
    "Dein Browser fordert dich auf, einen Passkey für dieses Konto zu erstellen. Dabei wird die aktuelle Hub-Sitzung durch eine neue ersetzt.",
  "passkeys.addDialog.nameLabel": "Name (optional)",
  "passkeys.addDialog.namePlaceholder": "Arbeitslaptop",
  "passkeys.addDialog.create": "Passkey erstellen",
  "passkeys.revokeDialog.title": "Diesen Passkey widerrufen?",
  "passkeys.revokeDialog.onlyOne": "Das ist der einzige nutzbare Passkey dieses Kontos.",
  "passkeys.revokeDialog.description":
    "{label} funktioniert sofort nicht mehr, auf jedem Gerät, auf dem er gespeichert ist. Das lässt sich nicht rückgängig machen – du müsstest das Gerät erneut registrieren.",
  "passkeys.revokeDialog.keep": "Behalten",
  "passkeys.revokeDialog.confirm": "Passkey widerrufen",
  "security.checking": "Aktueller Stand wird geprüft …",
  "twoFactor.title": "Zwei-Faktor-Authentifizierung",
  "twoFactor.rowTitle": "Authenticator-App",
  "twoFactor.rowDescription":
    "Ein sechsstelliger Code aus einer Authenticator-App, abgefragt bei der Anmeldung mit Passwort und bevor eine Passwort-Sitzung Anmeldedaten ändert. Anmeldungen mit Passkey brauchen nie einen.",
  "twoFactor.on": "An",
  "twoFactor.off": "Aus",
  "twoFactor.turnOffLabel": "Zwei-Faktor-Authentifizierung ausschalten",
  "twoFactor.turnOff": "Ausschalten",
  "twoFactor.setUp": "Einrichten",
  "twoFactor.setupDialog.title": "Zwei-Faktor-Authentifizierung einrichten",
  "twoFactor.setupDialog.description":
    "Scanne das mit deiner Authenticator-App und gib dann den angezeigten Code ein. Der Schlüssel wird nur dieses eine Mal angezeigt.",
  "twoFactor.setupDialog.qrTitle": "Einrichtungscode für die Zwei-Faktor-Authentifizierung",
  "twoFactor.setupDialog.manual": "Scannen klappt nicht? Gib diesen Schlüssel manuell ein:",
  "twoFactor.setupDialog.keyLabel": "Einrichtungsschlüssel für die Zwei-Faktor-Authentifizierung",
  "twoFactor.setupDialog.codeLabel": "Code aus deiner App",
  "twoFactor.setupDialog.turnOn": "Einschalten",
  "twoFactor.removeDialog.title": "Zwei-Faktor-Authentifizierung entfernen?",
  "twoFactor.removeDialog.description":
    "Anmeldungen mit Passwort, Wiederherstellungscode oder E-Mail-Link brauchen dann keinen Code aus deiner Authenticator-App mehr. Du kannst sie jederzeit wieder einrichten.",
  "twoFactor.removeDialog.keep": "Eingeschaltet lassen",
  "twoFactor.removeDialog.confirm": "Zwei-Faktor entfernen",
  "password.title": "Passwort",
  "password.rowDescription":
    "Melde dich mit Benutzername und Passwort an, wo kein Passkey verfügbar ist. Schalte mit einem Passwort unten die Zwei-Faktor-Authentifizierung ein.",
  "password.set": "Festgelegt",
  "password.notSet": "Nicht festgelegt",
  "password.change": "Ändern",
  "password.setAction": "Passwort festlegen",
  "password.removeLabel": "Passwort entfernen",
  "password.remove": "Entfernen",
  "password.dialog.changeTitle": "Passwort ändern",
  "password.dialog.setTitle": "Passwort festlegen",
  "password.dialog.description":
    "Verwende mindestens 12 Zeichen. Passwörter aus bekannten Datenlecks werden abgelehnt.",
  "password.dialog.newLabel": "Neues Passwort",
  "password.dialog.confirmLabel": "Passwort bestätigen",
  "password.dialog.save": "Passwort speichern",
  "password.removeDialog.title": "Passwort entfernen?",
  "password.removeDialog.description":
    "Du kannst dich dann nicht mehr mit einem Passwort anmelden. Stelle sicher, dass du noch einen Passkey oder gespeicherte Wiederherstellungscodes hast.",
  "password.removeDialog.keep": "Behalten",
  "password.removeDialog.confirm": "Passwort entfernen",
  "email.title": "E-Mail",
  "email.noDelivery.title": "Dieser Hub kann noch keine E-Mails senden",
  "email.noDelivery.description":
    "Bestätigungsnachrichten werden angenommen, aber erst zugestellt, wenn ein Betreiber den Mailversand einrichtet. Verlass dich nicht auf E-Mail, um wieder in dein Konto zu kommen.",
  "email.address": "E-Mail-Adresse",
  "email.none": "Keine E-Mail-Adresse",
  "email.verified": "Bestätigt",
  "email.unverified": "Nicht bestätigt",
  "email.rowDescription":
    "Wird für Anmeldecodes, das Zurücksetzen des Passworts und Sicherheitshinweise verwendet.",
  "email.changeLabel": "E-Mail-Adresse ändern",
  "email.add": "E-Mail-Adresse hinzufügen",
  "email.change": "Ändern",
  "email.placeholder": "du@example.com",
  "email.sendCode": "Code senden",
  "email.hint.keepsCurrent":
    "Wir senden einen sechsstelligen Code an diese Adresse. Deine aktuelle Adresse bleibt in Gebrauch, bis du den Code eingibst.",
  "email.hint.replacesCurrent":
    "Wir senden einen sechsstelligen Code an diese Adresse. Sie ersetzt deine aktuelle Adresse sofort und gilt, sobald du den Code eingibst.",
  "email.pendingChange":
    "Änderung zu {address} ausstehend bis {expires}. {current} bleibt in Gebrauch, bis du sie bestätigst.",
  "email.pendingChangeNoCurrent":
    "Änderung zu {address} ausstehend bis {expires}. Deine aktuelle Adresse bleibt in Gebrauch, bis du sie bestätigst.",
  "email.status.undelivered":
    "Anfrage angenommen. Es wird keine Nachricht zugestellt, bis dieser Hub E-Mails senden kann.",
  "email.status.expired":
    "Die letzte Bestätigungs-E-Mail ist nicht mehr gültig. Sende einen neuen Code.",
  "email.status.sent":
    "Wir haben einen Code an {address} gesendet. Gib ihn hier ein oder öffne den Link in dieser E-Mail.",
  "email.status.enterCode":
    "Gib den Code aus der Bestätigungs-E-Mail ein oder öffne den Link darin.",
  "email.codeLabel": "Bestätigungscode",
  "email.verify": "Bestätigen",
  "email.resend": "Code erneut senden",
  "email.cancelChange": "Änderung abbrechen",
  "recoveryCodes.title": "Wiederherstellungscodes",
  "recoveryCodes.rowTitle": "Einmalige Wiederherstellungscodes",
  "recoveryCodes.rowDescription":
    "Einmal verwendbare Codes, mit denen du wieder hineinkommst, wenn du deine Passkeys und deinen Authenticator verlierst. Bewahre sie sicher auf: Wer einen davon hat, kann sich als du anmelden.",
  "recoveryCodes.status": "Werden einmal angezeigt. Neue Codes ersetzen die alten.",
  "recoveryCodes.generate": "Neue Codes erzeugen",
  "recoveryCodes.replaceDialog.title": "Wiederherstellungscodes ersetzen?",
  "recoveryCodes.replaceDialog.description":
    "Jeder bereits gespeicherte Code funktioniert sofort nicht mehr. Du bekommst einen neuen Satz, der nur einmal angezeigt wird – verlierst du ihn, musst du einen weiteren Satz in einer Sitzung erzeugen, in der du noch angemeldet bist.",
  "recoveryCodes.replaceDialog.confirm": "Codes ersetzen",
  "recoveryCodes.saveDialog.title": "Wiederherstellungscodes speichern",
  "recoveryCodes.saveDialog.description": {
    one: "Speichere diesen Code – er wird nur einmal angezeigt und lässt sich später nicht abrufen. Bewahre ihn dort auf, wo nur du hinkommst – in einem Passwortmanager oder auf Papier an einem sicheren Ort.",
    other:
      "Speichere alle {count} Codes – sie werden nur einmal angezeigt und lassen sich später nicht abrufen. Bewahre sie dort auf, wo nur du hinkommst – in einem Passwortmanager oder auf Papier an einem sicheren Ort.",
  },
  "recoveryCodes.saveDialog.copied": "Kopiert",
  "recoveryCodes.saveDialog.copy": "Codes kopieren",
  "recoveryCodes.saveDialog.acknowledge": "Ich habe die Codes gespeichert",
  "stepUp.confirmCode": "Code bestätigen",
  "profile.title": "Profil",
  "profile.role.viewer": "Betrachter",
  "profile.role.operator": "Bediener",
  "profile.role.owner": "Besitzer",
  "profile.memberSince": "Mitglied seit {date}",
  "profile.chooseUsername.title": "Wähle deinen Benutzernamen",
  "profile.chooseUsername.description":
    "Dieses Konto wurde vor der Einführung von Benutzernamen erstellt. Wähle einen, mit dem du dich anmeldest und unter dem man dich auf diesem Hub kennt.",
  "profile.chooseUsername.action": "Benutzernamen wählen",
  "profile.username": "Benutzername",
  "profile.usernameDescription":
    "Kleinbuchstaben, Ziffern und Unterstriche. Du meldest dich damit an, und andere auf diesem Hub sehen ihn.",
  "profile.usernameLocked": "Du kannst ihn am {date} wieder ändern.",
  "profile.loadFailed": "Dein Profil konnte nicht geladen werden.",
  "profile.notChosen": "Noch nicht gewählt",
  "profile.changeUsernameLabel": "Benutzernamen ändern",
  "profile.change": "Ändern",
  "profile.newUsername": "Neuer Benutzername",
  "profile.save": "Speichern",
  "profile.usernameHint": "Nach einer Änderung behältst du den neuen Namen mindestens 14 Tage.",
  "sessions.title": "Wo du angemeldet bist",
  "sessions.nativeApp": "Ryco-App",
  "sessions.webBrowser": "Webbrowser",
  "sessions.activeNow": "Jetzt aktiv",
  "sessions.active": "Aktiv {time}",
  "sessions.signedIn": "Angemeldet am {date}",
  "sessions.signedInWith": "Angemeldet am {date} mit {method}",
  "sessions.method.passkey": "Passkey",
  "sessions.method.password": "Passwort",
  "sessions.method.recovery_code": "Wiederherstellungscode",
  "sessions.method.email_recovery": "E-Mail-Link",
  "sessions.method.external_identity": "GitHub",
  "sessions.method.github": "GitHub",
  "sessions.signOutOthers": "Überall sonst abmelden",
  "sessions.loadFailed": "Deine Sitzungen konnten nicht geladen werden",
  "sessions.loading": "Sitzungen werden geladen …",
  "sessions.signOutLabel": "{name} abmelden",
  "sessions.signOut": "Abmelden",
  "sessions.signOutOthersDialog.title": "Überall sonst abmelden?",
  "sessions.signOutOthersDialog.description": {
    one: "Die andere Sitzung endet sofort. Dieser Browser bleibt angemeldet. Das andere Gerät muss sich erneut anmelden.",
    other:
      "{count} andere Sitzungen enden sofort. Dieser Browser bleibt angemeldet. Diese Geräte müssen sich erneut anmelden.",
  },
  "sessions.signOutOthersDialog.confirm": "Die anderen abmelden",
  "e2ee.title": "Verschlüsselte Geräte",
  "e2ee.automatic.title": "Automatische native Verschlüsselung",
  "e2ee.automatic.status":
    "Eine neu angemeldete Desktop- oder Mobil-App registriert ihre eigenen Schlüssel; private Schlüssel bleiben auf diesem Gerät.",
  "e2ee.loading": "Geräte werden geladen …",
  "e2ee.empty.title": "Noch keine nativen Geräte",
  "e2ee.empty.description":
    "Melde dich in Ryco Desktop oder in der Mobil-App an, um diese App automatisch zu registrieren. Web-Sitzungen bleiben getrennt und gehören nicht zu diesem Vertrauensverbund nativer Geräte.",
  "e2ee.empty.stale": "Das Geräteverzeichnis ist vorübergehend nicht verfügbar.",
  "e2ee.stale": "Zeigt das zuletzt von Ryco gelesene Geräteverzeichnis.",
  "e2ee.rename": "Umbenennen",
  "e2ee.revoke": "Widerrufen",
  "e2ee.renameDialog.title": "Verschlüsseltes Gerät umbenennen",
  "e2ee.renameDialog.description":
    "Diese Bezeichnung sind Kontometadaten. Umbenennen rotiert oder ersetzt die Geräteschlüssel nicht.",
  "e2ee.renameDialog.save": "Namen speichern",
  "e2ee.revokeDialog.title": "Dieses verschlüsselte Gerät widerrufen?",
  "e2ee.revokeDialog.description":
    "{device} verliert die vom Konto autorisierten nativen Verbindungen, und diese Registrierung lässt sich nicht wiederherstellen. Eine erneute Registrierung erfordert eine neue Anmeldung auf diesem Gerät und – bei einem Hub, der eine entfernte Installation nicht erneut registrieren kann – eine Neuinstallation von Ryco dort.",
  "e2ee.revokeDialog.descriptionUnnamed":
    "Das ausgewählte Gerät verliert die vom Konto autorisierten nativen Verbindungen, und diese Registrierung lässt sich nicht wiederherstellen. Eine erneute Registrierung erfordert eine neue Anmeldung auf diesem Gerät und – bei einem Hub, der eine entfernte Installation nicht erneut registrieren kann – eine Neuinstallation von Ryco dort.",
  "e2ee.revokeDialog.confirm": "Gerät widerrufen",
} as const satisfies TranslationCatalog<typeof settingsAccountMessages.source>;
