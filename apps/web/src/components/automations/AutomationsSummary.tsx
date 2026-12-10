/**
 * A project's schedules said in one line — "3 schedules · 1 waiting for
 * approval" — with "Open automations", which grows the Automations dialog
 * out of the button. Settings surfaces show this instead of an embedded
 * centre: schedules are edited in the dialog, in one place.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { CalendarClockIcon } from "lucide-react";

import { useTranslation } from "~/i18n";

import { Button } from "../ui/button";
import { openAutomationsDialog } from "./automationsDialogStore";
import { checkoutAutomationCounts } from "@ryco/client-runtime/state/automations/projectCounts";
import { useMinuteNow } from "./dialog/clock";
import type { AutomationsTranslator } from "./scheduleWords";
import { useAutomationCentre } from "./useAutomationCentre";

/** "No schedules yet" · "3 schedules · 1 waiting for approval" · "Loading schedules…" */
export function automationsSummaryLine(
  counts: { readonly schedules: number; readonly waiting: number } | null,
  error: string | null,
  t: AutomationsTranslator,
): string {
  if (!counts) return error ?? t("summary.loading");
  const schedules = counts.schedules
    ? t("header.schedules", { count: counts.schedules })
    : t("summary.none");
  return counts.waiting
    ? t("summary.withWaiting", { schedules, count: counts.waiting })
    : schedules;
}

export function AutomationsSummary(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** Runs before the dialog opens (a host dialog closing itself first). */
  readonly onOpen?: () => void;
}) {
  const t = useTranslation(automationsMessages);
  const centre = useAutomationCentre(props.environmentId, props.projectId);
  const nowMs = useMinuteNow();
  const counts = centre.snapshot
    ? checkoutAutomationCounts({ projectId: props.projectId, snapshot: centre.snapshot, nowMs })
    : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <CalendarClockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-[13px] text-muted-foreground" role="status">
        {automationsSummaryLine(counts, centre.error, t)}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={(event) => {
          props.onOpen?.();
          openAutomationsDialog({
            environmentId: props.environmentId,
            projectId: props.projectId,
            origin: event.currentTarget,
          });
        }}
      >
        {t("summary.open")}
      </Button>
    </div>
  );
}
