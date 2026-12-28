/**
 * Settings → Devices & connections → Linked devices: each device's links in both directions
 * and the "Link devices" dialog. Its own namespace because the section is its own lazily loaded chunk.
 *
 * Roles, unavailable reasons and transports are keyed by the contract's ids (`role.operator`,
 * `unavailable.update`, `transport.hub`).
 */
import { defineMessages } from "../../messages.ts";

export const settingsNodeLinksMessages = defineMessages("settingsNodeLinks", {
  "section.title": "Linked devices",
  "section.description":
    "An agent on a linked device can list, read and start threads on the other one, with the role that device grants it.",
  "section.link": "Link devices…",
  "section.empty": "No links yet. Link two devices so an agent on one can work on the other.",
  "section.noNodes": "Linking needs two devices you own that run a current version of Ryco.",
  "node.loading": "Loading links…",
  "node.connect": "Load links",
  "node.timeout": "{node} did not connect in time. Try again.",
  "node.loadFailed": "Couldn't load links: {message}",
  "node.retry": "Retry",
  "unavailable.offline": "{node} is offline",
  "unavailable.owner": "You need owner access to {node}",
  "unavailable.update": "Update Ryco on {node} to link it",
  "unavailable.unknown-version": "Waiting for {node} to connect",
  "role.viewer": "Viewer",
  "role.operator": "Operator",
  "role.viewerDescription": "Reads projects and threads",
  "role.operatorDescription": "Also starts, steers and stops threads",
  "link.detail": "{role} · {state}",
  "link.detailTransports": "{role} · {state} · {transports}",
  "transport.direct": "Direct",
  "transport.hub": "Hub",
  "outbound.title": "{node} can act on {peer}",
  "inbound.title": "Incoming access from {peer} to {node}",
  "outbound.broken": "{node} → {peer} needs repair",
  "outbound.missing":
    "{peer} no longer has the matching link. Link these devices again to restore access.",
  "outbound.repair": "Relink…",
  "inbound.unused": "{peer} no longer has the matching link",
  "inbound.authorized": "Incoming Hub access allowed",
  "remove.pairedDescription":
    "This removes the link from both devices and revokes access from {node} to {peer}. Access in the other direction stays unchanged.",
  "outbound.ask": "Agents ask first",
  "outbound.askLabel": "Agents on {node} ask before acting on {peer}",
  "outbound.lastConnected": "Last connected {time}",
  "outbound.neverConnected": "Not connected yet",
  "outbound.lastError": "Last error: {message}",
  "inbound.redeemed": "Linked {time}",
  "inbound.pending": "Waiting for {peer} to finish linking",
  "remove.action": "Remove",
  "remove.removing": "Removing…",
  "remove.outboundTitle": "Stop {node} acting on {peer}?",
  "remove.outboundDescription":
    "Agents on {node} lose access to {peer} at once. A link the other way stays until you remove it too.",
  "remove.inboundTitle": "Revoke {peer}'s access to {node}?",
  "remove.inboundDescription":
    "Agents on {peer} are refused on {node} at once. A link the other way stays until you remove it too.",
  "remove.cancel": "Cancel",
  "remove.failed": "Couldn't remove the link: {message}",
  "update.failed": "Couldn't change the setting: {message}",
  "dialog.title": "Link devices",
  "dialog.description":
    "An agent on one device can then work on the other: list, read and start threads there.",
  "dialog.first": "First device",
  "dialog.second": "Second device",
  "dialog.pickedFirst": "Picked as the first device",
  "dialog.direction": "{node} can act on {peer}",
  "dialog.role": "Role on {peer}",
  "dialog.ask": "Agents ask before acting",
  "dialog.askDescription":
    "Off: agents on {node} start and steer threads on {peer} without asking.",
  "dialog.bothDirections": "Both directions",
  "dialog.bothDirectionsDescription":
    "Also let {second} act on {first}. Either device can remove its direction later.",
  "dialog.cancel": "Cancel",
  "dialog.close": "Close",
  "dialog.submit": "Link",
  "dialog.submitting": "Linking…",
  "dialog.tryAgain": "Try again",
  "dialog.connecting": "Connecting to {node}…",
  "dialog.connectFailed": "Couldn't connect to {node}: {message}",
  "dialog.identityChanged":
    "A device changed its identity. Close this dialog and check the devices before linking again.",
  "step.waiting": "Waiting",
  "step.preparing": "Asking {peer} for an invite…",
  "step.redeeming": "{node} is connecting to {peer}…",
  "step.linked": "Linked",
  "step.failed": "Failed: {message}",
  "hub.registered": "Also reachable through the Hub",
  "hub.registeredOnly": "{node} reaches {peer} through the Hub",
  "hub.skipped": "Direct only: not registered with the Hub",
  "hub.skippedOnly":
    "Not registered with the Hub, the only way {node} reaches {peer}. Link again from the Hub.",
  "hub.failed": "Not registered with the Hub: {message}",
  "outcome.linked": "The devices are linked.",
  "outcome.partial": "One direction is linked. The other failed; fix what it says and link again.",
  "outcome.failed": "The devices could not be linked.",
});
