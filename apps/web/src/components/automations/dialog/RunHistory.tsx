/**
 * A schedule's finished runs. One roving tab stop: ↑/↓ Home End move, ↵ acts
 * (opens the thread or retries), U toggles unread — the keys are handled by
 * the dialog; this renders the stop and its buttons.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  AUTOMATION_RUN_STATUS,
  scheduleRetryState,
  type ScheduleRetryState,
  type ScheduleRow,
} from "@ryco/client-runtime/state/agentControl";
import type { AutomationCentreRun } from "@ryco/contracts";
import { ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";
import { useId } from "react";

import { useTranslation } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { selectSidebarThreadSummaryByRef, useStore } from "../../../store";
import { useScheduleWords } from "../scheduleWords";
import { DialogButton, type ScheduleDialogActions } from "./dialogControls";
import type { DialogRow } from "@ryco/client-runtime/state/automations/dialogModel";
import {
  runAriaLabel,
  runHistoryText,
  runStatusLabel,
} from "@ryco/client-runtime/state/automations/words";

/** How many runs show before "Show all". */
export const RUN_HISTORY_PREVIEW = 6;

export function RunHistory(props: {
  readonly item: DialogRow;
  /** The checkout's rows, for the retry rules. */
  readonly scheduleRows: readonly ScheduleRow[];
  readonly nowMs: number;
  readonly showAll: boolean;
  readonly focusRunId: string | null;
  readonly lockedReason: string | null;
  readonly actions: ScheduleDialogActions;
}) {
  const t = useTranslation(automationsMessages);
  const { item, actions } = props;
  const runs = item.row.history;
  const shown = props.showAll ? runs : runs.slice(0, RUN_HISTORY_PREVIEW);
  const unread = runs.filter((entry) => entry.unread).length;
  const current = shown.some((entry) => entry.run.runId === props.focusRunId)
    ? props.focusRunId
    : (shown[0]?.run.runId ?? null);
  const retry = new Map(
    shown.map((entry) => [entry.run.runId, scheduleRetryState(entry, props.scheduleRows)]),
  );
  const held = shown
    .map((entry) => retry.get(entry.run.runId)?.block ?? null)
    .find((block) => block?.active);
  return (
    <section className="ad-sec ad-hist">
      <h4 className="ad-sec-h">
        {t("history.heading")}{" "}
        <span className="ad-muted tnum">
          {unread ? t("history.countUnread", { count: runs.length, unread }) : runs.length}
        </span>
        {held ? <span className="ad-hist-why">{held.short}</span> : null}
      </h4>
      {runs.length ? (
        <>
          <ul className="ad-runs" aria-label={t("history.label")}>
            {shown.map((entry) => (
              <RunHistoryItem
                key={entry.run.runId}
                item={item}
                entry={entry}
                nowMs={props.nowMs}
                tabStop={entry.run.runId === current}
                retry={retry.get(entry.run.runId) ?? null}
                lockedReason={props.lockedReason}
                actions={actions}
              />
            ))}
          </ul>
          {runs.length > RUN_HISTORY_PREVIEW ? (
            <button
              type="button"
              className="ad-link"
              data-act="toggle-hist"
              onClick={() => actions.toggleHistory(item.key)}
            >
              {props.showAll
                ? t("history.showFewer")
                : t("history.showAll", { count: runs.length })}
            </button>
          ) : null}
        </>
      ) : (
        <p className="ad-muted ad-none">{t("history.none")}</p>
      )}
    </section>
  );
}

function RunHistoryItem(props: {
  readonly item: DialogRow;
  readonly entry: AutomationCentreRun;
  readonly nowMs: number;
  readonly tabStop: boolean;
  readonly retry: ScheduleRetryState | null;
  readonly lockedReason: string | null;
  readonly actions: ScheduleDialogActions;
}) {
  const t = useTranslation(automationsMessages);
  const words = useScheduleWords();
  const { item, entry, actions } = props;
  const { run } = entry;
  const threadId = entry.threadIds[0] ?? null;
  const threadTitle = useStore((state) =>
    threadId
      ? (selectSidebarThreadSummaryByRef(state, scopeThreadRef(item.environmentId, threadId))
          ?.title ?? null)
      : null,
  );
  const text = runHistoryText(entry, threadTitle, t);
  const tabIndex = props.tabStop ? 0 : -1;
  const id = useId();
  const textId = `${id}-text`;
  const whyId = `${id}-why`;
  const why = props.retry?.block && !props.retry.block.active ? props.retry.block : null;
  let action = null;
  let described = textId;
  if (run.status === "completed" && threadId)
    action = (
      <DialogButton
        tone="quiet"
        size="xs"
        tabIndex={tabIndex}
        dataAct="open-thread"
        onAction={() => actions.openThread(item, entry)}
      >
        {t("history.openThread")}
        <ArrowUpRightIcon />
      </DialogButton>
    );
  else if (props.retry?.ok)
    action = (
      <DialogButton
        tone="quiet"
        size="xs"
        tabIndex={tabIndex}
        tip={t("history.retryTip")}
        offReason={props.lockedReason}
        dataAct="retry"
        onAction={() => actions.retry(item, entry)}
      >
        <RefreshCwIcon />
        {t("history.retry")}
      </DialogButton>
    );
  else if (why) {
    described = `${textId} ${whyId}`;
    action = (
      <span className="ad-run-why" title={why.long}>
        {why.short}
        {/* The whole reason, for the run's tab stop (the title is pointer-only). */}
        <span id={whyId} className="sr-only">
          {why.long}
        </span>
      </span>
    );
  }
  return (
    <li
      className="ad-run"
      data-run={run.runId}
      data-status={run.status}
      data-unread={entry.unread ? "" : undefined}
      tabIndex={tabIndex}
      aria-label={runAriaLabel(entry, props.nowMs, t, words)}
      // The name is the status and time; what happened (and why it can't be
      // retried) is the description, so the tab stop says all the row shows.
      aria-describedby={described}
      onClick={(event) => {
        // Its buttons act on their own (Open thread also marks it read).
        if (event.target instanceof Element && event.target.closest("[data-act]")) return;
        actions.focusRun(item.key, run.runId);
        if (entry.unread) actions.setUnread(item, entry, false);
      }}
    >
      <span
        className="ad-dot"
        data-tone={AUTOMATION_RUN_STATUS[run.status].tone}
        aria-hidden="true"
      />
      <span className="ad-run-l">{runStatusLabel(run.status, t)}</span>
      <span className="ad-run-w tnum">{words.when(run.scheduledFor, props.nowMs)}</span>
      <span
        id={textId}
        className={cn(
          "ad-run-t",
          run.status === "completed" && "ad-trunc",
          text.tone === "err" && "ad-tone-err",
        )}
      >
        {text.missed ? <span className="ad-run-co">{text.missed}</span> : null}
        {text.retry ? <span className="ad-muted">{t("history.retryPrefix")}</span> : null}
        {text.text}
      </span>
      <span className="ad-run-a">{action}</span>
    </li>
  );
}
