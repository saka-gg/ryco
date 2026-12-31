/** German for finding text across files. Machine-translated, awaiting review. */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileFileSearchMessages } from "../en/mobileFileSearch.ts";

export default {
  title: "In Dateien suchen",
  caseSymbol: "Aa",
  wordSymbol: "ab",
  matchCase: "Groß- und Kleinschreibung beachten",
  wholeWord: "Ganzes Wort",
  clear: "Suche löschen",
  line: "Zeile {number}",
  searching: "Suche läuft …",
  matches: { one: "{count} Treffer", other: "{count} Treffer" },
  matchesMore: "{count}+ Treffer",
  tooShort: "Gib mindestens zwei Zeichen ein.",
  partial: "Nur ein Teil dieses Arbeitsbereichs wurde durchsucht.",
  capped: "Die ersten {count} Treffer werden angezeigt.",
  empty: "Keine Treffer",
  emptyDetail: "In diesem Arbeitsbereich gibt es keine Treffer für deine Suche.",
  more: "Weitere Treffer laden",
  keepSearching: "Weitersuchen",
  failed: "Die Dateien konnten nicht durchsucht werden.",
  pageFailed: "Weitere Treffer konnten nicht geladen werden.",
  cursor: "Die Suche kann nicht fortgesetzt werden. Versuche es erneut, um von vorn zu beginnen.",
  retry: "Erneut versuchen",
  retryHint: "{message} Tippe hier, um es erneut zu versuchen.",
  missing: "Dieser Arbeitsbereich ist nicht verfügbar.",
  offline: "Verbinde dich mit dem Rechner, um seine Dateien zu durchsuchen.",
  unsupported: "Suche in Dateien nicht verfügbar",
  unsupportedDetail:
    "Aktualisiere Ryco auf diesem Rechner, um Dateiinhalte vom Telefon aus zu durchsuchen.",
  invalid: "Diese Suche ist nicht mehr verfügbar. Versuche es erneut.",
} as const satisfies TranslationCatalog<typeof mobileFileSearchMessages.source>;
