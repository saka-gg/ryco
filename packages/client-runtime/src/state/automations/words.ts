/**
 * The dialog's words, as the lab's direction C says them, from the `automations` catalog
 * through the caller's translator. Pure; schedule math comes from
 * `@ryco/shared/automationSchedule`, dates and times from the caller's `ScheduleTimeWords`
 * (the shared English ones by default).
 *
 * Vocabulary: runs are "waiting for approval", schedule changes are
 * "proposed", "Dispatched" never means done.
 */
import type { AgentControlAutomation, AutomationCentreRun } from "@ryco/contracts";
import {
  ENGLISH_SCHEDULE_TIME_WORDS,
  isSchedulePaused,
  type AutomationsTranslator,
  type ScheduleProposal,
  type ScheduleProposalKind,
  type ScheduleRow,
  type ScheduleRowState,
  type ScheduleTimeWords,
} from "../agentControl/index.ts";
import {
  countRuns,
  firstRun,
  lastRun,
  nextRun,
  scheduleToMs,
} from "@ryco/shared/automationSchedule";

import { formatCount } from "@ryco/shared/String";

/** "1 run" · "3 runs" · "2 missed" — English only (the missed-runs notice in the app shell). */
export const plural = formatCount;

export function runStatusLabel(
  status: AutomationCentreRun["run"]["status"],
  t: AutomationsTranslator,
): string {
  return t(`words.runStatus.${status}`);
}

/** The detail sentence's verb: "Runs", "Would run" or "Ran". */
export function detailVerb(state: ScheduleRowState, t: AutomationsTranslator): string {
  if (state === "finished") return t("words.verb.ran");
  if (state === "paused" || state === "pending-create" || state === "lapsed")
    return t("words.verb.wouldRun");
  return t("words.verb.runs");
}

// ── Proposals ────────────────────────────────────────────────────────

/** "New schedule waiting for your approval" · "Change waiting for your approval" … */
export function proposalHead(kind: ScheduleProposalKind, t: AutomationsTranslator): string {
  return t(`words.proposal.head.${kind}`);
}

export function approveProposalLabel(kind: ScheduleProposalKind, t: AutomationsTranslator): string {
  if (kind === "cancel") return t("words.proposal.approveCancel");
  if (kind === "create") return t("words.proposal.approveSchedule");
  return t("words.proposal.approveChange");
}

export function rejectProposalLabel(kind: ScheduleProposalKind, t: AutomationsTranslator): string {
  return kind === "create" ? t("words.proposal.withdraw") : t("words.proposal.reject");
}

/** The line under a proposal: what keeps happening until it is decided. */
export function proposalNote(
  proposal: ScheduleProposal,
  automation: AgentControlAutomation | null,
  nowMs: number,
  t: AutomationsTranslator,
  time: ScheduleTimeWords = ENGLISH_SCHEDULE_TIME_WORDS,
): string {
  switch (proposal.kind) {
    case "edit":
      return t("words.proposal.note.edit");
    case "pause":
      return automation?.nextRunAt
        ? t("words.proposal.note.pause", { when: time.when(automation.nextRunAt, nowMs) })
        : "";
    case "resume": {
      const next = proposal.after ? nextRun(proposal.after.schedule, nowMs) : null;
      return next === null ? "" : t("words.proposal.note.resume", { when: time.when(next, nowMs) });
    }
    case "cancel":
      return t("words.proposal.note.cancel");
    default:
      return "";
  }
}

/** A proposal that expired undecided: what to say and what "dismiss" is called. */
export function lapsedWords(
  kind: ScheduleProposalKind,
  t: AutomationsTranslator,
): {
  readonly title: string;
  readonly body: string;
  readonly dismiss: string;
} {
  return {
    title: t(`words.lapsed.title.${kind}`),
    body: kind === "create" ? t("words.lapsed.bodyCreate") : t("words.lapsed.bodyChange"),
    dismiss: kind === "create" ? t("words.lapsed.remove") : t("words.lapsed.dismiss"),
  };
}

// ── Header queue ─────────────────────────────────────────────────────

export function queueRunsLabel(
  count: number,
  title: string,
  expiresAt: string,
  t: AutomationsTranslator,
): string {
  return t("words.queue.runs", { count, title, expiresAt });
}

