import type { HomeChat, HomeLayout, HomeStatus } from "./homeListModel.ts";
import { hitIn } from "./homeListModel.ts";
import {
  agoLabel,
  durationLabel,
  epochOf,
  resetLabel,
  spokenDuration,
  untilLabel,
  type HomeTexts,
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
  | "pull-request-closed"
  | "group"
  | "temporary";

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

/** What a chat's row knows of the work group the chat belongs to. */
export interface RowGroup {
  readonly title: string;
  /** The row names it; next to the group itself a mark says enough. */
  readonly named: boolean;
  /** The chat is the group's first and started another one of it. */
  readonly isCoordinator: boolean;
  readonly spansProjects: boolean;
  readonly spansMachines: boolean;
}

export interface HomeRowFacts {
  readonly t: HomeTexts;
  readonly nowMs: number;
  readonly layout: HomeLayout;
  readonly query: string;
  /** Under the chat that delegated it, or its open group, a chat names neither again. */
  readonly nested: boolean;
  readonly group: RowGroup | null;
  /** Its machine is not online: what the chat does is the last this phone heard. */
  readonly away: "offline" | "reconnecting" | null;
  /** The row says so. Not while there is one machine or all are away: the control says it then. */
  readonly namesMachine: boolean;
  /** The one line of what a waiting chat asks, or that it is on its way. */
  readonly request: RowRequest;
}

export const part = (text: string, fields: Partial<RowPart> = {}): RowPart => ({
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

export type WaitingStatus = Extract<HomeStatus, "approval" | "question" | "plan" | "delivery">;
const WAITING_WORDS = {
  approval: "row.approval",
  question: "row.question",
  plan: "row.plan",
  delivery: "row.delivery",
} as const satisfies Record<WaitingStatus, string>;
const isWaitingStatus = (status: HomeStatus): status is WaitingStatus =>
  Object.hasOwn(WAITING_WORDS, status);
export const waitingWord = (status: WaitingStatus, t: HomeTexts) => t(WAITING_WORDS[status]);

/** How long it has waited, from a minute on. A plan stops nothing, so nothing waits for it. */
export function waitedMs(chat: HomeChat, nowMs: number): number | null {
  if (!isWaitingStatus(chat.status) || chat.status === "plan") return null;
  const waited = nowMs - chat.changedAt;
  return waited < 60_000 ? null : waited;
}

/** "Usage limit reached, resets 18:00", or the error a chat ended in. */
function failureReason(chat: HomeChat, { nowMs, t }: HomeRowFacts): string | null {
  if (chat.limit === null) return chat.failure;
  const resetAt = epochOf(chat.limit.resetAt);
  if (resetAt === null) return t("row.limit");
  return resetAt <= nowMs
    ? t("row.limitReset")
    : t("row.limitResets", { time: resetLabel(resetAt, nowMs, t) });
}

function snoozedLabel(chat: HomeChat, { nowMs, t }: HomeRowFacts): string | null {
  const until = epochOf(chat.row.snoozedUntil);
  return until === null ? null : t("row.snoozedUntil", { time: untilLabel(until, nowMs, t) });
}

/** A coordinator with its group's title would say it twice. */
const isTitledCoordinator = (chat: HomeChat, { layout, group }: HomeRowFacts) =>
  layout === "member" && group?.isCoordinator === true && group.title === chat.row.title;
export const rowTitle = (chat: HomeChat, facts: HomeRowFacts) =>
  isTitledCoordinator(chat, facts) ? facts.t("group.coordinator") : chat.row.title;

/**
 * The end of the title's line: only for a chat that waits or works, and in its group also when
 * the others last did.
 */
export function rowNow(chat: HomeChat, facts: HomeRowFacts): RowNow | null {
  const { status } = chat;
  const { nowMs, t } = facts;
  if (facts.layout !== "section" && facts.layout !== "member") return null;
  if (isWaitingStatus(status)) {
    const waited = waitedMs(chat, nowMs);
    return {
      icon: status,
      label: t(WAITING_WORDS[status]),
      tone: "warning",
      waited: waited === null ? null : durationLabel(waited, t),
      startedAt: null,
    };
  }
  const base = { icon: null, waited: null, startedAt: null } as const;
  if (status !== "working" && status !== "connecting") {
    return facts.layout === "member"
      ? { ...base, label: agoLabel(chat.restedAt, nowMs, t), tone: "plain" }
      : null;
  }
  if (facts.away === null) {
    if (status === "connecting") return { ...base, label: t("row.starting"), tone: "accent" };
    if (chat.startedAt !== null) {
      return { ...base, label: "", tone: "accent", startedAt: chat.startedAt };
    }
  }
  // The heading says that it works. How long nobody knows, or whether it still does while its
  // machine is away, so the row says when it was last heard of.
  return { ...base, label: agoLabel(chat.changedAt, nowMs, t), tone: "plain" };
}

const CHANGE_WORDS = {
  open: "change.open",
  draft: "change.draft",
  merged: "change.merged",
  closed: "change.closed",
} as const;
type Change = NonNullable<HomeChat["pullRequest"]>["badge"];

/** Null while nobody knows it. */
function changeState({ kind, tone }: Change, t: HomeTexts): string | null {
  if (tone === "neutral") return null;
  // An issue or a work item is done, not merged.
  return t(tone === "merged" && kind !== "pull-request" ? "change.done" : CHANGE_WORDS[tone]);
}

const PULL_REQUEST_LOOK: Readonly<Record<Change["tone"], readonly [RowIcon, Tone]>> = {
  open: ["pull-request", "open"],
  draft: ["pull-request-draft", "plain"],
  merged: ["pull-request-merged", "merged"],
  closed: ["pull-request-closed", "danger"],
  neutral: ["pull-request", "plain"],
};

/** The state is the last one this machine heard, except for the checks of a watched one. */
function pullRequestParts(chat: HomeChat, t: HomeTexts): ReadonlyArray<RowPart> {
  const request = chat.pullRequest;
  if (request?.badge.kind !== "pull-request") return [];
  const [icon, iconTone] = PULL_REQUEST_LOOK[request.badge.tone];
  const { label } = request.badge;
  return request.failing
    ? [
        part(label, { icon, iconTone }),
        part(t("row.checksFailing"), { tone: "danger", joined: true }),
      ]
    : [part([label, changeState(request.badge, t)].filter(Boolean).join(" "), { icon, iconTone })];
}

const awayWord = (away: NonNullable<HomeRowFacts["away"]>, t: HomeTexts) =>
  t(away === "offline" ? "machine.awayOffline" : "machine.awayReconnecting");

function awayParts(chat: HomeChat, { away, namesMachine, t }: HomeRowFacts): RowPart[] {
  if (away === null || !namesMachine) return [];
  const machine = { machine: chat.row.nodeLabel };
  return [
    part(away === "offline" ? t("row.offline", machine) : t("row.reconnecting", machine), {
      tone: "warning",
    }),
  ];
}

function wokeParts({ row }: HomeChat, { nowMs, t }: HomeRowFacts): RowPart[] {
  if (row.woke !== true) return [];
  const woke = epochOf(row.wokeAt);
  return [
    part(t("row.woke"), { tone: "warning" }),
    ...(woke === null ? [] : [part(agoLabel(woke, nowMs, t, true), { joined: true })]),
  ];
}

function queueParts({ row, queued }: HomeChat, t: HomeTexts): RowPart[] {
  if (queued === 0) return [];
  const held = row.followUpQueue?.held === true;
  const tone = held ? "warning" : "plain";
  return [
    part(t(held ? "row.held" : "row.queued", { count: queued }), {
      icon: "queued",
      tone,
      iconTone: tone,
    }),
  ];
}

const temporaryParts = ({ row }: HomeChat, t: HomeTexts): RowPart[] =>
  row.temporary === true ? [part(t("row.temporary"), { icon: "temporary" })] : [];

/** In its open group most chats need one line: only what sets this one apart is on a second. */
function memberParts(chat: HomeChat, facts: HomeRowFacts): ReadonlyArray<RowPart> {
  const { row, status } = chat;
  const { group, t } = facts;
  const away = awayParts(chat, facts);
  const reason = status === "failed" ? failureReason(chat, facts) : null;
  return [
    ...(group?.isCoordinator === true && !isTitledCoordinator(chat, facts)
      ? [part(t("group.coordinator"))]
      : []),
    ...(status === "failed" ? [part(t("row.failed"), { tone: "danger" })] : []),
    ...(reason === null ? [] : [part(reason)]),
    ...away,
    ...temporaryParts(chat, t),
    ...wokeParts(chat, facts),
    ...pullRequestParts(chat, t),
    ...queueParts(chat, t),
    ...(row.filed === true ? [part(t("row.settlesWhenDone"))] : []),
    ...(group?.spansProjects === true ? [part(chat.projectLabel)] : []),
    ...(group?.spansMachines === true && away.length === 0 ? [part(row.nodeLabel)] : []),
  ];
}

/** The row's second line. */
export function rowParts(chat: HomeChat, facts: HomeRowFacts): ReadonlyArray<RowPart> {
  const { row, status } = chat;
  const { nowMs, layout, query, group, t } = facts;
  if (layout === "member") return memberParts(chat, facts);
  const parts: RowPart[] = [];
  // The chat that gave the group its title would only say it twice.
  const says = group?.named === true && group.title !== row.title;
  if (layout !== "project") {
    parts.push(
      part(chat.projectLabel, {
        hit: hitIn(chat.projectLabel, query),
        icon: group !== null && !says ? "group" : null,
      }),
    );
  }
  if (says) parts.push(part(group.title, { icon: "group" }));
  if (group?.named === true) parts.push(...temporaryParts(chat, t));
  const live = facts.away === null;
  if (layout !== "section") {
    // Without an end of its title's line, the row says here what happens.
    if (isWaitingStatus(status)) {
      const waited = waitedMs(chat, nowMs);
      parts.push(part(t(WAITING_WORDS[status]), { tone: "warning" }));
      if (waited !== null) parts.push(part(durationLabel(waited, t), { joined: true }));
    } else if (status === "working" || status === "connecting") {
      parts.push(
        part(t(live && status === "connecting" ? "row.starting" : "row.working"), {
          tone: live ? "accent" : "plain",
          startedAt: live ? chat.startedAt : null,
        }),
      );
    }
  }
  if (live && status === "working" && chat.background) parts.push(part(t("row.background")));
  if (chat.shelf === "snoozed") {
    const snoozed = snoozedLabel(chat, facts);
    if (snoozed !== null) parts.push(part(snoozed));
  }
  parts.push(...wokeParts(chat, facts));
  if (status === "failed") {
    parts.push(
      part(t("row.failed"), { tone: "danger" }),
      part(agoLabel(chat.restedAt, nowMs, t, true), { joined: true }),
    );
    const reason = failureReason(chat, facts);
    if (reason !== null) parts.push(part(reason));
  } else parts.push(...awayParts(chat, facts));
  if (isWaitingStatus(status)) {
    if (facts.request.loading) parts.push(part("", { loading: true }));
    else if (facts.request.text !== null) parts.push(part(facts.request.text));
  }
  if (row.pinned && (status === "failed" || status === "done")) {
    parts.push(part(t("row.pinned"), { icon: "pinned" }));
  }
  if (status === "done" && chat.shelf !== "snoozed" && row.woke !== true) {
    parts.push(part(agoLabel(chat.restedAt, nowMs, t)));
  }
  parts.push(...pullRequestParts(chat, t), ...queueParts(chat, t));
  if (row.filed === true) parts.push(part(t("row.settlesWhenDone")));
  if (!facts.nested && group === null && row.parentTitle) {
    parts.push(part(t("row.from", { title: row.parentTitle })));
  }
  const branchHit = hitIn(chat.branch, query);
  if (branchHit !== null) parts.push(part(chat.branch!, { hit: branchHit }));
  return parts;
}

/** What the chat does, as a sentence: "Approval, waiting 3 min", "Working for 2 h 5 min". */
function stateSentence(chat: HomeChat, facts: HomeRowFacts, durationOf: typeof durationLabel) {
  const { status, row } = chat;
  const { nowMs, t } = facts;
  if (isWaitingStatus(status)) {
    const state = t(WAITING_WORDS[status]);
    const waited = waitedMs(chat, nowMs);
    return waited === null ? state : t("say.waiting", { state, duration: durationOf(waited, t) });
  }
  switch (status) {
    case "working": {
      if (facts.away !== null) return t("say.wasWorking");
      const startedAt = epochOf(chat.startedAt);
      if (startedAt === null) return t(chat.background ? "row.background" : "row.working");
      const duration = durationOf(nowMs - startedAt, t);
      return chat.background ? t("say.background", { duration }) : t("say.working", { duration });
    }
    case "connecting":
      return t(facts.away === null ? "row.starting" : "say.wasWorking");
    case "failed": {
      const reason = failureReason(chat, facts);
      return reason === null ? t("row.failed") : t("say.failed", { reason });
    }
    default:
      return (
        snoozedLabel(chat, facts) ??
        (row.woke === true
          ? t("say.woke")
          : chat.shelf === "settled"
            ? t("shelf.settled")
            : chat.shelf === "hidden"
              ? t("shelf.hidden")
              : t("chip.done"))
      );
  }
}

const withAway = (text: string, { away, t }: HomeRowFacts) =>
  away === null ? text : `${text}, ${awayWord(away, t)}`;

const SAY_CHANGE = {
  "pull-request": "say.pullRequest",
  issue: "say.issue",
  "work-item": "say.workItem",
} as const;

/** "Pull request #42, open, last known state". */
function changeSentence({ badge, failing }: NonNullable<HomeChat["pullRequest"]>, t: HomeTexts) {
  return [
    t(SAY_CHANGE[badge.kind], { label: badge.label }),
    changeState(badge, t),
    t("say.lastKnown"),
    failing ? t("row.checksFailing") : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Everything about a chat, for VoiceOver; in its open group, what tells it from the others. */
export function rowSentence(chat: HomeChat, facts: HomeRowFacts): string {
  const { row, status } = chat;
  const { request, nowMs, group, t } = facts;
  const inOpenGroup = facts.layout === "member" && group !== null;
  const names = {
    project: !inOpenGroup || group.spansProjects,
    machine: !inOpenGroup || group.spansMachines || facts.away !== null,
  };
  return [
    row.title,
    group?.isCoordinator === true ? t("group.coordinator") : null,
    stateSentence(chat, facts, spokenDuration),
    isWaitingStatus(status) && request.loading ? t("say.requestLoading") : null,
    isWaitingStatus(status) ? request.text : null,
    status === "done" || status === "failed" ? agoLabel(chat.restedAt, nowMs, t) : null,
    group === null ? null : t("group.sayIn", { title: group.title }),
    row.pinned ? t("row.pinned") : null,
    names.project ? t("say.project", { name: chat.projectLabel }) : null,
    chat.branch === null || inOpenGroup ? null : t("say.branch", { name: chat.branch }),
    names.machine ? withAway(t("say.machine", { name: row.nodeLabel }), facts) : null,
    chat.providerLabel === null || inOpenGroup
      ? null
      : t("say.agent", { name: chat.providerLabel }),
    chat.pullRequest === null ? null : changeSentence(chat.pullRequest, t),
    chat.queued === 0
      ? null
      : `${t("say.followUps", { count: chat.queued })}${
          row.followUpQueue?.held === true ? `, ${t("say.held")}` : ""
        }`,
    row.filed === true ? t("row.settlesWhenDone") : null,
    !facts.nested && group === null && row.parentTitle
      ? t("say.delegatedFrom", { title: row.parentTitle })
      : null,
    row.roleLabel === null ? null : t("fact.viewOnly"),
    row.temporary ? t("say.temporary") : null,
  ]
    .filter(Boolean)
    .join(". ");
}

export interface DetailsFact {
  readonly label: string;
  readonly value: string;
}

const CHANGE_FACT = {
  "pull-request": "fact.pullRequest",
  issue: "fact.issue",
  "work-item": "fact.workItem",
} as const;

/** What a long press lists: all that the row leaves out. */
export function chatFacts(
  chat: HomeChat,
  facts: HomeRowFacts,
  /** Titles of the chats it exchanged messages with. */
  messages: ReadonlyArray<string> = [],
): ReadonlyArray<DetailsFact> {
  const { row, pullRequest, queued } = chat;
  const { t } = facts;
  const change =
    pullRequest &&
    `${[pullRequest.badge.label, changeState(pullRequest.badge, t)].filter(Boolean).join(" ")}${
      pullRequest.failing ? `, ${t("row.checksFailing")}` : ""
    }`;
  const listed: ReadonlyArray<readonly [string, string | null | undefined]> = [
    [t("fact.state"), stateSentence(chat, facts, durationLabel)],
    [t("fact.group"), facts.group?.title],
    [t("fact.startedBy"), row.parentTitle],
    [t("fact.messages"), messages.join(", ")],
    [t("fact.project"), row.isChat ? t("fact.noProject") : chat.projectLabel],
    [t("fact.branch"), chat.branch],
    [t("fact.machine"), withAway(row.nodeLabel, facts)],
    [t("fact.agent"), chat.providerLabel],
    [pullRequest === null ? "" : t(CHANGE_FACT[pullRequest.badge.kind]), change],
    [
      t("fact.queued"),
      queued === 0
        ? null
        : `${t("fact.followUps", { count: queued })}${
            row.followUpQueue?.held === true ? `, ${t("say.held")}` : ""
          }`,
    ],
    [t("fact.access"), row.roleLabel === null ? null : t("fact.viewOnly")],
  ];
  return listed.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}
