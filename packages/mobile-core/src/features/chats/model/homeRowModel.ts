import type { HomeChat, HomeLayout, HomeStatus } from "./homeListModel.ts";
import { hitIn } from "./homeListModel.ts";
import {
  agoLabel,
  durationLabel,
  epochOf,
  resetLabel,
  spokenDuration,
  untilLabel,
} from "./homeWords.ts";

// What one row of the native home says. Line 1 is the title and, in the two upper sections, what
// is happening now. Line 2 starts with the project; the rest follows by importance, because the
// line is cut at its end. The accessibility sentence says all of it, and what the row leaves to
// the long press: branch, machine and agent.

export type Tone = "plain" | "accent" | "warning" | "danger" | "open" | "merged";
export type RowIcon =
  | "approval"
  | "question"
  | "plan"
  | "delivery"
  | "pinned"
  | "queued"
  | "pull-request"
  | "pull-request-draft"
  | "pull-request-merged"
  | "pull-request-closed";

export interface RowNow {
  readonly icon: RowIcon | null;
  readonly label: string;
  readonly tone: Tone;
  readonly waited: string | null;
  readonly startedAt: string | null;
}

export interface RowPart {
  readonly text: string;
  readonly tone: Tone;
  readonly icon: RowIcon | null;
  readonly iconTone: Tone;
  readonly joined: boolean;
  readonly startedAt: string | null;
  readonly loading: boolean;
  readonly hit: string | null;
}

export interface RowRequest {
  readonly text: string | null;
  readonly loading: boolean;
}

export interface HomeRowFacts {
  readonly nowMs: number;
  readonly layout: HomeLayout;
  readonly query: string;
  /** Inside its parent's open group a chat does not name the parent again. */
  readonly nested: boolean;
  /** Its machine is not online: what the chat does is the last this phone heard. */
  readonly away: "offline" | "reconnecting" | null;
  /** The row says so. Not while there is one machine or all are away: the control says it then. */
  readonly namesMachine: boolean;
  /** The one line of what a waiting chat asks, or that it is on its way. */
  readonly request: RowRequest;
}

const part = (text: string, fields: Partial<RowPart> = {}): RowPart => ({
  text,
  tone: "plain",
  icon: null,
  iconTone: "plain",
  joined: false,
  startedAt: null,
  loading: false,
  hit: null,
  ...fields,
});

type WaitingStatus = Extract<HomeStatus, "approval" | "question" | "plan" | "delivery">;
const WAITING_WORDS: Readonly<Record<WaitingStatus, string>> = {
  approval: "Approval",
  question: "Question",
  plan: "Plan ready",
  delivery: "Check delivery",
};
const isWaitingStatus = (status: HomeStatus): status is WaitingStatus =>
  Object.hasOwn(WAITING_WORDS, status);

/** How long it has waited, from a minute on. A plan stops nothing, so nothing waits for it. */
function waitedMs(chat: HomeChat, nowMs: number): number | null {
  if (!isWaitingStatus(chat.status) || chat.status === "plan") return null;
  const waited = nowMs - chat.changedAt;
  return waited < 60_000 ? null : waited;
}

/** "Usage limit reached, resets 18:00", or the error a chat ended in. */
function failureReason(chat: HomeChat, nowMs: number): string | null {
  if (chat.limit === null) return chat.failure;
  const resetAt = epochOf(chat.limit.resetAt);
  if (resetAt === null) return "Usage limit reached";
  return resetAt <= nowMs
    ? "Usage limit reset"
    : `Usage limit reached, resets ${resetLabel(resetAt, nowMs)}`;
}

function snoozedLabel(chat: HomeChat, nowMs: number): string | null {
  const until = epochOf(chat.row.snoozedUntil);
  return until === null ? null : `Snoozed until ${untilLabel(until, nowMs)}`;
}

/** The end of the title's line: only for a chat that waits or works. */
export function rowNow(chat: HomeChat, facts: HomeRowFacts): RowNow | null {
  const { status } = chat;
  if (facts.layout !== "section") return null;
  if (isWaitingStatus(status)) {
    const waited = waitedMs(chat, facts.nowMs);
    return {
      icon: status,
      label: WAITING_WORDS[status],
      tone: "warning",
      waited: waited === null ? null : durationLabel(waited),
      startedAt: null,
    };
  }
  if (status !== "working" && status !== "connecting") return null;
  const base = { icon: null, waited: null } as const;
  // Whether it still works nobody knows, so its time does not run on.
  if (facts.away !== null) {
    return { ...base, label: "Working", tone: "plain", startedAt: null };
  }
  if (status === "connecting")
    return { ...base, label: "Starting", tone: "accent", startedAt: null };
  return chat.startedAt === null
    ? { ...base, label: "Working", tone: "accent", startedAt: null }
    : { ...base, label: "", tone: "accent", startedAt: chat.startedAt };
}