export function queueChangesLabel(count: number, t: AutomationsTranslator): string {
  return t("words.queue.changes", { count });
}

// ── When ─────────────────────────────────────────────────────────────

/** The detail's "When" line: relative words and one absolute format. */
export type ScheduleWhenLine =
  | { readonly kind: "first"; readonly at: string; readonly tail: string | null }
  | { readonly kind: "quiet"; readonly text: string }
  | {
      readonly kind: "next";
      readonly at: string;
      readonly nextRunAt: number;
      readonly tail: string | null;
    };

export function scheduleWhenLine(
  row: ScheduleRow,
  nowMs: number,
  t: AutomationsTranslator,
  time: ScheduleTimeWords = ENGLISH_SCHEDULE_TIME_WORDS,
): ScheduleWhenLine {
  const s = scheduleToMs(row.def.schedule);
  const automation = row.automation;
  if (s.kind === "webhook") {
    return {
      kind: "quiet",
      text: isSchedulePaused(automation)
        ? t("words.whenLine.webhookPaused")
        : t("words.whenLine.webhook"),
    };
  }
  if (row.state === "pending-create" || row.state === "lapsed" || !automation) {
    return {
      kind: "first",
      at: time.when(firstRun(s), nowMs),
      tail:
        s.kind === "once"
          ? null
          : t("words.whenLine.runsUntil", {
              count: countRuns(s),
              date: time.date(s.endsAt, nowMs),
            }),
    };
  }
  if (isSchedulePaused(automation))
    return {
      kind: "quiet",
      text: t("words.whenLine.paused", { date: time.date(lastRun(s), nowMs) }),
    };
  if (row.nextRunAt === null || !automation.enabled)
    return {
      kind: "quiet",
      text: t("words.whenLine.ended", { date: time.date(lastRun(s), nowMs) }),
    };
  const more = s.kind === "once" ? 0 : countRuns(s, row.nextRunAt + 1);
  return {
    kind: "next",
    at: time.when(row.nextRunAt, nowMs),
    nextRunAt: row.nextRunAt,
    tail:
      s.kind === "once"
        ? null
        : more
          ? t("words.whenLine.moreRunsUntil", {
              count: more,
              date: time.date(s.endsAt, nowMs),
            })
          : t("words.whenLine.lastOne"),
  };
}

// ── Run history ──────────────────────────────────────────────────────

/** A finished run's line: missed occurrences, a retry marker, then what happened. */
export function runHistoryText(
  entry: AutomationCentreRun,
  threadTitle: string | null,
  t: AutomationsTranslator,
): {
  readonly missed: string | null;
  readonly retry: boolean;
  readonly text: string;
  readonly tone: "" | "err";
} {
  const { run } = entry;
  const missed = run.coalescedOccurrences
    ? t("words.history.missed", { count: run.coalescedOccurrences })
    : null;
  switch (run.status) {
    case "completed":
      return {
        missed,
        retry: entry.retryOfRunId !== null,
        text: threadTitle ?? t("words.history.threadStarted"),
        tone: "",
      };
    case "failed":
      return {
        missed,
        retry: false,
        text: run.safeFailureDetail ?? t("words.history.couldNotStart"),
        tone: "err",
      };
    case "expired":
      return { missed, retry: false, text: t("words.history.notApproved"), tone: "" };
    case "rejected":
      return { missed, retry: false, text: t("words.history.rejected"), tone: "" };
    case "cancelled":
      return {
        missed,
        retry: false,
        text: run.safeFailureDetail ?? t("words.history.cancelled"),
        tone: "",
      };
    default:
      return { missed: null, retry: false, text: "", tone: "" };
  }
}

export function runAriaLabel(
  entry: AutomationCentreRun,
  nowMs: number,
  t: AutomationsTranslator,
  time: ScheduleTimeWords = ENGLISH_SCHEDULE_TIME_WORDS,
): string {
  const status = runStatusLabel(entry.run.status, t);
  const when = time.when(entry.run.scheduledFor, nowMs);
  return entry.unread
    ? t("words.history.runAriaUnread", { status, when })
    : t("words.history.runAria", { status, when });
}
