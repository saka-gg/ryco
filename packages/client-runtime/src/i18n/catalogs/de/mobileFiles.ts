/**
 * German for the phone app's file browser, file viewer and project screens. Machine-translated;
 * needs review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileFilesMessages } from "../en/mobileFiles.ts";

export default {
  "files.title": "Dateien",
  "files.search": "Datei suchen",
  "files.clearSearch": "Text löschen",
  "files.recent": "Zuletzt geöffnet",
  "files.all": "Alle Dateien",
  "files.collapseAll": "Alle Ordner schließen",
  "files.count": { one: "{count} Datei", other: "{count} Dateien" },
  "files.truncated":
    "Dieser Ordner hat mehr Dateien, als die Liste zeigt. Die Suche findet die übrigen.",
  "files.searchTruncated": "Es gibt weitere Treffer. Gib mehr vom Namen ein.",
  "files.noMatches": "Keine passenden Dateien",
  "files.noMatchesDetail": "Keine Datei und kein Ordner heißt „{query}“.",
  "files.empty": "Noch keine Dateien",
  "files.emptyDetail": "Was ein Chat in diesem Ordner anlegt, erscheint hier.",
  "files.noWorkspace": "Kein Ordner zum Anzeigen",
  "files.noWorkspaceDetail":
    "Dieser Chat oder dieses Projekt ist nicht mehr auf dem Rechner oder wird ausgeblendet, solange dein Bildschirm geteilt wird.",
  "files.offline": "Rechner nicht verbunden",
  "files.offlineDetail":
    "Die Dateien liegen auf dem Rechner. Sie erscheinen, sobald er wieder verbunden ist.",
  "files.offlineNotice": "Nicht verbunden. Das ist der letzte bekannte Stand.",
  "files.failed": "Die Dateien konnten nicht geladen werden",
  "files.fileFailed": "Diese Datei konnte nicht geladen werden",
  "files.refreshFailed": "Aktualisieren hat nicht geklappt. Das ist der letzte bekannte Stand.",
  "files.retry": "Erneut versuchen",
  "files.folder": "Ordner {name}",
  "files.file": "Datei {name}",
  "files.expanded": "offen",
  "files.collapsed": "geschlossen",
  "files.copyPath": "Pfad kopieren",
  "files.copied": "Pfad kopiert",
  "files.copyText": "Ganzen Text kopieren",
  "files.textCopied": "Text kopiert",
  "files.mention": "Im Chat erwähnen",
  "files.mentionNew": "In einem neuen Chat danach fragen",
  "files.share": "Teilen",
  "files.shareFailed": "Die Datei konnte nicht geteilt werden",
  "files.find": "In Datei suchen",
  "files.wrap": "Zeilen umbrechen",
  "files.raw": "Quelltext",
  "files.rendered": "Dargestellt",
  "files.more": "Mehr",
  "files.lines": { one: "{count} Zeile", other: "{count} Zeilen" },
  "files.emptyFile": "Leere Datei",
  "files.emptyFileDetail": "In dieser Datei steht nichts.",
  "files.tooLarge": "Zu groß zum Anzeigen",
  "files.tooLargeDetail": "Der Rechner sendet Dateien bis {size} an ein Telefon. Öffne diese dort.",
  "files.binary": "Keine Vorschau für diese Datei",
  "files.binaryDetail": "Sie ist weder Text noch Bild noch PDF. Öffne sie auf dem Rechner.",
  "files.missing": "Datei nicht gefunden",
  "files.missingDetail":
    "Vielleicht wurde sie verschoben oder gelöscht, seit die Liste geladen wurde.",
  "files.outside": "Außerhalb dieses Ordners",
  "files.outsideDetail": "Hier lassen sich nur Dateien im Ordner des Chats öffnen.",
  "files.imageUnreadable":
    "Dieses Bild kann das iPhone nicht darstellen. Öffne es auf dem Rechner.",
  "files.loop": "Dieser Link führt nirgendwohin",
  "files.loopDetail":
    "Er zeigt auf sich selbst. Korrigiere ihn auf dem Rechner und versuche es erneut.",
  "files.denied": "Kein Zugriff auf diese Datei",
  "files.deniedDetail":
    "Ryco darf sie auf dem Rechner nicht lesen. Ändere dort die Rechte und versuche es erneut.",
  "files.openDocument": "Dokument öffnen",
  "files.documentDetail": "Das Dokument öffnet sich in der Systemvorschau.",

  "projects.settings": "Projekteinstellungen",
  "projects.disconnected": "Dieser Rechner ist nicht mit diesem iPhone verbunden.",
  "projects.readOnly": "Auf {machine} hast du nur Lesezugriff.",
  "projects.connecting": "Verbindung zu {machine} wird hergestellt …",
  "projects.cached":
    "{machine} ist offline. Du siehst eine gespeicherte Kopie. Zum Bearbeiten brauchst du eine Verbindung.",
  "projects.reconnect": "{machine} ist offline. Verbinde den Rechner zum Bearbeiten erneut.",
  "projects.ownerOnly":
    "Nur der Eigentümer von {machine} kann die Vorgaben für neue Aufgaben und die Verknüpfung mit Jira und Bitbucket ändern.",
  "projects.counter": "{length} / {max}",
  "projects.root": "Projektordner",
  "projects.instructions": "Anweisungen für den Agenten",
  "projects.instructionsHint":
    "Auf diesem Rechner werden die Anweisungen an jede Eingabe für den Agenten in diesem Projekt angehängt.",
  "projects.changeRoot": "Ordner ändern",
  "projects.confirmFolder":
    "{next} statt {current} verwenden? Die Dateien bleiben an ihrem bisherigen Ort.",
  "projects.changed":
    "Diese Einstellung wurde auf dem Rechner geändert. Prüfe vor dem Speichern den aktuellen Wert.",
  "projects.tooLong": "Kürze die Anweisungen auf höchstens {max} Zeichen.",
  "projects.revert": "Zurücksetzen",
  "projects.unchanged": "Es gibt keine Änderungen zum Speichern.",

  "projects.title": "Projekt",
  "projects.newChat": "Neuer Chat hier",
  "projects.browseFiles": "Dateien ansehen",
  "projects.pullRequests": "Pull Requests",
  "projects.chats": "Chats",
  "projects.chatCount": { one: "{count} Chat", other: "{count} Chats" },
  "projects.working": { one: "{count} arbeitet", other: "{count} arbeiten" },
  "projects.noChats": "Noch keine Chats",
  "projects.noChatsDetail": "Starte einen, und er arbeitet in diesem Ordner.",
  "projects.gone": "Projekt nicht gefunden",
  "projects.goneDetail": "Es ist nicht mehr auf diesem Rechner.",
  "projects.offline": "Nicht verbunden. Das ist der letzte bekannte Stand.",
  "projects.offlineDetail": "Das Projekt erscheint, sobald {machine} verbunden ist.",
  "projects.copyPath": "Pfad kopieren",
  "projects.more": "Mehr",
  "projects.rename": "Umbenennen",
  "projects.renameSave": "Sichern",
  "projects.name": "Name",
  "projects.remove": "Projekt entfernen",
  "projects.removeTitle": "„{name}“ entfernen?",
  "projects.removeDetail":
    "Das Projekt wird auf {machine} aus Ryco entfernt. Dateien auf der Festplatte bleiben unberührt.",
  "projects.removeDetailChats": {
    one: "Das Projekt wird auf {machine} aus Ryco entfernt, und sein {count} Chat wird mit ihm gelöscht. Dateien auf der Festplatte bleiben unberührt.",
    other:
      "Das Projekt wird auf {machine} aus Ryco entfernt, und seine {count} Chats werden mit ihm gelöscht. Dateien auf der Festplatte bleiben unberührt.",
  },
  "projects.removeChanged":
    "Das Projekt hat einen neuen Chat, deshalb wurde nichts entfernt. Sieh ihn dir an und entferne das Projekt dann erneut.",
  "projects.cancel": "Abbrechen",
  "projects.notReady":
    "{machine} nimmt gerade keine Änderungen an. Versuche es erneut, sobald der Rechner verbunden ist.",
  "projects.failed": "Das hat nicht geklappt. Prüfe den Rechner und versuche es erneut.",
  "projects.nameRequired": "Gib einen Namen ein.",

  "projects.add": "Projekt hinzufügen",
  "projects.addMachine": "Rechner",
  "projects.addFolder": "Ordner",
  "projects.addAction": "„{name}“ hinzufügen",
  "projects.addIntro": "Wähle den Ordner mit deinem Code. Darin wird nichts geändert.",
  "projects.addUp": "Einen Ordner nach oben",
  "projects.addNoFolders": "Keine Ordner enthalten",
  "projects.addNoMatches": "Keine passenden Ordner",
  "projects.addFilter": "Ordner filtern",
  "projects.addTypePath": "Zu einem Ordner gehen",
  "projects.addGo": "Los",
  "projects.addNoMachine": "Kein Rechner verfügbar",
  "projects.addNoMachineDetail":
    "Verbinde einen Rechner, den dieses Telefon ändern darf, und komm dann zurück.",
  "projects.addBrowseFailed":
    "Dieser Ordner konnte nicht geöffnet werden. Prüfe den Pfad und versuche es erneut.",
  "projects.addInvalidPath": "Gib einen vollständigen Pfad ein, zum Beispiel ~/Code/app.",
  "projects.addChatFolder":
    "Dieser Ordner gehört zu einem Chat ohne Projekt. Mach diesen Chat in Rycos Desktop- oder Web-App zu einem Projekt.",
} as const satisfies TranslationCatalog<typeof mobileFilesMessages.source>;
