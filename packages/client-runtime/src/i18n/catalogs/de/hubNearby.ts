/**
 * German for adding a computer to the account in the desktop app. Machine-translated; needs
 * review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { hubNearbyMessages } from "../en/hubNearby.ts";

export default {
  "found.title": "Gerät hinzufügen",
  "found.description": "Ein Computer mit Ryco in deinem Netzwerk erscheint hier von selbst.",
  "found.enterCode": "Code eingeben",
  "found.nearby": "In der Nähe gefunden",
  "found.looking": "Sucht in diesem Netzwerk",
  "found.list": "In diesem Netzwerk gefundene Geräte",
  "found.add": "Hinzufügen",
  "found.addLabel": "{device} hinzufügen",
  "found.updateThere": "Aktualisiere Ryco zuerst dort",
  "found.updateHere": "Aktualisiere zuerst diese App",
  "found.app": "Ryco-App {version} · {address}",
  "found.server": "Ryco-Server {version} · {address}",
  "found.first": "Sucht nach neuen Geräten …",
  "found.noNetwork": "Dieser Computer ist in keinem lokalen Netzwerk",
  "found.none": "Hier ist noch nichts Neues",
  "found.howTo":
    "Mach den anderen Computer auffindbar: <path>Einstellungen → Konto → Von einem anderen Gerät hinzufügen</path> in der Ryco-App oder <command>ryco serve --hub</command> in einem Terminal. Er muss im selben Netzwerk sein und darf noch kein Konto haben.",

  "tailscale.title": "Deine Computer in Tailscale",
  "tailscale.offline": "Offline",
  "tailscale.offlineDetail":
    "{system} · offline, daher ist nicht zu erkennen, ob Ryco darauf läuft",
  "tailscale.noRyco": "{system} · kein Ryco hat geantwortet",
  "tailscale.otherAccount": "{system} · Ryco {version} läuft, aber nicht in diesem Konto",
  "tailscale.stopped":
    "Tailscale ist auf diesem Computer ausgeschaltet oder abgemeldet, deshalb ist nicht zu sehen, was darin ist.",
  "tailscale.added": {
    one: "{devices} ist schon in deinem Konto.",
    other: "{devices} sind schon in deinem Konto.",
  },
  "tailscale.none": "Keiner deiner anderen Computer ist in Tailscale.",

  "ssh.title": {
    one: "{count} Computer aus deiner SSH-Konfiguration",
    other: "{count} Computer aus deiner SSH-Konfiguration",
  },
  "ssh.source": "Aus ~/.ssh/config",

  "setup.open": "Einrichten",
  "setup.openLabel": "Einrichten: {device}",
  "setup.howTo": "So geht’s",
  "setup.howToLabel": "So geht’s: {device} hinzufügen",
  "setup.account": "In deinem Konto",
  "setup.accountRunning":
    "Öffne auf {device} in der Ryco-App Einstellungen → Konto oder führe das in einem Terminal aus und verknüpfe den Computer mit deinem Konto. Hat er ein anderes Konto, wähle dort zuerst unter „Zugriff“ die Aktion „Diesen Hub verlassen“.",
  "setup.accountNew":
    "Führe das auf {device} aus. Es stellt ein paar Fragen, installiert Ryco und verknüpft den Computer mit deinem Konto, sodass alle deine Geräte ihn erreichen.",
  "setup.hub": "Dein Hub: <address>{hub}</address>",
  "setup.enterCode": "Den angezeigten Code eingeben",
  "setup.copyCommand": "Befehl kopieren: {command}",
  "setup.ssh": "Über SSH, für diesen Computer",
  "setup.sshDescription":
    "Ryco startet auf {device}, und diese App nutzt es über deinen SSH-Zugriff. Es kommt nicht in dein Konto, deshalb sehen es deine anderen Geräte nicht.",
  "setup.sshUser": "Benutzer dort",
  "setup.sshUserPlaceholder": "Wie in deinen SSH-Einstellungen",
  "setup.sshStart": "Über SSH einrichten",
  "setup.sshStarting": "Wird eingerichtet …",
  "setup.sshConnected": "Verbunden.",
  "setup.sshShow": "Gerät zeigen",
  "setup.sshFailed": "Es war über SSH nicht erreichbar.",
  "setup.sshMissing":
    "Auf diesem Computer fehlt der Befehl ssh. Installiere OpenSSH oder nutze den Befehl oben.",

  "add.title": "Ist das {device}?",
  "add.description":
    "Beide zeigen denselben Code. So weißt du, dass dieser Computer mit dem anderen spricht und niemand dazwischen ist.",
  "add.code": "Code {code}",
  "add.noCode": "Ein Code wird angefragt",
  "add.agreed":
    "{device} hat zugestimmt. Füge es hinzu, wenn es diesen Code gezeigt hat. Dein Konto kann dann seine Dateien, Terminals und Agents nutzen.",
  "add.compareServer":
    "Führe auf {device} in einem Terminal <command>ryco hub nearby</command> aus, vergleiche den Code und stimme dort zu.",
  "add.compareApp": "Ryco auf {device} zeigt jetzt einen Code. Vergleiche ihn und stimme dort zu.",
  "add.asking": "{device} wird gefragt …",
  "add.waiting": "Wartet auf {device} …",
  "add.unknownPlatform": "Unbekannte Plattform",
  "add.otherCode": "Es hat einen anderen Code gezeigt",
  "add.confirm": "Gerät hinzufügen",
  "add.adding": "Wird hinzugefügt …",
  "add.cancel": "Abbrechen",
  "add.tryAgain": "Erneut versuchen",
  "add.back": "Zurück zu den gefundenen Geräten",
  "add.refusedTitle": "Nichts wurde hinzugefügt",
  "add.refused":
    "Ein anderer Code bedeutet, dass etwas anderes in diesem Netzwerk im Namen von {device} geantwortet hat. Suche noch einmal danach oder gib den Code ein, den es nach „ryco hub enroll“ zeigt.",
  "add.failedTitle": "{device} wurde nicht hinzugefügt",
  "add.failed.busy": "{device} spricht gerade mit jemand anderem. Versuche es gleich noch einmal.",
  "add.failed.declined": "Jemand an {device} hat abgelehnt.",
  "add.failed.added":
    "{device} hat inzwischen ein Konto. Ist es deins, siehst du es auf deiner Startseite; wenn nicht, wähle dort zuerst „Diesen Hub verlassen“.",
  "add.failed.expired": "An {device} hat niemand rechtzeitig geantwortet.",
  "add.failed.unreachable":
    "{device} antwortet nicht mehr. Prüfe, ob Ryco dort noch offen und im selben Netzwerk ist.",
  "add.failed.other-hub":
    "{device} nutzt einen anderen Hub als diese App. Stelle auf beiden dieselbe Hub-Adresse ein.",
  "add.failed.mismatch":
    "Der Hub hat andere Angaben zu {device} als das Gerät selbst. Nichts wurde hinzugefügt.",
  "add.failed.unknown":
    "Der Hub hat nicht gesagt, ob {device} hinzugefügt wurde. Sieh auf deiner Startseite nach, bevor du es noch einmal versuchst.",
  "add.failed.failed":
    "{device} konnte keinen Code vom Hub bekommen. Prüfe seine Verbindung zum Internet.",

  "added.title": "{device} ist in deinem Konto",
  "added.description":
    "Seine Projekte und Agents findest du auf deiner Startseite, hier und überall, wo du dich anmeldest.",
  "added.name": "Name",
  "added.nameHint": "So sehen es alle, die dieses Gerät nutzen.",
  "added.nameFailed":
    "Der Name wurde nicht gespeichert. Versuche es noch einmal oder benenne es auf deiner Startseite um.",
  "added.joining": "{device} kommt dazu …",
  "added.notJoined":
    "Es ist noch nicht dazugekommen. Danach kannst du es auf deiner Startseite benennen.",
  "added.another": "Weiteres Gerät hinzufügen",
  "added.done": "Fertig",
  "added.saving": "Wird gespeichert …",
} as const satisfies TranslationCatalog<typeof hubNearbyMessages.source>;
