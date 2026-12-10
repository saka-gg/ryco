/**
 * German for Einstellungen → Git & Pull Requests. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsSourceControlMessages } from "../en/settingsSourceControl.ts";

export default {
  "writing.section": "Texte für Commits und Pull Requests",
  "writing.style.title": "Schreibstil",
  "writing.style.description":
    "Wie erzeugte Commit-Nachrichten und Pull Requests geschrieben werden. Deine Anweisungen haben weiterhin Vorrang.",
  "writing.style.unsupported": "Aktualisiere dieses Gerät, um einen Schreibstil zu wählen.",
  "writing.style.inherit": "Nutzt den Geräte-Standard ({style}).",
  "writing.style.saveFailed":
    "Der Schreibstil konnte nicht gespeichert werden. Versuche es noch einmal.",
  "writing.style.option.repository.label": "Stil des Repositorys",
  "writing.style.option.repository.description":
    "Folgt dem Stil der letzten Commits und gemergten Pull Requests.",
  "writing.style.option.conventional.label": "Conventional Commits",
  "writing.style.option.conventional.description":
    "Commit-Betreffs und Pull-Request-Titel beginnen mit einem Typ wie feat oder fix.",
  "writing.style.option.default.label": "Standard",
  "writing.style.option.default.description":
    "Kurze Betreffs im Imperativ und Beschreibungen mit Summary und Testing.",
  "writing.commit.title": "Anweisungen für Commit-Nachrichten",
  "writing.commit.description":
    "Werden dem Prompt hinzugefügt, wann immer eine Commit-Nachricht erzeugt wird. Sie haben Vorrang vor dem Schreibstil.",
  "writing.commit.placeholder": "z. B. Beschreibe, was sich geändert hat, nicht Datei für Datei.",
  "writing.commit.resetLabel": "die Anweisungen für Commit-Nachrichten",
  "writing.pr.title": "Anweisungen für Pull Requests",
  "writing.pr.description":
    "Werden dem Prompt für erzeugte Pull-Request-Titel und -Beschreibungen hinzugefügt. Sie haben Vorrang vor dem Schreibstil.",
  "writing.pr.placeholder":
    "z. B. Schreibe einfach und verständlich und konzentriere dich auf das, was sich wirklich geändert hat. Wenn sich die Oberfläche geändert hat, füge einen Abschnitt Vorher / Nachher hinzu.",
  "writing.pr.resetLabel": "die Anweisungen für Pull Requests",
  "writing.templates.title": "Pull-Request-Vorlagen",
  "writing.templates.description":
    "Füllt erzeugte Pull-Request-Beschreibungen aus der Vorlage des Repositorys und bietet seine Vorlagen an, wenn du einen Pull Request öffnest.",
  "writing.templates.unsupported": "Aktualisiere dieses Gerät, um Pull-Request-Vorlagen zu nutzen.",
  "writing.templates.resetLabel": "die Pull-Request-Vorlagen",
  "writing.templates.ariaLabel": "Pull-Request-Vorlagen nutzen",
  "diff.title": "Diff-Anzeige",
  "diff.wrap.title": "Zeilenumbruch im Diff",
  "diff.wrap.description": "Legt fest, ob Zeilen umbrechen, wenn sich der Diff-Bereich öffnet.",
  "diff.wrap.resetLabel": "den Zeilenumbruch im Diff",
  "diff.wrap.ariaLabel": "Diff-Zeilen standardmäßig umbrechen",
  "diff.whitespace.title": "Leerzeichen-Änderungen ausblenden",
  "diff.whitespace.description":
    "Legt fest, ob der Diff-Bereich reine Leerzeichen-Änderungen standardmäßig ignoriert.",
  "diff.whitespace.resetLabel": "die Leerzeichen-Änderungen im Diff",
  "diff.whitespace.ariaLabel": "Leerzeichen-Änderungen standardmäßig ausblenden",
  "pr.section": "Git & Pull Requests",
  "pr.poll.title": "Git-Status des Remotes",
  "pr.poll.description":
    "Aktualisiert Remote-Branches und Pull-Request-Daten, solange ein Repository geöffnet ist.",
  "pr.poll.resetLabel": "die Git-Statusabfrage",
  "pr.poll.ariaLabel": "Abfrageintervall für den Git-Status",
  "pr.poll.option.0": "Aus",
  "pr.poll.option.10000": "10 Sekunden",
  "pr.poll.option.30000": "30 Sekunden",
  "pr.poll.option.60000": "1 Minute",
  "pr.poll.option.300000": "5 Minuten",
  "pr.refresh.title": "PR- und Workflow-Updates",
  "pr.refresh.description":
    "Steuert, wie Pull Requests und Workflows automatisch aktualisiert werden. Automatisch ist nach einem Push schnell und hört auf, sobald die Checks durch sind.",
  "pr.refresh.resetLabel": "die PR- und Workflow-Updates",
  "pr.refresh.ariaLabel": "Modus für PR- und Workflow-Updates",
  "pr.refresh.option.automatic": "Automatisch",
  "pr.refresh.option.reduced": "Reduziert",
  "pr.refresh.option.manual": "Manuell",
  "pr.links.title": "Pull-Request-Links im Chat",
  "pr.links.description":
    "Öffnet Pull Requests aus Repositorys in Ryco auf der Seite Pull Requests. Mit Cmd- oder Strg-Klick öffnet sich immer der Browser.",
  "pr.links.resetLabel": "die Pull-Request-Links",
  "pr.links.ariaLabel": "Wo Pull-Request-Links geöffnet werden",
  "pr.links.option.ryco": "Ryco",
  "pr.links.option.browser": "Browser",
  "diffStyle.title": "Diff-Stil",
  "diffStyle.description":
    "Wie Code-Änderungen im Diff-Viewer erscheinen. Du kannst auch in seiner Werkzeugleiste umschalten.",
  "diffStyle.optionLabel": "Diff-Stil {style}",
  "diffStyle.option.stacked.label": "Vereinheitlicht",
  "diffStyle.option.stacked.description":
    "Entfernte und hinzugefügte Zeilen gemeinsam in einer Spalte.",
  "diffStyle.option.split.label": "Geteilt",
  "diffStyle.option.split.description":
    "Vergleicht den ursprünglichen und den geänderten Code nebeneinander.",
} as const satisfies TranslationCatalog<typeof settingsSourceControlMessages.source>;
