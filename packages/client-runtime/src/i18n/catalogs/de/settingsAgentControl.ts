/**
 * German for Einstellungen → Agent Control. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsAgentControlMessages } from "../en/settingsAgentControl.ts";

export default {
  "common.refresh": "Aktualisieren",
  "common.cancel": "Abbrechen",
  "common.save": "Speichern",
  "common.edit": "Bearbeiten",
  "common.on": "An",
  "common.off": "Aus",
  "error.unknown": "Ein Fehler ist aufgetreten.",
  "error.requestFailed": "Die Anfrage ist fehlgeschlagen.",
  "topology.unproven": "Ryco konnte keine direkte, nur lokale Loopback-Verbindung nachweisen.",

  "computerUse.title": "Computer-Nutzung",
  "computerUse.loading": "Geräte-Integrationen werden geladen …",
  "computerUse.permissionsTitle": "Geräteberechtigungen",
  "computerUse.thisDevice": "diesem Gerät",
  "computerUse.needsDesktop": "Computer-Nutzung braucht die Ryco-Desktop-App auf {device}.",
  "computerUse.openOnDevice":
    "Um Bildschirmaufnahme, Bedienungshilfen oder Computer-Nutzung auf {device} zu aktivieren, öffne die Ryco-Desktop-App auf {device} und gehe zu Einstellungen → Geräte → {device} → Computer-Nutzung. Berechtigungen des Betriebssystems müssen auf diesem Gerät erteilt werden.",

  "agentControl.title": "Agent Control",
  "agentControl.description":
    "Private Tools für jeden Agent, auch für visuelle Antworten (eingebettete HTML-Seiten). Ryco-Sitzungen erhalten die Tools automatisch. Unterstützte eigenständige Anbieterprofile verbindest du mit einem Klick. Routineaktionen privater Sitzungen laufen direkt; destruktive und sicherheitsrelevante Änderungen brauchen eine Freigabe.",
  "agentControl.enable": "Agent Control aktivieren",
  "agentControl.enabledDescription":
    "Von Ryco verwaltete Sitzungen erhalten Agent Control ab ihrer nächsten Nachricht, auch bereits offene Threads, ohne die globale MCP-Konfiguration des Anbieters zu ändern.",
  "agentControl.disabledDescription":
    "Agent Control ist für Ryco-Sitzungen und externe Clients nicht verfügbar.",
  "manual.title": "Ryco in einer anderen App nutzen (MCP)",
  "manual.description":
    "Verbinde Codex, Claude Desktop oder einen anderen MCP-Client lokal oder per SSH mit diesem Gerät. Lege fest, was er lesen und welche Änderungen er anfragen darf.",
  "capability.externalReadSettings.label": "Gerätevorgaben lesen",
  "capability.externalReadSettings.description":
    "Vorgaben für Streaming, Updates und Worktrees sehen. Zugangsdaten, Pfade und Befehle bleiben privat.",
  "capability.externalCreateWorktree.label": "Neue Worktrees anfragen",
  "capability.externalCreateWorktree.description":
    "Nach Freigabe einen Branch und Checkout erstellen, ohne Agent oder Projekteinrichtung zu starten.",
  "preset.read": "Nur lesen",
  "preset.supervised": "Lesen und Arbeit anfragen",
  "preset.help":
    "Beide Optionen teilen Thread-Nachrichten, Projekteinstellungen, Arbeitsbereichspfade, Git-Status und Gerätevorgaben. Arbeitsanfragen erlauben zusätzlich Aufgaben und neue Worktrees, jeweils mit deiner Freigabe.",
  "preset.customize": "Berechtigungen anpassen ({count})",
  "setup.machine": "Mit {machine} verbinden",
  "setup.manual":
    "Manuell per Einmalcode koppeln, statt die Zugangsdaten auf dem Ryco-Gerät zu speichern",
  "setup.local": "Gleiches Gerät",
  "setup.remote": "Anderes Gerät per SSH",
  "setup.example": "user@build-mac",
  "setup.host": "SSH-Alias oder benutzer@host des Ryco-Geräts",
  "setup.sshHelp":
    "Nutze einen vertrauenswürdigen Mac oder Linux-Rechner, den du vom Client aus ohne Passwortabfrage erreichst. Die Zugangsdaten bleiben auf dem Ryco-Gerät.",
  "setup.invalid": "Gib einen Alias oder benutzer@host ohne Leerzeichen, Ports oder Optionen ein.",
  "setup.codex":
    "Füge diesen Abschnitt auf dem Codex-Gerät in ~/.codex/config.toml ein. Behalte vorhandene Einträge und wähle einen eindeutigen Servernamen. Starte Codex neu.",
  "setup.claude-desktop":
    "Öffne in Claude Desktop Einstellungen → Entwickler → Konfiguration bearbeiten. Ergänze den Eintrag unter mcpServers, speichere und starte Claude Desktop vollständig neu.",
  "setup.claude-code":
    "Ergänze den Server in der .mcp.json deines Projekts, bestätige ihn in Claude Code und starte die Sitzung neu. Halte lokale Pfade privat.",
  "setup.generic-mcp":
    "Ergänze diesen Eintrag in der MCP-Konfiguration des Clients und starte ihn neu.",
  "setup.test": "Frage die App, welche Ryco-Geräte und Projekte sie sehen kann.",
  "manual.show": "Anzeigen",
  "manual.hide": "Ausblenden",

  "hubApps.title": "Verbundene Apps",
  "hubApps.description":
    "Assistenten wie ChatGPT und Claude, die du auf deinem Hub verbunden hast. Sie arbeiten hier auch, wenn Agent Control für Rycos eigene Agents aus ist.",
  "hubApps.needsHub":
    "Apps wie ChatGPT und Claude erreichen ein Gerät über deinen Hub. Verknüpfe {device} zuerst mit deinem Ryco-Konto.",
  "hubApps.enable": "Verbundene Apps dürfen {device} nutzen",
  "hubApps.enableDescription":
    "Sie können hier Threads lesen und starten, im Rahmen des Zugriffs, den du jeder App auf dem Hub gegeben hast. Der Hub und der Anbieter der App können lesen, was übertragen wird.",
  "hubApps.runWith": "Threads laufen mit",
  "hubApps.runWithDescription":
    "Das Höchste, was ein Thread einer App hier ohne Rückfrage darf, unabhängig davon, was der Hub erlaubt.",
  "hubApps.askFirst": "Mich zuerst fragen",
  "hubApps.askFirstDescription":
    "Jede Änderung, die eine App anfragt, wartet, bis du sie hier freigibst, unabhängig davon, was der Hub sagt.",
  "hubApps.commands": "Befehle",
  "hubApps.commandsDescription":
    "Ob eine App, der du im Hub „Befehle ausführen“ erlaubt hast, auf diesem Gerät Terminalbefehle ausführen darf. Sie laufen in einem Terminal eines Threads, wo du zusehen und sie stoppen kannst. Der Befehl und seine Ausgabe laufen über den Hub und gehen an den Anbieter des Assistenten.",
  "hubApps.commandsAtOnceHint":
    "Befehle fragen dich weiterhin zuerst: Sofort ausführen braucht oben auch Vollzugriff, und „Mich zuerst fragen“ muss aus sein.",
  "hubApps.commands.off": "Nicht erlaubt",
  "hubApps.commands.ask": "Jedes Mal fragen",
  "hubApps.commands.run": "Sofort ausführen",
  "hubApps.none": "Noch keine App hat dieses Gerät genutzt.",
  "hubApps.usedHere":
    "Apps, die dieses Gerät genutzt haben. Eine im Hub getrennte App bleibt hier, bis du sie vergisst.",
  "hubApps.neverUsed": "Noch nicht genutzt",
  "hubApps.lastUsed": "Zuletzt genutzt {when}",
  "hubApps.blocked": "Blockiert",
  "hubApps.block": "Blockieren",
  "hubApps.unblock": "Freigeben",
  "hubApps.forget": "Vergessen",
  "hubApps.forgetLabel": "{name} vergessen",
  "hubApps.forgetHint": "Nimmt sie von dieser Liste, bis sie dieses Gerät wieder nutzt.",
  "hubApps.blockLabel": "{name} blockieren",
  "hubApps.unblockLabel": "{name} freigeben",
  "hubApps.refreshLabel": "Verbundene Apps aktualisieren",
  "hubApps.changeFailed": "{name} konnte nicht geändert werden",

  "delegation.title": "Delegationsgrenzen",
  "delegation.description":
    "Verhindert, dass Agents endlos delegieren. Ein Chat, den du startest, kann Arbeit an Aufgaben abgeben, und Aufgaben können sie ihrerseits weitergeben. Die Grenzen gelten für neue Anfragen; bereits erstellte Aufgaben laufen weiter.",
  "delegation.depthTitle": "Wie tief Aufgaben gehen dürfen",
  "delegation.depthDescription":
    "Ebenen von Aufgaben unter dem Chat, der sie gestartet hat. Eine Aufgabe auf der letzten Ebene bekommt keine Delegations-Tools.",
  "delegation.tasksTitle": "Aufgaben pro Chat",
  "delegation.tasksDescription":
    "Wie viele Aufgaben ein Chat und alles, was er delegiert hat, insgesamt erstellen dürfen, abgeschlossene und archivierte eingeschlossen.",
  "delegation.concurrentTitle": "Gleichzeitige Aufgaben auf diesem Gerät",
  "delegation.concurrentDescription":
    "Begrenzt automatische Starts über alle lokalen Chats hinweg, die Arbeit delegieren. Laufende Aufgaben bleiben aktiv. Du kannst Aufgaben auch über das Limit hinaus manuell fortsetzen.",
  "delegation.noLimit": "Kein Limit",
  "delegation.oneLevel": "1 Ebene: Aufgaben können nicht delegieren",
  "delegation.levels": { one: "{count} Ebene", other: "{count} Ebenen" },
  "delegation.tasks": { one: "{count} Aufgabe", other: "{count} Aufgaben" },

  "client.generic-mcp": "Generischer MCP-Client",
  "capability.externalListProjects.label": "Erlaubte Projekte auflisten",
  "capability.externalListProjects.description":
    "Nur Projekte im Bereich dieser Integration finden.",
  "capability.externalCreateTask.label": "Aufgaben anfragen",
  "capability.externalCreateTask.description":
    "Eine Aufgabe in Rycos normale Freigabe-Warteschlange stellen.",
  "capability.externalReadTask.label": "Eigene Aufgaben lesen",
  "capability.externalReadTask.description":
    "Nur Aufgaben lesen oder abwarten, die diese Integration erstellt hat.",
  "capability.externalReadAutomations.label": "Automationen lesen",
  "capability.externalReadAutomations.description":
    "Begrenzte Zeitpläne und Ergebnisse von Läufen im gewählten Projektbereich lesen.",
  "capability.externalManageAutomations.label": "Automationen anfragen",
  "capability.externalManageAutomations.description":
    "Änderungen an Zeitplänen vorschlagen; jeder fällige Lauf braucht trotzdem eine eigene Freigabe.",
  "capability.externalReadActivity.label": "Aktivität lesen",
  "capability.externalReadActivity.description":
    "Begrenzte Zusammenfassungen von Projekt- und Anbieterereignissen ohne Inhalte lesen.",
  "capability.externalReadDiagnostics.label": "Diagnose lesen",
  "capability.externalReadDiagnostics.description":
    "Geschwärzte Zustandsübersichten (nur Zahlen) für erlaubte Projekte und die Nutzungslimits der Anbieter lesen.",
  "capability.externalReadThreads.label": "Threads lesen",
  "capability.externalReadThreads.description":
    "Threads in erlaubten Projekten auflisten, durchsuchen, lesen, abwarten und prüfen. Terminalausgaben bleiben privat.",
  "capability.externalReadReviews.label": "Reviews lesen",
  "capability.externalReadReviews.description":
    "Checkpoint-Diffs und Review-Verlauf von Threads in erlaubten Projekten lesen.",
  "capability.externalReadFiles.label": "Dateien im Arbeitsbereich lesen",
  "capability.externalReadFiles.description":
    "Jede Textdatei im Arbeitsbereich oder Worktree eines Threads lesen, auch lokale Konfiguration.",
  "capability.externalReadWorkspaces.label": "Projekte und Arbeitsbereiche lesen",
  "capability.externalReadWorkspaces.description":
    "Projekteinstellungen, Pfade von Arbeitsbereichen und Git-Status lesen, ohne sie zu ändern.",
  "capability.externalControlThreads.label": "Thread-Steuerung anfragen",
  "capability.externalControlThreads.description":
    "Nachrichten, Unterbrechungen und Thread-Änderungen in erlaubten Projekten vorschlagen; jede Anfrage braucht eine Freigabe.",
  "capability.externalManageWorkspaces.label": "Änderungen an Arbeitsbereichen anfragen",
  "capability.externalManageWorkspaces.description":
    "Archivieren, Wiederherstellen oder Löschen von Arbeitsbereichen in erlaubten Projekten vorschlagen; jede Anfrage braucht eine Freigabe.",
  "capability.externalSharedCheckout.label": "Gemeinsamen Checkout anfragen",
  "capability.externalSharedCheckout.description":
    "Darf den lokalen Checkout anfragen; jede Anfrage braucht trotzdem eine Freigabe.",
  "capability.externalFullAccess.label": "Vollzugriff anfragen",
  "capability.externalFullAccess.description":
    "Darf eine Laufzeit mit Vollzugriff anfragen; jede Anfrage braucht trotzdem eine Freigabe.",

  "form.nameRequired": "Ein Anzeigename ist erforderlich.",
  "form.projectIdsRequired": "Gib für ausgewählte Projekte mindestens eine Projekt-ID ein.",
  "form.rateLimitPositive": "Das Anfragelimit muss eine positive ganze Zahl sein.",
  "form.rateLimitMax": "Das Anfragelimit darf höchstens {max} Anfragen pro Minute betragen.",
  "form.activeLimitPositive": "Das Limit aktiver Aufgaben muss eine positive ganze Zahl sein.",
  "form.activeLimitMax": "Das Limit aktiver Aufgaben darf höchstens {max} betragen.",
  "form.displayName": "Anzeigename",
  "form.displayNamePlaceholder": "Lokales Codex",
  "form.client": "Client",
  "form.scope": "Projektbereich",
  "form.scopeAll": "Alle aktuellen und künftigen Projekte",
  "form.scopeAllDescription": "Der Client kann jedes Projekt dieser lokalen Ryco-Instanz finden.",
  "form.scopeSelected": "Ausgewählte Projekte",
  "form.projectIdsLabel": "IDs der ausgewählten Projekte",
  "form.projectIdsHelp":
    "Stabile Projekt-IDs, durch Kommas getrennt. Unbekannte IDs bleiben unzugänglich.",
  "form.capabilities": "Gewährte Berechtigungen",
  "form.expires": "Läuft ab",
  "form.expiresHelp": "Leer bedeutet: läuft nie ab.",
  "form.rateLimit": "Anfragen pro Minute",
  "form.activeLimit": "Gleichzeitig aktive Aufgaben",

  "integration.never": "Nie",
  "integration.status.revoked": "Widerrufen",
  "integration.status.expired": "Abgelaufen",
  "integration.status.paired": "Gekoppelt",
  "integration.status.pairing": "Wird gekoppelt",
  "integration.status.unpaired": "Nicht gekoppelt",
  "integration.title": "Externe Integrationen",
  "integration.description":
    "Kopple einen lokalen MCP-Client mit einer widerrufbaren Identität. Jede Aufgabenanfrage wartet in Ryco auf deine ausdrückliche Freigabe, bevor ein Thread entsteht.",
  "integration.refreshLabel": "Integrationen aktualisieren",
  "integration.new": "Neue Integration",
  "integration.unavailableTitle": "Lokale Kopplung ist nicht verfügbar",
  "integration.unavailableDetail":
    "{reason} Binde Ryco explizit an Loopback und deaktiviere Tailscale Serve. Mit Hub muss der Geräteinhaber zusätzlich vor dem Start von Ryco RYCO_LOCAL_MCP_WITH_HUB=1 setzen.",
  "integration.reviewSavedGrants":
    "Prüfe vor einer Änderung der Geräterichtlinie gespeicherte Projektbereiche und Berechtigungen. Bestehende, nicht abgelaufene Integrationen können wieder nutzbar werden. Widerrufe nicht mehr benötigte Freigaben. Ryco ändert diese Richtlinie hier nicht.",
  "integration.createAndPair": "Erstellen und koppeln",
  "integration.emptyTitle": "Keine externen Integrationen",
  "integration.emptyDescription":
    "Erstelle eine, um einen MCP-Client zu koppeln, den Ryco nicht selbst erkennt.",
  "integration.closeEditor": "Editor schließen",
  "integration.pairAgain": "Erneut koppeln",
  "integration.revoke": "Widerrufen",
  "integration.deleteLabel": "{name} löschen",
  "integration.deleteConfirm": "{name} löschen? Das lässt sich nicht rückgängig machen.",
  "integration.saveChanges": "Änderungen speichern",
  "integration.scope": "Projektbereich",
  "integration.limits": "Limits",
  "integration.limitsValue": "{rate}/Minute · {active}/{max} aktiv",
  "integration.expiry": "Ablauf",
  "integration.lastUsed": "Zuletzt genutzt",
  "integration.capabilities": "Berechtigungen",
  "integration.toast.loadFailed": "Externe Integrationen konnten nicht geladen werden",
  "integration.toast.createFailed": "Integration konnte nicht erstellt werden",
  "integration.toast.updateFailed": "Integration konnte nicht aktualisiert werden",
  "integration.toast.resumeFailed": "Kopplung konnte nicht fortgesetzt werden",
  "integration.toast.revokeFailed": "Integration konnte nicht widerrufen werden",
  "integration.toast.deleteFailed": "Integration konnte nicht gelöscht werden",
  "pairing.title": "Kopplung lokal abschließen",
  "pairing.description":
    "Ablauf des Kopplungscodes: {expires}. Er wird nur für diesen Vorgang angezeigt; die erzeugte MCP-Konfiguration enthält ihn nie.",
  "pairing.copyCode": "Code kopieren",
  "pairing.codeGone":
    "Der Kopplungscode wird nicht mehr angezeigt. Wähle „Erneut koppeln“, um einen neuen zu erzeugen.",
  "pairing.runCommand": "Führe diesen Bridge-Befehl aus und gib dann den Code ein",
  "pairing.copyCommand": "Kopplungsbefehl kopieren",
  "pairing.configuration": "MCP-Konfiguration",
  "pairing.copyConfiguration": "Konfiguration kopieren",

  "automatic.title": "Automatisch in Ryco",
  "automatic.description":
    "Unterstützte Sitzungen, die Ryco startet, erhalten Agent Control automatisch. In diesen Anbieterprofilen musst du nichts installieren.",
  "automatic.loading": "Anbieter werden geladen …",
  "automatic.emptyTitle": "Keine Anbieter-Instanzen",
  "automatic.emptyDescription": "Es wurden keine konfigurierten Anbieter-Instanzen gefunden.",
  "automatic.status.automatic": "Automatisch",
  "automatic.status.automaticDescription": "In jeder neuen von Ryco verwalteten Sitzung verfügbar.",
  "automatic.status.unavailable": "Nicht verfügbar",
  "automatic.status.unavailableDescription":
    "Dieser Anbieter bietet automatisches Agent Control noch nicht an.",
  "automatic.status.disabled": "Deaktiviert",
  "automatic.status.disabledDescription": "Diese Anbieter-Instanz ist deaktiviert.",

  "install.title": "Installierten Anbieter verbinden",
  "install.description":
    "Ryco erkennt lokale Anbieterprofile und schreibt deren eigene MCP-Konfiguration. Standardmäßig darf der Client Projekte auflisten sowie Aufgaben anfragen und lesen, begrenzt auf 60 Anfragen pro Minute und eine aktive Aufgabe. Jede Aufgabe braucht weiterhin eine Freigabe.",
  "install.refreshLabel": "Agent-Control-Anbieter aktualisieren",
  "install.unavailableTitle": "Lokale Installation ist nicht verfügbar",
  "install.notAvailableTitle": "Hier nicht verfügbar",
  "install.notAvailableDescription":
    "Diese Ryco-Umgebung bietet die MCP-Installation bei Anbietern noch nicht an.",
  "install.noProfilesTitle": "Keine installierbaren Profile",
  "install.noProfilesDescription":
    "Konfiguriere zuerst eine unterstützte Anbieter-Instanz und aktualisiere dann.",
  "install.instances": {
    one: "{count} konfigurierte Anbieter-Instanz",
    other: "{count} konfigurierte Anbieter-Instanzen",
  },
  "install.serverName": "MCP-Name {name}",
  "install.status.notConnected": "Nicht verbunden",
  "install.status.connected": "Verbunden",
  "install.status.repairNeeded": "Reparatur nötig",
  "install.status.disconnected": "Getrennt",
  "install.status.disconnecting": "Wird getrennt",
  "install.status.connecting": "Wird verbunden",
  "install.repair": "Reparieren",
  "install.disconnect": "Trennen",
  "install.close": "Schließen",
  "install.customize": "Anpassen",
  "install.connect": "Verbinden",
  "install.preserved":
    "Ryco hat den MCP-Eintrag dieses Anbieters nicht angetastet, weil er nach der Installation bearbeitet wurde.",
  "install.customizeHelp":
    "Passe Bereich und Limits des Zugangs an, bevor Ryco ihn installiert. Das Anbieterprofil ist auf diesen erkannten Arbeitsbereich festgelegt.",
  "install.connectCustom": "Mit diesen Berechtigungen verbinden",
  "install.toast.loadFailed": "Agent-Control-Anbieter konnten nicht geladen werden",
  "install.toast.connected": "{provider} verbunden",
  "install.toast.connectedDescription":
    "Der Zugang wurde lokal gespeichert und dem Browser nicht gezeigt.",
  "install.toast.connectFailed": "{provider} konnte nicht verbunden werden",
  "install.toast.repaired": "{provider} repariert",
  "install.toast.repairFailed": "{provider} konnte nicht repariert werden",
  "install.disconnectConfirm": "Agent Control von {provider} trennen?",
  "install.toast.disconnected": "{provider} getrennt",
  "install.toast.disconnectFailed": "{provider} konnte nicht getrennt werden",

  "tools.envReferenceHint":
    "Mit {example} liest du einen Wert aus der Umgebung, statt ihn zu speichern. Vertrauliche Werte liegen im Secret-Speicher dieses Geräts und werden nie wieder angezeigt.",
  "tools.envTitle": "Umgebungsvariablen",
  "tools.headersTitle": "HTTP-Header",
  "tools.addVariable": "Hinzufügen",
  "tools.envNameLabel": "Name der Umgebungsvariable {index}",
  "tools.envValueLabel": "Wert der Umgebungsvariable {index}",
  "tools.headerNameLabel": "Name des HTTP-Headers {index}",
  "tools.headerValueLabel": "Wert des HTTP-Headers {index}",
  "tools.storedSecretPlaceholder": "Gespeichertes Secret – zum Ersetzen neuen Wert eingeben",
  "tools.sensitive": "Vertraulich",
  "tools.removeEnv": "Variable {name} entfernen",
  "tools.removeHeader": "Header {name} entfernen",
  "tools.dialogAddTitle": "Ryco-Server hinzufügen",
  "tools.dialogEditTitle": "Ryco-Server bearbeiten",
  "tools.dialogDescription":
    "Ryco fügt diesen Server jedem Thread hinzu, dessen Anbieter ihn aufnehmen kann. Projekte und Threads können ihn abschalten.",
  "tools.fieldName": "Name",
  "tools.fieldTransport": "Transport",
  "tools.fieldCommand": "Befehl",
  "tools.fieldArgs": "Argumente",
  "tools.fieldArgsHelp": "Ein Argument pro Zeile.",
  "tools.fieldUrl": "URL",
  "tools.onForNewThreads": "Für neue Threads an",
  "tools.saveFailed": "Der Server konnte nicht gespeichert werden.",
  "tools.title": "Ryco-Server (in jedem Thread)",
  "tools.descriptionShort":
    "Ryco fügt sie der Sitzung jedes Threads hinzu, neben den eigenen Servern jedes Anbieters.",
  "tools.description":
    "Ryco fügt sie der Sitzung jedes Threads hinzu, neben den eigenen Servern jedes Anbieters. Projekte und Threads können jeden einzeln abschalten.",
  "tools.unsupportedTitle": "Ryco-Server und Skills",
  "tools.unsupportedDescription":
    "Aktualisiere den Ryco-Server dieses Geräts, um Server hinzuzufügen und Skills für jeden Thread auszublenden.",
  "tools.removeConfirm":
    "Ryco-Server „{name}“ entfernen? Seine gespeicherten Secrets werden ebenfalls gelöscht.",
  "tools.removeFailed": "Der Server konnte nicht entfernt werden",
  "tools.updateFailed": "Der Server konnte nicht aktualisiert werden",
  "tools.add": "Server hinzufügen",
  "tools.emptyTitle": "Keine Ryco-Server",
  "tools.emptyDescription":
    "Füge einmal einen Befehls- oder URL-Server hinzu, und jeder Thread bekommt ihn.",
  "tools.removeLabel": "{name} entfernen",
  "tools.onLabel": "{name} für neue Threads an",
  "skills.title": "Skills",
  "skills.description":
    "Skills, die vor jedem Agent auf diesem Gerät verborgen sind. Projekte und Threads können einen wieder einschalten.",
  "skills.showAgain": "Wieder anzeigen",
  "skills.showAgainLabel": "{name} wieder anzeigen",
  "skills.placeholder": "Skill-Name",
  "skills.inputLabel": "Auszublendender Skill",
  "skills.hide": "Skill ausblenden",
  "skills.updateFailed": "Ausgeblendete Skills konnten nicht aktualisiert werden",
  "support.title": "Wo sie gelten",
  "support.description":
    "Jeder Anbieter bekommt Rycos Server und Skill-Schalter nur dort, wo er sie pro Thread aufnehmen kann.",
  "support.session": "Pro Thread",
  "support.unsupported": "Nicht angewendet",
  "support.servers": "Server: {scope}",
  "support.serversCommandsOnly": "Server: {scope} (nur Befehle)",
  "support.skills": "Skills: {scope}",
  "support.note.cursor":
    "Grok Build bekommt URL-Server nur, wenn sein Agent sie ankündigt, und kann keinen einzelnen Skill ausblenden.",
  "support.note.acpRegistry":
    "ACP-Agents bekommen URL-Server nur, wenn sie sie ankündigen, und können keinen einzelnen Skill ausblenden.",
  "support.note.opencode":
    "Die MCP-Server und Skills von OpenCode werden pro Verzeichnis konfiguriert und von allen Threads dort geteilt, daher fügt Ryco keine hinzu.",
  "support.note.antigravity": "Antigravity hat keine MCP- oder Skill-Konfiguration pro Sitzung.",
  "support.note.devin":
    "Ryco gibt MCP-Server und Skill-Schalter noch nicht an Devin-Sitzungen weiter.",
  "support.note.pi":
    "Pi hat keine MCP- oder Skill-Konfiguration pro Sitzung, die Ryco nutzen kann.",
  "project.unsupportedDescription":
    "Aktualisiere den Ryco-Server dieses Geräts, um Server und Skills pro Projekt zu wählen.",
  "project.emptyDescription":
    "Dieses Gerät hat keine Ryco-Server oder ausgeblendeten Skills. Füge sie unter Einstellungen → MCP-Server hinzu.",
  "project.saveFailed": "Die Tools des Projekts konnten nicht gespeichert werden.",
  "project.followsOn": "Folgt dem Gerät (an).",
  "project.followsOff": "Folgt dem Gerät (aus).",
  "project.onDeviceOff": "Für dieses Projekt an; auf dem Gerät aus.",
  "project.offDeviceOn": "Für dieses Projekt aus; auf dem Gerät an.",
  "project.serverTitle": "Ryco-Server {name}",
  "project.serverLabel": "{name} für neue Threads in diesem Projekt an",
  "project.skillTitle": "Skill {name}",
  "project.skillLabel": "Skill {name} für neue Threads in diesem Projekt an",

  "linear.description":
    "Mit einem Linear-API-Key kann die Issues-Seite die Issues deines Workspaces auflisten, lesen und kommentieren. Er bleibt im Secret-Speicher dieses Geräts.",
  "linear.addKey": "Key hinzufügen",
  "linear.replaceKey": "Key ersetzen",
  "linear.apiKey": "API-Key",
  "linear.apiKeyDescription":
    "Erstelle einen unter Linear › Settings › Security & access. Er wird im Secret-Speicher des Servers dieses Geräts abgelegt, nie im Browser.",
  "linear.saveKey": "Key speichern",
  "linear.readFailed": "Die Linear-Verbindung konnte nicht gelesen werden.",
  "linear.reading": "Linear-Verbindung wird gelesen",
  "linear.connected": "Verbunden",
  "linear.notWorking": "Funktioniert nicht",
  "linear.signedInAs": "Angemeldet als {account}",
  "linear.removeLabel": "Linear-Key entfernen",
  "linear.emptyTitle": "Linear ist nicht verbunden",
  "linear.emptyDescription":
    "Füge einen API-Key hinzu, um Linear-Issues neben denen des Repositorys und von Jira anzuzeigen.",
  "linear.toast.connected": "Linear verbunden",
  "linear.toast.connectedOrganization":
    "Issues von {organization} erscheinen jetzt auf der Issues-Seite.",
  "linear.toast.connectedDescription": "Linear-Issues erscheinen jetzt auf der Issues-Seite.",
  "linear.toast.notSaved": "Linear-Key nicht gespeichert",
  "linear.toast.notAccepted": "Linear hat den Key nicht akzeptiert.",
  "linear.toast.notRemoved": "Linear-Key nicht entfernt",
  "linear.toast.notChanged": "Der Key wurde nicht geändert.",
} as const satisfies TranslationCatalog<typeof settingsAgentControlMessages.source>;
