/** What leads into the phone app from outside: the share sheet, the Home Screen icon, Shortcuts. */
import { defineMessages } from "../../messages.ts";

export const mobileShortcutsMessages = defineMessages("mobileShortcuts", {
  "share.goneTitle": "Nothing left to share",
  "share.gone": "What you shared is no longer on this iPhone. Share it again.",
  "share.waitsTitle": "Not added yet",
  "share.waits":
    "This message has no room for more files. What you shared is offered again once you start or close this chat.",
  /** A file the other app did not hand over; its name. */
  "share.unreadable": "“{name}” could not be read.",
  "chat.needsYou": "Needs you",
  "chat.failed": "Stopped with an error",
  /** Where the chat's title stays private. */
  "chat.unnamed": "A chat needs you",
  "chat.unnamedFailed": "A chat stopped with an error",
});
