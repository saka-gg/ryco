/** Settings → Chat & composer: sending, streaming, suggestions, titles, tabs and voice. */
import { defineMessages } from "../../messages.ts";

export const settingsChatMessages = defineMessages("settingsChat", {
  "send.title": "Send shortcut",
  "send.description":
    "When Enter sends a message and when it adds a new line. Shift+Enter always adds a new line.",
  "send.enter": "Enter",
  "send.modEnterMultiline": "{key} for multiline prompts",
  "send.modEnter": "Always {key}",

  "composer.title": "Composer controls",
  "followUp.title": "Messages sent while a turn runs",
  "followUp.description":
    "Queue waits for the turn to finish. Steer adds the message to the running turn when the provider supports it. {key} does the opposite.",
  "followUp.queue": "Queue",
  "followUp.steer": "Steer",
  "resumeReview.title": "Review large Claude resumes",
  "resumeReview.description":
    "Before a send resumes a large Claude conversation that sat idle, ask whether to continue with full context or compact it first. Applies to this device.",
  "wideLabels.title": "Auto-collapse wide composer labels",
  "wideLabels.description": "Show long composer mode labels only on hover or focus.",
  "buildMode.title": "Always use Build mode",
  "buildMode.description":
    "Hide the mode selector in the composer and send every turn in Build mode.",

  "responses.title": "Responses",
  "streaming.name": "Response streaming",
  "streaming.paragraph": "Paragraphs",
  "streaming.turn": "Whole messages",
  "streaming.token": "Token by token (legacy)",
  "streaming.tokenShort": "Token by token",
  "streaming.paragraphDescription": "Each paragraph or code block appears once it is finished.",
  "streaming.turnDescription": "Each message appears once the agent has finished writing it.",
  "streaming.tokenDescription":
    "Text appears token by token. Slower, and long replies are harder to follow.",
  "streaming.unsupportedDescription": "How assistant text appears while a reply streams.",
  "streaming.unsupportedStatus":
    "This node does not support response streaming modes. Update the node to change this setting.",
  "streaming.confirmToken":
    "Stream token by token?\nIt is significantly slower than paragraph streaming and makes long replies harder to follow. This mode exists only for backwards compatibility.",
  "node.setByNode": "Set by the node",

  "suggestions.title": "Suggestions",
  "suggestions.name": "Suggest next prompt",
  "suggestions.description":
    "After a Claude or Codex turn, show the message you are likely to send next in the empty composer. Tab fills it in, Escape hides it. Each suggestion is one extra cached request on your plan. Codex needs 0.165 or later; open Claude chats pick up a change when their session restarts.",
  "suggestions.unsupportedStatus":
    "This node does not support prompt suggestions. Update the node to change this setting.",

  "titles.title": "Titles",
  "titles.name": "Generated title length",
  "titles.description":
    "The most words a generated thread title may have. A title you set yourself is never changed.",
  "titles.unsupportedStatus": "Update this device to choose the length of generated titles.",
  "titles.words": { one: "Up to {count} word", other: "Up to {count} words" },

  "tabs.title": "Open chat tabs",
  "tabs.description": "Keep the chats you open as tabs in the chat header, like a browser.",
  "tabs.label": "Show open chats as tabs",

  "floatDevices.title": "Float devices agents open",
  "floatDevices.description":
    "Show a simulator an agent starts or opens in a small window over the chat. Off opens it as a tab in the workspace panel.",
  "floatDevices.label": "Float devices agents open over the chat",
});
