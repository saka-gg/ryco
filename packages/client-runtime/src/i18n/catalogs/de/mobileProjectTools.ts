/**
 * German for the iPhone app's project tools. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { mobileProjectToolsMessages } from "../en/mobileProjectTools.ts";

export default {
  "scripts.title": "Skript ausführen",
  "scripts.runs": "Hier gestartet",
  "scripts.command": "Befehl ausführen",
  "scripts.commandLabel": "Befehl",
  "scripts.placeholder": "bun run dev",
  "scripts.run": "Ausführen",
  "scripts.runNamed": "{name} ausführen",
  "scripts.setup": "läuft auch in neuen Worktrees",
  "scripts.none":
    "Dieses Projekt hat noch keine Skripte. Füge sie auf deinem Computer in den Projekteinstellungen hinzu oder führe unten einen Befehl aus.",
  "scripts.inWorktree": "Läuft im Worktree dieses Chats, in einem eigenen Terminal.",
  "scripts.inFolder": "Läuft im Projektordner, in einem eigenen Terminal.",
  "scripts.missing": "Kein Ordner zum Ausführen",
  "scripts.missingDetail":
    "Dieser Chat ist nicht mehr auf dem Rechner oder wird ausgeblendet, solange dein Bildschirm geteilt wird.",
  "scripts.offline":
    "{machine} ist nicht verbunden. Befehle können starten, sobald der Rechner wieder da ist.",
  "scripts.role":
    "Dieses Telefon darf auf {machine} kein Terminal öffnen. Das kann der Besitzer des Rechners ändern.",
  "scripts.notReady": "{machine} holt noch auf. Versuche es gleich erneut.",
  "scripts.tooMany":
    "Dieser Chat hat so viele Terminals, wie das Telefon behält. Öffne oben eines und schließe es zuerst.",
  "scripts.gone": "Dieses Skript ist nicht mehr im Projekt.",
  "scripts.blank": "Gib zuerst einen Befehl ein.",
  "scripts.starting": "Startet…",
  "scripts.running": "Läuft seit {time}",
  "scripts.stopping": "Wird gestoppt…",
  "scripts.finished": "Fertig nach {time}",
  "scripts.exited": "Mit Code {code} beendet nach {time}",
  "scripts.failed": "Nicht gestartet",
  "scripts.failedDetail":
    "Das Terminal konnte nicht geöffnet werden. Prüfe den Rechner und starte es erneut.",
  "scripts.lost": "Beendet",
  "scripts.lostDetail":
    "Das Terminal wurde auf dem Rechner geschlossen, während das Telefon nicht verbunden war. Das wurde vorher ausgegeben.",
  "scripts.disconnected":
    "Nicht verbunden. Der Befehl läuft weiter, und seine Ausgabe erscheint, sobald der Rechner wieder da ist.",
  "scripts.seconds": "{count} s",
  "scripts.minutes": "{count} min {seconds} s",
  "scripts.hours": "{count} h {minutes} min",
  "scripts.runMissing": "Nicht mehr hier",
  "scripts.runMissingDetail":
    "Die App wurde neu gestartet oder das Terminal geschlossen. Läuft der Befehl noch, findest du sein Terminal auf deinem Computer.",
  "scripts.cut": "Ältere Zeilen fehlen hier.",
  "scripts.noOutputYet": "Noch keine Ausgabe.",
  "scripts.noOutput": "Es gab keine Ausgabe.",
  "scripts.stop": "Stoppen",
  "scripts.force": "Terminal schließen",
  "scripts.close": "Terminal schließen",
  "scripts.stopFailed":
    "Der Rechner hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.",
  "scripts.copy": "Ausgabe kopieren",
  "scripts.copied": "Ausgabe kopiert",
  "scripts.more": "Mehr",
  "scripts.newest": "Neueste Zeilen zeigen",
  "scripts.done": "Fertig",
  "notes.title": "Notizen",
  "notes.done": "Fertig",
  "notes.missing": "Hier gibt es keine Notizen",
  "notes.missingDetail": "Dieses Projekt ist nicht mehr auf dem Rechner oder hat keine Notizen.",
  "notes.noWorktree": "Worktree noch nicht hier",
  "notes.noWorktreeDetail":
    "Dieses Telefon kennt den Worktree noch nicht. Seine Notizen erscheinen, sobald der Rechner verbunden ist.",
  "notes.unsupported": "Notizen brauchen ein Update",
  "notes.unsupportedDetail":
    "Aktualisiere Ryco auf {machine}, um die Notizen vom Telefon aus zu nutzen.",
  "notes.project": "Projekt",
  "notes.mainCheckout": "Haupt-Checkout",
  "notes.projectLabel": "Projektnotizen",
  "notes.checkoutLabel": "Worktree-Notizen",
  "notes.projectHint": "Notizen für alle, die an diesem Projekt arbeiten …",
  "notes.checkoutHint": "Was fertig ist, was als Nächstes kommt …",
  "notes.reading": "Notizen werden gelesen …",
  "notes.unread":
    "{machine} ist nicht verbunden. Die Notizen erscheinen, sobald der Rechner wieder da ist.",
  "notes.readFailed": "{machine} hat keine Notizen geschickt.",
  "notes.retry": "Erneut versuchen",
  "notes.saved": "Gespeichert",
  "notes.savedOffline": "{machine} ist nicht verbunden. Das sind die zuletzt bekannten Notizen.",
  "notes.readOnly": "Dieses Telefon darf die Notizen auf {machine} lesen, aber nicht ändern.",
  "notes.unsaved": "Noch nicht gespeichert",
  "notes.saving": "Wird gespeichert …",
  "notes.waiting": "Auf diesem Telefon behalten. Gespeichert wird, sobald {machine} wieder da ist.",
  "notes.lost": "{machine} hat nicht geantwortet. Dein Text bleibt hier erhalten.",
  "notes.refused": "{machine} hat diesen Text nicht angenommen. Er bleibt hier erhalten.",
  "notes.tooLong":
    "Zu lang zum Speichern: höchstens {count} Zeichen. Dein Text bleibt hier erhalten.",
  "notes.undecided": "Nicht gespeichert: Wähle, welcher Text bleibt.",
  "notes.conflict": "Diese Notizen wurden woanders geändert",
  "notes.conflictDetail":
    "Dein Text ist nicht gespeichert. Behalte ihn und er ersetzt den Text auf {machine}, oder verwirf ihn.",
  "notes.conflictOther": "Auf {machine}",
  "notes.conflictEmpty": "Die Notizen wurden geleert.",
  "notes.keepMine": "Meinen behalten",
  "notes.discardMine": "Meinen verwerfen",
  "move.title": "Auf anderem Computer fortsetzen",
  "move.intro":
    "Verschiebt diesen Chat und die Arbeit in seinem Checkout auf einen anderen deiner Rechner. Dort geht er in einem neuen Worktree weiter.",
  "move.missing": "Chat nicht gefunden",
  "move.missingDetail": "Er wurde vielleicht auf einem anderen Gerät verschoben oder gelöscht.",
  "move.targets": "Rechner",
  "move.noTargets": "Keiner deiner anderen Rechner ist verbunden.",
  "move.with": "Geht mit {model} auf {provider} weiter",
  "move.offline": "Nicht verbunden",
  "move.notAllowed": "Dieses Telefon darf dort nichts ändern",
  "move.outdated": "Aktualisiere zuerst Ryco auf {machine}",
  "move.noProject": "{machine} hat dieses Projekt noch nicht",
  "move.ambiguousProject":
    "{machine} hat dieses Projekt mehrfach. Entferne zuerst die überzählige Kopie.",
  "move.copyProject": "Projekt dorthin kopieren",
  "move.moves": "Kommt mit",
  "move.movesDetail":
    "Die ganze Unterhaltung mit ihren Anhängen, dein Entwurf, wartende Nachrichten, Ziel, Tags und Anheftung, verknüpfte Pull Requests und Aufgaben sowie alle Commits und Änderungen, die noch nicht gepusht sind.",
  "move.stays": "Bleibt auf {machine}",
  "move.staysDetail":
    "Der ursprüngliche Chat, archiviert und als verschoben markiert, mit Checkout und Branch.",
  "move.ends": "Kommt nicht mit",
  "move.endsDetail":
    "Die eigene Sitzung des Agenten, Tool-Aktivität, Checkpoints, Befehlsüberwachungen, MCP- und Skill-Schalter, Gast-Links und laufende Server. Der Agent beginnt neu mit der Unterhaltung und fragt, bevor er handelt.",
  "move.failed": "Der Chat wurde nicht verschoben",
  "move.start": "Chat verschieben",
  "move.startOn": "Auf {machine} verschieben",
  "move.retry": "Erneut versuchen",
  "move.stop": "Stoppen",
  "move.reading": "Unterhaltung wird gelesen…",
  "move.packing": "Arbeit auf {machine} wird gepackt…",
  "move.uploading": "{sent} von {total} gesendet…",
  "move.creating": "Chat wird auf {machine} angelegt…",
  "move.arriving": "Dateien kommen in den neuen Worktree auf {machine}…",
  "move.marking": "Original wird als auf {machine} verschoben markiert…",
  "move.keepOpen": "Lass Ryco geöffnet, bis es fertig ist.",
  "move.moved": "Auf {machine} verschoben",
  "move.movedDetail": "Der Chat geht dort weiter. Das Original hier ist archiviert.",
  "move.open": "Chat öffnen",
  "move.later": "Nicht jetzt",
  "move.ok": "OK",
} as const satisfies TranslationCatalog<typeof mobileProjectToolsMessages.source>;
