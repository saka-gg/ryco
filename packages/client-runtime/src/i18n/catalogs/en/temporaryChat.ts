/** Temporary chats: starting one, what deletes it and when, keeping it, and what stays. */
import { defineMessages } from "../../messages.ts";

export const temporaryChatMessages = defineMessages("temporaryChat", {
  title: "Temporary chat",
  "pill.off": "Temporary",
  "pill.offHint": "Start a chat that deletes itself",
  "pill.hint": "{status}. Right-click to choose when.",
  "pill.label": "Temporary chat: {status}",

  "span.seconds": { one: "{count} second", other: "{count} seconds" },
  "span.minutes": { one: "{count} minute", other: "{count} minutes" },
  "span.hours": { one: "{count} hour", other: "{count} hours" },
  "span.days": { one: "{count} day", other: "{count} days" },

  "rule.after": "after {span} without activity",
  "rule.onClose": "when closed",
  "rule.onSettle": "when settled",
  "rule.or": "{first} or {second}",
  "rule.deleted": "Deleted {when}",
  "rule.manual": "Deleted only by you",

  "status.due": "Deleted in {span}",
  "status.closed": "Closed. Deleted in {span}",
  "status.now": "Being deleted…",
  "status.working": "Stays while the agent works",
  "status.waiting": "Stays while it waits for your answer",
  "status.children": "Deleted together with the chat that started it",

  "panel.settingsTitle": "New temporary chats",
  "panel.openTitle": "Temporary chat",
  "panel.description":
    "Its device deletes it for good, with everything Ryco stored of it. Whatever comes first:",
  "panel.after": "Without activity for",
  "panel.never": "Never for that",
  "panel.custom": "Custom…",
  "panel.customAmount": "Amount",
  "panel.customUnit": "Unit",
  "panel.unit.minutes": "Minutes",
  "panel.unit.hours": "Hours",
  "panel.unit.days": "Days",
  "panel.onClose": "When I close it",
  "panel.onCloseDescription":
    "Two minutes after no app shows it any more, ten if the app itself was closed or lost its connection.",
  "panel.onSettle": "When I settle it",
  "panel.onSettleDescription": "You can take it back for a few seconds.",
  "panel.manual": "Nothing deletes it by itself. You do, from its menu.",
  "panel.staysTitle": "What stays",
  "panel.stays":
    "Files, commits and branches the agent made, usage totals without any text, and database backups Ryco made while the chat existed.",
  "panel.staysProvider":
    "{provider} may keep what was sent to it, as its own terms say. Its files on the device are deleted.",
  "panel.staysProviderCopy":
    "{provider} keeps its own copy of the conversation on the device. Ryco cannot delete it.",
  "panel.default": "Use this for new temporary chats",

  "keep.action": "Keep this chat",
  "keep.short": "Keep",
  "keep.failed": "The chat could not be kept",
  "change.failed": "The rule could not be changed",
  error: "Its device did not take it. Try again.",
});