const PULL_REQUEST_LOOK: Readonly<
  Record<NonNullable<HomeChat["pullRequest"]>["badge"]["tone"], readonly [RowIcon, Tone, string]>
> = {
  open: ["pull-request", "open", "open"],
  draft: ["pull-request-draft", "plain", "draft"],
  merged: ["pull-request-merged", "merged", "merged"],
  closed: ["pull-request-closed", "danger", "closed"],
  neutral: ["pull-request", "plain", ""],
};

/** The state is the last one this machine heard, except for the checks of a watched one. */
function pullRequestParts(chat: HomeChat): ReadonlyArray<RowPart> {
  const request = chat.pullRequest;
  if (request?.badge.kind !== "pull-request") return [];
  const [icon, iconTone, state] = PULL_REQUEST_LOOK[request.badge.tone];
  const { label } = request.badge;
  return request.failing
    ? [part(label, { icon, iconTone }), part("checks failing", { tone: "danger", joined: true })]
    : [part(`${label} ${state}`.trim(), { icon, iconTone })];
}

/** The row's second line. */
export function rowParts(chat: HomeChat, facts: HomeRowFacts): ReadonlyArray<RowPart> {
  const { row, status } = chat;
  const { nowMs, layout, query } = facts;
  const parts: RowPart[] = [];
  if (layout !== "project") {
    parts.push(part(chat.projectLabel, { hit: hitIn(chat.projectLabel, query) }));
  }
  if (layout !== "section") {
    // Without an end of its title's line, the row says here what happens.
    if (isWaitingStatus(status)) {
      const waited = waitedMs(chat, nowMs);
      parts.push(part(WAITING_WORDS[status], { tone: "warning" }));
      if (waited !== null) parts.push(part(durationLabel(waited), { joined: true }));
    } else if (status === "working" || status === "connecting") {
      const live = facts.away === null;
      parts.push(
        part(live && status === "connecting" ? "Starting" : "Working", {
          tone: live ? "accent" : "plain",
          startedAt: live ? chat.startedAt : null,
        }),
      );
    }
  }
  if (chat.shelf === "snoozed") {
    const snoozed = snoozedLabel(chat, nowMs);
    if (snoozed !== null) parts.push(part(snoozed));
  }
  if (row.woke === true) {
    const woke = epochOf(row.wokeAt);
    parts.push(part("Woke", { tone: "warning" }));
    if (woke !== null) parts.push(part(agoLabel(woke, nowMs), { joined: true }));
  }
  if (status === "failed") {
    parts.push(
      part("Failed", { tone: "danger" }),
      part(agoLabel(chat.restedAt, nowMs), { joined: true }),
    );
    const reason = failureReason(chat, nowMs);
    if (reason !== null) parts.push(part(reason));
  } else if (facts.away !== null && facts.namesMachine) {
    parts.push(part(`${row.nodeLabel} ${facts.away}`, { tone: "warning" }));
  }
  if (isWaitingStatus(status)) {
    if (facts.request.loading) parts.push(part("", { loading: true }));
    else if (facts.request.text !== null) parts.push(part(facts.request.text));
  }
  if (row.pinned && (status === "failed" || status === "done")) {
    parts.push(part("Pinned", { icon: "pinned" }));
  }
  if (status === "done" && chat.shelf !== "snoozed" && row.woke !== true) {
    parts.push(part(agoLabel(chat.restedAt, nowMs)));
  }
  parts.push(...pullRequestParts(chat));
  if (row.followUpQueue !== null) {
    parts.push(
      part(row.followUpQueue.label, {
        icon: "queued",
        tone: row.followUpQueue.held ? "warning" : "plain",
        iconTone: row.followUpQueue.held ? "warning" : "plain",
      }),
    );
  }
  if (row.filed === true) parts.push(part("Settles when done"));
  if (!facts.nested && row.parentTitle) parts.push(part(`from ${row.parentTitle}`));
  const branchHit = hitIn(chat.branch, query);
  if (branchHit !== null) parts.push(part(chat.branch!, { hit: branchHit }));
  return parts;
}

