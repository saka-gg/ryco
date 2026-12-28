/**
 * German for temporäre Chats: starten, wann und wodurch sie gelöscht werden, behalten, was bleibt.
 * Machine-translated; needs review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES
 * until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { temporaryChatMessages } from "../en/temporaryChat.ts";

export default {
  title: "Temporärer Chat",
  "pill.off": "Temporär",
  "pill.offHint": "Einen Chat beginnen, der sich selbst löscht",
  "pill.hint": "{status}. Rechtsklick, um zu wählen, wann.",
  "pill.label": "Temporärer Chat: {status}",

  "span.seconds": { one: "{count} Sekunde", other: "{count} Sekunden" },
  "span.minutes": { one: "{count} Minute", other: "{count} Minuten" },
  "span.hours": { one: "{count} Stunde", other: "{count} Stunden" },
  "span.days": { one: "{count} Tag", other: "{count} Tagen" },

  "rule.after": "nach {span} ohne Aktivität",
  "rule.onClose": "beim Schließen",
  "rule.onSettle": "beim Erledigen",
  "rule.or": "{first} oder {second}",
  "rule.deleted": "Wird {when} gelöscht",
  "rule.manual": "Wird nur von dir gelöscht",

  "status.due": "Wird in {span} gelöscht",
  "status.closed": "Geschlossen. Wird in {span} gelöscht",
  "status.now": "Wird gelöscht …",
  "status.working": "Bleibt, solange der Agent arbeitet",
  "status.waiting": "Bleibt, solange er auf deine Antwort wartet",
  "status.children": "Wird mit dem Chat gelöscht, der ihn gestartet hat",

  "panel.settingsTitle": "Neue temporäre Chats",
  "panel.openTitle": "Temporärer Chat",
  "panel.description":
    "Sein Gerät löscht ihn endgültig, mit allem, was Ryco davon gespeichert hat. Was zuerst eintritt:",
  "panel.after": "Ohne Aktivität für",
  "panel.never": "Deswegen nie",
  "panel.custom": "Eigene Zeit …",
  "panel.customAmount": "Anzahl",
  "panel.customUnit": "Einheit",
  "panel.unit.minutes": "Minuten",
  "panel.unit.hours": "Stunden",
  "panel.unit.days": "Tage",
  "panel.onClose": "Wenn ich ihn schließe",
  "panel.onCloseDescription":
    "Zwei Minuten nachdem keine App ihn mehr zeigt, zehn, wenn die App selbst geschlossen wurde oder die Verbindung verlor.",
  "panel.onSettle": "Wenn ich ihn erledige",
  "panel.onSettleDescription": "Ein paar Sekunden lang kannst du es rückgängig machen.",
  "panel.manual": "Nichts löscht ihn von selbst. Das machst du in seinem Menü.",
  "panel.staysTitle": "Was bleibt",
  "panel.stays":
    "Dateien, Commits und Branches des Agents, Nutzungssummen ohne Text und Datenbank-Sicherungen, die Ryco gemacht hat, während es den Chat gab.",
  "panel.staysProvider":
    "{provider} behält vielleicht, was dorthin gesendet wurde, nach eigenen Bedingungen. Seine Dateien auf dem Gerät werden gelöscht.",
  "panel.staysProviderCopy":
    "{provider} behält auf dem Gerät eine eigene Kopie des Gesprächs. Ryco kann sie nicht löschen.",
  "panel.default": "Neue temporäre Chats so beginnen",

  "keep.action": "Diesen Chat behalten",
  "keep.short": "Behalten",
  "keep.failed": "Der Chat ließ sich nicht behalten",
  "change.failed": "Die Regel ließ sich nicht ändern",
  error: "Sein Gerät hat es nicht angenommen. Versuche es noch einmal.",
} as const satisfies TranslationCatalog<typeof temporaryChatMessages.source>;
