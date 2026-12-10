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
});
