/**
 * German for the sidebar's chrome. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { sidebarMessages } from "../en/sidebar.ts";

export default {
  "brand.goToThreads": "Zu den Threads",
  "brand.versionTooltip": "{name} {stage} · Version {version}",
  "header.statistics": "Statistiken",
  "header.openStatistics": "Statistiken öffnen",
  "header.settings": "Einstellungen",
  "header.back": "Zurück",
  "header.forward": "Vorwärts",
  "header.hideSidebar": "Seitenleiste ausblenden",
  "header.showSidebar": "Seitenleiste einblenden",
  "mode.showInbox": "Posteingang in der Seitenleiste zeigen",
  "mode.showProjects": "Projekte in der Seitenleiste zeigen",
  "mode.switchToInbox": "Zum Posteingang wechseln",
  "mode.switchToProjects": "Zu den Projekten wechseln",
  "newThread.label": "Neuer Thread",
  "newThread.needsProject": "Zuerst ein Projekt hinzufügen",
  "destination.tasks": "Aufgaben",
  "destination.kanbanNeedingYou": {
    one: "Kanban, {count} Aufgabe braucht dich",
    other: "Kanban, {count} Aufgaben brauchen dich",
  },
  "destination.issues": "Issues",
  "destination.pullRequests": "Pull Requests",
  "destination.kanban": "Kanban",
  "destination.projects": "Projekte",
  "destination.automations": "Automationen",
  "destination.automationsWaiting": {
    one: "Automationen, {count} Lauf wartet auf Freigabe",
    other: "Automationen, {count} Läufe warten auf Freigabe",
  },
  "account.label": "Konto: {handle}",
  "account.apps": "Verbundene Apps",
} as const satisfies TranslationCatalog<typeof sidebarMessages.source>;
