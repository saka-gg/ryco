/**
 * German for Einstellungen → Benachrichtigungen (Vorschau). Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsNotificationsMessages } from "../en/settingsNotifications.ts";

export default {
  "section.title": "Benachrichtigungen",
  "test.title": "Testbenachrichtigung",
  "test.description":
    "Zeigt das Design der Benachrichtigungen mit realistischen Beispielen. Es wird nichts gesendet oder geändert.",
  "test.sampleLabel": "Beispielbenachrichtigung",
  "test.showLabel": "Testbenachrichtigung zeigen",
  "test.show": "Zeigen",
  "stack.title": "Benachrichtigungsstapel",
  "stack.description":
    "Löst eine kurze Folge aus, um Stapeln, Hervorlugen und Aufklappen beim Überfahren zu sehen.",
  "stack.show": "Stapel zeigen",

  "preset.provider-update": "Anbieter-Update verfügbar",
  "preset.pr-checks-passed": "PR-Checks bestanden",
  "preset.git-push": "Git-Push mit Folgeaktion",
  "preset.git-failed": "Git-Aktion fehlgeschlagen",
  "preset.git-pull": "Git-Pull (Laden → Ergebnis)",
  "preset.slow-requests": "Langsame Anfragen (aufklappbar)",
  "preset.reconnected": "Verbindung wiederhergestellt",
  "preset.long-error": "Fehler mit langen Details",

  "sample.providerUpdate.title": "Update verfügbar: Claude Code v2.1.4",
  "sample.providerUpdate.description":
    "Installiere das Update jetzt oder sieh dir die Anbietereinstellungen an.",
  "sample.providerUpdate.update": "Aktualisieren",
  "sample.providerUpdate.settings": "Einstellungen",
  "sample.providerUpdate.updating": "Claude Code wird aktualisiert",
  "sample.providerUpdate.running": "Der Update-Befehl des Anbieters läuft.",
  "sample.providerUpdate.done": "Anbieter aktualisiert",
  "sample.providerUpdate.doneDescription": "Neue Sitzungen verwenden den aktualisierten Anbieter.",
  "sample.prChecks.title": "Checks für PR #{number} bestanden",
  "sample.prChecks.description": "Benachrichtigungen neu gestalten · {commit}",
  "sample.openPr": "PR öffnen",
  "sample.push.title": "Gepusht",
  "sample.push.description": {
    one: "{count} Commit nach {branch} gepusht.",
    other: "{count} Commits nach {branch} gepusht.",
  },
  "sample.gitFailed.title": "Aktion fehlgeschlagen",
  "sample.pull.loading": "Wird gepullt …",
  "sample.pull.title": "Gepullt",
  "sample.pull.description": "{branch} von {upstream} aktualisiert.",
  "sample.pull.failed": "Pull fehlgeschlagen",
  "sample.pull.failedDescription": "Fast-Forward war nicht möglich.",
  "sample.slow.title": "Einige Anfragen sind langsam",
  "sample.slow.description": {
    one: "{count} Anfrage wartet länger als {seconds} s.",
    other: "{count} Anfragen warten länger als {seconds} s.",
  },
  "sample.slow.expand": "Anfragen zeigen",
  "sample.slow.collapse": "Anfragen ausblenden",
  "sample.reconnected.title": "Wieder mit dem Ryco-Server verbunden",
  "sample.reconnected.description": "Verbindung um {time} wiederhergestellt.",
  "sample.crash.title": "Anbietersitzung abgestürzt",
  "sample.crash.description":
    "Die Anbietersitzung wurde beim Bearbeiten des Turns unerwartet mit Code {code} beendet. Letzte stderr-Ausgabe: {output} Starte die Sitzung neu oder verkleinere den angehängten Kontext und versuche es dann erneut.",
} as const satisfies TranslationCatalog<typeof settingsNotificationsMessages.source>;
