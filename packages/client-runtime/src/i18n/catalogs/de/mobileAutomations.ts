/**
 * German for the iPhone app's Automations screens. Machine-translated; needs review by a fluent
 * reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileAutomationsMessages } from "../en/mobileAutomations.ts";

export default {
  "title.list": "Automationen",
  "title.new": "Neue Automation",
  "title.edit": "Automation bearbeiten",
  "machines.title": "Automationen von",
  "projects.none": "Kein Projekt",

  "list.loading": "Automationen werden geladen …",
  "list.waiting": "Wartet auf dich",
  "list.due": "Fällig {when} · läuft ab in {left}",
  "list.dueNow": "Fällig {when} · läuft gerade ab",
  "list.approveRun": "Jetzt ausführen",
  "list.reject": "Ablehnen",
  "list.next": "Nächster Lauf: {when}",
  "list.nextSoon": "Nächster Lauf: {when}, {rel}",
  "list.webhook": "Wenn der Webhook aufgerufen wird",
  "list.webhookNext": "Wartet auf den nächsten Aufruf",
  "list.notActive": "Noch nicht aktiv",
  "list.lastRun": "Letzter Lauf {rel}: {status}",
  "list.noRuns": "Noch nicht gelaufen",
  "list.switch": "{title} ausführen",
  "list.saved": {
    one: "{machines} ist nicht verbunden. Du siehst den letzten bekannten Stand.",
    other: "{machines} sind nicht verbunden. Du siehst den letzten bekannten Stand.",
  },
  "list.unavailable":
    "Einige Automationen konnten nicht gelesen werden. Zieh nach unten, um es erneut zu versuchen.",

  "list.createFailed": "„{title}“ konnte nicht angelegt werden",
  "list.changeFailed": "Die Änderung an „{title}“ konnte nicht übernommen werden",

  "empty.title": "Arbeit nach Zeitplan",
  "empty.detail":
    "Eine Automation gibt einem Agenten zu festen Zeiten dieselbe Aufgabe, etwa ein Review an jedem Werktagmorgen. Du gibst jeden Lauf frei, bevor er startet.",
  "empty.new": "Neue Automation",
  "empty.offlineTitle": "Kein Rechner ist verbunden",
  "empty.offlineDetail":
    "Verbinde einen Rechner, um seine Automationen zu sehen und neue anzulegen.",
  "empty.offTitle": "Agent Control ist ausgeschaltet",
  "empty.offDetail":
    "Automationen brauchen es. Schalte Agent Control in den Einstellungen von {machines} ein.",
  "empty.machines": "Rechner öffnen",
  "empty.unavailableTitle": "Die Automationen konnten nicht gelesen werden",
  "empty.unavailableDetail":
    "Dein Rechner hat nicht geantwortet. Prüfe, ob er wach ist, und versuche es erneut.",
  "empty.retry": "Erneut versuchen",

  "reason.owner": "Nur der Eigentümer dieses Rechners kann seine Automationen ändern.",
  "reason.connect":
    "Stelle die Verbindung zu diesem Rechner wieder her, um seine Automationen zu ändern.",
  "reason.unknown": "Dieser Rechner ist nicht mehr gekoppelt.",
  "reason.decide": "Entscheide zuerst über die Änderung oben.",

  "words.at": "{every} um {time}",
  "words.zone": "{cadence}, Zeitzone {zone}",
  "words.once": "Einmal, {when}",
  "words.yourTime": "{when} deiner Zeit",

  "detail.missingTitle": "Automation nicht gefunden",
  "detail.missingDetail": "Vielleicht wurde sie auf einem anderen Gerät beendet.",
  "detail.awayTitle": "{machine} ist nicht verbunden",
  "detail.awayDetail": "Verbinde diesen Rechner, um die Automation zu sehen.",
  "detail.enabled": "Läuft nach Zeitplan",
  "detail.enabledWebhook": "Reagiert auf den Webhook",
  "detail.nextRun": "Nächster Lauf",
  "detail.firstRun": "Erster Lauf",
  "detail.lastRun": "Letzter Lauf",
  "detail.trigger": "Läuft, wenn",
  "detail.triggerWebhook": "ihr Webhook aufgerufen wird",
  "detail.lastCall": "Letzter Aufruf",
  "detail.noCalls": "Noch nicht aufgerufen",
  "detail.ends": "Endet",
  "detail.eachRun": "Jeder Lauf",
  "detail.runWaiting": "Ein Lauf wartet auf deine Freigabe",
  "detail.runDue": "Fällig {when}. Läuft in {left} ab.",
  "detail.runDueNow": "Fällig {when}. Läuft gleich ab.",
  "detail.runMissed": {
    one: "{count} verpasster Termin ist darin zusammengefasst.",
    other: "{count} verpasste Termine sind darin zusammengefasst.",
  },
  "detail.starting": "Der Chat wird gestartet.",
  "detail.expires": "Läuft in {left} ab.",
  "detail.changeFailed": "Die Änderung konnte nicht übernommen werden",
  "detail.model": "Modell",
  "detail.chatModel": "Das Modell des Chats",
  "detail.permissions": "Berechtigungen",
  "detail.approval": "Freigabe",
  "detail.approvalEach": "Du gibst jeden Lauf frei",
  "detail.approvalNone": "Läuft ohne Nachfrage",
  "detail.runsIn": "Läuft in",
  "detail.branch": "Ausgangsbranch",
  "detail.defaultBranch": "Der Standardbranch",
  "detail.openChat": "Chat öffnen",
  "detail.edit": "Bearbeiten",
  "detail.cancel": "Automation beenden",
  "detail.cancelTitle": "Diese Automation beenden?",
  "detail.cancelMessage":
    "Sie endet endgültig, sobald du das freigibst. Ihre Chats und der Laufverlauf bleiben.",
  "detail.cancelConfirm": "Automation beenden",
  "detail.repropose": "Erneut vorschlagen",
  "detail.keep": "Behalten",
  "detail.approvalNote": "Eine Änderung gilt, sobald du sie freigibst.",
  "detail.runs": "Läufe",
  "detail.noRuns": "Läufe erscheinen hier, sobald der erste fällig ist.",
  "detail.unread": "ungelesen",

  "editor.save": "Sichern",
  "editor.loading": "Automation wird geladen …",
  "editor.name": "Name",
  "editor.namePlaceholder": "Review am Morgen",
  "editor.project": "Projekt",
  "editor.when": "Wann",
  "editor.repeat.days": "An Tagen",
  "editor.repeat.interval": "Intervall",
  "editor.repeat.once": "Einmal",
  "editor.every": "Abstand",
  "editor.unit.minutes": "Minuten",
  "editor.unit.hours": "Stunden",
  "editor.unit.days": "Tage",
  "editor.shorter": "Kürzeres Intervall",
  "editor.longer": "Längeres Intervall",
  "editor.start": "Erster Lauf",
  "editor.runAt": "Läuft am",
  "editor.end": "Endet",
  "editor.where": "Wo",
  "editor.model": "Modell",
  "editor.searchModels": "Modelle suchen",
  "editor.noModels": "Kein Modell passt zur Suche.",
  "editor.searchProjects": "Projekte suchen",
  "editor.noProjects": "Kein Projekt passt zur Suche.",
  "editor.searchChats": "Chats suchen",
  "editor.noChats": "Kein Chat passt zur Suche.",
  "editor.chat": "Chat",
  "editor.zone": "Zeiten in der Zeitzone {zone}.",
  "editor.summary": {
    one: "{cadence}. {count} Lauf, {first}.",
    other: "{cadence}. {count} Läufe, der erste {first}.",
  },
  "editor.needsChat": "Wähle den Chat, den jeder Lauf fortsetzt.",
  "editor.on": "Ein",
  "editor.off": "Aus",
  "editor.approvalNote":
    "Nichts startet, bis du die Automation freigibst und danach jeden einzelnen Lauf.",
  "editor.changeNote": "Nichts ändert sich, bis du es freigibst.",
  "editor.changedElsewhere":
    "Diese Automation wurde anderswo geändert, während du sie bearbeitet hast. Schließe das Formular und öffne es erneut, um mit dem neuesten Stand weiterzuarbeiten.",
  "editor.unchanged": "Es wurde nichts geändert.",
  "editor.discardTitle": "Eingaben verwerfen?",
  "editor.discardTitleChanges": "Änderungen verwerfen?",
  "editor.discardMessage": "Was du eingegeben hast, ist noch nicht gesichert.",
  "editor.discard": "Verwerfen",
  "editor.keepEditing": "Weiter bearbeiten",

  "problem.title": "Gib ihr einen kurzen Namen.",
  "problem.titleLong": "Der Name darf höchstens {max} Zeichen haben.",
  "problem.prompt": "Schreib, was der Agent bei jedem Lauf tun soll.",
  "problem.promptLong": "Die Aufgabe hat {length} Zeichen. Erlaubt sind höchstens {max}.",
  "problem.noRun":
    "Zwischen dem ersten Lauf und dem Ende liegt kein Termin. Wähle einen anderen Tag oder ein späteres Ende.",
  "problem.model": "Wähle ein Modell.",
  "problem.modelGone":
    "Dieser Rechner kann {model} gerade nicht verwenden. Wähle ein anderes Modell.",
  "problem.limit":
    "{project} hat schon {max} aktive Automationen, mehr sind je Projekt nicht möglich. Pausiere oder beende zuerst eine.",
  "problem.limitProject": "Dieses Projekt",

  "error.unconfirmed":
    "Es ist nicht sicher, ob das geklappt hat. Zieh nach unten, um zu aktualisieren, bevor du es erneut versuchst.",
  "error.enable":
    "Diese Automation lässt sich gerade nicht ändern. Zieh nach unten, um sie zu aktualisieren.",
  "error.gone": "Das wartet nicht mehr. Zieh nach unten, um zu aktualisieren.",
} as const satisfies TranslationCatalog<typeof mobileAutomationsMessages.source>;
