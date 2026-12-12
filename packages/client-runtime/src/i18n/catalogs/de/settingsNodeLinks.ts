/**
 * German for Einstellungen → Alle Geräte → Verknüpfte Geräte. Machine-translated; needs review by
 * a fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsNodeLinksMessages } from "../en/settingsNodeLinks.ts";

export default {
  "section.title": "Verknüpfte Geräte",
  "section.description":
    "Ein Agent auf einem verknüpften Gerät kann auf dem anderen Gerät Threads auflisten, lesen und starten, mit der Rolle, die ihm dieses Gerät gibt.",
  "section.link": "Geräte verknüpfen …",
  "section.empty":
    "Noch keine Verknüpfungen. Verknüpfe zwei Geräte, damit ein Agent auf einem am anderen arbeiten kann.",
  "section.noNodes":
    "Zum Verknüpfen brauchst du zwei Geräte, die dir gehören und eine aktuelle Ryco-Version ausführen.",
  "node.loading": "Verknüpfungen werden geladen …",
  "node.connect": "Verknüpfungen laden",
  "node.timeout": "{node} hat sich nicht rechtzeitig verbunden. Versuche es erneut.",
  "node.loadFailed": "Verknüpfungen konnten nicht geladen werden: {message}",
  "node.retry": "Erneut versuchen",
  "node.none": "Keine Verknüpfungen.",
  "unavailable.offline": "{node} ist offline",
  "unavailable.owner": "Du brauchst Besitzer-Zugriff auf {node}",
  "unavailable.update": "Aktualisiere Ryco auf {node}, um es zu verknüpfen",
  "unavailable.unknown-version": "Warte, bis {node} verbunden ist",
  "role.viewer": "Betrachter",
  "role.operator": "Bediener",
  "role.viewerDescription": "Liest Projekte und Threads",
  "role.operatorDescription": "Startet, lenkt und stoppt auch Threads",
  "link.detail": "{role} · {state}",
  "link.detailTransports": "{role} · {state} · {transports}",
  "transport.direct": "Direkt",
  "transport.hub": "Hub",
  "outbound.title": "{node} kann auf {peer} handeln",
  "inbound.title": "Eingehender Zugriff von {peer} auf {node}",
  "outbound.broken": "{node} → {peer} muss neu verknüpft werden",
  "outbound.missing":
    "Auf {peer} fehlt die passende Verknüpfung. Verknüpfe die Geräte erneut, um den Zugriff wiederherzustellen.",
  "outbound.repair": "Neu verknüpfen …",
  "inbound.unused": "Auf {peer} fehlt die passende Verknüpfung",
  "inbound.authorized": "Eingehender Zugriff über den Hub erlaubt",
  "remove.pairedDescription":
    "Die Verknüpfung wird auf beiden Geräten entfernt und der Zugriff von {node} auf {peer} widerrufen. Der Zugriff in der Gegenrichtung bleibt unverändert.",
  "outbound.ask": "Agents fragen vorher",
  "outbound.askLabel": "Agents auf {node} fragen, bevor sie auf {peer} handeln",
  "outbound.lastConnected": "Zuletzt verbunden {time}",
  "outbound.neverConnected": "Noch nicht verbunden",
  "outbound.lastError": "Letzter Fehler: {message}",
  "inbound.redeemed": "Verknüpft {time}",
  "inbound.pending": "Warte, bis {peer} die Verknüpfung abschließt",
  "remove.action": "Entfernen",
  "remove.removing": "Wird entfernt …",
  "remove.outboundTitle": "{node} nicht mehr auf {peer} handeln lassen?",
  "remove.outboundDescription":
    "Agents auf {node} verlieren sofort den Zugriff auf {peer}. Eine Verknüpfung in die andere Richtung bleibt, bis du sie ebenfalls entfernst.",
  "remove.inboundTitle": "Zugriff von {peer} auf {node} widerrufen?",
  "remove.inboundDescription":
    "Agents auf {peer} werden auf {node} sofort abgewiesen. Eine Verknüpfung in die andere Richtung bleibt, bis du sie ebenfalls entfernst.",
  "remove.cancel": "Abbrechen",
  "remove.failed": "Die Verknüpfung konnte nicht entfernt werden: {message}",
  "update.failed": "Die Einstellung konnte nicht geändert werden: {message}",
  "dialog.title": "Geräte verknüpfen",
  "dialog.description":
    "Ein Agent auf einem Gerät kann dann am anderen arbeiten: dort Threads auflisten, lesen und starten.",
  "dialog.first": "Erstes Gerät",
  "dialog.second": "Zweites Gerät",
  "dialog.pickedFirst": "Als erstes Gerät gewählt",
  "dialog.direction": "{node} kann auf {peer} handeln",
  "dialog.role": "Rolle auf {peer}",
  "dialog.ask": "Agents fragen, bevor sie handeln",
  "dialog.askDescription":
    "Aus: Agents auf {node} starten und lenken Threads auf {peer}, ohne zu fragen.",
  "dialog.bothDirections": "Beide Richtungen",
  "dialog.bothDirectionsDescription":
    "Auch {second} auf {first} handeln lassen. Jedes Gerät kann seine Richtung später entfernen.",
  "dialog.cancel": "Abbrechen",
  "dialog.close": "Schließen",
  "dialog.submit": "Verknüpfen",
  "dialog.submitting": "Wird verknüpft …",
  "dialog.tryAgain": "Erneut versuchen",
  "dialog.connecting": "Verbinde mit {node} …",
  "dialog.connectFailed": "Keine Verbindung zu {node}: {message}",
  "dialog.identityChanged":
    "Ein Gerät hat seine Identität geändert. Schließe diesen Dialog und prüfe die Geräte vor dem erneuten Verknüpfen.",
  "step.waiting": "Wartet",
  "step.preparing": "Bitte {peer} um eine Einladung …",
  "step.redeeming": "{node} verbindet sich mit {peer} …",
  "step.linked": "Verknüpft",
  "step.failed": "Fehlgeschlagen: {message}",
  "hub.registered": "Auch über den Hub erreichbar",
  "hub.registeredOnly": "{node} erreicht {peer} über den Hub",
  "hub.skipped": "Nur direkt: nicht beim Hub registriert",
  "hub.skippedOnly":
    "Nicht beim Hub registriert, dem einzigen Weg von {node} zu {peer}. Verknüpfe erneut über den Hub.",
  "hub.failed": "Nicht beim Hub registriert: {message}",
  "outcome.linked": "Die Geräte sind verknüpft.",
  "outcome.partial":
    "Eine Richtung ist verknüpft. Die andere ist fehlgeschlagen; behebe, was dort steht, und verknüpfe erneut.",
  "outcome.failed": "Die Geräte konnten nicht verknüpft werden.",
} as const satisfies TranslationCatalog<typeof settingsNodeLinksMessages.source>;
