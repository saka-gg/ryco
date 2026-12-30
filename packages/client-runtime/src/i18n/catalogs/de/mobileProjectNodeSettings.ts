import type { TranslationCatalog } from "../../messages.ts";
import type { mobileProjectNodeSettingsMessages } from "../en/mobileProjectNodeSettings.ts";
export default {
  unavailable: "Verbinde dich als Eigentümer dieses Rechners, um die Einstellungen zu ändern.",
  retry: "Erneut versuchen",
  cancel: "Abbrechen",
  save: "Sichern",
  saving: "Wird gesichert …",
  stale: "Die Einstellungen haben sich geändert. Prüfe sie vor dem Sichern erneut.",
  "defaults.title": "Neue Aufgaben",
  "defaults.readFailed": "Die Vorgaben für dieses Projekt konnten nicht geladen werden.",
  "defaults.failed":
    "Die Vorgabe konnte nicht gesichert werden. Prüfe den aktuellen Wert und versuche es erneut.",
  "defaults.unsupported": "Aktualisiere Ryco auf diesem Rechner, um Aufgabenvorgaben zu ändern.",
  "defaults.source.project": "Für dieses Projekt festgelegt",
  "defaults.source.node": "Vom Rechner übernommen",
  "defaults.source.builtin": "Von Ryco übernommen",
  "defaults.reset": "Rechnervorgabe für „{setting}“ verwenden",
  "defaults.initialModelSelection": "Anbieter und Modell",
  "defaults.defaultThreadEnvMode": "Arbeitsort neuer Aufgaben",
  "defaults.defaultThreadEnvMode.detail":
    "Starte neue Aufgaben im Projektordner oder in einem neuen Worktree.",
  "defaults.defaultThreadEnvMode.local": "Lokal",
  "defaults.defaultThreadEnvMode.worktree": "Neuer Worktree",
  "defaults.worktreeBranchPrefix": "Präfix für Worktree-Branches",
  "defaults.worktreeBranchPrefix.detail":
    "Git-Namensraum für neue Branches. Lass das Feld für Branches ohne Präfix leer. Vorhandene Branches behalten ihren Namen.",
  "defaults.noPrefix": "Kein Präfix",
  "defaults.runSetupScript": "Worktree-Einrichtung",
  "defaults.runSetupScript.detail":
    "Führe das Einrichtungsskript des Projekts aus, sobald ein Worktree erstellt wurde.",
  "defaults.runSetupScript.true": "Einrichtung ausführen",
  "defaults.runSetupScript.false": "Einrichtung überspringen",
  "defaults.worktreeBranchChangeTypes": "Generierte Branch-Namen",
  "defaults.worktreeBranchChangeTypes.detail":
    "Beginne generierte Branch-Namen mit der Art der Änderung (fix/ oder feat/) oder dem Branch-Präfix.",
  "defaults.worktreeBranchChangeTypes.true": "Nach Änderungsart",
  "defaults.worktreeBranchChangeTypes.false": "Nach Präfix",
  "defaults.pullRequestTemplates": "Pull-Request-Vorlage",
  "defaults.pullRequestTemplates.detail":
    "Nutze die Vorlage des Repositorys für generierte Pull-Request-Beschreibungen.",
  "defaults.pullRequestTemplates.true": "Vorlage verwenden",
  "defaults.pullRequestTemplates.false": "Ohne Vorlage",
  "defaults.worktreeDependencyReuse": "Worktree-Abhängigkeiten",
  "defaults.worktreeDependencyReuse.detail":
    "Verwende unter macOS installierte Abhängigkeiten in neuen Worktrees erneut, wenn die Lockdateien übereinstimmen. Bun und pnpm installieren sie selbst.",
  "defaults.worktreeDependencyReuse.true": "Installierte übernehmen",
  "defaults.worktreeDependencyReuse.false": "Neu installieren",
  "submodules.update": "Rechner aktualisieren",
  "submodules.inherit":
    "Vom Rechner übernommen. Die Repository-Konfiguration kann diese Vorgabe überschreiben.",
  "models.search": "Modelle suchen",
  "models.legacy": "Ältere Modelle",
  "models.hideLegacy": "Ältere Modelle ausblenden",
  "models.empty": "Keine passenden Modelle.",
  "models.on": "Ein",
  "models.off": "Aus",
  "link.title": "Jira und Bitbucket",
  "link.failed": "Die Projektverknüpfung konnte nicht gesichert werden.",
  "link.readFailed": "Die Jira- und Bitbucket-Verknüpfung konnte nicht geladen werden.",
  "link.noConnections":
    "Keine Atlassian-Verbindung auf {machine}. Verbinde Jira oder Bitbucket in der Desktop-App unter Einstellungen → Versionsverwaltung.",
  "link.jira": "Jira",
  "link.jiraDetail":
    "Vorgänge aus diesen Projekten werden mit Worktrees verknüpft und für intelligente Links genutzt.",
  "link.keysHint": "WEB, API",
  "link.bitbucket": "Bitbucket",
  "link.bitbucketDetail": "Wähle aus, woher Pull Requests und Builds stammen.",
  "link.advanced": "Vorlagen und Links",
  "link.hideAdvanced": "Vorlagen und Links ausblenden",
  "link.templatesHint": "In Vorlagen kannst du {key}, {summary} und {slug} verwenden.",
  "link.invalid": "Gib Vorlagen für Branch, Commit und Pull Request ein.",
  "link.smartLinks": "Intelligente Links",
  "link.smartDetail": "Verknüpfe Jira-Schlüssel in Branches, Commits und Pull Requests.",
  "link.attach": "Vorgänge verknüpfen",
  "link.attachDetail": "Verknüpfe zugehörige Vorgänge mit neuen Worktrees und Aufgaben.",
  "link.footer":
    "Die Zuordnung gilt für dieses Projekt. Zugangsdaten verwaltest du in den Einstellungen der Desktop-App.",
  "link.unlinkTitle": "Jira-Verknüpfung aufheben?",
  "link.unlinkDetail":
    "Neue Vorgänge werden nicht mehr mit diesem Projekt verknüpft. Die Bitbucket-Zuordnung und Vorlagen bleiben erhalten.",
  "link.unlinkConfirm": "Verknüpfung aufheben",
} as const satisfies TranslationCatalog<typeof mobileProjectNodeSettingsMessages.source>;
