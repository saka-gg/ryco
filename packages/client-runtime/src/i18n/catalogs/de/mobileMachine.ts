/**
 * German for the phone app's machine settings screens. Machine-translated; needs review by a
 * fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileMachineMessages } from "../en/mobileMachine.ts";

export default {
  "machine.loading": "Einstellungen werden geladen …",
  "machine.notConnected": "Nicht verbunden",
  "machine.notConnectedDetail": "Verbinde diesen Rechner, um seine Einstellungen zu sehen.",
  "machine.default": "Standard",
  "machine.none": "Keins",

  "work.writingStyle.default": "Standard",
  "work.writingStyle.defaultDescription": "Rycos eigener, knapper Stil.",
  "work.writingStyle.repository": "Wie das Repository",
  "work.writingStyle.repositoryDescription": "Folgt den letzten Commits des Repositorys.",
  "work.writingStyle.conventional": "Conventional Commits",
  "work.writingStyle.conventionalDescription": "type(scope): Zusammenfassung.",
  "work.chats.title": "Chats",
  "work.chats.footer":
    "Chats ohne Projekt bekommen hier einen Ordner. Leere Ordner werden nach der gewählten Zeit entfernt und kommen wieder, sobald ein Chat einen braucht.",
  "work.chats.folder": "Chat-Ordner",
  "work.chats.cleanup": "Leere Ordner entfernen",
  "work.chats.cleanupAfter": { one: "Nach {count} Tag", other: "Nach {count} Tagen" },
  "work.chats.cleanupNever": "Nie",
  "work.worktrees.title": "Worktrees",
  "work.worktrees.footer":
    "Wo neue Worktrees angelegt und wie ihre Branches benannt werden. Bestehende Checkouts behalten ihre Pfade.",
  "work.worktrees.root": "Worktree-Stammordner",
  "work.worktrees.prefix": "Branch-Präfix",
  "work.worktrees.prefixTooLong": "Höchstens {max} Zeichen.",
  "work.worktrees.prefixInvalid": "Kein gültiger Git-Branch-Name.",
  "work.worktrees.changeType": "Änderungsart im Branch-Namen",
  "work.worktrees.changeTypeDetail": "Benennt Branches wie ryco/fix/… oder ryco/feat/….",
  "work.git.title": "Commits & Pull Requests",
  "work.git.footer":
    "Anweisungen werden dem Prompt hinzugefügt, wann immer eine Commit-Nachricht oder ein Pull-Request-Text erzeugt wird, und haben Vorrang vor dem Stil.",
  "work.git.writingStyle": "Schreibstil",
  "work.git.commitMessages": "Commit-Nachrichten",
  "work.git.noInstructions": "Keine Anweisungen",
  "work.git.commitPlaceholder": "z. B. Beschreibe, was sich geändert hat, nicht Datei für Datei.",
  "work.git.pullRequests": "Pull Requests",
  "work.git.pullRequestPlaceholder":
    "z. B. Einfache Sprache; bei UI-Änderungen Vorher / Nachher ergänzen.",
  "work.git.templates": "Pull-Request-Vorlagen",
  "work.git.templatesDetail": "Erzeugte Beschreibungen aus der Vorlage des Repositorys füllen.",
  "work.responses.footer": "Wie Assistenztext jede App erreicht, während eine Antwort streamt.",
  "work.responses.showReplies": "Antworten zeigen",
  "work.limits.title": "Nutzungslimits",
  "work.limits.footer":
    "Limits gelten für das ganze Anbieterkonto. Jeder fortgesetzte Thread liest seine Unterhaltung neu, was bei langen Claude-Threads den Prompt-Cache zu vollen Eingabekosten neu aufbaut.",
  "work.limits.autoResume": "Nach dem Reset fortsetzen",
  "work.limits.autoResumeDetail":
    "Sendet „Continue where you left off.“ zur gemeldeten Reset-Zeit.",
  "work.limits.snooze": "Begrenzte Threads zurückstellen",
  "work.limits.snoozeDetail": "Blendet einen gestoppten Thread bis zur Reset-Zeit aus.",
  "work.limits.handOff": "Beim Limit Konto wechseln",
  "work.limits.handOffDetail":
    "Setzt einen gestoppten Thread auf einem anderen Konto desselben Anbieters fort, das noch Nutzung übrig hat. Nie bei einem anderen Anbieter.",
  "work.limits.avoid": "Neue Threads überspringen begrenzte Konten",
  "work.limits.avoidDetail":
    "Öffnet einen neuen Thread auf einem anderen Konto oder Anbieter, wenn sein Standardmodell keine Nutzung mehr hat.",
  "work.limits.usagePrices": "Nutzungspreise",
  "work.limits.usagePricesProvider": "Anbieterpreise",
  "work.limits.usagePricesCustom": { one: "{count} eigener", other: "{count} eigene" },

  "import.sourcePlaceholder": "Quelle wählen",
  "import.store": "Speicher",
  "import.storeUnavailable": "Keine aktivierte Instanz zum Fortsetzen",
  "import.search": "Suche",
  "import.searchPlaceholder": "Titel oder Projektordner",
  "import.conversations": "Unterhaltungen",
  "import.noProjects":
    "Füge auf diesem Rechner ein Projekt hinzu und komm dann zum Importieren hierher zurück.",
  "import.projectLabel": "Projekt",
  "import.agent": "Agent",
  "import.model": "Modell",
  "import.button.working": "Arbeitet …",
  "import.button.select": "Unterhaltungen auswählen",
  "import.button.run": {
    one: "{count} Unterhaltung importieren",
    other: "{count} Unterhaltungen importieren",
  },
} as const satisfies TranslationCatalog<typeof mobileMachineMessages.source>;
