/**
 * German for adding a device by the code it shows. Machine-translated; needs review by a fluent
 * reader (`review: "machine"` in SUPPORTED_LOCALES until then). The details to compare are named
 * as the device names them (`settingsAccount`, `enrollment.*`).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { hubEnrollmentMessages } from "../en/hubEnrollment.ts";

export default {
  step: "Schritt {step} von {total}",
  cancel: "Abbrechen",

  "enter.step": "Gerätecode eingeben",
  "enter.title": "Gerät hinzufügen",
  "enter.description":
    "Verknüpfe einen Computer, auf dem Ryco läuft, mit deinem Konto. Dann erreichst du seine Projekte und Agents aus jedem Browser.",
  "start.title": "Starte die Verknüpfung auf dem Computer",
  "start.source": "Wo Ryco läuft",
  "start.source.desktop": "Desktop-App",
  "start.source.terminal": "Terminal",
  "start.desktop":
    "Öffne in Ryco Desktop <path>Einstellungen → Konto</path> und wähle <action>Anmelden</action>. Die Anmeldung dort verknüpft den Computer von selbst, ohne Code.",
  "start.otherHub":
    "Nutzt du einen anderen Hub als den Standard? Stelle dort zuerst seine Adresse ein: <address>{hub}</address>. Zeigt Ryco Desktop einen Gerätecode, gib ihn unten ein.",
  "start.install":
    "Noch kein Ryco dort? Installiere es zuerst mit <command>npm install -g ryco-cli</command>.",
  "code.title": "Gib den angezeigten Code ein",
  "code.label": "Gerätecode",
  "code.submit": "Gerät prüfen",
  "code.submitting": "Wird gesucht …",
  "code.hint":
    "Codes laufen nach zehn Minuten ab. Du vergleichst die Angaben des Geräts, bevor etwas freigegeben wird.",
  "code.login":
    "Meldest du dich mit Passwort und Zwei-Faktor-Authentifizierung an? Führe stattdessen auf dem Gerät <command>ryco hub login</command> aus, dann brauchst du keinen Code.",

  "review.step": "Prüfen und freigeben",
  "review.title": "Ist das dein Gerät?",
  "review.description":
    "Vergleiche diese Angaben mit denen, die das Gerät zeigt, vor allem den Fingerabdruck. Gib es nur frei, wenn jedes Feld übereinstimmt.",
  "review.label": "Bezeichnung",
  "review.platform": "Plattform",
  "review.version": "Version",
  "review.algorithm": "Algorithmus",
  "review.fingerprint": "Fingerabdruck",
  "review.expires": "Läuft ab",
  "review.approve": "Gerät freigeben",
  "review.approving": "Wird freigegeben …",
  "review.deny": "Ablehnen",
  "review.denyWarning": "Für diesen Gerätecode ist die Ablehnung endgültig.",
  "review.denyConfirm": "Ablehnung bestätigen",
  "review.denyCancel": "Weiter prüfen",

  "done.approvedTitle": "Gerät hinzugefügt",
  "done.approved":
    "Es schließt die Verknüpfung selbst ab und erscheint in ein paar Sekunden auf deiner Startseite.",
  "done.deniedTitle": "Anfrage abgelehnt",
  "done.denied":
    "Dieser Code lässt sich nicht noch einmal verwenden. Starte die Verknüpfung bei Bedarf auf dem Gerät neu.",
  "done.back": "Zurück zu deinen Geräten",

  "failure.approvalUnknown":
    "Das Ergebnis der Freigabe ist unbekannt. Gib den Gerätecode noch einmal ein, um den aktuellen Stand zu prüfen.",
  "failure.enrollment_unavailable":
    "Die Registrierung des Geräts ist nicht verfügbar oder abgelaufen.",
  "failure.not_found": "Das Angefragte ist nicht mehr verfügbar.",
  "failure.conflict": "Die Anfrage wurde schon verwendet.",
  "failure.invalid_request": "Die Antwort war fehlerhaft oder abgelaufen.",
  "failure.rate_limited": "Zu viele Versuche. Warte kurz und versuche es noch einmal.",
  "failure.forbidden": "Du bist zu dieser Aktion nicht berechtigt.",
  "failure.csrf_rejected":
    "Die Anfrage konnte nicht überprüft werden. Lade neu und versuche es noch einmal.",
  "failure.request-timeout":
    "Der Hub hat nicht rechtzeitig geantwortet. Prüfe deine Verbindung und versuche es noch einmal.",
  "failure.transport-unavailable":
    "Ryco konnte den Hub nicht erreichen. Prüfe deine Verbindung und versuche es noch einmal.",
  "failure.unavailable": "Der Hub ist vorübergehend nicht verfügbar.",
} as const satisfies TranslationCatalog<typeof hubEnrollmentMessages.source>;
