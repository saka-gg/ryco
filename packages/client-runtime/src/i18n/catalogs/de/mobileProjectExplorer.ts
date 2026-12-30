import type { TranslationCatalog } from "../../messages.ts";
import type { mobileProjectExplorerMessages } from "../en/mobileProjectExplorer.ts";

export default {
  title: "Projekt",
  issues: "Issues",
  actions: "Actions",
  jira: "Jira",
  show: "Issues, Actions und Vorgänge",
  gone: "Dieser Rechner hat das Projekt noch nicht bereitgestellt.",
  offline: "Verbinde den Rechner erneut, um dieses Projekt zu sehen.",
  denied: "Auf diesem Rechner hast du keinen Zugriff auf diesen Bereich.",
  stale:
    "Das Projekt oder die Verbindung hat sich geändert. Aktualisiere die Ansicht und versuche es erneut.",
  changed:
    "Die Änderung konnte nicht bestätigt werden. Aktualisiere die Ansicht vor einem neuen Versuch.",
  other: "Eine andere Änderung läuft gerade.",
  failure: "Dieser Bereich konnte nicht geladen werden. Versuche es erneut.",
  unsupported: "Der Anbieter dieses Repositorys unterstützt diesen Bereich nicht.",
  repository: "Für dieses Projekt wurde kein Repository-Anbieter erkannt.",
  retry: "Erneut versuchen",
  task: "Zu Aufgaben hinzufügen",
  taskHint: "Öffnet die Aufgabe zum Vorgang oder erstellt eine Aufgabe mit einem Link zum Vorgang.",
  notReady: "Verbinde den Rechner erneut, um Änderungen vorzunehmen. Lesen ist weiterhin möglich.",
  nodeOffline: "Rechner offline",
  reconnect: "Verbinde den Rechner erneut, um {what} zu lesen.",
  cantRead: "{what} konnte nicht geladen werden.",
  cantReadTitle: "{what} konnte nicht geladen werden",
  noRemote: "Kein Repository-Anbieter",
  noGithub: "Dieses Projekt hat kein GitHub-Remote. Daher ist {what} nicht verfügbar.",
  notAvailable: "Nicht verfügbar",
  reconnectChange: "Verbinde diesen Rechner erneut und versuche es noch einmal.",
} as const satisfies TranslationCatalog<typeof mobileProjectExplorerMessages.source>;
