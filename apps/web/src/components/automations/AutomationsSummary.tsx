/** A checkout's schedule counts and a shortcut to its Automations page. */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CalendarClockIcon } from "lucide-react";

import { useTranslation } from "~/i18n";

import { AUTOMATIONS_ROUTE_PATH } from "../../automationsRoute";
import { Button } from "../ui/button";
import { checkoutAutomationCounts } from "@ryco/client-runtime/state/automations/projectCounts";
import { useMinuteNow } from "./page/clock";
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
  /** Lets the host close its settings before navigation. */
  readonly onOpen?: () => void;
}) {
  const t = useTranslation(automationsMessages);
  const navigate = useNavigate();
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
        onClick={() => {
          props.onOpen?.();
          void navigate({
            to: AUTOMATIONS_ROUTE_PATH,
            search: { env: props.environmentId, project: props.projectId },
          });
        }}
      >
        {t("summary.open")}
      </Button>
    </div>
  );
}
