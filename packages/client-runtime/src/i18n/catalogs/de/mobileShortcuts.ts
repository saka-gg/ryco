/**
 * German for what leads into the phone app from outside. Machine-translated; needs review by a
 * fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileShortcutsMessages } from "../en/mobileShortcuts.ts";

export default {
  "share.goneTitle": "Nichts mehr zu teilen",
  "share.gone": "Der geteilte Inhalt ist nicht mehr auf diesem iPhone. Teile ihn noch einmal.",
  "share.waitsTitle": "Noch nicht hinzugefügt",
  "share.waits":
    "In dieser Nachricht ist kein Platz für weitere Dateien. Der geteilte Inhalt wird wieder angeboten, sobald du diesen Chat startest oder schließt.",
  "share.unreadable": "„{name}“ konnte nicht gelesen werden.",
  "chat.needsYou": "Braucht dich",
  "chat.failed": "Mit einem Fehler beendet",
  "chat.unnamed": "Ein Chat braucht dich",
  "chat.unnamedFailed": "Ein Chat wurde mit einem Fehler beendet",
} as const satisfies TranslationCatalog<typeof mobileShortcutsMessages.source>;
