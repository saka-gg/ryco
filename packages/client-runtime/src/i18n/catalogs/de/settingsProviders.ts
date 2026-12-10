/**
 * German for Einstellungen → Anbieter & Modelle. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsProvidersMessages } from "../en/settingsProviders.ts";

export default {
  "panel.checked": "Geprüft {time}",
  "panel.unavailable": "Anbietereinstellungen sind auf {node} nicht verfügbar.",
  "panel.refreshFailed": "Anbieter konnten nicht aktualisiert werden",
  "panel.updateFailed": "Anbieter-Update fehlgeschlagen",
  "panel.unknownError": "Ein Fehler ist aufgetreten.",
  "panel.thisComputer": "diesem Computer",
  "resetCredits.updateServer": "Aktualisiere diesen Ryco-Server, um Reset-Guthaben zu nutzen.",
  "resetCredits.unavailable": "Reset-Guthaben nicht verfügbar.",

  "textGeneration.section": "Textgenerierung",
  "textGeneration.title": "Modell für Textgenerierung",
  "textGeneration.description":
    "Das Modell für generierte Commit-Nachrichten, Pull Requests und ähnlichen Git-Text. Stil und Anweisungen findest du unter Git & Pull Requests.",
  "textGeneration.resetLabel": "Modell für Textgenerierung",

  "instances.title": "Instanzen",
  "instances.description": {
    one: "{count} eingerichtet. Wähle eine aus, um ihr Konto, ihre Modelle und ihre Umgebung zu bearbeiten.",
    other:
      "{count} eingerichtet. Wähle eine aus, um ihr Konto, ihre Modelle und ihre Umgebung zu bearbeiten.",
  },
  "instances.refresh": "Anbieterstatus aktualisieren",
  "instances.addLabel": "Anbieterinstanz hinzufügen",
  "instances.add": "Hinzufügen",
  "instances.listLabel": "Anbieterinstanzen",
  "instances.editLabel": "{name} bearbeiten",
  "instances.editorLabel": "Anbieter-Editor",
  "instances.resetLabel": "Anbietereinstellungen von {name}",
  "instances.emptyTitle": "Keine Anbieterinstanzen",
  "instances.emptyDescription":
    "Füge eine Instanz hinzu, um einen Anbieter auf diesem Gerät einzurichten.",

  "confirm.deleteTitle": "{name} löschen?",
  "confirm.resetTitle": "{name} zurücksetzen?",
  "confirm.resetTitleFallback": "Anbieter zurücksetzen?",
  "confirm.deleteDescription":
    "Das entfernt die Instanz, ihre Modelleinstellungen und ihre Favoriten. Bestehende Threads, die sie verwenden, starten eventuell nicht mehr; die Textgenerierung kehrt bei Bedarf zu ihrem Standard zurück.",
  "confirm.resetDescription":
    "Das stellt die eingebaute Konfiguration der Instanz wieder her, löscht ihre Umgebungsvariablen und gespeicherten Secrets, entfernt ihre Modelleinstellungen und Favoriten und setzt die Textgenerierung zurück, falls sie diese Instanz verwendet.",
  "confirm.cancel": "Abbrechen",
  "confirm.delete": "Instanz löschen",
  "confirm.reset": "Einstellungen zurücksetzen",

  "listItem.editDefault": "Standardinstanz von {name} bearbeiten",
  "listItem.editCustom": "Eigene Instanz von {name} bearbeiten",
  "listItem.custom": "Eigene",

  "form.savedPlaceholder": "Gespeichert – gib einen neuen Wert ein, um ihn zu ersetzen",
  "form.saved": "Ein Wert ist gespeichert.",
  "form.clearLabel": "{field} leeren",
  "form.clear": "Leeren",
  "form.hiddenCredentials":
    "Zugangsdaten in dieser URL sind ausgeblendet. Um die URL zu ändern, gib sie vollständig neu ein.",

  "deviceTable.title": "Wo welcher Anbieter läuft",
  "deviceTable.description":
    "Füge einen Anbieter über die Spalte eines Geräts hinzu. Bearbeiten öffnet ihn unten für dieses Gerät.",
  "deviceTable.provider": "Anbieter",
  "deviceTable.builtIn": "Eingebaut",
  "deviceTable.matchedByName": "{driver} · über den Namen zugeordnet",
  "deviceTable.add": "Hinzufügen",
  "deviceTable.addLabel": "{provider} zu {device} hinzufügen",
  "deviceTable.edit": "Bearbeiten",
  "deviceTable.editLabel": "{provider} auf {device} bearbeiten",
  "deviceTable.staleTitle": "{status} beim letzten Kontakt",
  "deviceTable.stale": "beim letzten Kontakt",
  "cell.ready": "Bereit",
  "cell.sign-in": "Anmeldung nötig",
  "cell.attention": "Braucht Aufmerksamkeit",
  "cell.not-installed": "Nicht installiert",
  "cell.off": "Aus",
  "cell.checking": "Wird geprüft",
  "cell.missing": "Nicht eingerichtet",
  "cell.unknown": "Noch unbekannt",

  "signIn.expires": "Läuft ab in {time}",
  "signIn.copyFailed": "Der Code konnte nicht kopiert werden",
  "signIn.deviceCode": "Öffne {url} und gib diesen Code ein:",
  "signIn.codeLabel": "Anmeldecode",
  "signIn.copy": "Kopieren",
  "signIn.copied": "Kopiert",
  "signIn.openFailed": "Die Anmeldeseite konnte nicht geöffnet werden",
  "signIn.openFailedDescription": "Öffne die Adresse oben in einem Browser und gib den Code ein.",
  "signIn.openPage": "Anmeldeseite öffnen",
  "signIn.sectionLabel": "Bei {name} anmelden",
  "signIn.heading": "Kontoanmeldung",
  "signIn.cancel": "Abbrechen",
  "signIn.checking": "Anmeldung auf {node} wird geprüft …",
  "signIn.notAvailable": "Die Anmeldung aus Ryco ist für diese Instanz nicht verfügbar.",
  "signIn.interrupted": "Die Anmeldung wurde unterbrochen. Starte sie erneut.",
  "signIn.runsTerminal":
    "Führt die Anmeldung von {name} in einem Terminal auf {node} aus. Ihre Links öffnen sich auf diesem Gerät.",
  "signIn.runsBrowser":
    "Führt die Anmeldung von {name} auf {node} aus. Die Seite öffnet sich auf diesem Gerät.",
  "signIn.starting": "Anmeldung auf {node} wird gestartet …",
  "signIn.answerTerminal":
    "Beantworte die Anmeldung von {name} im Terminal unten. Ihre Links öffnen sich auf diesem Gerät.",
  "signIn.needsNewerApp":
    "Diese Anmeldung braucht ein neueres Ryco auf diesem Gerät. Aktualisiere es, um fortzufahren, oder brich die Anmeldung ab.",
  "signIn.verifying": "Konto wird geprüft …",
  "signIn.signedInAs": "Angemeldet als {account}",
  "signIn.signedInAsLabel": "Angemeldet als {account}.",
  "signIn.signedIn": "Angemeldet.",
  "signIn.terminalLabel": "Anmeldeterminal von {name}",
  "terminal.openFailed": "Der Link konnte nicht geöffnet werden",
  "terminal.openFailedDescription":
    "Kopiere die Adresse aus dem Terminal und öffne sie in einem Browser.",

  "models.title": "Modelle",
  "models.available": { one: "{count} Modell verfügbar.", other: "{count} Modelle verfügbar." },
  "models.capability.fastMode": "Schnellmodus",
  "models.capability.ultrafast": "Ultraschnell",
  "models.capability.thinking": "Denken",
  "models.capability.reasoning": "Reasoning",
  "models.detailsLabel": "Details zu {model}",
  "models.hidden": "ausgeblendet",
  "models.custom": "eigenes",
  "models.favoriteLabel": "{model} zu den Favoriten hinzufügen",
  "models.unfavoriteLabel": "{model} aus den Favoriten entfernen",
  "models.favorite": "Zu den Favoriten hinzufügen",
  "models.unfavorite": "Aus den Favoriten entfernen",
  "models.moveUpLabel": "{model} nach oben verschieben",
  "models.moveUp": "Nach oben",
  "models.moveDownLabel": "{model} nach unten verschieben",
  "models.moveDown": "Nach unten",
  "models.showLabel": "{model} einblenden",
  "models.hideLabel": "{model} ausblenden",
  "models.show": "In der Auswahl zeigen",
  "models.hide": "In der Auswahl ausblenden",
  "models.removeLabel": "{model} entfernen",
  "models.remove": "Eigenes Modell entfernen",
  "models.add": "Hinzufügen",

  "add.title": "Anbieterinstanz hinzufügen",
  "add.description":
    "Richte eine weitere Anbieterinstanz ein – zum Beispiel eine zweite Codex-Installation, die auf einen anderen Arbeitsbereich zeigt.",
  "add.stepNumber": "Schritt {number}",
  "add.step.driver": "Treiber",
  "add.step.identity": "Identität",
  "add.step.config": "Konfiguration",
  "add.previewLabel": "{driver}-Arbeitsbereich",
  "add.comingSoon": "Demnächst",
  "add.label": "Bezeichnung",
  "add.labelPlaceholder": "z. B. Arbeit",
  "add.labelHint": "Erscheint in der Anbieterliste. Optional.",
  "add.instanceId": "Instanz-ID",
  "add.instanceIdHint":
    "Schlüssel, über den Threads und Sitzungen die Instanz ansprechen. Buchstaben, Ziffern, „-“ oder „_“.",
  "add.accent": "Akzentfarbe",
  "add.accentLabel": "Akzentfarbe der Anbieterinstanz",
  "add.noAccent": "Kein Akzent",
  "add.accentHint": "Optionale Markierung in der Auswahl.",
  "add.noConfig":
    "Dieser Treiber braucht keine Konfiguration. Du kannst die Instanz jetzt hinzufügen.",
  "add.cancel": "Abbrechen",
  "add.back": "Zurück",
  "add.next": "Weiter",
  "add.submit": "Instanz hinzufügen",
  "add.added": "Anbieterinstanz hinzugefügt",
  "add.addedDescription": "{driver}-Instanz „{id}“ wurde hinzugefügt.",
  "add.failed": "Anbieterinstanz konnte nicht hinzugefügt werden",
  "add.failedFallback": "Das Update ist fehlgeschlagen.",

  "acp.source": "Agent-Quelle",
  "acp.registryAgent": "Agent aus der Registry",
  "acp.localCommand": "Lokaler Befehl",
  "acp.title": "ACP-Registry",
  "acp.description":
    "Installiere einen Agent in der angezeigten Version auf diesem Gerät. Ryco prüft vor der Installation seine Prüfsumme. Agents laufen bei der Nutzung mit den Rechten dieses Geräts.",
  "acp.selected": "Ausgewählt: {agent}",
  "acp.searchLabel": "ACP-Registry durchsuchen",
  "acp.searchPlaceholder": "Agents suchen",
  "acp.reconnect": "Verbinde dich erneut mit diesem Gerät, um die ACP-Registry zu durchsuchen.",
  "acp.loadFailed": "Die Registry konnte nicht geladen werden.",
  "acp.installFailed": "Die Installation ist fehlgeschlagen.",
  "acp.retry": "Erneut versuchen",
  "acp.loading": "Registry wird geladen …",
  "acp.empty": "Keine passenden Agents.",
  "acp.installing": "Wird installiert …",
  "acp.selectedButton": "Ausgewählt",
  "acp.useInstalled": "Installierte Version verwenden",
  "acp.install": "{version} installieren",
  "acp.installBlocked":
    "Um Agents zu installieren, brauchst du Verwaltungszugriff auf das Gerät und eine aktuelle Verbindung.",

  "acpLocal.thisNode": "diesem Gerät",
  "acpLocal.description":
    "Ryco startet diesen Befehl auf {node} ohne Shell und mit den Rechten dieses Geräts. Argumente sieht jeder, der die Einstellungen sehen kann; lege Zugangsdaten in Umgebungsvariablen ab, die als „Sensibel“ markiert sind.",
  "acpLocal.executable": "Programm",
  "acpLocal.executablePlaceholder": "gemini oder /usr/local/bin/agent",
  "acpLocal.executableHint":
    "Ein absoluter Pfad oder ein Befehlsname im PATH des Geräts. Es wird nichts installiert.",
  "acpLocal.arguments": "Argumente",
  "acpLocal.addArgument": "Argument hinzufügen",
  "acpLocal.argumentsHint":
    "Ein wörtliches Argument pro Zeile, in Startreihenfolge. Anführungszeichen, Variablen und Globs werden so übergeben, wie sie eingegeben sind.",
  "acpLocal.argumentLabel": "Argument {number}",
  "acpLocal.removeArgument": "Argument {number} entfernen",
  "acpLocal.editBlocked":
    "Um diesen Befehl zu ändern, brauchst du Verwaltungszugriff auf das Gerät und eine aktuelle Verbindung.",

  "acpAuth.title": "Authentifizierung",
  "acpAuth.descriptionLocal":
    "Die Prüfung startet den eingerichteten Befehl, um seine Anmeldemethoden zu ermitteln. Die Anmeldung läuft auf diesem Gerät und braucht eventuell eine Eingabe auf dem Host.",
  "acpAuth.descriptionRegistry":
    "Die Prüfung startet den installierten Agent, um seine Anmeldemethoden zu ermitteln. Die Anmeldung läuft auf diesem Gerät und braucht eventuell eine Eingabe auf dem Host.",
  "acpAuth.working": "Wird ausgeführt …",
  "acpAuth.check": "Authentifizierungsmethoden prüfen",
  "acpAuth.discoveryUnsupported":
    "Dieses Gerät unterstützt das Ermitteln der ACP-Authentifizierung nicht.",
  "acpAuth.noMethods":
    "Dieser Agent nennt keine Authentifizierungsmethoden. Richte Zugangsdaten nach seiner Dokumentation oder über die sensiblen Umgebungsvariablen oben ein.",
  "acpAuth.unsupported": "Dieses Gerät unterstützt keine ACP-Authentifizierung.",
  "acpAuth.incomplete": "Der Agent hat die Authentifizierung nicht abgeschlossen.",
  "acpAuth.completed":
    "Authentifizierung abgeschlossen. Starte eine Sitzung, um den Zugriff zu prüfen.",
  "acpAuth.failed": "Die Authentifizierung ist fehlgeschlagen.",
  "acpAuth.envVars":
    "Richte diese Variablen oben im Abschnitt Umgebungsvariablen dieser Instanz ein. Markiere Zugangsdaten als „Sensibel“ und starte dann eine neue Sitzung.",
  "acpAuth.optional": "optional",
  "acpAuth.required": "erforderlich",
  "acpAuth.sensitive": "Sensibel",
  "acpAuth.terminal":
    "Schließe die Anmeldung dieses Agents in einem Terminal auf dem Host-Gerät ab und starte dann eine neue Sitzung.",
  "acpAuth.signIn": "Anmelden",
  "acpAuth.blocked":
    "Um dich zu authentifizieren, brauchst du Verwaltungszugriff auf das Gerät und eine aktuelle Verbindung.",

  "hub.title": "CLIProxyAPI-Hubs",
  "hub.description":
    "Liest die Abo-Nutzung von CLIProxyAPI-Servern: Kontingente von Claude, Codex und Antigravity pro Konto sowie Anfragezahlen für API-Schlüssel. Nur lesend; das Leiten von Agents über einen Hub richtest du pro Anbieterinstanz ein.",
  "hub.viewLimits": "Limits ansehen",
  "hub.addLabel": "CLIProxyAPI-Hub hinzufügen",
  "hub.add": "Hub hinzufügen",
  "hub.unsupported": "Aktualisiere Ryco auf diesem Gerät, um CLIProxyAPI-Hubs zu verbinden.",
  "hub.emptyTitle": "Keine Hubs verbunden",
  "hub.emptyDescription":
    "Füge einen CLIProxyAPI-Server mit seinem Verwaltungsschlüssel hinzu, um zu sehen, wie viel von jedem Abo übrig ist.",
  "hub.noKey": "Kein Verwaltungsschlüssel gespeichert.",
  "hub.enableLabel": "Nutzung von {name} lesen",
  "hub.editLabel": "{name} bearbeiten",
  "hub.removeLabel": "{name} entfernen",
  "hub.removeTitle": "{name} entfernen?",
  "hub.removeTitleFallback": "Hub entfernen?",
  "hub.removeDescription":
    "Ryco liest diesen Hub nicht mehr und löscht seine gespeicherten Zugangsdaten. Der Hub selbst bleibt unverändert.",
  "hub.cancel": "Abbrechen",
  "hub.remove": "Hub entfernen",
  "hub.saveFailedRetry": "Der Hub konnte nicht gespeichert werden. Versuche es erneut.",
  "hub.saveFailed": "Der Hub konnte nicht gespeichert werden.",
  "hub.notConnected": "Dieses Gerät ist nicht verbunden.",
  "hub.unreachable": "Der Hub war nicht erreichbar.",
  "dialog.editTitle": "CLIProxyAPI-Hub bearbeiten",
  "dialog.description":
    "Ryco liest Konten und Kontingente über die Verwaltungs-API des Hubs. Der Schlüssel liegt im Secret-Speicher dieses Geräts und wird nie an Clients zurückgesendet.",
  "dialog.url": "Hub-URL",
  "dialog.urlDescription":
    "Die Adresse, auf der CLIProxyAPI lauscht (Standardport 8317). Entfernte Hubs brauchen allow-remote in ihren Verwaltungseinstellungen.",
  "dialog.key": "Verwaltungsschlüssel",
  "dialog.keySaved": "Ein Schlüssel ist gespeichert. Lass das Feld leer, um ihn zu behalten.",
  "dialog.keyAddressChanged":
    "Die Adresse hat sich geändert. Gib den Schlüssel erneut ein; der gespeicherte Schlüssel gilt nur für seine eigene Adresse.",
  "dialog.keyDescription":
    "Der geheime Verwaltungsschlüssel des Hubs (remote-management.secret-key).",
  "dialog.cloudflareId": "Cloudflare-Access-Client-ID",
  "dialog.cloudflareIdDescription":
    "Optional. Für einen Hub hinter Cloudflare Access verwende ein Service-Token, das eine Service-Auth-Richtlinie erlaubt.",
  "dialog.cloudflareUnsupported":
    "Aktualisiere Ryco auf diesem Gerät, um Cloudflare-Access-Service-Tokens zu nutzen.",
  "dialog.cloudflareIdPlaceholder": "Client-ID des Service-Tokens",
  "dialog.cloudflareSecret": "Cloudflare-Access-Client-Secret",
  "dialog.cloudflareSecretSaved":
    "Ein Secret ist gespeichert. Lass das Feld leer, um es zu behalten. Leere die Client-ID und dieses Feld, um das Service-Token zu entfernen.",
  "dialog.cloudflareSecretDescription":
    "Das Secret des Service-Tokens. Gib es erneut ein, wenn sich die Hub-Adresse oder die Client-ID ändert. Lass beide Cloudflare-Felder für einen Hub ohne Access leer.",
  "dialog.cloudflareSecretPlaceholder": "Client-Secret des Service-Tokens",
  "dialog.label": "Bezeichnung",
  "dialog.labelDescription": "Optional.",
  "dialog.labelPlaceholder": "z. B. Heimserver",
  "dialog.connected": {
    one: "Verbunden · {count} Abo-Konto",
    other: "Verbunden · {count} Abo-Konten",
  },
  "dialog.connectedVersion": {
    one: "Verbunden mit CLIProxyAPI {version} · {count} Abo-Konto",
    other: "Verbunden mit CLIProxyAPI {version} · {count} Abo-Konten",
  },
  "dialog.test": "Verbindung testen",
  "dialog.save": "Speichern",
  "card.accentFor": "Akzentfarbe für {name}",
  "card.noAccent": "Kein Akzent",
  "card.usageLimits": "Nutzungslimits",
  "card.usageStale": "Nutzung von {time}; {reason}.",
  "card.envTitle": "Umgebungsvariablen",
  "card.envAdd": "Hinzufügen",
  "card.envEmpty":
    "Füge Variablen hinzu, um API-Schlüssel, Basis-URLs oder andere CLI-Einstellungen für diese Instanz zu übergeben.",
  "card.envNamePlaceholder": "VARIABLEN_NAME",
  "card.envNameLabel": "Name der Umgebungsvariable {index}",
  "card.envStoredPlaceholder": "Gespeichertes Secret – neuen Wert eingeben, um es zu ersetzen",
  "card.envValuePlaceholder": "Wert oder op://vault/item/field",
  "card.envValueLabel": "Wert der Umgebungsvariable {index}",
  "card.envSensitive": "Vertraulich",
  "card.envRemove": "Umgebungsvariable {name} entfernen",
  "card.envCancelLabel": "Änderungen an Umgebungsvariable {name} verwerfen",
  "card.envCancel": "Abbrechen",
  "card.envFooter":
    "Vertrauliche Werte werden getrennt gespeichert und nach dem Speichern nicht mehr an die App zurückgegeben. {hint} Ryco liest ihn beim Start des Anbieters und zeigt ihn nie an.",
  "card.updateCopied": "Update-Befehl für {provider} kopiert",
  "card.updateCopiedDescription":
    "Führe ihn in einem Terminal aus, wenn du aktualisieren möchtest.",
  "card.updateCopyFailed": "Update-Befehl für {provider} konnte nicht kopiert werden",
  "card.default": "Standard",
  "card.custom": "Eigene",
  "card.deleteLabel": "Anbieter-Instanz {id} löschen",
  "card.delete": "Löschen",
  "card.authenticatedAs": "Angemeldet als",
  "card.email": "E-Mail",
  "card.updateAvailableLabel": "Update verfügbar – Details ansehen",
  "card.updateAvailable": "Update verfügbar",
  "card.updating": "Wird aktualisiert",
  "card.updateNow": "Jetzt aktualisieren",
  "card.updateManually": "oder manuell aktualisieren mit",
  "card.copyCommandLabel": "Update-Befehl kopieren",
  "card.copyCommand": "Befehl kopieren",
  "card.enable": "{name} aktivieren",
  "card.displayName": "Anzeigename",
  "card.displayNameDescription": "Optionaler Name in der Anbieterliste.",
  "card.displayNamePlaceholder": "Name der Instanz",
  "card.accentColor": "Akzentfarbe",
  "card.accentColorDescription": "Hebt diese Instanz in Auswahlleisten und Modelllisten hervor.",
  "card.unknownDriver":
    "Diese Instanz nutzt einen Treiber ({driver}), den dieser Build nicht mitbringt. Die Konfiguration bleibt erhalten, lässt sich hier aber nicht bearbeiten.",
} as const satisfies TranslationCatalog<typeof settingsProvidersMessages.source>;
