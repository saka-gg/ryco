/**
 * German for Einstellungen → Konto, Verbundene Apps, Geräte & Verbindungen und Gerät hinzufügen.
 * Machine-translated; needs review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES
 * until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsHubMessages } from "../en/settingsHub.ts";

export default {
  "route.lan.name": "Lokales Netzwerk",
  "route.lan.detail":
    "Dasselbe WLAN oder Kabel. Der schnellste Weg, verschlüsselt bis zum Gerät selbst.",
  "route.tailscale.name": "Tailscale",
  "route.tailscale.detail":
    "Dein privates Netzwerk, von überall, wo beide Geräte darin angemeldet sind.",
  "route.public.name": "Öffentliche Adresse",
  "route.public.detail": "Eine eigene HTTPS-Adresse des Geräts im Internet.",
  "route.hub.name": "Ryco Hub",
  "route.hub.detail": "Von überall, ohne Einrichtung. Ende-zu-Ende-verschlüsselt.",
  "route.state.in-use": "In Benutzung",
  "route.state.available": "Bereit",
  "route.state.unchecked": "Noch nicht geprüft",
  "route.state.unreachable": "Nicht erreichbar",
  "route.state.refused": "Abgelehnt",
  "route.state.none": "Nicht angeboten",
  "route.useFirst": "Zuerst nutzen",
  "route.useFirstLabel": "{way} zuerst nutzen",
  "route.triedFirst": "Zuerst versucht",
  "route.move": "{way} verschieben, wird {position} versucht",
  "route.position.0": "als Erstes",
  "route.position.1": "als Zweites",
  "route.position.2": "als Drittes",
  "route.position.3": "als Letztes",

  "line.connected": "Verbunden",
  "line.connecting": "Verbindet …",
  "line.offline": "Offline",
  "line.idle": "Nicht verbunden",
  "line.paired": "Gekoppelt",

  "devices.title": "Deine Geräte",
  "devices.add": "Gerät hinzufügen",
  "devices.addDetail": "Computer, Handy oder Browser",
  "devices.thisComputer": "Dieser Computer",
  "devices.others": "Deine anderen Geräte",
  "devices.online": "Online",
  "devices.signInTitle": "Deine anderen Geräte sind in deinem Ryco-Konto",
  "devices.signInDescription":
    "Melde dich auf diesem Computer an, dann erscheinen sie hier von selbst, verbunden über den besten Weg.",
  "devices.signIn": "Anmelden",

  "device.details": "{device}: Verbindung",
  "device.open": "Öffnen",
  "device.settings": "Einstellungen",
  "device.close": "{device} schließen",
  "device.useGeneral": "Allgemeine Reihenfolge nutzen",
  "device.orderLabel": "Reihenfolge, in der die Wege zu {device} versucht werden",
  "device.hubOnly": "Nur über den Hub",
  "device.hubOnlyDescription": "{device} von dieser App aus nie direkt verbinden.",
  "device.connect": "Verbinden",
  "device.trust": "Schutz",
  "device.verify": "Prüfen",
  "device.verifyIndependently": "Unabhängig prüfen",
  "device.verifyCode": "Freigabecode von {device}",
  "device.verifyFailed":
    "Dieser Code passt nicht. Prüfe ihn auf dem Gerät und versuche es noch einmal.",
  "device.verifyStartFailed": "Die Prüfung ließ sich nicht starten. Versuche es noch einmal.",
  "device.cancel": "Abbrechen",
  "device.remove": "Aus deinem Konto entfernen",
  "device.removeDescription":
    "Es verschwindet sofort aus deinen Geräten und muss neu hinzugefügt werden, um zurückzukommen. Auf ihm wird nichts gelöscht.",
  "device.removeAction": "Entfernen …",
  "device.pairedDescription":
    "Direkt mit dieser App gekoppelt, nicht über dein Konto. Verwalte es unter „Direkt gekoppelt“.",

  "order.title": "Welcher Weg zuerst",
  "order.description":
    "Der erste Weg, der antwortet, wird genutzt. Antwortet später ein besserer, übernimmt er. Wähle oben ein Gerät, um ihm eine eigene Reihenfolge zu geben.",
  "order.label": "Reihenfolge, in der die Wege zu einem Gerät versucht werden",
  "order.reset": "Zurücksetzen",

  "add.description":
    "Ein Computer mit Ryco, dein Handy oder ein Browser. Hier findet jedes Gerät seinen Weg.",
  "add.otherWays": "Ohne Konto",
  "add.phoneTitle": "Handy, Tablet oder Browser",
  "add.phoneDescription": "Scanne einen Code, um diesen Computer von dort aus zu nutzen.",
  "add.showCode": "Code zeigen",
  "add.serverTitle": "Ein anderes Ryco über seine Adresse",
  "add.serverDescription":
    "Mit einem Kopplungslink oder per SSH zu einem Computer, an dem du dich schon anmeldest.",
  "add.serverAction": "Verbinden",
  "add.back": "Geräte & Verbindungen",

  "paired.title": "Direkt gekoppelt",
  "paired.description": "Über ihre eigene Adresse erreicht, ohne dein Konto.",

  "network.title": "Deine anderen Geräte dürfen sich über das lokale Netzwerk verbinden",
  "network.description":
    "Verschlüsselt und nur für Geräte deines Kontos. Aus: Sie erreichen diesen Computer über Tailscale oder den Hub.",

  "join.waiting": "Du bist angemeldet. Dieser Computer ist noch nicht in deinem Konto.",
  "join.joined":
    "Dieser Computer ist in deinem Konto. Sein Schlüssel bleibt auf diesem Computer, und deine anderen Geräte erreichen ihn Ende-zu-Ende-verschlüsselt.",
  "join.status.waiting": "Angemeldet · Dieser Computer ist noch nicht hinzugefügt",
  "join.status.joined": "Angemeldet · Dieser Computer ist in deinem Konto",
  "join.status.inAccount": "In deinem Konto",
  "join.action.add": "Diesen Computer hinzufügen",
  "join.action.retry": "Erneut versuchen",
  "join.action.restart": "Ryco neu starten",
  "join.adding": "Computer wird hinzugefügt …",
  "join.notInAccount": "Dieser Computer ist noch nicht in deinem Konto",
  "join.openAccount": "Konto öffnen",
  "join.problem.unreachable":
    "Ryco hat dein Konto nicht erreicht, deshalb ist dieser Computer noch nicht darin. Prüfe die Internetverbindung und versuche es erneut.",
  "join.problem.connection-off":
    "Die Verbindung dieses Computers ist ausgeschaltet, deshalb ist er nicht in deinem Konto. Beim Hinzufügen wird sie eingeschaltet.",
  "join.problem.restart-needed":
    "Die Verbindung ist eingeschaltet. Ryco muss einmal neu starten, dann kommt dieser Computer von selbst ins Konto.",
  "join.problem.key-store":
    "Ryco kann den Schlüsselspeicher dieses Computers nicht öffnen, deshalb kann er nicht ins Konto. Entsperre ihn oder starte Ryco neu und versuche es dann erneut.",
  "join.problem.removed":
    "Dieser Computer wurde aus deinem Konto entfernt. Füge ihn wieder hinzu, wenn du ihn zurückhaben willst.",
  "join.problem.environment-taken":
    "Ein anderer Computer nutzt die Identität dieses Computers, zum Beispiel nach dem Kopieren der Ryco-Daten. Versuche es erneut, dann bekommt dieser eine eigene.",
  "join.problem.other-setup":
    "Dieser Computer wird noch auf anderem Weg hinzugefügt oder gehört zu einem anderen Hub. Versuche es erneut. Hilft das nicht, verlasse den Hub zuerst auf der Seite „Zugriff“ dieses Computers.",
  "join.problem.refused":
    "Dein Konto hat diesen Computer nicht angenommen. Versuche es erneut, oder melde dich ab und wieder an.",
  "join.problem.not-ready":
    "Dieser Computer konnte gerade nicht hinzugefügt werden. Versuche es erneut und starte Ryco neu, wenn es weiter scheitert.",

  "account.security": "Anmeldung und Sicherheit",
  "account.securityDescription":
    "Passkeys, Passwort, Zwei-Faktor, E-Mail und Wiederherstellungscodes verwaltest du auf der Website.",
  "account.openWebsite": "Website öffnen",
  "account.openWebsiteFailed": "Die Website ließ sich nicht öffnen",
  "account.signOut": "Abmelden",
  "account.signOutDescription":
    "Deine anderen Geräte verschwinden aus dieser App. Was auf diesem Computer läuft, läuft weiter.",
  "account.signOutFailed": "Diese App konnte sich nicht abmelden. Versuche es noch einmal.",
  "account.signOutTitle": "Vom Hub abmelden?",
  "account.signOutBody":
    "Diese App zeigt deine anderen Geräte und ihre Threads nicht mehr, bis du dich wieder anmeldest. Auf ihnen wird nichts gelöscht.",
  "account.cancel": "Abbrechen",

  "apps.devices": "Wo Apps arbeiten dürfen",
  "apps.devicesDescription":
    "Jedes Gerät entscheidet selbst. Seine Grenzen gelten immer vor dem, was du einer App erlaubst.",
  "apps.limits": "Grenzen",
  "apps.limitsLabel": "Grenzen für verbundene Apps auf {device}",
  "apps.noDevices": "Noch keine Geräte. Füge eins hinzu und schalte verbundene Apps dafür ein.",
  "apps.waitsForDevice": "Seine Grenzen erscheinen, sobald {device} verbunden ist.",
  "apps.signInTitle": "Verbundene Apps kommen über dein Ryco-Konto",
  "apps.signInDescription":
    "Melde dich auf diesem Computer an, um Claude, ChatGPT und andere Assistenten von hier aus zu verbinden.",
} as const satisfies TranslationCatalog<typeof settingsHubMessages.source>;
