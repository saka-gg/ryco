/**
 * German for the phone app's machine settings screens. Machine-translated; needs review by a
 * fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileMachineMessages } from "../en/mobileMachine.ts";

export default {
  "machine.loading": "Einstellungen werden geladen …",
  "machine.notConnected": "Nicht verbunden",
  "machine.notConnectedDetail": "Verbinde diesen Rechner, um seine Einstellungen zu sehen.",
  "machine.default": "Standard",
  "machine.none": "Keins",

  "work.writingStyle.default": "Standard",
  "work.writingStyle.defaultDescription": "Rycos eigener, knapper Stil.",
  "work.writingStyle.repository": "Wie das Repository",
  "work.writingStyle.repositoryDescription": "Folgt den letzten Commits des Repositorys.",
  "work.writingStyle.conventional": "Conventional Commits",
  "work.writingStyle.conventionalDescription": "type(scope): Zusammenfassung.",
  "work.chats.title": "Chats",
  "work.chats.footer":
    "Chats ohne Projekt bekommen hier einen Ordner. Leere Ordner werden nach der gewählten Zeit entfernt und kommen wieder, sobald ein Chat einen braucht.",
  "work.chats.folder": "Chat-Ordner",
  "work.chats.cleanup": "Leere Ordner entfernen",
  "work.chats.cleanupAfter": { one: "Nach {count} Tag", other: "Nach {count} Tagen" },
  "work.chats.cleanupNever": "Nie",
  "work.worktrees.title": "Worktrees",
  "work.worktrees.footer":
    "Wo neue Worktrees angelegt und wie ihre Branches benannt werden. Bestehende Checkouts behalten ihre Pfade.",
  "work.worktrees.root": "Worktree-Stammordner",
  "work.worktrees.prefix": "Branch-Präfix",
  "work.worktrees.prefixTooLong": "Höchstens {max} Zeichen.",
  "work.worktrees.prefixInvalid": "Kein gültiger Git-Branch-Name.",
  "work.worktrees.changeType": "Änderungsart im Branch-Namen",
  "work.worktrees.changeTypeDetail": "Benennt Branches wie ryco/fix/… oder ryco/feat/….",
  "work.git.title": "Commits & Pull Requests",
  "work.git.footer":
    "Anweisungen werden dem Prompt hinzugefügt, wann immer eine Commit-Nachricht oder ein Pull-Request-Text erzeugt wird, und haben Vorrang vor dem Stil.",
  "work.git.writingStyle": "Schreibstil",
  "work.git.commitMessages": "Commit-Nachrichten",
  "work.git.noInstructions": "Keine Anweisungen",
  "work.git.commitPlaceholder": "z. B. Beschreibe, was sich geändert hat, nicht Datei für Datei.",
  "work.git.pullRequests": "Pull Requests",
  "work.git.pullRequestPlaceholder":
    "z. B. Einfache Sprache; bei UI-Änderungen Vorher / Nachher ergänzen.",
  "work.git.templates": "Pull-Request-Vorlagen",
  "work.git.templatesDetail": "Erzeugte Beschreibungen aus der Vorlage des Repositorys füllen.",
  "work.responses.footer": "Wie Assistenztext jede App erreicht, während eine Antwort streamt.",
  "work.responses.showReplies": "Antworten zeigen",
  "work.limits.title": "Nutzungslimits",
  "work.limits.footer":
    "Limits gelten für das ganze Anbieterkonto. Jeder fortgesetzte Thread liest seine Unterhaltung neu, was bei langen Claude-Threads den Prompt-Cache zu vollen Eingabekosten neu aufbaut.",
  "work.limits.autoResume": "Nach dem Reset fortsetzen",
  "work.limits.autoResumeDetail":
    "Sendet „Continue where you left off.“ zur gemeldeten Reset-Zeit.",
  "work.limits.snooze": "Begrenzte Threads zurückstellen",
  "work.limits.snoozeDetail": "Blendet einen gestoppten Thread bis zur Reset-Zeit aus.",
  "work.limits.handOff": "Beim Limit Konto wechseln",
  "work.limits.handOffDetail":
    "Setzt einen gestoppten Thread auf einem anderen Konto desselben Anbieters fort, das noch Nutzung übrig hat. Nie bei einem anderen Anbieter.",
  "work.limits.avoid": "Neue Threads überspringen begrenzte Konten",
  "work.limits.avoidDetail":
    "Öffnet einen neuen Thread auf einem anderen Konto desselben Anbieters, wenn sein Standardmodell keine Nutzung mehr hat.",
  "work.limits.providerFallback": "Andere Anbieter für neue Threads",
  "work.limits.providerFallbackDetail":
    "Wenn kein anderes Konto des Anbieters noch Nutzung übrig hat. Laufende Threads, Automationen und Agent-Control-Threads behalten ihren Anbieter.",
  "work.limits.providerFallback.offer": "Anderen Anbieter anbieten",
  "work.limits.providerFallback.offerDescription":
    "Der Thread behält sein Modell, und das Eingabefeld bietet eines mit verbleibender Nutzung an.",
  "work.limits.providerFallback.switch": "Automatisch wechseln",
  "work.limits.providerFallback.switchDescription":
    "Der Thread startet bei einem anderen Anbieter mit verbleibender Nutzung und sagt das.",
  "work.limits.providerFallback.off": "Aus",
  "work.limits.providerFallback.offDescription": "Der Thread behält sein Modell.",
  "work.limits.usagePrices": "Nutzungspreise",
  "work.limits.usagePricesProvider": "Anbieterpreise",
  "work.limits.usagePricesCustom": { one: "{count} eigener", other: "{count} eigene" },

  "import.sourcePlaceholder": "Quelle wählen",
  "import.store": "Speicher",
  "import.storeUnavailable": "Keine aktivierte Instanz zum Fortsetzen",
  "import.search": "Suche",
  "import.searchPlaceholder": "Titel oder Projektordner",
  "import.conversations": "Unterhaltungen",
  "import.noProjects":
    "Füge auf diesem Rechner ein Projekt hinzu und komm dann zum Importieren hierher zurück.",
  "import.projectLabel": "Projekt",
  "import.agent": "Agent",
  "import.model": "Modell",
  "import.button.working": "Arbeitet …",
  "import.button.select": "Unterhaltungen auswählen",
  "import.button.run": {
    one: "{count} Unterhaltung importieren",
    other: "{count} Unterhaltungen importieren",
  },

  "machine.cancel": "Abbrechen",
  "machine.save": "Speichern",
  "machine.saving": "Speichert …",
  "machine.add": "Hinzufügen",
  "machine.next": "Weiter",
  "machine.remove": "Entfernen",
  "machine.edit": "Bearbeiten",
  "machine.fallbackLabel": "Rechner",
  "machine.noLongerPaired": "Dieser Rechner ist nicht mehr gekoppelt.",
  "machine.saveFailed": "Die Änderung konnte nicht gespeichert werden.",
  "summary.providersNone": "Keiner an",
  "summary.providersOn": "{count} an",
  "summary.agentControlOn": "Agent Control an",

  "providers.title": "Anbieter",
  "providers.footer":
    "Jede Instanz führt die CLI ihres Anbieters auf diesem Rechner aus, mit eigenen Einstellungen, eigenem Konto und eigener Umgebung.",
  "providers.loading": "Anbieter werden geladen …",
  "providers.notConnectedDetail": "Verbinde diesen Rechner, um seine Anbieter zu sehen.",
  "providers.add": "Anbieter hinzufügen",
  "providers.addMenuTitle": "Instanz hinzufügen von",
  "providers.addTitle": "{driver} hinzufügen",
  "providers.addMessage":
    "Gib dieser Instanz einen Namen, etwa „Arbeit“. Der Name unterscheidet sie in Auswahllisten.",
  "providers.localCommandMessage":
    "Ein absoluter Pfad oder ein Befehlsname im PATH von {machine}. Ryco startet ihn ohne Shell.",
  "providers.addAgentFailed": "Dieser Agent kann nicht hinzugefügt werden",
  "providers.sourceMessage":
    "Installiere einen Agent aus der ACP-Registry oder führe einen aus, der schon auf dem Rechner ist.",

  "provider.status.disabled": "Deaktiviert",
  "provider.status.checking": "Wird geprüft …",
  "provider.added": "Hinzugefügt",
  "provider.field.on": "An",
  "provider.field.off": "Aus",
  "provider.field.set": "Gesetzt",
  "provider.field.notSet": "Nicht gesetzt",
  "provider.field.hiddenCredentials":
    "Zugangsdaten in dieser Adresse sind verborgen. Um sie zu ändern, gib sie noch einmal vollständig ein.",
  "provider.env.empty": "Leer",
  "provider.env.missing": "{name} ist bei diesem Anbieter nicht mehr gesetzt.",
  "provider.title": "Anbieter",
  "provider.missing": "Nicht auf diesem Rechner",
  "provider.missingDetail": "{machine} hat keine Anbieter-Instanz {instance} mehr.",
  "provider.envSaveFailed": "Diese Variable kann nicht gespeichert werden",
  "provider.removeTitle": "{name} entfernen?",
  "provider.removeMessage":
    "Das entfernt die Instanz und ihre Umgebungsvariablen vom Rechner. Chats, die sie nutzen, starten womöglich nicht mehr; die Textgenerierung kehrt zu ihrem Standard zurück, falls sie diese Instanz nutzte.",
  "provider.resetTitle": "{name} zurücksetzen?",
  "provider.resetMessage":
    "Das stellt die eingebauten Einstellungen wieder her, löscht ihre Umgebungsvariablen und gespeicherten Secrets und setzt die Textgenerierung zurück, falls sie diese Instanz nutzt.",
  "provider.reset": "Zurücksetzen",
  "provider.enabled": "Aktiviert",
  "provider.enabledOffDetail": "Neue Chats können ihn nicht nutzen, solange er aus ist.",
  "provider.status": "Status",
  "provider.version": "Version",
  "provider.displayName": "Anzeigename",
  "provider.unsupportedDriver": "Treiber hier nicht unterstützt",
  "provider.unsupportedDriverDetail":
    "Diese Instanz nutzt einen Treiber ({driver}), den diese Ryco-Version nicht mitbringt. Seine Treibereinstellungen bleiben erhalten, lassen sich hier aber nicht ändern.",
  "provider.advanced": "Erweitert",
  "provider.instanceId": "Instanz-ID",
  "provider.driver": "Treiber",
  "provider.remove": "Anbieter entfernen",
  "provider.resetDefaults": "Auf Standard zurücksetzen",
  "provider.secret.replaceMessage": "Gib einen neuen Wert ein, um den gespeicherten zu ersetzen.",
  "provider.secret.setMessage": "Gib den Wert ein, der gespeichert werden soll.",
  "provider.secret.replace": "Ersetzen …",
  "provider.secret.set": "Festlegen …",
  "provider.secret.clear": "Löschen",
  "provider.models.title": "Eigene Modelle",
  "provider.models.footer":
    "Modelle, die dieser Anbieter nicht selbst auflistet. Sie erscheinen in der Modellauswahl.",
  "provider.models.footerBuiltIn": {
    one: "{count} eingebautes Modell, danach diese in der Modellauswahl.",
    other: "{count} eingebaute Modelle, danach diese in der Modellauswahl.",
  },
  "provider.models.addTitle": "Modell hinzufügen",
  "provider.models.addMessage": "Sein Slug, wie der Anbieter ihn nennt.",
  "provider.models.addFailed": "Dieses Modell kann nicht hinzugefügt werden",
  "provider.models.add": "Modell hinzufügen",
  "provider.env.title": "Umgebungsvariablen",
  "provider.env.footer":
    "Wird an die CLI dieses Anbieters übergeben. Vertrauliche Werte werden auf dem Rechner gespeichert und nie wieder angezeigt, weder hier noch anderswo.",
  "provider.env.addTitle": "Variable hinzufügen",
  "provider.env.addMessage": "Ihr Name, etwa ANTHROPIC_BASE_URL.",
  "provider.env.valueMessage": "Ihr Wert. Ein vertraulicher Wert wird nie wieder angezeigt.",
  "provider.env.savePlain": "Als Klartext speichern",
  "provider.env.saveSensitive": "Vertraulich speichern",
  "provider.env.replaceMessage":
    "Gib einen neuen Wert ein. Der gespeicherte bleibt, wenn du das Feld leer lässt.",
  "provider.env.plainValueMessage": "Ihr Wert.",
  "provider.env.plainAgainMessage":
    "Gib den Wert noch einmal ein, um ihn als Klartext zu speichern. Er ist dann in den Einstellungen sichtbar.",
  "provider.env.replaceValue": "Wert ersetzen …",
  "provider.env.editValue": "Wert bearbeiten …",
  "provider.env.storePlain": "Als Klartext speichern",
  "provider.env.markSensitive": "Als vertraulich markieren",
  "provider.env.sensitive": "Vertraulich",
  "provider.env.add": "Variable hinzufügen",
  "provider.env.addDetail":
    "API-Schlüssel, Basis-URLs und andere Einstellungen der CLI dieser Instanz.",

  "acp.title": "Agent",
  "acp.registryFooter": "Aus der ACP-Registry in einer festen Version installiert.",
  "acp.localFooter":
    "Ryco startet diesen Befehl auf dem Rechner ohne Shell. Argumente sind für alle sichtbar, die Einstellungen sehen können; bewahre Zugangsdaten in vertraulichen Umgebungsvariablen auf.",
  "acp.executableMissing": "Gib das Programm ein.",
  "acp.addArgumentTitle": "Argument hinzufügen",
  "acp.argumentMessage":
    "Ein wörtliches Argument. Anführungszeichen, Variablen und Platzhalter werden so übergeben, wie sie getippt sind.",
  "acp.edit": "Bearbeiten …",
  "acp.auth.title": "Anmeldung",
  "acp.auth.optional": "optional",
  "acp.auth.sensitive": "vertraulich",
  "acp.auth.envVars":
    "Setze {variables} unter Umgebungsvariablen und starte dann einen neuen Chat.",
  "acp.auth.envVarsUnnamed":
    "Setze seine Variablen unter Umgebungsvariablen und starte dann einen neuen Chat.",
  "acp.auth.terminal":
    "Schließe diese Anmeldung in einem Terminal auf dem Rechner ab und starte dann einen neuen Chat.",
  "acp.auth.noMethods":
    "Dieser Agent bietet keine Anmeldemethoden an. Richte seine Zugangsdaten über seine eigene Einrichtung oder als vertrauliche Umgebungsvariablen ein.",
  "acp.auth.checkFailed": "Die Prüfung ist fehlgeschlagen.",
  "acp.auth.signedIn": "Angemeldet. Starte einen Chat, um den Zugriff zu prüfen.",
  "acp.auth.notFinished": "Der Agent hat die Anmeldung nicht abgeschlossen.",
  "acp.auth.signInFailed": "Anmeldung fehlgeschlagen.",
  "acp.auth.connect":
    "Verbinde dich mit dem Rechner, um zu prüfen, wie sich dieser Agent anmeldet.",
  "acp.auth.checkLocal":
    "Startet den Befehl auf dem Rechner, um seine Anmeldemethoden aufzulisten.",
  "acp.auth.checkRegistry":
    "Startet den Agent auf dem Rechner, um seine Anmeldemethoden aufzulisten.",
  "acp.auth.check": "Anmeldemethoden prüfen",
  "acp.picker.on": "Auf {machine}",
  "acp.picker.close": "Registry schließen",
  "acp.picker.done": "Fertig",
  "acp.picker.description":
    "Installiert einen Agent in der angezeigten Version auf diesem Rechner. Ryco prüft vorher seine Prüfsumme. Agents laufen mit den Rechten des Rechners.",
  "acp.picker.searchLabel": "ACP-Registry durchsuchen",
  "acp.picker.connect": "Verbinde dich mit {machine}, um die ACP-Registry zu durchsuchen.",
  "acp.picker.ownerOnly":
    "Agents installieren kann der Besitzer des Rechners, solange er verbunden ist.",

  "system.host.target": "SSH-Ziel",
  "system.host.targetPlaceholder": "ich@studio.local oder ein Alias",
  "system.host.name": "Name",
  "system.host.namePlaceholder": "Studio (optional)",
  "system.host.port": "Port",
  "system.host.identityFile": "Schlüsseldatei",
  "system.host.identityFilePlaceholder": "/Users/ich/.ssh/id_ed25519 (optional)",
  "system.host.executable": "ryco auf dem Mac",
  "system.hosts.title": "Macs über SSH",
  "system.hosts.footer":
    "Simulatoren auf einem anderen Mac, per SSH erreicht. Dieser Rechner führt dort ryco aus und installiert nichts.",
  "system.hosts.empty": "Keine Macs hinzugefügt",
  "system.hosts.add": "Mac hinzufügen",
  "system.hosts.removeTitle": "{name} entfernen?",
  "system.hosts.removeMessage": "Seine Simulatoren werden auf diesem Rechner nicht mehr angezeigt.",
  "system.simulators.title": "Simulatoren",
  "system.simulators.enabled": "Simulatoren und Emulatoren",
  "system.simulators.enabledDetail":
    "Die iOS-Simulatoren und Android-Emulatoren dieses Rechners in Ryco auflisten.",
  "system.simulators.agents": "Agents dürfen sie nutzen",
  "system.simulators.agentsDetail":
    "Agents dürfen einen Simulator starten, bedienen und Screenshots machen, nachdem du es freigegeben hast.",
  "system.agents.title": "Agents auf diesem Rechner",
  "system.agents.lowerPriority": "Agents mit niedrigerer Priorität",
  "system.agents.lowerPriorityDetail":
    "Agent-Prozesse lassen den Apps den Vortritt, die du auf diesem Rechner nutzt.",
  "system.agents.continue": "Nach einem Neustart fortsetzen",
  "system.agents.continueDetail":
    "Threads, die liefen, als Ryco gestoppt wurde, laufen weiter, sobald es wieder startet.",
  "system.desktop.title": "In der Desktop-App",
  "system.desktop.footer":
    "Diese gehören zur Ryco-Desktop-App auf diesem Rechner und werden dort geändert.",
  "system.desktop.keepAwake": "Wach halten",
  "system.desktop.computerUse": "Computer-Nutzung",
  "system.desktop.onDesktop": "Am Desktop",

  "prices.summaryMap": "Wie {model}",
  "prices.summaryPrice": "${input} Eingabe · ${output} Ausgabe",
  "prices.modelId": "Modell-ID",
  "prices.mode.price": "Eigener Preis",
  "prices.mode.map": "Preis eines anderen Modells",
  "prices.optionalField": "{field} (optional)",
  "prices.cachePlaceholder": "= Eingabe",
  "prices.unit":
    "USD pro Million Tokens. Leere Cache-Preise berechnen den Eingabepreis; 0 ist kostenlos.",
  "prices.pricedLike": "Preis wie",
  "prices.removeTitle": "{model} entfernen?",
  "prices.removeMessage": "Seine Nutzung wird wieder mit den Preisen des Anbieters berechnet.",
  "prices.unsupported": "Aktualisiere diesen Rechner, um Nutzungspreise von hier aus festzulegen.",
  "prices.footer":
    "Wird für die Kosten unter „Nutzung“ verwendet. Ein eigener Preis ersetzt, was der Anbieter meldet, bei jeder Geschwindigkeit.",
  "prices.add": "Modell hinzufügen",

  "agents.agent": "Agent",
  "agents.theAgent": "diesem Agent",
  "agents.failed.notRemoved": "Nicht entfernt",
  "agents.failed.notInstalled": "Nicht installiert",
  "agents.failed.notRepaired": "Nicht repariert",
  "agents.failed.notChanged": "Nicht geändert",
  "agents.failed.notReloaded": "Nicht neu geladen",
  "agents.mcp.title": "MCP-Server",
  "agents.mcp.unmanaged": "Hier nicht verwaltet: {providers}.",
  "agents.mcp.unavailable": "Dieser Rechner bietet gerade keine MCP-Einstellungen an.",
  "agents.mcp.loading": "MCP-Server werden geladen …",
  "agents.mcp.noWorkspace": "Kein Agent hier hat eine MCP-Konfiguration, die Ryco lesen kann.",
  "agents.mcp.scope": "Bereich {scope}",
  "agents.mcp.loadingServers": "Server werden geladen …",
  "agents.mcp.empty": "Noch keine MCP-Server. Füge einen hinzu, um {provider} Tools zu geben.",
  "agents.mcp.removeTitle": "{name} entfernen?",
  "agents.mcp.removeMessage":
    "Er wird aus der MCP-Konfiguration von {provider} auf {machine} entfernt.",
  "agents.mcp.add": "Server hinzufügen",
  "agents.mcp.reload": "Server neu laden",
  "agents.mcp.reloading": "Wird neu geladen …",
  "agents.mcp.reloadDetail": "Startet die MCP-Server von {provider} neu.",
  "agents.mcp.enable": "{name} aktivieren",
  "agents.tokenSaving.title": "Token sparen",
  "agents.tokenSaving.footer":
    "Kürzere Antworten und Plugins, die Ausgaben verdichten; ausgeschaltet bleiben beide dem Nachrichtenfeld und neuen Sitzungen fern.",
  "agents.plugins.title": "Plugins",
  "agents.plugins.footer":
    "Ausgewählte Helfer, die kürzen, was Agents lesen oder schreiben. Eine Installation läuft auf dem Rechner.",
  "agents.plugins.unavailable": "Dieser Rechner bietet gerade keine Plugins an.",
  "agents.plugins.loading": "Plugins werden geladen …",
  "agents.plugins.none": "Keine Plugins verfügbar.",
  "agents.plugins.installing": "Wird installiert …",
  "agents.plugins.installed": { one: "{count} installiert", other: "{count} installiert" },
  "agents.plugins.noTarget": "Kein passender Agent gefunden.",
  "agents.plugins.installFor": "Für {target} installieren",
  "agents.plugins.openDocs": "Dokumentation öffnen",
  "agents.plugins.confirmTitle": "{action}?",
  "agents.plugins.confirmMessage":
    "{plugin} kann auf {machine} Installationsbefehle mit Netzwerkzugriff ausführen.",
  "agents.control.title": "Agent Control",
  "agents.control.footer":
    "Die Installation schreibt Rycos Agent-Control-MCP-Server in die eigene Konfiguration des Agents, für Sitzungen, die du außerhalb von Ryco startest. Jede Aufgabe, die er anfragt, braucht weiterhin deine Freigabe.",
  "agents.control.automatic":
    "Sitzungen, die Ryco mit {providers} startet, bekommen Agent Control automatisch.",
  "agents.control.unavailable":
    "Dieser Rechner bietet gerade keine Agent-Control-Installationen an.",
  "agents.control.loading": "Agent Control wird geladen …",
  "agents.control.none":
    "Kein installierter Agent hier kann den Agent-Control-MCP-Server aufnehmen.",
  "agents.control.repair": "Reparieren",
  "agents.control.install": "Installieren",
  "agents.control.mcpName": "MCP-Name {name}",
  "agents.control.preserved":
    "Ryco hat den MCP-Eintrag dieses Agents unverändert gelassen, weil er nach der Installation bearbeitet wurde.",
  "agents.control.topology":
    "Ryco konnte keine direkte, nur über Loopback erreichbare Topologie nachweisen.",
  "agents.control.removeTitle": "Agent Control von {agent} entfernen?",
  "agents.control.removeMessage":
    "Sein MCP-Eintrag und seine Zugangsdaten werden entfernt. Von Ryco gestartete Sitzungen sind nicht betroffen.",
  "agents.control.working": "Wird ausgeführt …",
  "agents.secret.kind.env": "Umgebungswert",
  "agents.secret.kind.header": "HTTP-Header",
  "agents.secret.newValue": "Neuer Wert",
  "agents.secret.clearsOnSave": "Wird beim Speichern gelöscht",
  "agents.secret.keepStored": "Gespeicherten Wert behalten",
  "agents.secret.keep": "Behalten",
  "agents.secret.clearOnSave": "Beim Speichern löschen",
  "agents.secret.problem.noName": "Gib ihm einen Namen.",
  "agents.secret.problem.badName": "Ein Name darf kein = und keinen Zeilenumbruch enthalten.",
  "agents.secret.problem.noValue": "Gib einen Wert ein.",
  "agents.secret.problem.badValue": "Ein Wert darf keinen Zeilenumbruch enthalten.",
  "agents.secret.notAdded": "Nicht hinzugefügt",
  "agents.secret.addEnv": "Umgebungswert hinzufügen",
  "agents.secret.addHeader": "HTTP-Header hinzufügen",
  "agents.secret.addEnvMessage":
    "Der Name, dann sein Wert. Der Wert wird an den Rechner gesendet und nie wieder angezeigt.",
  "agents.secret.addHeaderMessage":
    "Der Header-Name, dann sein Wert. Der Wert wird an den Rechner gesendet und nie wieder angezeigt.",
  "agents.secret.replaceTitle": "{key} ersetzen",
  "agents.secret.replaceMessage":
    "Der neue Wert wird an den Rechner gesendet und nie wieder angezeigt.",
  "agents.secret.title": "Secrets",
  "agents.secret.footer":
    "Werte werden nie angezeigt. Ein gespeicherter Wert bleibt, solange du ihn nicht ersetzt oder löschst.",
  "agents.editor.editTitle": "Server bearbeiten",
  "agents.editor.description":
    "Wird in die eigene MCP-Konfiguration von {provider} auf diesem Rechner geschrieben.",
  "agents.editor.server": "Server",
  "agents.editor.name": "Name",
  "agents.editor.envHeaders": "Header aus Umgebungsvariablen",
  "agents.editor.envHeadersHint": "Header=ENV_VAR_NAME, einer pro Zeile.",
  "agents.editor.onePerLine": "Einer pro Zeile.",
  "agents.editor.oneNamePerLine": "Ein Name pro Zeile.",
  "agents.editor.passedThrough": "Durchgereichte Variablen",
  "agents.editor.requiredDetail": "Der Agent startet nicht, wenn dieser Server nicht startet.",
  "agents.editor.startupTimeout": "Start-Timeout (Sekunden)",
  "agents.editor.toolTimeout": "Tool-Timeout (Sekunden)",
  "agents.editor.enabledToolsHint": "Eines pro Zeile. Leer erlaubt jedes Tool.",
} as const satisfies TranslationCatalog<typeof mobileMachineMessages.source>;