/** What the chat does, as a sentence: "Approval, waiting 3 min", "Working for 2 h 5 min". */
function stateSentence(chat: HomeChat, facts: HomeRowFacts, duration: (ms: number) => string) {
  const { status, row } = chat;
  const { nowMs } = facts;
  if (isWaitingStatus(status)) {
    const waited = waitedMs(chat, nowMs);
    return `${WAITING_WORDS[status]}${waited === null ? "" : `, waiting ${duration(waited)}`}`;
  }
  switch (status) {
    case "working": {
      const startedAt = epochOf(chat.startedAt);
      if (facts.away !== null) return "Was working when this phone last heard of it";
      return startedAt === null ? "Working" : `Working for ${duration(nowMs - startedAt)}`;
    }
    case "connecting":
      return "Starting";
    case "failed": {
      const reason = failureReason(chat, nowMs);
      return reason === null ? "Failed" : `Failed: ${reason}`;
    }
    default:
      return (
        snoozedLabel(chat, nowMs) ??
        (row.woke === true
          ? "Woke from snooze"
          : chat.shelf === "settled"
            ? "Settled"
            : chat.shelf === "hidden"
              ? "Hidden"
              : "Done")
      );
  }
}

/** Everything about a chat, for VoiceOver. */
export function rowSentence(chat: HomeChat, facts: HomeRowFacts): string {
  const { row, status } = chat;
  const { request, nowMs } = facts;
  return [
    row.title,
    stateSentence(chat, facts, spokenDuration),
    isWaitingStatus(status) && request.loading ? "Request loading" : null,
    isWaitingStatus(status) ? request.text : null,
    status === "done" || status === "failed" ? agoLabel(chat.restedAt, nowMs) : null,
    row.pinned ? "Pinned" : null,
    `Project: ${chat.projectLabel}`,
    chat.branch === null ? null : `Branch: ${chat.branch}`,
    `Machine: ${row.nodeLabel}${facts.away === null ? "" : `, ${facts.away}`}`,
    chat.providerLabel === null ? null : `Agent: ${chat.providerLabel}`,
    chat.pullRequest === null
      ? null
      : `${chat.pullRequest.badge.accessibilityLabel}${
          chat.pullRequest.failing ? " Checks failing." : ""
        }`,
    row.followUpQueue?.title,
    row.filed === true ? "Settles when done" : null,
    !facts.nested && row.parentTitle ? `Delegated from ${row.parentTitle}` : null,
    row.roleLabel === null ? null : "View only",
  ]
    .filter(Boolean)
    .join(". ");
}

export interface DetailsFact {
  readonly label: string;
  readonly value: string;
}

const BADGE_LABEL = {
  "pull-request": "Pull request",
  issue: "Issue",
  "work-item": "Work item",
} as const;

/** What a long press lists: all that the row leaves out. */
export function chatFacts(chat: HomeChat, facts: HomeRowFacts): ReadonlyArray<DetailsFact> {
  const { row, pullRequest } = chat;
  const fact = (label: string, value: string | null | undefined) =>
    value ? [{ label, value }] : [];
  const state = pullRequest ? PULL_REQUEST_LOOK[pullRequest.badge.tone][2] : "";
  return [
    ...fact("State", stateSentence(chat, facts, durationLabel)),
    ...fact("Project", row.isChat ? "None" : chat.projectLabel),
    ...fact("Branch", chat.branch),
    ...fact("Machine", `${row.nodeLabel}${facts.away === null ? "" : `, ${facts.away}`}`),
    ...fact("Agent", chat.providerLabel),
    ...fact(
      pullRequest === null ? "" : BADGE_LABEL[pullRequest.badge.kind],
      pullRequest &&
        `${pullRequest.badge.label} ${state}${pullRequest.failing ? ", checks failing" : ""}`.trim(),
    ),
    ...fact(
      "Queued",
      chat.queued === 0
        ? null
        : `${chat.queued} ${chat.queued === 1 ? "follow-up" : "follow-ups"}${
            row.followUpQueue?.held ? ", held" : ""
          }`,
    ),
    ...fact("Delegated by", row.parentTitle),
    ...fact("Access", row.roleLabel === null ? null : "View only"),
  ];
}
