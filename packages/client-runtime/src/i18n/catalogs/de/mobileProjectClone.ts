import type { TranslationCatalog } from "../../messages.ts";
import type { mobileProjectCloneMessages } from "../en/mobileProjectClone.ts";

export default {
  "add.folder": "Diesen Ordner hinzufügen",
  "add.clone": "Auf {machine} klonen",
  "add.copy": "Auswählen, was kopiert wird",
  "add.link": "Diesen Ordner verknüpfen",
  title: "Repository klonen",
  repository: "Repository",
  hint: "Gib eine HTTPS- oder SSH-URL ohne Passwort ein.",
  folder: "Ordner auf {machine}",
  choose: "In diesen Ordner klonen",
  cancel: "Abbrechen",
  starting: "Wird gestartet …",
  loading: "Projektordner wird gesucht …",
  missing: "Wähle einen Rechner zum Klonen aus.",
  unsupported: "Aktualisiere Ryco auf {machine}, um ein Repository zu klonen.",
  offline: "Verbinde {machine} erneut, um ein Repository zu klonen.",
  denied: "Du darfst auf {machine} keine Repositorys klonen.",
  invalid: "Prüfe die Repository-URL. Verwende HTTPS oder SSH ohne Zugangsdaten in der URL.",
  path: "Wähle einen anderen Zielordner.",
  changed: "Das Ziel hat sich geändert. Prüfe den Ordner und versuche es erneut.",
  busy: "Auf {machine} wird bereits ein Repository geklont.",
  failed:
    "Klonen auf {machine} konnte nicht bestätigt werden. Prüfe den Zielordner vor einem neuen Versuch.",
  tracking:
    "Der Rechner hat mit dem Klonen begonnen, aber der Fortschritt ist nicht verfügbar. Prüfe das Projekt auf {machine}.",
} as const satisfies TranslationCatalog<typeof mobileProjectCloneMessages.source>;
