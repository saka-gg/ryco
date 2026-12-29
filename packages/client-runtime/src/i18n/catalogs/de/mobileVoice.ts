/**
 * German for the phone app's voice features. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileVoiceMessages } from "../en/mobileVoice.ts";

export default {
  "read.start": "Vorlesen",
  "read.startLatest": "Letzte Antwort vorlesen",
  "read.stop": "Vorlesen beenden",
  "read.pause": "Vorlesen anhalten",
  "read.resume": "Weiter vorlesen",
  "read.title": "Wird vorgelesen",
  "read.paused": "Angehalten",
  "read.loading": "Antwort wird geladen …",
  "read.show": "Zeigt die Antwort, die vorgelesen wird",
  "read.speed": "Tempo",
  "read.failed": "Vorlesen nicht möglich",
  "read.failedDetail": "Dieses iPhone konnte die Antwort nicht vorlesen. Versuche es erneut.",
  "read.nothing": "In dieser Antwort gibt es nichts vorzulesen.",
  "read.noReply": "In diesem Chat gibt es noch keine fertige Antwort.",
  "read.gone": "Diese Nachricht ist nicht mehr im Chat.",
  "read.dictating": "Beende zuerst das Diktat.",

  "dictate.start": "Diktieren",
  "dictate.startHint": "Was du sagst, wird auf diesem iPhone in Text umgewandelt.",
  "dictate.preparing": "Wird vorbereitet …",
  "dictate.listening": "Hört zu",
  "dictate.finishing": "Wird abgeschlossen …",
  "dictate.finish": "Diktat beenden",
  "dictate.cancel": "Diktat abbrechen",
  "dictate.dismiss": "Schließen",
  "dictate.settings": "Einstellungen öffnen",
  "dictate.error.permission":
    "Erlaube Ryco in den Einstellungen Mikrofon und Spracherkennung, um zu diktieren. Deine Stimme bleibt auf diesem iPhone.",
  "dictate.error.microphone":
    "Das Mikrofon wird gerade benutzt oder ist nicht verfügbar. Versuche es gleich noch einmal.",
  "dictate.error.language":
    "Dieses iPhone kann diese Sprache nicht selbst erkennen. Wechsle die Tastatur oder füge die Sprache in den Einstellungen unter „Allgemein“ > „Tastatur“ > „Diktiersprachen“ hinzu.",
  "dictate.error.service":
    "Diktieren direkt auf dem Gerät ist auf diesem iPhone nicht verfügbar. Ryco sendet deine Stimme nie an einen Server.",
  "dictate.error.unknown":
    "Das Diktat wurde beendet. Was du bisher gesagt hast, bleibt erhalten. Versuche es erneut.",
} as const satisfies TranslationCatalog<typeof mobileVoiceMessages.source>;
