/**
 * Adding a device by the code it shows: the Hub's own page, and "Enter a code" in the desktop
 * app's Add a device. What the person compares before they approve is the security of it.
 */
import { defineMessages } from "../../messages.ts";

export const hubEnrollmentMessages = defineMessages("hubEnrollment", {
  step: "Step {step} of {total}",
  cancel: "Cancel",

  "enter.step": "Enter the device code",
  "enter.title": "Add a device",
  "enter.description":
    "Link a computer that runs Ryco to your account and you can reach its projects and agents from any browser.",
  "start.title": "Start linking on that computer",
  "start.source": "Where Ryco runs",
  "start.source.desktop": "Desktop app",
  "start.source.terminal": "Terminal",
  "start.desktop":
    "In Ryco Desktop open <path>Settings → Account</path> and choose <action>Sign in</action>. Signing in there links the computer on its own, with no code.",
  "start.otherHub":
    "Using a Hub other than the default? Set its address to <address>{hub}</address> first. If Desktop shows a device code, enter it below.",
  "start.install":
    "No Ryco there yet? Install it first with <command>npm install -g ryco-cli</command>.",
  "code.title": "Enter the code it shows",
  "code.label": "Device code",
  "code.submit": "Review device",
  "code.submitting": "Looking up…",
  "code.hint":
    "Codes expire after ten minutes. You compare the device's details before anything is approved.",
  "code.login":
    "Signing in with a password and two-factor authentication? Run <command>ryco hub login</command> on the device instead and skip the code.",

  "review.step": "Review and approve",
  "review.title": "Is this your device?",
  "review.description":
    "Compare these details with what the device shows, the fingerprint above all. Approve only if every field matches.",
  "review.label": "Label",
  "review.platform": "Platform",
  "review.version": "Version",
  "review.algorithm": "Algorithm",
  "review.fingerprint": "Fingerprint",
  "review.expires": "Expires",
  "review.approve": "Approve device",
  "review.approving": "Approving…",
  "review.deny": "Deny",
  "review.denyWarning": "Denial is permanent for this device code.",
  "review.denyConfirm": "Confirm denial",
  "review.denyCancel": "Keep reviewing",

  "done.approvedTitle": "Device added",
  "done.approved":
    "It finishes linking on its own and shows up on your home page within a few seconds.",
  "done.deniedTitle": "Request denied",
  "done.denied": "This code cannot be used again. Start linking on the device once more if needed.",
  "done.back": "Back to your devices",

  "failure.approvalUnknown":
    "The approval result is unknown. Enter the device code again to verify its current state.",
  // The Hub client's own words (`authorization/hubApiError.ts`) for what these requests can meet.
  "failure.enrollment_unavailable": "The node enrollment is unavailable or expired.",
  "failure.not_found": "The requested item is no longer available.",
  "failure.conflict": "The request has already been used.",
  "failure.invalid_request": "The response was malformed or expired.",
  "failure.rate_limited": "Too many attempts. Wait briefly and try again.",
  "failure.forbidden": "You are not authorized to perform this action.",
  "failure.csrf_rejected": "The request could not be verified. Refresh and try again.",
  "failure.request-timeout":
    "The Hub did not respond in time. Check your connection and try again.",
  "failure.transport-unavailable":
    "Ryco could not reach the Hub. Check your connection and try again.",
  "failure.unavailable": "Hub is temporarily unavailable.",
});
