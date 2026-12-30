/** German for what the phone app opens from a chat. */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileThreadExtrasMessages } from "../en/mobileThreadExtras.ts";

export default {
  "words.findInChat": "Im Chat suchen",
  "words.previousMatch": "Vorheriger Treffer",
  "words.nextMatch": "Nächster Treffer",
  "words.closeSearch": "Suche schließen",
  "words.searchFailed": "Der Chat konnte nicht durchsucht werden",
  "words.matchFailed": "Dieser Treffer konnte nicht gezeigt werden",
  "words.agents": "Agenten",
  "words.opensChat": "Öffnet den Chat",
  "words.expanded": "Ausgeklappt",
  "words.collapsed": "Eingeklappt",
  "words.artifacts": "Artefakte",
  "words.noArtifacts": "Keine Artefakte",
  "words.olderArtifactsFailed": "Ältere Artefakte konnten nicht geladen werden",
  "words.shareOrSave": "Teilen oder sichern",
  "words.showInChat": "Im Chat zeigen",
  "words.openFailed": "Die Datei konnte nicht geöffnet werden",
  "words.close": "Schließen",
  "words.tryAgain": "Erneut versuchen",
  "words.pageFailed": "Diese Seite konnte nicht geöffnet werden",
  "words.imageFailed": "Dieses Bild konnte nicht geladen werden.",
  "words.forkFromHere": "Ab hier abzweigen",
  "words.forkFailed": "Der Chat konnte nicht abgezweigt werden",
  "words.forkEditFailed": "Das konnte nicht geändert werden",
  "words.forkOtherName": "Die Abzweigung heißt anders",
  "words.branchOrCommit": "Branch oder Commit",
  "find.position": "{index} von {total}",
  "find.positionOfMore": "{index} von {total} oder mehr",
  "find.noneLoaded": "Keine Treffer in den geladenen Nachrichten",
  "find.searching": "Suche läuft…",
  "find.none": "Keine Treffer",

  "temporary.awayDue": "Soll in {span} gelöscht werden, soweit dieses iPhone weiß",
  "temporary.awayOver": "Seine Zeit ist um, soweit dieses iPhone weiß",
  "temporary.awayClosed":
    "Wird zehn Minuten nach dem Verbindungsabbruch gelöscht, wenn ihn kein anderes Gerät zeigt",
  "temporary.awayHeld": "Der Agent war beschäftigt, als sein Gerät zuletzt erreichbar war",
  "temporary.awayWaiting": "Er wartete auf deine Antwort, als sein Gerät zuletzt erreichbar war",
  "temporary.awayHint":
    "Sein Gerät ist nicht erreichbar und entscheidet allein. Sobald es zurück ist, kannst du den Chat behalten.",
  "gone.temporaryTitle": "Dieser temporäre Chat ist weg",
  "gone.temporaryDetail": "Sein Gerät hat ihn gelöscht, wie alle temporären Chats.",
  "gone.title": "Diesen Chat gibt es nicht mehr",
  "gone.detail": "Er wurde auf seinem Gerät gelöscht.",

  "draft.notSaved":
    "Was du hier schreibst, ist noch nicht auf diesem iPhone gespeichert. Es geht verloren, wenn du Ryco schließt.",
  "fork.privateSource": "einem privaten Chat",

  "steer.pickup": "Der Agent liest das beim nächsten Schritt",

  "conversation.unread":
    "Dieser Chat wurde auf diesem iPhone noch nicht geöffnet. Er lädt, sobald {machine} wieder da ist.",
  "artifacts.empty":
    "Hier erscheinen Seiten und Dateien, die der Agent in diesem Chat veröffentlicht.",
  "artifacts.older": "Frühere Artefakte laden",
  "artifacts.loading": "Weiter zurück wird gesucht…",
  "artifacts.failed": "Weiter zurück konnte nicht gelesen werden. Zum Wiederholen tippen.",
  "artifacts.handedOver": "Aus einem anderen Chat",
  "artifacts.page": "Seite",
  "artifacts.more": "Mehr zu {name}",
  "page.loadFailed": "Der Rechner hat nicht geantwortet oder hat die Seite nicht mehr.",
  "parent.untitled": "Unbenannte Aufgabe",
  "parent.delegated": "Gestartet von {title}. Dorthin zurück.",
  "parent.forked": "Abgezweigt von {title}. Dorthin zurück.",
  "fork.name": "Name",
  "fork.namePlaceholder": "Sonst benennt sie der Rechner",
  "fork.notNow": "Der Chat kann gerade nicht abgezweigt werden.",
  "fork.renameFailed": "Die Abzweigung wurde erstellt, konnte aber nicht umbenannt werden.",
} satisfies TranslationCatalog<typeof mobileThreadExtrasMessages.source>;
