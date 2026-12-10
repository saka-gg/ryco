/** Settings → Notifications: the preview and test section. */
import { defineMessages } from "../../messages.ts";

export const settingsNotificationsMessages = defineMessages("settingsNotifications", {
  "section.title": "Notifications",
  "test.title": "Test notification",
  "test.description":
    "Preview the notification design with realistic samples. Nothing is sent or changed.",
  "test.sampleLabel": "Notification sample",
  "test.showLabel": "Show test notification",
  "test.show": "Show",
  "stack.title": "Notification stack",
  "stack.description": "Fire a short burst to preview stacking, peeking, and hover expansion.",
  "stack.show": "Show stack",

  "preset.provider-update": "Provider update available",
  "preset.pr-checks-passed": "PR checks passed",
  "preset.git-push": "Git push with follow-up action",
  "preset.git-failed": "Git action failed",
  "preset.git-pull": "Git pull (loading → result)",
  "preset.slow-requests": "Slow requests (expandable)",
  "preset.reconnected": "Connection restored",
  "preset.long-error": "Error with long details",

  "sample.providerUpdate.title": "Update Available: Claude Code v2.1.4",
  "sample.providerUpdate.description": "Install the update now or review provider settings.",
  "sample.providerUpdate.update": "Update",
  "sample.providerUpdate.settings": "Settings",
  "sample.providerUpdate.updating": "Updating Claude Code",
  "sample.providerUpdate.running": "Running provider update command.",
  "sample.providerUpdate.done": "Provider updated",
  "sample.providerUpdate.doneDescription": "New sessions will use the updated provider.",
  "sample.prChecks.title": "Checks passed for PR #{number}",
  "sample.prChecks.description": "Redesign the notification toasts · {commit}",
  "sample.openPr": "Open PR",
  "sample.push.title": "Pushed",
  "sample.push.description": {
    one: "{count} commit pushed to {branch}.",
    other: "{count} commits pushed to {branch}.",
  },
  "sample.gitFailed.title": "Action failed",
  "sample.pull.loading": "Pulling…",
  "sample.pull.title": "Pulled",
  "sample.pull.description": "Updated {branch} from {upstream}.",
  "sample.pull.failed": "Pull failed",
  "sample.pull.failedDescription": "Could not fast-forward.",
  "sample.slow.title": "Some requests are slow",
  "sample.slow.description": {
    one: "{count} request waiting longer than {seconds}s.",
    other: "{count} requests waiting longer than {seconds}s.",
  },
  "sample.slow.expand": "Show requests",
  "sample.slow.collapse": "Hide requests",
  "sample.reconnected.title": "Reconnected to Ryco Server",
  "sample.reconnected.description": "Connection restored at {time}.",
  "sample.crash.title": "Provider session crashed",
  "sample.crash.description":
    "The provider session exited unexpectedly with code {code} while processing the turn. Last stderr output: {output} Restart the session or reduce the attached context, then try again.",
});
