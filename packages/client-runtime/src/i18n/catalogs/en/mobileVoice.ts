/** The phone app's voice: dictating a message and having a reply read aloud. */
import { defineMessages } from "../../messages.ts";

export const mobileVoiceMessages = defineMessages("mobileVoice", {
  "read.start": "Read aloud",
  "read.startLatest": "Read last reply aloud",
  "read.stop": "Stop reading",
  "read.pause": "Pause reading",
  "read.resume": "Resume reading",
  "read.title": "Reading aloud",
  "read.paused": "Paused",
  "read.loading": "Loading the reply…",
  "read.show": "Shows the reply being read",
  "read.speed": "Speed",
  "read.failed": "Could not read aloud",
  "read.failedDetail": "This iPhone could not read the reply. Try again.",
  "read.nothing": "There is nothing to read aloud in this reply.",
  "read.noReply": "This chat has no finished reply yet.",
  "read.gone": "This message is no longer in the chat.",
  "read.dictating": "Finish dictating first.",

  "dictate.start": "Dictate",
  "dictate.startHint": "What you say is turned into text on this iPhone.",
  "dictate.preparing": "Getting ready…",
  "dictate.listening": "Listening",
  "dictate.finishing": "Finishing…",
  "dictate.finish": "Finish dictating",
  "dictate.cancel": "Cancel dictation",
  "dictate.dismiss": "Dismiss",
  "dictate.settings": "Open Settings",
  "dictate.error.permission":
    "To dictate, allow Ryco to use the microphone and speech recognition in Settings. Your voice stays on this iPhone.",
  "dictate.error.microphone": "The microphone is in use or not available. Try again in a moment.",
  "dictate.error.language":
    "This iPhone cannot recognize this language by itself. Switch to another keyboard, or add the language in the Settings app under General > Keyboard > Dictation Languages.",
  "dictate.error.service":
    "Dictation on the device is not available on this iPhone. Ryco never sends your voice to a server.",
  "dictate.error.unknown": "Dictation stopped. What you said so far is kept. Try again.",
});
