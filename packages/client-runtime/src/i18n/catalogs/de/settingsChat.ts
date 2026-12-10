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
} as const satisfies TranslationCatalog<typeof settingsChatMessages.source>;
