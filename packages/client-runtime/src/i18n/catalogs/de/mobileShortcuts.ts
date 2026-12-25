/**
 * German for what leads into the phone app from outside. Machine-translated; needs review by a
 * fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileShortcutsMessages } from "../en/mobileShortcuts.ts";

export default {
  "share.goneTitle": "Nichts mehr zu teilen",
  "share.gone": "Der geteilte Inhalt ist nicht mehr auf diesem iPhone. Teile ihn noch einmal.",
  "chat.needsYou": "Braucht dich",
  "chat.failed": "Mit einem Fehler beendet",
} as const satisfies TranslationCatalog<typeof mobileShortcutsMessages.source>;
