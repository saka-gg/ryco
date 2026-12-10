/**
 * German for Einstellungen → Updates und Info. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsUpdatesMessages } from "../en/settingsUpdates.ts";

export default {
  "toolbar.check": "Nach Updates suchen",
  "toolbar.checking": "Sucht …",
  "toolbar.updateAll": "Alle aktualisieren",
  "toolbar.updating": "Aktualisiert …",
  "toolbar.progress": "Aktualisiert · {done} von {total} fertig",
  "outcome.dismiss": "Ausblenden",

  "devices.title": "Geräte",
  "devices.emptyTitle": "Keine Geräte verbunden",
  "devices.emptyDescription":
    "Geräte, mit denen sich diese App verbindet, erscheinen hier mit ihren Updates.",
  "device.update": "Aktualisieren",
  "device.updateLabel": "{device} aktualisieren",

  "automatic.title": "Automatisch aktualisieren",
  "automatic.description":
    "Installiert Updates der Anbieter-CLIs selbstständig, sobald Ryco 2 Minuten lang niemand benutzt hat und kein Agent auf diesem Computer arbeitet. Nur Versionen, die dieses Ryco-Release geprüft hat und als unterstützt einstuft, frühestens 2 Tage nach ihrem Release und eine nach der anderen. Ein CLI-Dienst-Gerät, das mit npm oder pnpm installiert wurde, aktualisiert auch Ryco selbst, 2 Tage nach einem Release, und startet erst neu, wenn es 5 Minuten lang niemand benutzt hat und kein Agent, Terminal-Befehl, Klon oder Aufräumvorgang läuft. Andere Updates warten weiter auf dich.",
  "automatic.checksOff": "Wirkt nur auf Geräten, deren Update-Prüfung für Anbieter an ist.",
  "automatic.unknownSetting": "Aktualisiere dieses Gerät, um Updates automatisch zu installieren.",
  "automatic.thisNode": "Dieses Gerät",
  "automatic.deviceNote": "{device}: {note}",
  "automatic.desktopNote.installOnQuit":
    "Diese Desktop-App lädt außerdem ihre eigenen Updates im Hintergrund herunter und installiert eines, wenn du sie beendest. Sie startet nie von selbst neu.",
  "automatic.desktopNote.restart":
    "Diese Desktop-App lädt außerdem ihre eigenen Updates im Hintergrund herunter. Eines wird erst installiert, wenn du „Neu starten“ wählst.",

  "track.nightly.label": "Nightly",
  "track.nightly.description":
    "Ryco Nightly folgt den Nightly-Builds. Es ist eine eigene App mit eigenen Daten, daher bleibt dein stabiler Arbeitsbereich in Ryco unberührt.",
  "track.stable.label": "Stabil",
  "track.stableFromNightly.description":
    "Nightly-Builds gibt es jetzt als eigene App, Ryco Nightly. Diese Kopie wechselt zum nächsten stabilen Release, sobald es erscheint.",
  "track.stable.description":
    "Ryco folgt den stabilen Releases. Nightly-Builds gibt es als eigene App, Ryco Nightly, mit eigenen Daten.",

  "nightly.description": "Ryco Nightly ist der Nightly-Build als eigene App.",
  "nightly.copyConfirmation":
    "Die Chats und Einstellungen von Ryco Nightly werden beim Start durch eine Kopie der Daten von Ryco ersetzt. Ryco bleibt, wie es ist. Die Geräte-Identität und die Sitzungen von Ryco werden nicht kopiert; Zeitpläne und Chat-Ziele werden pausiert übernommen.",
  "nightly.checkFailed": "Ryco Nightly konnte nicht geprüft werden.",
  "nightly.actionFailed": "Das hat nicht funktioniert.",
  "nightly.isNightly": "Das ist Ryco Nightly, mit eigenen Daten neben denen von Ryco.",
  "nightly.copied":
    "Die Daten von Ryco wurden am {date} übernommen. Ryco selbst wurde nicht verändert.",
  "nightly.copyFailed": "Die letzte Kopie der Daten von Ryco ist nicht erfolgt: {error}",
  "nightly.copyFailedUnknown":
    "Die letzte Kopie der Daten von Ryco ist nicht erfolgt: Sie ist fehlgeschlagen.",
  "nightly.notInstalled":
    "Probiere Nightly-Builds als eigene App aus, Ryco Nightly, mit eigenen Daten. Ryco bleibt, wie es ist.",
  "nightly.running":
    "Ryco Nightly ist geöffnet. Beende es, um es mit einer Kopie der Daten von Ryco zu starten.",
  "nightly.installed":
    "Öffne Ryco Nightly, wie es ist, oder starte es mit einer Kopie der Chats und Einstellungen von Ryco.",
  "nightly.switchBack": "Zurück zu Ryco wechseln",
  "nightly.stableMissing": "Ryco ist nicht im Ordner „Programme“.",
  "nightly.get": "Ryco Nightly holen",
  "nightly.open": "Ryco Nightly öffnen",
  "nightly.copyAndOpen": "Meine Daten kopieren und öffnen",

  "relaunch.failedTitle": "Ryco konnte nicht neu starten",
  "relaunch.failedDescription": "Deine gespeicherte Änderung gilt beim nächsten Start von Ryco.",
  "relaunch.unavailable": "Neustart der Desktop-App ist nicht verfügbar.",
  "relaunch.waitingTitle": "Ryco startet neu, sobald seine Agents fertig sind",
  "relaunch.waitingDescription": {
    one: "{count} Agent-Turn läuft noch. Deine Änderung ist gespeichert und gilt nach dem Neustart von Ryco; blende diese Meldung aus, um später selbst neu zu starten.",
    other:
      "{count} Agent-Turns laufen noch. Deine Änderung ist gespeichert und gilt nach dem Neustart von Ryco; blende diese Meldung aus, um später selbst neu zu starten.",
  },
  "relaunch.waitingDescriptionUnknown":
    "Möglicherweise laufen noch Agent-Turns. Deine Änderung ist gespeichert und gilt nach dem Neustart von Ryco; blende diese Meldung aus, um später selbst neu zu starten.",
  "relaunch.dialogTitle": "Neu starten, während Agents arbeiten?",
  "relaunch.dialogDescription": {
    one: "Auf diesem Computer läuft noch {count} Agent-Turn. Diese Änderung startet Ryco neu und stoppt ihn.",
    other:
      "Auf diesem Computer laufen noch {count} Agent-Turns. Diese Änderung startet Ryco neu und stoppt sie.",
  },
  "relaunch.dialogDescriptionUnknown":
    "Auf diesem Computer laufen möglicherweise noch Agent-Turns. Diese Änderung startet Ryco neu und stoppt sie.",
  "relaunch.cancel": "Abbrechen",
  "relaunch.afterFinish": "Neu starten, wenn sie fertig sind",
  "relaunch.now": "Jetzt neu starten",
  "relaunch.restarting": "Startet neu …",
  "about.title": "Info",
  "about.version": "Version",
  "about.currentVersion": "Aktuelle Version der App.",
  "about.updateAvailable": "Ein Update ist verfügbar.",
  "about.download": "Herunterladen",
  "about.install": "Installieren",
  "about.checking": "Sucht …",
  "about.downloading": "Lädt herunter …",
  "about.upToDate": "Aktuell",
  "about.checkForUpdates": "Nach Updates suchen",
  "about.linkFailed": "Link konnte nicht geöffnet werden",
  "about.linkFailedDescription": "Der externe Link ließ sich nicht öffnen.",
  "about.downloadFailed": "Update konnte nicht heruntergeladen werden",
  "about.downloadFailedDescription": "Der Download ist fehlgeschlagen.",
  "about.installFailed": "Update konnte nicht installiert werden",
  "about.installFailedDescription": "Die Installation ist fehlgeschlagen.",
  "about.checkFailed": "Suche nach Updates fehlgeschlagen",
  "about.checkUnavailable": "Automatische Updates gibt es in diesem Build nicht.",
  "about.checkFailedDescription": "Die Suche nach Updates ist fehlgeschlagen.",
  "about.updateTrack": "Update-Kanal",
  "about.thisApp": "Diese App",
  "whatsNew.title": "Neuigkeiten",
  "whatsNew.description": "Die Versionshinweise zu {app} {version} und früheren Versionen.",
  "whatsNew.open": "Versionshinweise",
  "whatsNew.afterUpdatesTitle": "Neuigkeiten nach Updates",
  "whatsNew.afterUpdatesDescription":
    "Die Versionshinweise zeigen, wenn Ryco nach einem Update zum ersten Mal startet.",
  "whatsNew.afterUpdatesLabel": "Neuigkeiten nach Updates zeigen",
  "providers.title": "Anbieter-Updates",
  "providers.name": "Anbieter auf Updates prüfen",
  "providers.description":
    "Installierte Anbieter-CLIs auf neuere Versionen prüfen. Schalte das aus, wenn du Anbieter mit Nix oder einem anderen Paketmanager installierst.",
  "providers.resetName": "Update-Prüfung der Anbieter",
  "whatsNew.afterUpdatesResetName": "Neuigkeiten nach Updates",
} as const satisfies TranslationCatalog<typeof settingsUpdatesMessages.source>;
