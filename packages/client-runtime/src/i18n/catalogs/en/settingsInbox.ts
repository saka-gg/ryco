/** Settings → Inbox & threads: done, confirmations and archived threads. */
import { defineMessages } from "../../messages.ts";

export const settingsInboxMessages = defineMessages("settingsInbox", {
  "confirm.archiveTitle": "Archive confirmation",
  "confirm.archiveDescription":
    "Require a second click on the inline archive action before a thread is archived.",
  "confirm.archiveLabel": "Confirm thread archiving",
  "confirm.deleteTitle": "Delete confirmation",
  "confirm.deleteDescription":
    "Ask before deleting a thread. Undo stays available for a few seconds either way.",
  "confirm.deleteLabel": "Confirm thread deletion",
  "confirm.unpinTitle": "Unpin confirmation",
  "confirm.unpinDescription": "Ask before removing a thread from the pinned section.",
  "confirm.unpinLabel": "Confirm thread unpinning",
  "temporary.title": "Temporary chats",
  "temporary.description":
    "What deletes a new one. It is deleted for good, and each chat can have its own rule.",
  "retention.title": "Retention",
  "retention.archive": "Archived conversations are kept indefinitely. Unarchive them at any time.",
  "retention.permanentDelete":
    "Deleting removes a conversation, its attachments and its terminal history. You can undo for a few seconds; after that it's gone for good.",
  "archived.title": "Archived threads",
  "archived.emptyTitle": "No archived threads",
  "archived.emptyDescription": "Archived threads will appear here.",
  "archived.readOnlyTitle": "Archived thread is read-only",
  "archived.unavailable": "This action is unavailable.",
  "archived.unarchive": "Unarchive",
  "archived.delete": "Delete…",
  "archived.unarchiveFailed": "Failed to unarchive thread",
  "archived.errorOccurred": "An error occurred.",
  "archived.dates": "Archived {archived} · Created {created}",
  "autoSettle.housekeeping": "Housekeeping",
  "autoSettle.title": "Auto-settle inactive tasks",
  "autoSettle.description":
    "Move inactive tasks to Settled after their last message or turn. Running work, queued messages, pending input, open pull requests, and tasks kept active are protected.",
  "autoSettle.withNote": "{description} {note}",
  "autoSettle.off": "Off",
  "autoSettle.afterDays": { one: "After {count} day", other: "After {count} days" },
  "autoSettle.thisDevice": "This device",
  "autoSettle.updateFailed": "Could not update the rule",
  "autoSettle.unexpectedError": "An unexpected error occurred.",
  "autoSettle.tooOld":
    "This device is too old to keep the rule; each app's own rule applies there.",
  "autoSettle.noteShared": "Set on {device}, so every device lists its tasks the same way.",
  "autoSettle.noteSharedReadOnly":
    "Set on {device}, so every device lists its tasks the same way. Only its owner can change it while connected.",
  "autoSettle.noteDeviceOnly": {
    one: "{devices} does not keep this rule yet, so it applies on this device only.",
    other: "{devices} do not keep this rule yet, so it applies on this device only.",
  },
  "autoSettle.resetName": "auto-settle inactive tasks",
  "confirm.archiveResetName": "archive confirmation",
  "confirm.unpinResetName": "unpin confirmation",
});
