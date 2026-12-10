/**
 * German for Settings → Chat & composer. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsChatMessages } from "../en/settingsChat.ts";

export default {
  "send.title": "Tastenkürzel zum Senden",
  "send.description":
    "Wann Enter eine Nachricht sendet und wann es eine neue Zeile einfügt. Umschalt+Enter fügt immer eine neue Zeile ein.",
  "send.enter": "Enter",
  "send.modEnterMultiline": "{key} bei mehrzeiligen Prompts",
  "send.modEnter": "Immer {key}",

  "composer.title": "Steuerung des Eingabefelds",
  "followUp.title": "Nachrichten während eines laufenden Turns",
  "followUp.description":
    "„Einreihen“ wartet, bis der Turn fertig ist. „Lenken“ gibt die Nachricht in den laufenden Turn, wenn der Anbieter das unterstützt. {key} macht das Gegenteil.",
  "followUp.queue": "Einreihen",
  "followUp.steer": "Lenken",
  "resumeReview.title": "Große Claude-Fortsetzungen prüfen",
  "resumeReview.description":
    "Bevor ein Senden eine große, ruhende Claude-Unterhaltung fortsetzt, fragen, ob mit vollem Kontext weitergemacht oder zuerst komprimiert werden soll. Gilt für dieses Gerät.",
  "wideLabels.title": "Breite Beschriftungen im Eingabefeld einklappen",
  "wideLabels.description":
    "Lange Modus-Beschriftungen im Eingabefeld nur beim Überfahren oder Fokussieren zeigen.",
  "buildMode.title": "Immer den Build-Modus verwenden",
  "buildMode.description":
    "Die Modusauswahl im Eingabefeld ausblenden und jeden Turn im Build-Modus senden.",

  "responses.title": "Antworten",
  "streaming.name": "Antwort-Streaming",
  "streaming.paragraph": "Absätze",
  "streaming.turn": "Ganze Nachrichten",
  "streaming.token": "Token für Token (veraltet)",
  "streaming.tokenShort": "Token für Token",
  "streaming.paragraphDescription":
    "Jeder Absatz und jeder Codeblock erscheint, sobald er fertig ist.",
  "streaming.turnDescription":
    "Jede Nachricht erscheint, sobald der Agent sie fertig geschrieben hat.",
  "streaming.tokenDescription":
    "Der Text erscheint Token für Token. Langsamer, und lange Antworten sind schwerer zu verfolgen.",
  "streaming.unsupportedDescription":
    "Wie der Text des Assistenten erscheint, während eine Antwort gestreamt wird.",
  "streaming.unsupportedStatus":
    "Dieses Gerät unterstützt keine Streaming-Modi. Aktualisiere es, um diese Einstellung zu ändern.",
  "streaming.confirmToken":
    "Token für Token streamen?\nDas ist deutlich langsamer als das Streaming in Absätzen und macht lange Antworten schwerer zu verfolgen. Dieser Modus existiert nur aus Kompatibilitätsgründen.",
  "node.setByNode": "Vom Gerät festgelegt",

  "suggestions.title": "Vorschläge",
  "suggestions.name": "Nächsten Prompt vorschlagen",
  "suggestions.description":
    "Nach einem Turn von Claude oder Codex die Nachricht, die du wahrscheinlich als Nächstes sendest, im leeren Eingabefeld zeigen. Tab übernimmt sie, Escape blendet sie aus. Jeder Vorschlag ist eine zusätzliche, gecachte Anfrage in deinem Tarif. Codex braucht 0.165 oder neuer; offene Claude-Chats übernehmen eine Änderung, wenn ihre Sitzung neu startet.",
  "suggestions.unsupportedStatus":
    "Dieses Gerät unterstützt keine Prompt-Vorschläge. Aktualisiere es, um diese Einstellung zu ändern.",

  "titles.title": "Titel",
  "titles.name": "Länge erzeugter Titel",
  "titles.description":
    "Wie viele Wörter ein erzeugter Thread-Titel höchstens hat. Einen Titel, den du selbst setzt, ändert Ryco nie.",
  "titles.unsupportedStatus":
    "Aktualisiere dieses Gerät, um die Länge erzeugter Titel festzulegen.",
  "titles.words": { one: "Bis zu {count} Wort", other: "Bis zu {count} Wörter" },

  "tabs.title": "Chat-Tabs",
  "tabs.description":
    "Geöffnete Chats wie in einem Browser als Tabs in der Chat-Kopfzeile behalten.",
  "tabs.label": "Geöffnete Chats als Tabs zeigen",

  "floatDevices.title": "Von Agents geöffnete Geräte schweben lassen",
  "floatDevices.description":
    "Einen Simulator, den ein Agent startet oder öffnet, in einem kleinen Fenster über dem Chat zeigen. Aus öffnet ihn als Tab im Workspace-Bereich.",
  "floatDevices.label": "Von Agents geöffnete Geräte über dem Chat schweben lassen",
  "voice.dictation": "Diktat",
  "voice.dictateWith": "Diktieren mit",
  "voice.dictationName": "das Diktat",
  "voice.source.deviceMac": "Apple Speech auf diesem Mac",
  "voice.source.device": "Auf diesem Gerät",
  "voice.source.browserService": "Spracherkennung des Browsers",
  "voice.source.cloud": "{provider} (Cloud)",
  "voice.source.off": "Aus",
  "voice.off": "Das Eingabefeld zeigt auf diesem Gerät keine Mikrofontaste.",
  "voice.device.unsupportedOs":
    "Apple Speech braucht macOS 26 oder neuer. Wähle unten einen Dienst, um auf diesem Mac zu diktieren.",
  "voice.device.unavailable":
    "Apple Speech ist in dieser App nicht verfügbar. Wähle unten einen Dienst, um hier zu diktieren.",
  "voice.device.mac":
    "Apple Speech schreibt auf diesem Mac mit; deine Stimme verlässt ihn nie. Beim ersten Einsatz einer Sprache wird eventuell ihr Modell geladen.",
  "voice.device.browser":
    "Dein Browser erkennt Sprache auf diesem Gerät; deine Stimme verlässt es nie. Beim ersten Einsatz einer Sprache wird eventuell ihr Modell geladen.",
  "voice.device.browserUnsupported":
    "Dieser Browser kann Sprache nicht auf dem Gerät erkennen. Wähle unten einen Dienst, um hier zu diktieren.",
  "voice.browserService":
    "Dein Browser schickt deine Stimme an die Spracherkennung seines Herstellers (Google bei Chrome und Edge, Apple bei Safari).",
  "voice.cloud":
    "Jede fertige Aufnahme geht von diesem Gerät an die Umgebung des Chats, die sie mit ihrem {variable} an {provider} schickt. Nur dieses Gerät ist dafür freigeschaltet; der Schlüssel verlässt die Umgebung nie.",
  "voice.key.unavailable":
    "Verbinde dich mit der Umgebung dieses Geräts, um ihren Schlüssel zu prüfen.",
  "voice.key.providerInstance": "Nutzt {variable} aus den Umgebungsvariablen eines Anbieters.",
  "voice.key.serverEnvironment": "Nutzt {variable} aus der Umgebung des Servers.",
  "voice.key.missing":
    "Kein {variable} in dieser Umgebung. Füge ihn unter Anbieter zu den Umgebungsvariablen eines Anbieters hinzu.",
  "voice.language": "Sprache",
  "voice.languageDescription":
    "Automatisch folgt auf dem Gerät den bevorzugten Sprachen deines Systems und lässt einen Cloud-Dienst die Sprache erkennen.",
  "voice.languageAuto": "Automatisch",
  "voice.languageLabel": "Sprache für das Diktat",
  "voice.openRouter.title": "OpenRouter-Modell",
  "voice.openRouter.description":
    "Ein Sprache-zu-Text-Modell auf OpenRouter, etwa openai/whisper-large-v3-turbo. Ryco fragt OpenRouter nach einer Route ohne Datenspeicherung.",
  "voice.openRouter.label": "Transkriptionsmodell auf OpenRouter",
  "voice.readAloud": "Vorlesen",
  "voice.voice": "Stimme",
  "voice.voiceDescription":
    "Antworten werden mit den Stimmen deines Systems vorgelesen. Online-Stimmen schicken den Text an den Hersteller des Browsers.",
  "voice.voiceDefault": "Systemstandard",
  "voice.voiceOption": "{name} ({lang})",
  "voice.voiceOptionOnline": "{name} ({lang}) · online",
  "voice.voiceLabel": "Stimme zum Vorlesen",
  "voice.speed": "Tempo",
  "voice.speedOption": "{rate}×",
  "voice.speedLabel": "Tempo beim Vorlesen",
  "voice.skipCode": "Code überspringen",
  "voice.skipCodeDescription": "Codeblöcke überspringen, statt sie vorzulesen.",
  "voice.skipCodeLabel": "Codeblöcke beim Vorlesen überspringen",
  "send.resetName": "Senden-Tastenkürzel",
  "followUp.resetName": "Verhalten bei Folgenachrichten",
  "resumeReview.resetName": "Prüfung großer Claude-Fortsetzungen",
  "wideLabels.resetName": "breite Beschriftungen im Eingabefeld",
  "buildMode.resetName": "dauerhafter Build-Modus",
  "floatDevices.resetName": "schwebende Geräte von Agents",
  "tabs.resetName": "Öffnen in Chat-Tabs",
  "suggestions.resetName": "Vorschlag für den nächsten Prompt",
  "streaming.resetName": "Antwort-Streaming",
  "titles.resetName": "Länge generierter Titel",
} as const satisfies TranslationCatalog<typeof settingsChatMessages.source>;
