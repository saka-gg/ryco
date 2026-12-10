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
  "voice.dictation": "Dictation",
  "voice.dictateWith": "Dictate with",
  "voice.dictationName": "dictation",
  "voice.source.deviceMac": "Apple Speech on this Mac",
  "voice.source.device": "On this device",
  "voice.source.browserService": "Browser speech service",
  "voice.source.cloud": "{provider} (cloud)",
  "voice.source.off": "Off",
  "voice.off": "The composer shows no microphone button on this device.",
  "voice.device.unsupportedOs":
    "Apple Speech needs macOS 26 or later. Choose a service below to dictate on this Mac.",
  "voice.device.unavailable":
    "Apple Speech isn't available in this app. Choose a service below to dictate here.",
  "voice.device.mac":
    "Apple Speech transcribes on this Mac; your voice never leaves it. The first use of a language may download its model.",
  "voice.device.browser":
    "Your browser recognizes speech on this device; your voice never leaves it. The first use of a language may download its model.",
  "voice.device.browserUnsupported":
    "This browser can't recognize speech on the device. Choose a service below to dictate here.",
  "voice.browserService":
    "Your browser sends your voice to its maker's speech service (Google for Chrome and Edge, Apple for Safari).",
  "voice.cloud":
    "Each finished recording goes from this device to the chat's environment, which sends it to {provider} with the environment's {variable}. Only this device is opted in; the key never leaves the environment.",
  "voice.key.unavailable": "Connect to this device's environment to check its key.",
  "voice.key.providerInstance": "Uses {variable} from a provider's environment variables.",
  "voice.key.serverEnvironment": "Uses {variable} from the server's environment.",
  "voice.key.missing":
    "No {variable} on this environment. Add it to a provider's environment variables in Providers.",
  "voice.language": "Language",
  "voice.languageDescription":
    "Automatic follows your system's preferred languages on the device, and lets a cloud service detect the language.",
  "voice.languageAuto": "Automatic",
  "voice.languageLabel": "Dictation language",
  "voice.openRouter.title": "OpenRouter model",
  "voice.openRouter.description":
    "A speech-to-text model on OpenRouter, such as openai/whisper-large-v3-turbo. Ryco asks OpenRouter for a zero-data-retention route.",
  "voice.openRouter.label": "OpenRouter transcription model",
  "voice.readAloud": "Read aloud",
  "voice.voice": "Voice",
  "voice.voiceDescription":
    "Replies are read with your system's voices. Online voices send the text to the browser's maker.",
  "voice.voiceDefault": "System default",
  "voice.voiceOption": "{name} ({lang})",
  "voice.voiceOptionOnline": "{name} ({lang}) · online",
  "voice.voiceLabel": "Read aloud voice",
  "voice.speed": "Speed",
  "voice.speedOption": "{rate}×",
  "voice.speedLabel": "Read aloud speed",
  "voice.skipCode": "Skip code",
  "voice.skipCodeDescription": "Pass over code blocks instead of reading them out.",
  "voice.skipCodeLabel": "Skip code blocks when reading aloud",
  "send.resetName": "send shortcut",
  "followUp.resetName": "follow-up behaviour",
  "resumeReview.resetName": "Claude resume review",
  "wideLabels.resetName": "wide composer labels",
  "buildMode.resetName": "always use Build mode",
  "floatDevices.resetName": "float devices agents open",
  "tabs.resetName": "open chat tabs",
  "suggestions.resetName": "suggest next prompt",
  "streaming.resetName": "response streaming",
  "titles.resetName": "generated title length",
});
