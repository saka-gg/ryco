import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import type { PushAlertKind } from "@ryco/contracts/push";

/** Both phone apps word the notification settings with it; the Expo app shows them in English. */
export type AlertTranslator = Translator<typeof mobileSettingsMessages.source>;

/** The kinds in the order they ask for attention, with what each one means. */
export const alertKindRows = (
  t: AlertTranslator,
): ReadonlyArray<{
  readonly kind: PushAlertKind;
  readonly label: string;
  readonly detail: string;
}> => [
  {
    kind: "approval",
    label: t("notifications.kind.approval"),
    detail: t("notifications.kind.approvalDetail"),
  },
  {
    kind: "input",
    label: t("notifications.kind.input"),
    detail: t("notifications.kind.inputDetail"),
  },
  {
    kind: "plan-ready",
    label: t("notifications.kind.planReady"),
    detail: t("notifications.kind.planReadyDetail"),
  },
  {
    kind: "completed",
    label: t("notifications.kind.completed"),
    detail: t("notifications.kind.completedDetail"),
  },
  {
    kind: "failed",
    label: t("notifications.kind.failed"),
    detail: t("notifications.kind.failedDetail"),
  },
  {
    kind: "stopped",
    label: t("notifications.kind.stopped"),
    detail: t("notifications.kind.stoppedDetail"),
  },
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
