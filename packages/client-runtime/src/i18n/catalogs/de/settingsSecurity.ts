/**
 * German for Einstellungen → Sicherheit eines Geräts. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsSecurityMessages } from "../en/settingsSecurity.ts";

export default {
  "secretReference.hint":
    "Oder ein Verweis, den das Gerät liest, wenn es den Wert braucht: op://vault/item/field (1Password), keychain://service/account oder wincred://target (Windows-Anmeldeinformationsverwaltung).",
  "secretReference.notConnected": "Dieses Gerät ist nicht verbunden.",
  "secretReference.checkFailed": "Der Verweis konnte nicht geprüft werden.",
  "secretReference.unsupported":
    "Dieses Gerät kennt noch keine Secret-Verweise und würde diesen Text als Wert verwenden. Aktualisiere zuerst Ryco darauf.",
  "secretReference.readFrom": "Wird auf diesem Gerät aus {provider} gelesen",
  "secretReference.invalid": "Kein gültiger {provider}-Verweis. Schreib ihn als {example}.",
  "secretReference.checking": "Prüft …",
  "secretReference.checkAgain": "Erneut prüfen",
  "secretReference.check": "Prüfen",
  "secretReference.retry": "Erneut versuchen",
  "secretReference.resolution.waiting":
    "Warte darauf, dass {provider} auf dem Gerät {variable} liest.",
  "secretReference.resolution.unknownProvider": "sein Secret-Anbieter",
  "secretReference.resolution.failed": "{variable} konnte nicht aufgelöst werden.",
  "secretReference.resolution.resolved": "{variable} wird jetzt aufgelöst.",
  "secretReference.provider.onePassword": "1Password",
  "secretReference.provider.keychain": "Schlüsselbund",
  "secretReference.provider.windowsCredential": "Windows-Anmeldeinformationsverwaltung",
  "secretReference.state.resolved": "Lesbar",
  "secretReference.state.locked": "Gesperrt",
  "secretReference.state.denied": "Zugriff verweigert",
  "secretReference.state.notFound": "Nicht gefunden",
  "secretReference.state.unavailable": "Nicht verfügbar",
  "secretReference.state.timeout": "Keine Antwort",
  "secretReference.state.invalid": "Ungültig",
  "section.thisConnection": "Diese Verbindung",
  "section.thisNode": "Dieses Gerät",
  "section.thisSession": "Diese Sitzung",
  "section.identity": "Identität dieses Geräts",
  "section.clients": "Autorisierte Clients",
  "section.sessions": "Aktive Sitzungen",
  "section.policy": "Zulassungsregel",
  "section.fallback": "Fallback",
  "panel.subtitle": "Was dieses Gerät zulässt und welche Client-Schlüssel es gespeichert hat.",
  "panel.refresh": "Aktualisieren",
  "panel.errorTitle": "Das hat nicht geklappt",
  "panel.errorFallback": "Das hat nicht geklappt.",
  "panel.doneTitle": "Erledigt",
  "panel.notJoinedTitle": "Dieser Computer ist noch in keinem Ryco-Konto",
  "panel.notJoinedBody": "Sobald er es ist, steht hier, was seine Verbindungen schützt.",
  "panel.previewFailed": "Die Vorschau dieser Änderung ist fehlgeschlagen.",
  "panel.qrFailed": "Der QR-Code für das Telefon konnte nicht erstellt werden.",
  "panel.readFailed": "Der Sicherheitsstatus des Geräts konnte nicht gelesen werden.",
  "remote.title": "Sicherheit auf {node} öffnen",
  "remote.body":
    "Die Sicherheitsverwaltung braucht den direkten lokalen Bedienkanal dieses Geräts. Ryco hat diese Steuerelemente hier deaktiviert, damit eine Aktion nie versehentlich auf diesen Computer angewendet wird.",
  "connection.local.headline": "Direkt zu einem Gerät auf diesem Rechner",
  "connection.local.body":
    "Dieses Fenster spricht mit einem Ryco-Gerät, das hier auf diesem Rechner läuft. Kein Ryco Hub sitzt dazwischen, und nichts, was du sendest, verlässt auf dem Weg zum Gerät diesen Rechner.",
  "connection.hosted.headline": "Über den Ryco Hub",
  "connection.hosted.body":
    "Dieser Browser erreicht ein Gerät über das Relay des Ryco Hub. Was dieser Kanal wert ist, steht unten beim Kanal selbst.",
  "availability.checking":
    "Prüft, ob diese Sitzung den Sicherheitsstatus des Geräts verwalten darf.",
  "availability.client":
    "Dieser Browser ist als Client gekoppelt. Die Sicherheitsverwaltung des Geräts ist dem Besitzer vorbehalten; öffne Ryco Desktop auf diesem Rechner oder führe `ryco e2ee` auf dem Gerät aus. Diese direkte Client-Verbindung bleibt verfügbar.",
  "availability.unverified":
    "Ryco konnte nicht bestätigen, dass diese Sitzung den Sicherheitsstatus des Geräts verwalten darf. Verbinde dich über Ryco Desktop auf diesem Rechner neu oder führe `ryco e2ee` auf dem Gerät aus.",
  "availability.hosted":
    "Client-Liste, aktive Sitzungen, Zulassungsregel, Prekey und Fallback-Zähler deines Geräts liegen auf dem Gerät und werden über seine eigene lokale Schnittstelle gelesen, die das Relay nicht überträgt. Öffne Ryco auf diesem Rechner, um sie zu sehen, oder führe dort `ryco e2ee` aus.",
  "value.unknown": "unbekannt",
  "value.never": "nie",
  "value.none": "keine",
  "fact.fingerprint": "Fingerabdruck",
  "fact.created": "Erstellt",
  "fact.expires": "Läuft ab",
  "fingerprint.title": "Registrierungs-Fingerabdruck",
  "fingerprint.copy": "Kopieren",
  "fingerprint.pending":
    "Der Identitäts-Fingerabdruck dieses Geräts, aus der Registrierung, die gerade auf Freigabe wartet. Vergleiche ihn Zeichen für Zeichen überall, wo du diesen Rechner bestätigen sollst.",
  "fingerprint.absent":
    "Der Identitäts-Fingerabdruck dieses Geräts erscheint hier nur, solange eine Registrierung auf Freigabe wartet. Sonst liest du ihn mit `ryco hub status` auf dem Rechner ab, auf dem das Gerät läuft.",
  "prekey.title": "Agreement-Prekey",
  "prekey.description": "Der Schlüssel, den dieses Gerät für neue Kanäle anbietet.",
  "prekey.rotate": "Rotieren",
  "prekey.rotated": "Prekey rotiert.",
  "prekey.noneHeld": "keiner vorhanden",
  "prekey.prekey": "Prekey",
  "prekey.validity": "Gültigkeit",
  "prekey.remedyNone":
    "Dieses Gerät hat keinen Agreement-Prekey für seinen Hub-Ursprung. Es signiert beim Start einen neuen; rotiere, um jetzt einen auszustellen.",
  "continuity.title": "Kontinuität",
  "continuity.description":
    "Die Abstammungslinie, an der gekoppelte Clients dieses Gerät wiedererkennen.",
  "continuity.breakChain": "Kette brechen",
  "continuity.mintFresh": "Neu erzeugen",
  "continuity.broken": "Kontinuitätskette gebrochen.",
  "continuity.minted": "Neue Abstammungslinie erzeugt.",
  "continuity.notReadHere": "hier nicht gelesen",
  "continuity.unresolvable": "nicht auflösbar",
  "continuity.advertisable": "anbietbar",
  "continuity.reason": "Grund",
  "continuity.lineage": "Abstammungslinie",
  "continuity.rotationGeneration": "Rotationsgeneration",
  "continuity.chainLength": "Gespeicherte Kettenlänge",
  "continuity.startupRepair": "Reparatur beim Start",
  "continuity.lastBreak": "Letzter Bruch",
  "continuity.lastBreakValue": "{reason} am {time}",
  "clients.rowTitle": "Client-Schlüssel …{tail}",
  "clients.rowDescription": "{account} bei {origin}",
  "clients.status.pending": "wartend",
  "clients.status.approved": "freigegeben",
  "clients.status.revoked": "widerrufen",
  "clients.hubOrigin": "Hub-Ursprung",
  "clients.account": "Konto",
  "clients.maxRole": "Höchste Rolle",
  "clients.noneGranted": "keine gewährt",
  "clients.connectsAs": "Verbindet sich als",
  "clients.connectedAs": "Verbunden als (bei der Vorstellung)",
  "clients.notRecorded": "nicht erfasst",
  "clients.capabilities": "Fähigkeiten",
  "clients.approved": "Freigegeben",
  "clients.revoked": "Widerrufen",
  "clients.lastSeen": "Zuletzt gesehen",
  "clients.pairingReservation": "Kopplungsreservierung",
  "clients.held": "gehalten",
  "clients.saturated":
    "Die wartenden Kopplungen sind voll, daher kann sich ein neues Gerät eventuell nicht vorstellen. Entferne einen wartenden Eintrag oder lies den Fingerabdruck am Gerät ab und öffne ein Kopplungsfenster für genau ihn.",
  "clients.refusedNotice": {
    one: "{count} Kopplungsversuch wurde abgelehnt, weil die Warteliste voll war. Setze den Zähler zurück, sobald du dich darum gekümmert hast, sonst bestimmt die Vergangenheit spätere Werte.",
    other:
      "{count} Kopplungsversuche wurden abgelehnt, weil die Warteliste voll war. Setze den Zähler zurück, sobald du dich darum gekümmert hast, sonst bestimmt die Vergangenheit spätere Werte.",
  },
  "clients.pairing": "Kopplung",
  "clients.emptyTitle": "Keine Client-Schlüssel gespeichert",
  "clients.emptyDescription": "Noch kein Gerät hat sich hier vorgestellt.",
  "clients.reduceToViewer": "Auf Betrachter beschränken",
  "clients.showQr": "Telefon-QR anzeigen",
  "clients.revoke": "Widerrufen",
  "clients.delete": "Löschen",
  "clients.authorityReduced": "Berechtigungen beschränkt.",
  "clients.clientRevoked": "Client widerrufen.",
  "clients.recordDeleted": "Eintrag gelöscht.",
  "clients.approvedScan": "Client als {role} freigegeben. Scanne den Code auf dem neuen Gerät.",
  "clients.approvedNoQr":
    "Client als {role} freigegeben. Der QR-Code wurde nicht erstellt; versuche es mit „Telefon-QR anzeigen“ erneut.",
  "clients.approvedPlain": "Client als {role} freigegeben.",
  "window.title": "Kopplungsfenster",
  "window.description":
    "Ein Fenster lässt genau ein Gerät sich vorstellen, und zwar nur das mit dem Fingerabdruck, den du angibst.",
  "window.fingerprintLabel": "Fingerabdruck für das Kopplungsfenster",
  "window.open": "Öffnen",
  "window.close": "Schließen",
  "window.opened": "Kopplungsfenster geöffnet.",
  "window.closed": "Kopplungsfenster geschlossen.",
  "window.stateClosed": "geschlossen",
  "window.stateOpen": "offen",
  "window.onlyThisFingerprint": "Nur dieser Fingerabdruck",
  "window.reservation": "Reservierung",
  "window.spent": "verbraucht",
  "window.unspent": "unverbraucht",
  "window.readNow": "Lies den Wert unten jetzt am Gerät ab, bevor du bestätigst.",
  "refused.title": "Abgelehnte Versuche",
  "refused.clear": "Zurücksetzen",
  "refused.cleared": "Ablehnungszähler zurückgesetzt.",
  "refused.unread":
    "Wie viele Kopplungsversuche dieses Gerät wegen voller Warteliste abgelehnt hat, wurde hier nicht gelesen.",
  "refused.count": {
    one: "{count} Versuch wegen voller Warteliste abgelehnt.",
    other: "{count} Versuche wegen voller Warteliste abgelehnt.",
  },
  "role.viewer": "Betrachter",
  "role.operator": "Bediener",
  "role.owner": "Besitzer",
  "safetyNumber.title": "Vergleichsnummer",
  "safetyNumber.caption":
    "{digits} Ziffern in {groups} Gruppen zu je {perGroup}. Länge und Gruppierung sind die einzige Prüfung, die es gibt, also lies alle {digits} der Reihe nach.",
  "safetyNumber.advisory":
    "Vergleiche sie mit der Nummer, die das Gerät selbst anzeigt, auf dem Gerät, bevor du es freigibst. Sie stimmen nur für dieses Schlüsselpaar unter diesem Hub-Konto überein – dasselbe Gerät unter einem anderen Konto zeigt eine andere Nummer. Gib nichts frei, dessen Nummer du nicht selbst vom anderen Bildschirm abgelesen hast.",
  "safetyNumber.matchLabel": "Diese Nummer stimmt mit dem Telefon überein",
  "safetyNumber.matchHint":
    "Lies alle {digits} Ziffern vom Bildschirm des Telefons ab und hake das nur an, wenn jede Gruppe gleich ist; danach erscheint die Freigabe. Die Zeichen im Titel dieser Zeile unterscheiden nur Zeilen voneinander und sind kein Vergleich.",
  "safetyNumber.unavailable":
    "Für diesen Eintrag ist keine Vergleichsnummer lesbar, hier gibt es also nichts, was du mit dem Gerät abgleichen könntest.",
  "sessions.rowTitle": "Sitzung {index}",
  "sessions.emptyTitle": "Keine Sitzungen",
  "sessions.emptyDescription": "Gerade ist nichts verbunden.",
  "sessions.tier": "Stufe",
  "sessions.tierNative": "nativ (IK)",
  "sessions.tierBrowser": "Browser (NX)",
  "sessions.suite": "Suite",
  "sessions.established": "Aufgebaut",
  "sessions.nativeCodeAbsent":
    "Native Sitzungen haben keinen Code pro Sitzung. Vergleiche stattdessen die langfristige Nummer dieses Geräts in seinem Eintrag oben.",
  "sessions.sasAdvisory":
    "Vergleiche diesen Code mit dem, den dieser Browser für diese Sitzung anzeigt, auf dessen Bildschirm. Eine Übereinstimmung erkennt versehentliches Routing zum falschen Gerät und manche Eingriffe ins Netzwerk – jemanden, der sich als dieses Gerät ausgibt, ohne diesem Browser auch seine Seite auszuliefern –, solange der Code, den dieser Browser geladen hat, ehrlich ist; gegen denjenigen, der diese Seite ausgeliefert hat, schützt sie nicht, und eine Übereinstimmung schließt niemanden aus, der dazwischensitzt.",
  "sessions.sasUnavailable":
    "Für diesen Kanal hat kein Sitzungscode diese Liste erreicht, hier gibt es also nichts, was du mit dem Browser vergleichen könntest, der ihn hält.",
  "sessions.webRowDescription":
    "Ein Browser-Kanal, den dieses Gerät offen hat. Sein Code für diese Sitzung steht unten.",
  "policy.requireE2eeTitle": "Verschlüsselten Kanal verlangen",
  "policy.requireE2eeDescription": "Klartext ablehnen, auch für Browser.",
  "policy.requireE2eeLabel": "E2EE verlangen",
  "policy.strictTitle": "Nur freigegebene native Client-Schlüssel",
  "policy.strictDescription":
    "Schließt Browser- und Legacy-Zugriff vollständig. Nur freigegebene native Client-Schlüssel erreichen die Anwendungsdaten.",
  "policy.strictLabel": "E2EE mit freigegebenen Clients verlangen",
  "policy.strictBlocked":
    "Das lässt sich nur am Gerät selbst ändern. Es lässt freigegebene native Client-Schlüssel zu und schließt Browser- und Legacy-Zugriff – auch diesen Browser, über den du das gerade liest –, also würde Einschalten von hier diese Sitzung beenden und keinen Weg zurück über sie lassen. Führe `ryco e2ee policy set --require-approved-client-e2ee` auf dem Rechner aus, auf dem das Gerät läuft; dort erreichst du es noch, falls das Ergebnis nicht das ist, was du wolltest.",
  "policy.gateRefusal":
    "Dieser Build kann nicht ändern, ob das Gerät nur freigegebene native Client-Schlüssel zulässt. Führe `ryco e2ee policy set --require-approved-client-e2ee` auf dem Rechner aus, auf dem das Gerät läuft.",
  "policy.valueUnreadable":
    "Der aktuelle Wert auf dem Gerät wurde hier nicht gelesen, daher sagt diese Zeile nichts darüber, wie er lautet.",
  "policy.withUnreadable": "{description} {unreadable}",
  "policy.generationTitle": "Regelgeneration",
  "policy.generationDescription":
    "Eine Generation zurückholen, die eine Wiederherstellung zurückgesetzt hat.",
  "policy.advance": "Erhöhen",
  "policy.generationAdvanced": "Regelgeneration erhöht.",
  "policy.effectiveRequireE2ee": "Wirksames requireE2EE",
  "policy.admittedPatterns": "Zugelassene Muster",
  "policy.suiteRegistry": "Suite-Verzeichnis",
  "policy.warnStrict":
    "requireApprovedClientE2EE schließt Browser- und Legacy-Zugriff vollständig. Danach erreichen nur freigegebene native Client-Schlüssel die Anwendungsdaten, und wenn jeder freigegebene Schlüssel verloren geht, ist der Fernzugriff auf dieses Gerät abgeschnitten, bis jemand ihn am Rechner wiederherstellt – was die Zulassungsregel nie lockert.",
  "policy.warnWithdrawal":
    "Das schränkt ein, was das Gerät zulässt, und schließt daher aktive Kanäle. Ungefähr betroffen sind gerade: {legacy} Legacy, {browser} Browser, {suite} auf einer zurückgezogenen Suite, dazu laufende Handshakes: {handshakes}. Diese Zahlen ändern sich, während du sie liest.",
  "policy.warnNoop": "Das ändert nichts: Das Gerät lässt bereits genau das zu.",
  "policy.warnWidenE2ee":
    "Ausschalten lässt wieder Klartext zu. Das Gerät nimmt dann wieder Relay-Daten an, die es nicht verschlüsselt hat, von Browsern und von Legacy-Clients, und der Hub überträgt sie in lesbarer Form. Jetzt wird nichts geschlossen – was sich ändert, ist, was das Gerät als Nächstes annimmt.",
  "policy.warnWidenStrict":
    "Das Zurücksetzen lässt Browser- und Legacy-Stufe wieder zu. Client-Schlüssel, die dieses Gerät nicht freigegeben hat, erreichen es bei ihrer nächsten Verbindung wieder, im Rahmen dessen, was die übrige Regel erlaubt.",
  "policy.noWithdrawal":
    "Laut Gerät schließt das keinen Kanal, den es gerade offen hat. Das ist eine Aussage über die aktiven Kanäle und nicht darüber, was das Gerät danach zulässt.",
  "policy.summaryCommitted":
    "Regel übernommen. Geschlossene Kanäle: {legacy} Legacy, {browser} Browser, {suite} mit zurückgezogener Suite; abgebrochene laufende Handshakes: {handshakes}.",
  "policy.summaryUnchanged":
    "Regel unverändert. Geschlossene Kanäle: {legacy} Legacy, {browser} Browser, {suite} mit zurückgezogener Suite; abgebrochene laufende Handshakes: {handshakes}.",
  "policy.recoverWarning":
    "Das setzt die Regelgeneration über jeden Wert hinaus, den dieses Gerät schon angeboten haben könnte, und der Sprung ist gewollt. Clients akzeptieren nur eine höhere Generation als die, die sie kennen, daher kann nichts unterhalb des neuen Werts je wieder angeboten werden. Hat eine Wiederherstellung den Eintrag zurückgesetzt, stellt das nicht die alten Werte wieder her: Es übernimmt die geschlossene Regel, die nur freigegebene native Client-Schlüssel zulässt und damit Browser- und Legacy-Zugriff vollständig schließt, auch jede gerade offene Browser-Sitzung aus der Ferne. Von hier aus lässt sich nicht erkennen, welcher der beiden Fälle eintritt. Sie wieder zu lockern ist eine eigene, ausdrückliche Regeländerung, und war ein Browser der einzige verbliebene Zugang zu diesem Gerät, muss sie am Rechner erfolgen.",
  "preview.title": "Diese Regeländerung anwenden?",
  "preview.leave": "Nicht ändern",
  "preview.apply": "Anwenden",
  "preview.applied": "Regel angewendet.",
  "fallback.waiting": "Wartet auf das Gerät.",
  "fallback.quietTitle": "Nichts ist zurückgefallen",
  "fallback.quiet":
    "In diesem Zeitraum ist nichts zurückgefallen. Gezählt wird, was passiert ist, nicht was passieren könnte – ein ruhiger Zeitraum sagt nichts über den nächsten.",
  "fallback.peerLegacy": "Gegenstelle sprach Legacy",
  "fallback.peerLegacyMeaning":
    "Die Gegenstelle hat den verschlüsselten Kanal nicht angenommen, daher hat dieser lesbare Daten übertragen.",
  "fallback.noAdvertisement": "Kein Angebot",
  "fallback.noAdvertisementMeaning":
    "Dieses Gerät konnte keinen verschlüsselten Kanal anbieten, oder das Angebot hat den Weg nicht überstanden. Welches von beiden, kann es nicht erkennen.",
  "fallback.last": "Zuletzt {time}",
  "fallback.lastWithOverflows": {
    one: "Zuletzt {time} · {count} Überlauf",
    other: "Zuletzt {time} · {count} Überläufe",
  },
  "fallback.retainedTitle": "Gespeicherte Vorkommen",
  "fallback.windowStarted": "Beobachtungszeitraum begann {time}.",
  "fallback.overflow":
    "Die gespeicherte Liste ist übergelaufen, sie gibt diesen Zeitraum also unvollständig wieder. Die Form dessen, was übrig ist, ist in keine Richtung ein Beleg.",
  "fallback.undersizedTitle": "Zu kleine Verbindung",
  "fallback.undersized":
    "Diese Verbindung gibt einen maximalen Block von {asserted} Bytes an, weniger als die {minimum} Bytes, die ein Angebot braucht. Nichts, was hineinpasst, kann eines tragen, daher bietet dieses Gerät auf dieser Verbindung nichts an.",
  "fallback.reset": "Zurücksetzen",
  "fallback.resetDone": "Fallback-Zähler zurückgesetzt.",
  "confirm.cancel": "Abbrechen",
  "action.approve.title": "Diesen Client-Schlüssel freigeben?",
  "action.approve.body":
    "Das Client-Gerät mit diesem Schlüssel kann dieses Gerät dann erreichen, höchstens mit der Rolle und Fähigkeit, die diese Freigabe nennt. Vergleiche zuerst seine Nummer mit dem Gerät. Die Freigabe gilt ab seiner nächsten Verbindung, nicht für etwas, das jetzt offen ist.",
  "action.approve.confirm": "Schlüssel freigeben",
  "action.narrow.title": "Einschränken, was dieser Client darf?",
  "action.narrow.body":
    "Alles, was dieses Gerät mit den weiteren Berechtigungen offen hat, wird sofort geschlossen – das Gerät bestätigt die Änderung erst, wenn diese Kanäle zu sind. Es kann sich nur wieder verbinden, solange die Rolle, mit der es sich verbindet, unter die neue Obergrenze passt. Die Rolle, mit der es sich vorgestellt hat, passt; hat der Hub die Rolle seines Kontos seitdem erhöht, wird es abgelehnt, nicht eingeschränkt. Seine Fähigkeiten bleiben genau, wie sie sind; nur die Obergrenze sinkt, und die Fähigkeiten zu ändern ist ein eigener Befehl auf dem Gerät.",
  "action.narrow.confirm": "Berechtigungen beschränken",
  "action.revoke.title": "Diesen Client-Schlüssel widerrufen?",
  "action.revoke.body":
    "Das Gerät verliert sofort den Zugriff: Jeder Kanal, den es offen hat, wird geschlossen, bevor das bestätigt wird. Es kann sich nicht wieder verbinden, außer der Schlüssel wird am Gerät selbst erneut freigegeben (`ryco e2ee client approve`) oder sein Eintrag wird gelöscht und das Gerät stellt sich neu vor – dieses Panel gibt einen widerrufenen Schlüssel nicht erneut frei. Der Eintrag bleibt, damit du siehst, dass er widerrufen wurde.",
  "action.revoke.confirm": "Schlüssel widerrufen",
  "action.purge.title": "Diesen Client-Eintrag löschen?",
  "action.purge.body":
    "Dieselbe sofortige Trennung wie beim Widerrufen, und der Eintrag verschwindet mit – nichts zeigt danach mehr, dass dieses Gerät je hier war. Verbindet es sich wieder, kommt es als Fremder und koppelt sich von vorn.",
  "action.purge.confirm": "Eintrag löschen",
  "action.open-window.title": "Kopplungsfenster für diesen Fingerabdruck öffnen?",
  "action.open-window.body":
    "Für kurze Zeit nimmt dieses Gerät eine Vorstellung an, und nur vom Schlüssel mit dem Fingerabdruck, den du angibst. Lies diesen Fingerabdruck am Gerät selbst ab – ein Fenster mit dem falschen lässt das falsche Gerät herein.",
  "action.open-window.confirm": "Fenster öffnen",
  "action.close-window.title": "Kopplungsfenster schließen?",
  "action.close-window.body":
    "Kein neues Gerät kann sich vorstellen, bis du ein neues öffnest. Was sich schon vorgestellt hat, behält seinen Eintrag.",
  "action.close-window.confirm": "Fenster schließen",
  "action.clear-refusals.title": "Zähler der abgelehnten Versuche zurücksetzen?",
  "action.clear-refusals.body":
    "Der Zähler geht auf null zurück. Tu das, sobald du dich um die Ursache gekümmert hast, damit der nächste Wert vom nächsten Ereignis handelt und nicht von der Vergangenheit.",
  "action.clear-refusals.confirm": "Zähler zurücksetzen",
  "action.rotate-prekey.title": "Neuen Agreement-Prekey ausstellen?",
  "action.rotate-prekey.body":
    "Das Gerät erzeugt sofort ein neues Schlüsselpaar und Zertifikat. Clients übernehmen den neuen bei ihrer nächsten Verbindung; nichts, was schon offen ist, wird gestört.",
  "action.rotate-prekey.confirm": "Prekey rotieren",
  "action.recover-policy.title": "Regelgeneration erhöhen?",
  "action.recover-policy.confirm": "Generation erhöhen",
  "action.reset-fallback.title": "Fallback-Zähler zurücksetzen?",
  "action.reset-fallback.body":
    "Beide Zähler und die gespeicherte Liste werden geleert, und ein neuer Beobachtungszeitraum beginnt. Was aufgezeichnet war, ist weg; sonst ändert sich nichts.",
  "action.reset-fallback.confirm": "Zähler zurücksetzen",
  "action.remint-continuity.title": "Kontinuität brechen und neue Abstammungslinie erzeugen?",
  "action.remint-continuity.body":
    "Jedes Gerät, das hier gekoppelt ist, muss die ganze Kopplung erneut persönlich durchlaufen, bevor es sich wieder verbinden kann. Tu das, wenn du glaubst, dass die Abstammungslinie falsch ist, nicht zum Aufräumen.",
  "action.remint-continuity.confirm": "Neue Linie erzeugen",
  "action.break-continuity.title": "Kontinuitätskette brechen?",
  "action.break-continuity.body":
    "Die Abstammungslinie behält ihren Namen, aber jedes Gerät, das sich dieses Gerät gemerkt hat, muss die Kopplung erneut durchlaufen, bevor es sich wieder verbinden kann.",
  "action.break-continuity.confirm": "Kette brechen",
  "record.revokePendingNote":
    "Das ist eine Anfrage, die noch niemand freigegeben hat. Widerrufen sperrt diesen Schlüssel hier; um die Anfrage abzuweisen, ohne das Gerät zu sperren, lösche sie stattdessen – dann kann es sich erneut vorstellen.",
  "record.subjectPrompt":
    "Das gilt für den Schlüssel unten und für keinen anderen. Prüfe den Fingerabdruck am Gerät, das du meinst: Zwei Geräte, die unter einem Konto gekoppelt sind, unterscheidet hier sonst nichts.",
  "approval.roleUnknownPending":
    "Diese Anfrage sagt nicht, mit welcher Rolle sich das Gerät verbindet, daher könnte keine Freigabe von hier es hereinlassen. Lass das Gerät es noch einmal versuchen: Sein nächster Versuch erfasst die Rolle, und die Freigabe erscheint in dieser Zeile.",
  "approval.revokedNotice":
    "Ein widerrufener Schlüssel wird hier nicht erneut freigegeben. Die Rolle in diesem Eintrag ist die, mit der sich das Gerät vorgestellt hat, und der Hub öffnet seine Kanäle jetzt vielleicht unter einer anderen – eine kleinere Obergrenze würde das Gerät ablehnen, eine größere würde gewähren, was der Hub nicht mehr vergibt. Lösche den Eintrag, lass das Gerät sich neu vorstellen und gib die neue Anfrage hier frei, oder nenne die Rolle auf dem Gerät mit `ryco e2ee client approve --max-role`.",
  "approval.numberPrompt":
    "Die Nummer unten ist die, die du mit dem Telefon verglichen hast; lies sie vor dem Bestätigen noch einmal.",
  "approval.partitionWarning": {
    one: "{count} Anfrage wartet unter diesem Konto bei diesem Hub. Ein Hub kann unter diesem Konto eine mit einem eigenen Schlüssel öffnen, und sie sieht bis auf Fingerabdruck und Nummer genau aus wie die des Telefons. Gib nur die Zeile frei, deren Nummer mit dem Telefon in deiner Hand übereinstimmt, und lösche alle, die du nicht zuordnen kannst.",
    other:
      "{count} Anfragen warten unter diesem Konto bei diesem Hub. Ein Hub kann unter diesem Konto eine mit einem eigenen Schlüssel öffnen, und sie sieht bis auf Fingerabdruck und Nummer genau aus wie die des Telefons. Gib nur die Zeile frei, deren Nummer mit dem Telefon in deiner Hand übereinstimmt, und lösche alle, die du nicht zuordnen kannst.",
  },
  "approval.title": "Diesen Client-Schlüssel als {role} freigeben?",
  "approval.confirm": "Als {role} freigeben",
  "approval.ceiling.viewer":
    "Dieses Gerät verbindet sich als Betrachter, also wird es mit dieser Obergrenze freigegeben: Es kann höchstens lesen, was da ist. Eine kleinere Obergrenze würde das Gerät ablehnen statt es einzuschränken – soll dieses Konto auf diesem Gerät nicht so viel dürfen, widerrufe den Schlüssel stattdessen.",
  "approval.ceiling.operator":
    "Dieses Gerät verbindet sich als Bediener, also wird es mit dieser Obergrenze freigegeben: Es kann höchstens Dateien bearbeiten und Terminals ausführen. Eine kleinere Obergrenze würde das Gerät ablehnen statt es einzuschränken – soll dieses Konto auf diesem Gerät nicht so viel dürfen, widerrufe den Schlüssel stattdessen.",
  "approval.ceiling.owner":
    "Dieses Gerät verbindet sich als Besitzer, also wird es mit dieser Obergrenze freigegeben: Es kann höchstens zusätzlich Zugangsdaten und Server-Regeln ändern. Eine kleinere Obergrenze würde das Gerät ablehnen statt es einzuschränken – soll dieses Konto auf diesem Gerät nicht so viel dürfen, widerrufe den Schlüssel stattdessen.",
  "approval.capability":
    "Es erhält die eine Fähigkeit, die ein Relay-Kanal überträgt, {capabilities} – ein Schlüssel, der ohne Fähigkeit freigegeben wird, wird von nichts zugelassen und könnte sich gar nicht verbinden.",
  "qr.title": "Dieses Telefon bestätigen",
  "qr.description":
    "Öffne auf dem neuen Telefon die Gerätebestätigung und scanne diesen Code. Er ist an den Schlüssel dieses Telefons gebunden und läuft nach fünf Minuten ab.",
  "qr.imageTitle": "Gerätefreigabe – mit Ryco auf dem neuen Telefon scannen",
  "qr.note":
    "Der Code enthält kein Secret und gewährt allein keinen Zugriff. Ryco verbindet sich nach dem Scan neu und weist beide Geräteschlüssel nach.",
  "qr.done": "Fertig",
} as const satisfies TranslationCatalog<typeof settingsSecurityMessages.source>;
