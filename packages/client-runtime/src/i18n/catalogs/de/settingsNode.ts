/**
 * German for Einstellungen, die ein Gerät über sich selbst speichert. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsNodeMessages } from "../en/settingsNode.ts";

export default {
  "priority.title": "Agent-Prozesse",
  "priority.name": "CPU-Priorität von Agents senken",
  "priority.description":
    "Agents und alles, was sie starten (Tests, Builds, Browser), mit niedrigerer CPU-Priorität ausführen, damit Ryco, seine Oberfläche und Git reaktionsschnell bleiben, wenn Agents diesen Rechner auslasten. Gilt für Agents, die nach der Änderung starten (OpenCode: wenn sein gemeinsamer Server neu startet).",
  "priority.unsupported":
    "Dieses Gerät unterstützt keine Agent-Priorität. Aktualisiere es, um diese Einstellung zu ändern.",
  "simulators.title": "Simulatoren",
  "simulators.unsupported":
    "Dieses Gerät unterstützt diese Einstellungen nicht. Aktualisiere es, um sie zu ändern.",
  "simulators.useName": "Simulatoren verwenden",
  "simulators.useDescription":
    "iOS-Simulatoren und Android-Emulatoren aus Ryco heraus ausführen: der Gerätebereich in Chats und die Geräte-Tools der Agents. Aus verhindert neue Starts und Verbindungen; laufende Geräte laufen weiter, bis du sie herunterfährst.",
  "simulators.agentsName": "Agents dürfen Simulatoren verwenden",
  "simulators.agentsDescription":
    "Agents die Geräte-Tools von Ryco geben, um auf Simulatoren den Bildschirm zu lesen, zu tippen, Text einzugeben und Apps zu starten. Gilt für Agent-Sitzungen, die nach der Änderung starten; ist es aus, wird eine laufende Sitzung beim nächsten Gerätezugriff abgewiesen.",
  "simulators.agentsOff": "Aus, solange „Simulatoren verwenden“ aus ist.",
  "previews.title": "Vorschauen",
  "previews.name": "Vorschau-Ports weiterleiten",
  "previews.description":
    "Die Desktop-App zeigt die localhost-Dev-Server dieses Geräts auf dem Computer, an dem du sitzt. Weitergeleitet werden nur Ports, die jemand öffnet, nur an die eigene Loopback-Adresse dieses Geräts und nur für Sitzungen, die sein Terminal nutzen dürfen. Aus lehnt neue Weiterleitungen ab und schließt offene.",
  "previews.unsupported":
    "Dieses Gerät unterstützt keine Port-Weiterleitung. Aktualisiere es, um das zu ändern.",
  "logs.title": "Diagnose",
  "logs.localTraceFile": "Lokale Trace-Datei.",
  "logs.terminalOnly": "Nur Terminal-Logs.",
  "logs.localTraceFileExporting": "Lokale Trace-Datei. OTLP exportiert {exports}.",
  "logs.terminalOnlyExporting": "Nur Terminal-Logs. OTLP exportiert {exports}.",
  "logs.tracesTo": "Traces an {url}",
  "logs.metricsTo": "Metriken an {url}",
  "logs.noEditors": "Kein verfügbarer Editor gefunden.",
  "logs.openFailed": "Der Log-Ordner konnte nicht geöffnet werden.",
  "logs.resolving": "Log-Ordner wird ermittelt …",
  "logs.elsewhere": "Dieser Pfad liegt auf {device}; öffne ihn von dort.",
  "logs.opening": "Öffnet …",
  "logs.open": "Log-Ordner öffnen",
  "priority.resetName": "niedrigere CPU-Priorität für Agents",
  "previews.resetName": "Weiterleitung von Vorschau-Ports",
} as const satisfies TranslationCatalog<typeof settingsNodeMessages.source>;
