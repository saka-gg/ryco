/**
 * German for revoking a node. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then). Each sentence claims exactly what the
 * English one does: `machineAccess/hostedNodeRevoke.ts` says why.
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { nodeRevokeMessages } from "../en/nodeRevoke.ts";

export default {
  title: "{node} widerrufen?",
  subjectPrompt:
    "Vergleiche die ID unten mit dem Gerät, das du meinst. Zwei Geräte können gleich heißen, und nur dieser Wert unterscheidet sie.",
  revokedNotice:
    "Der Zugriff von {label} wurde widerrufen. Der Rechner wurde für alle Konten dieses Hubs entfernt. Das lässt sich nicht rückgängig machen.",
  "subject.node": "Gerät",
  "subject.id": "Geräte-ID",
  "subject.platform": "Plattform",
  "subject.unknownPlatform": "Unbekannte Plattform",
  "consequence.access":
    "Jede Hub-Berechtigung für dieses Gerät gilt ab sofort nicht mehr, und zwar für alle, die über diesen Hub Zugriff haben, nicht nur für dich. Relay-Kanäle, die es gerade offen hat, werden geschlossen.",
  "consequence.direct":
    "Clients, die direkt mit diesem Gerät gekoppelt sind, betrifft das nicht: Sie funktionieren weiter. Verwaltet werden sie auf dem Gerät selbst, mit dem Befehl ryco auth.",
  "consequence.directory":
    "Es verschwindet für alle Konten dieses Hubs aus der Geräteliste, nicht nur für deins, und bleibt weg. Rückgängig machen lässt sich das hier nicht, und es gibt keinen Zustand, in den es zurückkehren kann.",
  "consequence.return":
    "Soll das Gerät zurückkommen, beginnt das auf dem Gerät selbst: Wähle dort „Diesen Hub verlassen“ und registriere es dann neu, mit einem neuen Gerätecode und deiner Freigabe. Das ist eine neue Registrierung, keine Wiederverbindung.",
  "consequence.reach":
    "All das wird hier auf dem Hub festgehalten. Ein Gerät, das offline, nicht erreichbar oder längst weg ist, wird genauso widerrufen. Genau dafür ist es hier.",
  confirm: "Dieses Gerät widerrufen",
  pending: "Wird widerrufen …",
  cancel: "Abbrechen",
  dismiss: "Zurück zur Liste",
  "failure.invalidResponse":
    "Der Hub hat die Anfrage angenommen, aber seine Antwort war nicht lesbar. Ob das Gerät widerrufen wurde, ist hier nicht bekannt. Aktualisiere die Liste und sieh nach, bevor du es noch einmal versuchst.",
  "failure.transport":
    "Die Anfrage hat diesen Browser verlassen, aber es kam keine Antwort. Ob das Gerät widerrufen wurde, ist hier nicht bekannt. Prüfe deine Verbindung, aktualisiere dann die Liste und sieh nach, bevor du es noch einmal versuchst.",
  "failure.transport.app":
    "Die Anfrage hat dieses Gerät verlassen, aber es kam keine Antwort. Ob das andere Gerät widerrufen wurde, ist hier nicht bekannt. Prüfe deine Verbindung, aktualisiere dann die Liste und sieh nach, bevor du es noch einmal versuchst.",
  "failure.csrf":
    "Diese Anfrage konnte nicht überprüft werden, deshalb wurde nichts geändert. Lade die Seite neu und versuche es noch einmal.",
  "failure.csrf.app":
    "Diese Anfrage konnte nicht überprüft werden, deshalb wurde nichts geändert. Schließe diesen Bildschirm und versuche es noch einmal.",
  "failure.unauthorized":
    "Deine Hub-Sitzung ist nicht mehr gültig, deshalb wurde nichts geändert. Melde dich an und versuche es noch einmal.",
  "failure.forbidden":
    "Nur ein Besitzer dieses Hubs kann ein Gerät widerrufen. Es wurde nichts geändert.",
  "failure.notFound":
    "Der Hub hat kein aktives Gerät mit dieser ID: Es wurde schon widerrufen oder gehört nicht zu diesem Hub. So oder so gibt es hier nichts mehr zu widerrufen.",
  "failure.conflict":
    "Der Hub hat eine widersprüchliche Änderung an diesem Gerät gemeldet, deshalb wurde nichts geändert. Aktualisiere und sieh es dir noch einmal an, bevor du es erneut versuchst.",
  "failure.rateLimited":
    "Der Hub nimmt gerade keine weiteren Änderungen von Besitzern an, deshalb wurde nichts geändert. Warte ein wenig und versuche es noch einmal.",
  "failure.badRequest": "Der Hub hat diese Anfrage abgelehnt, deshalb wurde nichts geändert.",
  "failure.fallback":
    "Das Gerät konnte nicht widerrufen werden. Es wurde nichts geändert. Versuche es gleich noch einmal.",
} as const satisfies TranslationCatalog<typeof nodeRevokeMessages.source>;
