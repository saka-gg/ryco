/**
 * German for connected apps: the Apps page, also in the desktop app's settings, and the page
 * where an app asks to be connected. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { hubAppsMessages } from "../en/hubApps.ts";

export default {
  "common.cancel": "Abbrechen",
  "common.tryAgain": "Erneut versuchen",
  "common.name": "Name",
  "common.nameMissing": "Gib dieser App einen Namen.",
  "common.accessToken": "Zugriffstoken",
  "common.listAnd": "{items} und {last}",

  "page.title": "Apps",
  "page.description":
    "Nutze Ryco von Claude, ChatGPT und anderen Assistenten aus. Du entscheidest, was jeder darf und wo.",
  "page.home": "Startseite",
  "page.connected": "Verbunden",
  "page.devices": "Geräte",
  "page.noDevices": "Noch keine Geräte. Füge eins hinzu und schalte verbundene Apps dafür ein.",
  "page.devicesNote":
    "Apps erreichen ein Gerät erst, wenn sein Besitzer sie dort eingeschaltet hat.",
  "page.loading": "Deine Apps werden geladen …",
  "page.stale": "Das ist vielleicht nicht aktuell. Der Hub hat gerade nicht geantwortet.",
  "page.failedTitle": "Deine Apps konnten nicht geladen werden",
  "page.failed": "Der Hub hat nicht geantwortet. Es hat sich nichts geändert.",
  "page.unsupportedTitle": "Dieser Hub unterstützt keine verbundenen Apps",
  "page.unsupported":
    "Wer ihn betreibt, kann sie mit einem Update hinzufügen. Deine Geräte und Threads funktionieren wie bisher.",

  "change.sessionEnded": "Deine Sitzung ist beendet. Melde dich wieder an.",
  "change.failed": "Der Hub konnte das nicht speichern. Versuche es gleich noch einmal.",
  "change.gone": "Diese App ist nicht mehr verbunden.",
  "change.tooManyTokens":
    "Gerade wurden zu viele Zugriffstokens erstellt. Versuche es später noch einmal.",

  "age.now": "gerade eben",
  "age.minutes": { one: "vor {count} Min.", other: "vor {count} Min." },
  "age.hours": { one: "vor {count} Std.", other: "vor {count} Std." },
  "age.days": { one: "vor {count} Tag", other: "vor {count} Tagen" },
  "used.never": "Noch nicht genutzt",
  "used.when": "Zuletzt genutzt {when}",

  "origin.unknown": "Unbekannte Website",
  "origin.ownComputer": "Auf einem deiner Computer",
  "expiry.signInAgain": "Neue Anmeldung nötig",
  "expiry.expired": "Abgelaufen",
  "expiry.never": "Läuft nie ab",
  "expiry.days": {
    one: "Läuft innerhalb eines Tages ab",
    other: "Läuft in {count} Tagen ab",
  },
  "expiry.daysUnlessUsed": {
    one: "Läuft ohne Nutzung innerhalb eines Tages ab",
    other: "Läuft ohne Nutzung in {count} Tagen ab",
  },

  "copy.copy": "Kopieren",
  "copy.copied": "Kopiert",
  "copy.address": "Adresse kopieren",
  "copy.command": "Befehl kopieren",
  "copy.token": "Zugriffstoken kopieren",
  "copy.configuration": "Konfiguration kopieren",

  "account.title": "Konto",
  "account.optional": "(optional)",
  "account.placeholder": "name@example.com",
  "account.change": "Ändern",
  "account.changeLabel": "Konto ändern",
  "account.show": "Konto anzeigen",
  "account.hide": "Konto verbergen",
  "account.showLabel": "Konto von {app} anzeigen",
  "account.hideLabel": "{account}. Konto von {app} verbergen",
  "account.id": "Konto-ID {reference}",
  "account.idExplained":
    "<name>Konto-ID </name><code>{reference}</code> steht immer für dasselbe Konto. Wessen Konto es ist, sagt sie nie.",

  "device.on": "Apps an",
  "device.off": "Apps aus",
  "device.offline": "Offline",
  "device.turningOn": "Wird eingeschaltet …",
  "device.update": "Aktualisiere Ryco auf {device}",
  "device.ownerOnly": "Nur der Besitzer kann das.",
  "device.openSettings": "Einstellungen des Geräts öffnen",
  "device.turnOn": "Einschalten",
  "device.turnOnLabel": "Einschalten: verbundene Apps auf {device}",
  "device.turningOnLabel": "Wird eingeschaltet: verbundene Apps auf {device}",
  "device.askTitle": "Dürfen verbundene Apps {device} nutzen?",
  "device.ask":
    "Sie können dort dann Agents starten, im Rahmen des Zugriffs, den du jeder von ihnen gegeben hast. Dieser Hub und der Anbieter der App können lesen, was übertragen wird.",
  "device.unreachable":
    "Keine Verbindung zu {device}. Prüfe, ob Ryco dort läuft, und versuche es noch einmal.",
  "device.notAllowed": "Du kannst die Einstellungen auf {device} nicht ändern.",
  "device.tooOld": "Aktualisiere Ryco auf {device}, um verbundene Apps dort zu nutzen.",
  "device.notSaved": "{device} hat die Änderung nicht gespeichert. Versuche es noch einmal.",

  "permission.projects:read.label": "Projekte sehen",
  "permission.projects:read.description":
    "Projektnamen sowie die Agents und Modelle, die jedes Gerät bietet.",
  "permission.threads:read.label": "Threads lesen",
  "permission.threads:read.description":
    "Deine Threads auflisten, lesen, durchsuchen und auf sie warten.",
  "permission.changes:read.label": "Codeänderungen lesen",
  "permission.changes:read.description": "Der Code, den ein Thread hinzugefügt oder entfernt hat.",
  "permission.threads:write.label": "Threads ausführen",
  "permission.threads:write.description":
    "Threads starten, stoppen, umbenennen und archivieren, Nachrichten senden.",
  "permission.queue:write.label": "Deine wartenden Nachrichten entfernen",
  "permission.queue:write.description":
    "Jede wartende Nachricht aus der Warteschlange eines Threads entfernen, auch deine. Ohne das nur die, die sie selbst eingereiht hat.",
  "permission.commands:run.label": "Befehle ausführen",
  "permission.commands:run.description":
    "Terminalbefehle im Ordner eines Threads ausführen, auf Geräten, die das in ihren eigenen Einstellungen erlauben. Der Befehl und seine Ausgabe laufen über den Hub und gehen an den Anbieter des Assistenten.",
  "permission.projects:write.label": "Projekte verwalten",
  "permission.projects:write.description":
    "Projekte hinzufügen und ihren Namen oder ihr Standardmodell ändern. Beim Hinzufügen wirst du immer auf dem Gerät gefragt.",

  "mode.approval-required.label": "Beaufsichtigt",
  "mode.approval-required.description": "Fragt vor Befehlen und Dateiänderungen.",
  "mode.auto-accept-edits.label": "Änderungen automatisch",
  "mode.auto-accept-edits.description":
    "Gibt Dateiänderungen automatisch frei und fragt vor anderen Aktionen.",
  "mode.auto.label": "Auto",
  "mode.auto.description": "Routineaktionen laufen ohne dich, vor riskanten wirst du gefragt.",
  "mode.full-access.label": "Vollzugriff",
  "mode.full-access.description": "Erlaubt Befehle und Änderungen ohne Rückfrage.",

  "access.permissions": "Was die App darf",
  "access.askedFor": "Die App bittet darum",
  "access.mode": "Threads laufen mit",
  "access.modeHint":
    "Das Höchste, was ein Thread ohne Rückfrage bei dir darf. Die App kann weniger verlangen.",
  "access.approval": "Freigabe",
  "access.approval.none": "Sofort ausführen",
  "access.approval.noneDescription": "Was die App anfragt, startet sofort.",
  "access.approval.device": "Mich zuerst fragen",
  "access.approval.deviceDescription":
    "Jede Änderung wartet, bis du sie auf dem Gerät oder auf der Startseite dieses Hubs freigibst.",
  "access.devices": "Geräte",
  "access.devices.all": "Alle Geräte, auch später hinzugefügte",
  "access.devices.picked": "Nur die, die ich auswähle",
  "access.devices.none":
    "Noch keine Geräte in diesem Konto. Apps können das erste nutzen, das du hinzufügst.",
  "access.deviceMode":
    "Dieses Gerät erlaubt höchstens „{mode}“, deshalb laufen Threads dort damit.",
  "access.deviceAsksFirst": "Dieses Gerät fragt dich vor jeder Änderung.",
  "access.noProjectsPicked":
    "Keine Projekte ausgewählt, deshalb kann die App dieses Gerät nicht nutzen.",
  "access.projects": "Projekte auf {device}",
  "access.projectsLabel": "Projekte auf {device}: {projects}",
  "access.projects.all": "Alle Projekte",
  "access.projects.count": {
    zero: "Keine Projekte",
    one: "{count} Projekt",
    other: "{count} Projekte",
  },
  "access.projects.picked": "Nur die, die ich auswähle",
  "access.projects.loading": "Projekte auf {device} werden geladen …",
  "access.projects.offline":
    "{device} ist offline, deshalb lassen sich seine Projekte gerade nicht auflisten. Du kannst sie später auswählen.",
  "access.projects.none": "Noch keine Projekte auf diesem Gerät.",
  "access.projects.gone": {
    one: "{count} ausgewähltes Projekt gibt es auf diesem Gerät nicht mehr.",
    other: "{count} ausgewählte Projekte gibt es auf diesem Gerät nicht mehr.",
  },
  "access.projects.removeGone": "Entfernen",
  "access.issue.permissions": "Erlaube mindestens eine Sache.",
  "access.issue.devices": "Wähle mindestens ein Gerät aus.",

  "summary.runsAndManages": "Führt Threads aus, verwaltet Projekte",
  "summary.runs": "Führt Threads aus",
  "summary.manages": "Verwaltet Projekte",
  "summary.reads": "Liest Threads",
  "summary.sees": "Sieht Projekte",
  "summary.nothing": "Kein Zugriff",
  "summary.asksFirst": "Fragt dich zuerst",
  "summary.allDevices": "Alle Geräte",
  "summary.noDevices": "Keine Geräte",
  "summary.someDevices": "{count} von {total} Geräten",

  "may.read": "Deine {things} lesen",
  "may.read.projects:read": "Projekte",
  "may.read.threads:read": "Threads",
  "may.read.changes:read": "Codeänderungen",
  "may.write.device": "Threads starten und Nachrichten senden, jeweils erst nach deiner Freigabe",
  "may.write.none": "Threads starten und Nachrichten senden, ohne dich zuerst zu fragen",
  "may.mode.approval-required":
    "Threads fragen dich, bevor sie Befehle ausführen oder Dateien ändern",
  "may.mode.auto-accept-edits":
    "Threads ändern Dateien selbstständig und fragen dich, bevor sie etwas anderes tun",
  "may.mode.auto": "Threads erledigen Routinedinge selbstständig und fragen dich vor riskanten",
  "may.mode.full-access":
    "Threads führen jeden Befehl aus und ändern jede Datei auf dem Gerät, ohne dich zu fragen",
  "may.queue":
    "Jede Nachricht entfernen, die in der Warteschlange eines Threads wartet, auch deine",
  "may.commands": "Terminalbefehle auf Geräten ausführen, die das erlauben, und ihre Ausgabe lesen",
  "may.manage":
    "Namen und Standardmodelle deiner Projekte ändern. Beim Hinzufügen wirst du immer gefragt",
  "may.allDevices": "Auf allen deinen Geräten, auch auf später hinzugefügten",
  "may.noDevices": "Auf keinem Gerät",
  "may.oneDevice": "Auf {device}",
  "may.someDevices": "Auf {count} von {total} Geräten",

  "setup.title": "App verbinden",
  "setup.description":
    "Füge diese Adresse einmal in einem Assistenten hinzu. Er erreicht damit jedes Gerät, das du erlaubst.",
  "setup.assistants": "Assistent",
  "setup.createToken": "Zugriffstoken erstellen",
  "setup.addTo": "Zu {app} hinzufügen",
  "setup.claude.open":
    "Öffne Claude. Diese Adresse ist schon eingetragen, du musst nur den Connector hinzufügen.",
  "setup.claude.connect":
    "Klicke dort auf „Connect“. Claude öffnet diesen Hub, wo du auswählst, was es darf.",
  "setup.claude.note":
    "Bei einem Firmentarif muss ein Admin eigene Connectors vielleicht erst erlauben.",
  "setup.chatgpt.open":
    "Öffne in ChatGPT „Plugins“, klicke auf + und wähle „Add custom MCP server“.",
  "setup.chatgpt.paste": "Füge diese Adresse ein und wähle OAuth.",
  "setup.chatgpt.signIn":
    "Melde dich an, wenn ChatGPT diesen Hub öffnet, und wähle aus, was es darf.",
  "setup.chatgpt.note":
    "Wenn du das nicht siehst, erlaubt dein Tarif oder dein Workspace vielleicht keine eigenen MCP-Server.",
  "setup.claudeCode.run": "Führe das in einem Terminal aus.",
  "setup.claudeCode.signIn": "Führe in Claude Code /mcp aus, wähle ryco und melde dich an.",
  "setup.codex.add": "Füge den Server in einem Terminal hinzu.",
  "setup.codex.signIn": "Melde dich dann an.",
  "setup.editor.open":
    "Öffne {app}. Der Server ist schon eingetragen, du musst ihn nur installieren.",
  "setup.editor.signIn":
    "Melde dich an, wenn {app} danach fragt. Dann öffnet sich dieser Hub, wo du auswählst, was es darf.",
  "setup.other": "Andere App",
  "setup.other.add": "Füge einen entfernten MCP-Server mit dieser Adresse hinzu.",
  "setup.other.oauth":
    "Wähle OAuth, wenn sie nach der Art der Anmeldung fragt. Eine Client-ID oder ein Secret brauchst du nicht.",
  "setup.other.signIn":
    "Melde dich an, wenn die App diesen Hub öffnet, und wähle aus, was sie darf.",
  "setup.token.create":
    "Für eine App, die sich nicht anmelden kann. Erstelle ein Token und wähle aus, was sie darf.",
  "setup.token.send": "Sende es als Authorization: Bearer an diese Adresse.",

  "app.signInEnded":
    "Diese App wurde lange nicht genutzt, deshalb ist ihre Anmeldung beendet. Verbinde sie in {app} noch einmal, um mit dem Zugriff unten weiterzumachen.",
  "app.accountHint": "Um deine Konten zu unterscheiden. Nur du siehst es.",
  "app.connectedOn": "Verbunden am {date}",
  "app.save": "Speichern",
  "app.saving": "Wird gespeichert",
  "app.disconnect": "Trennen",
  "app.disconnecting": "Wird getrennt …",
  "app.disconnectTitle": "{app} trennen?",
  "app.disconnectDescription":
    "Sie verliert sofort den Zugriff auf alle Geräte. Threads, die sie gestartet hat, laufen weiter, und du kannst sie später wieder verbinden.",

  "activity.title": "Letzte Aktivität",
  "activity.description": "Was sie in den letzten 30 Tagen angefragt hat. Nie, was darin stand.",
  "activity.failed": "Die Aktivität konnte nicht geladen werden.",
  "activity.none": "Noch nichts.",
  "activity.removedDevice": "Entferntes Gerät",
  "activity.showAll": "Alle {count} anzeigen",
  "activity.outcome.ok": "Erledigt",
  "activity.outcome.waiting": "Fragt dich",
  "activity.outcome.refused": "Abgelehnt",
  "activity.outcome.failed": "Fehler",
  "activity.tool.list_devices": "Geräte auflisten",
  "activity.tool.list_projects": "Projekte auflisten",
  "activity.tool.list_models": "Modelle auflisten",
  "activity.tool.list_threads": "Threads auflisten",
  "activity.tool.read_thread": "Thread lesen",
  "activity.tool.search_threads": "Threads durchsuchen",
  "activity.tool.wait_for_threads": "Auf Threads warten",
  "activity.tool.read_changes": "Codeänderungen lesen",
  "activity.tool.start_thread": "Thread starten",
  "activity.tool.send_message": "Nachricht senden",
  "activity.tool.stop_thread": "Thread stoppen",
  "activity.tool.update_thread": "Thread ändern",
  "activity.tool.clear_queue": "Wartende Nachrichten entfernen",
  "activity.tool.run_command": "Befehl ausführen",
  "activity.tool.read_command": "Ausgabe eines Befehls lesen",
  "activity.tool.stop_command": "Befehl stoppen",
  "activity.tool.check_request": "Anfrage prüfen",
  "activity.tool.add_project": "Projekt hinzufügen",
  "activity.tool.update_project": "Projekt ändern",

  "token.title": "Zugriffstoken erstellen",
  "token.description":
    "Für eine App, die sich nicht anmelden kann. Wer das Token hat, kann tun, was du hier erlaubst.",
  "token.namePlaceholder": "Hausautomation",
  "token.worksFor": "Gültig",
  "token.worksFor.30": "30 Tage",
  "token.worksFor.90": "90 Tage",
  "token.worksFor.365": "1 Jahr",
  "token.worksFor.never": "Bis ich es trenne",
  "token.thisApp": "dieser App",
  "token.accountHint":
    "Welches Konto oder welcher Rechner es nutzt, um Tokens zu unterscheiden. Nur du siehst es.",
  "token.create": "Token erstellen",
  "token.creating": "Token wird erstellt",
  "token.copyTitle": "Kopiere dein Zugriffstoken",
  "token.copyDescription":
    "Es wird nur dieses eine Mal angezeigt. Bewahre es wie ein Passwort auf.",
  "token.warning":
    "Jeder mit diesem Token kann deine Geräte im Rahmen des gewählten Zugriffs erreichen. Gelangt es in fremde Hände, trenne es auf dieser Seite.",
  "token.configuration": "Konfiguration",
  "token.configurationDescription":
    "Für Apps, die eine mcpServers-Datei lesen. Andere brauchen die Adresse und den Header.",
  "token.done": "Fertig",

  "connect.failedTitle": "Diese Anmeldung konnte nicht geladen werden",
  "connect.failed": "Der Hub hat nicht geantwortet. Es wurde nichts verbunden.",
  "connect.loading": "Die Anfrage der App wird geladen …",
  "connect.endedTitle": "Diese Anmeldeanfrage ist beendet",
  "connect.ended":
    "Sie ist abgelaufen oder wurde schon beantwortet. Geh zurück zur App und verbinde sie noch einmal.",
  "connect.seeApps": "Deine Apps ansehen",
  "connect.title": "{app} mit deinem Ryco verbinden?",
  "connect.titleAgain": "{app} wieder verbinden?",
  "connect.verified": "Bestätigt als <strong>{host}</strong>",
  "connect.verifiedStop": "Bestätigt als <strong>{host}</strong>.",
  "connect.returnsTo": "Geht zurück an <strong>{app}</strong>",
  "connect.returnsTo.cursor": "die Cursor-App auf diesem Computer",
  "connect.returnsTo.local": "eine App auf diesem Computer",
  "connect.unnamed.cursor": "Die Cursor-App auf diesem Computer",
  "connect.unnamed.local": "Eine App auf diesem Computer",
  "connect.warning.local":
    "Diese App läuft auf deinem Computer. Fahre nur fort, wenn du das gerade selbst gestartet hast.",
  "connect.warning.unverified":
    "Ryco kann den Namen dieser App nicht bestätigen. Fahre nur fort, wenn du {host} vertraust und das gerade selbst gestartet hast.",
  "connect.may": "{app} darf",
  "connect.readable": "Dieser Hub und {app} können lesen, was {app} anfragt und zurückbekommt.",
  "connect.showDetails": "Ändern, was die App darf",
  "connect.hideDetails": "Details ausblenden",
  "connect.listName": "Name in deiner Liste",
  "connect.accountTitle": "Konto bei {app}",
  "connect.accountHint": "{app} sagt Ryco nicht, wessen Konto es ist. Nur du siehst das.",
  "connect.errorTitle": "Nicht verbunden",
  "connect.errorEnded":
    "Diese Anfrage ist abgelaufen oder wurde schon beantwortet. Geh zurück zur App und verbinde sie noch einmal.",
  "connect.error": "Der Hub konnte der App nicht antworten. Versuche es gleich noch einmal.",
  "connect.connect": "Verbinden",
  "connect.connecting": "Wird verbunden",
  "connect.changeLater": "Unter „Apps“ kannst du das jederzeit ändern oder die App trennen.",
  "connect.readyNow": "Jetzt bereit: {devices}.",
  "connect.offlineNow": {
    one: "{devices} ist offline.",
    other: "{devices} sind offline.",
  },
  "connect.outdated": "Aktualisiere Ryco auf {devices}, um es dort zu nutzen.",
  "connect.noDeviceTitle": "Noch kein Gerät nimmt Apps an",
  "connect.noDevice":
    "Du kannst jetzt verbinden, aber die App kann nichts tun, bis eines davon Apps annimmt.",
  "connect.noDeviceAtAll":
    "Füge diesem Konto zuerst ein Gerät hinzu. Die App kann es nutzen, sobald verbundene Apps dort eingeschaltet sind.",
  "connect.signedInAs": "<label>Angemeldet als </label><strong>{account}</strong>",
  "connect.notYou": "Nicht du?",
  "connect.done": "{app} ist verbunden",
  "connect.cancelled": "Nicht verbunden",
  "connect.redirectRefused":
    "Ryco hat die Adresse nicht geöffnet, zu der die App zurückkehren wollte. Du kannst diese Seite schließen.",
  "connect.takingBack": "Du kommst zurück zu {app} …",
  "connect.goingBack": "Zurück zu {app} …",
  "connect.turnOnFirst":
    "Schalte verbundene Apps auf der Startseite deines Hubs für ein Gerät ein, bevor du sie nutzt.",
  "connect.openRyco": "Ryco öffnen",
  "connect.backTo": "Zurück zu {app}",
  "connect.nothingConnected": "Es wurde nichts verbunden.",
} as const satisfies TranslationCatalog<typeof hubAppsMessages.source>;
