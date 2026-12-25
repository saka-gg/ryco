import type { PushAlertKind } from "@ryco/contracts/push";

/** The words of the notification settings, the same in both phone apps. */

export const THREAD_ALERTS_LABEL = "Thread alerts";
export const THREAD_ALERTS_DETAIL =
  "Get alerted when a thread finishes, fails, or needs you while Ryco is open.";
/** Notifications are off for Ryco in the system's settings. */
export const ALERTS_BLOCKED_DETAIL = "Allow notifications for Ryco in Settings.";
export const ALERT_SOUND_LABEL = "Alert sound";
export const BACKGROUND_ALERTS_LABEL = "When Ryco is closed";

/** The kinds in the order they ask for attention, with what each one means. */
export const ALERT_KIND_ROWS: ReadonlyArray<{
  readonly kind: PushAlertKind;
  readonly label: string;
  readonly detail: string;
}> = [
  { kind: "approval", label: "Approvals", detail: "A command or file change waits for you." },
  { kind: "input", label: "Questions", detail: "The agent asks you something." },
  { kind: "plan-ready", label: "Plans", detail: "A plan is ready to review." },
  { kind: "completed", label: "Finished", detail: "A turn finished." },
  { kind: "failed", label: "Failed", detail: "A turn failed." },
  { kind: "stopped", label: "Stopped", detail: "A turn stopped while Ryco was in the background." },
];

/** The muted kinds once `kind` is wanted or not. */
export function withAlertKind(
  muted: ReadonlyArray<PushAlertKind> | undefined,
  kind: PushAlertKind,
  wanted: boolean,
): ReadonlyArray<PushAlertKind> {
  const next = new Set(muted);
  if (wanted) next.delete(kind);
  else next.add(kind);
  return [...next];
}
