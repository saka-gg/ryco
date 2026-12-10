/** Settings a device keeps about itself: agent CPU priority, simulators, preview ports and its logs folder. */
import { defineMessages } from "../../messages.ts";

export const settingsNodeMessages = defineMessages("settingsNode", {
  "priority.title": "Agent processes",
  "priority.name": "Lower agent CPU priority",
  "priority.description":
    "Run agents and everything they start (tests, builds, browsers) at a lower CPU priority, so Ryco, its UI and Git stay responsive when agents load this machine. Applies to agents started after the change (OpenCode: when its shared server restarts).",
  "priority.unsupported":
    "This node does not support agent priority. Update the node to change this setting.",
  "simulators.title": "Simulators",
  "simulators.unsupported":
    "This node does not support these settings. Update the node to change them.",
  "simulators.useName": "Use simulators",
  "simulators.useDescription":
    "Run iOS Simulators and Android Emulators from Ryco: the device pane in chats, and the device tools agents use. Off stops new boots and attaches; running devices keep running until you shut them down.",
  "simulators.agentsName": "Agents can use simulators",
  "simulators.agentsDescription":
    "Give agents Ryco's device tools to read the screen, tap, type and launch apps on simulators. Applies to agent sessions started after the change; a running session is refused at its next device call once this is off.",
  "simulators.agentsOff": "Off while Use simulators is off.",
  "previews.title": "Previews",
  "previews.name": "Forward preview ports",
  "previews.description":
    "Let the desktop app show this device's localhost dev servers on the computer you sit at. Only ports someone opens are forwarded, only to this device's own loopback, and only for sessions that can use its terminal. Off refuses new forwards and closes open ones.",
  "previews.unsupported":
    "This node does not support port forwarding. Update the node to change this.",
  "logs.title": "Diagnostics",
  "logs.localTraceFile": "Local trace file.",
  "logs.terminalOnly": "Terminal logs only.",
  "logs.localTraceFileExporting": "Local trace file. OTLP exporting {exports}.",
  "logs.terminalOnlyExporting": "Terminal logs only. OTLP exporting {exports}.",
  "logs.tracesTo": "traces to {url}",
  "logs.metricsTo": "metrics to {url}",
  "logs.noEditors": "No available editors found.",
  "logs.openFailed": "Unable to open logs folder.",
  "logs.resolving": "Resolving logs directory…",
  "logs.elsewhere": "This path is on {device}; open it from that machine.",
  "logs.opening": "Opening…",
  "logs.open": "Open logs folder",
  "priority.resetName": "lower agent CPU priority",
  "previews.resetName": "forward preview ports",
});
