import {
  applicableUsageLimit,
  deriveThreadActivityStatus,
  isDelegatedThreadLineage,
  isThreadFailed,
  planDelegatedNesting,
  sessionFailureDetail,
  type DelegatedNestingItem,
  type DelegatedNestingUrgency,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { sanitizeThreadErrorMessage } from "@ryco/client-runtime/errors";
import { deriveActiveWorkStartedAt } from "@ryco/client-runtime/state/session";
import type { ThreadLineage } from "@ryco/contracts/orchestration";

import type { ChatsFilter } from "./chatsListModel.ts";
import { epochOf, type HomeTexts } from "./homeWords.ts";
import type { ChangeRequestBadge } from "./changeRequestBadge.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

// The native app's home: which chats stand in which section, in which order, and what a count
// means. The Expo app's list (`chatsListModel.ts`) has its own rules and does not read this.
//
// One rule for counts: a count is the number of chats its section lists on their own. The chips,
// the headings and the lists all read the same `HomeSections`, so they cannot disagree. A
// delegated chat that is folded under its parent is not counted: the parent's line says it.

/** What a chat does or needs, by its machine's last word, also while that machine is away. */
export type HomeStatus =
  | "approval"
  | "question"
  | "plan"
  /** A message may or may not have arrived: only the person can tell. */
  | "delivery"
  | "working"
  | "connecting"
  | "failed"
  | "done";

export type HomeShelf = "snoozed" | "settled" | "hidden";

export interface HomePullRequest {
  readonly badge: ChangeRequestBadge;
  /** This chat watches the pull request, and its checks fail. */
  readonly failing: boolean;
}

export interface HomeChat {
  readonly key: string;
  readonly row: InboxThreadRow;
  readonly status: HomeStatus;
  /** Where it rests out of the way; null for a chat in one of the three sections. */
  readonly shelf: HomeShelf | null;
  /** Its last change. No machine says when a request came up, so a wait counts from here. */
  readonly changedAt: number;
  /** When its work began; null when it does not work, or its machine does not say. */
  readonly startedAt: string | null;
  /** Its turn is over, and what it left running in the background still works. */
  readonly background: boolean;
  /** When it last had something to show for: the end of its last turn, else its last change. */
  readonly restedAt: number;
  /** The error a failed chat ended in, as one line; null when there is none to show. */
  readonly failure: string | null;
  /** The usage limit that stopped it. */
  readonly limit: { readonly resetAt: string | null } | null;
  /** Follow-ups in its machine's queue. */
  readonly queued: number;
  readonly branch: string | null;
  readonly providerLabel: string | null;
  readonly pullRequest: HomePullRequest | null;
  /** The same project on several machines has one key. */
  readonly projectKey: string;
  readonly projectLabel: string;
  /** Delegated chats folded under this one, newest first. */
  readonly children: ReadonlyArray<HomeChat>;
}

/** An error on one line of a row. */
const LINE_LENGTH = 160;
export function oneLine(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= LINE_LENGTH ? line : `${line.slice(0, LINE_LENGTH - 1).trimEnd()}…`;
}

function statusOf(row: InboxThreadRow, thread: SidebarThreadSummary): HomeStatus {
  switch (deriveThreadActivityStatus(thread)) {
    case "approval":
      return "approval";
    case "input":
      return "question";
    case "plan-ready":
      return "plan";
    case "working":
      return row.state === "delivery-unknown" ? "delivery" : "working";
    case "connecting":
      return row.state === "delivery-unknown" ? "delivery" : "connecting";
    default:
      if (row.state === "delivery-unknown") return "delivery";
      // A settled chat is over, however it ended.
      if (row.attentionState === "settled" && row.filed !== true) return "done";
      return applicableUsageLimit(thread) !== null || isThreadFailed(thread) ? "failed" : "done";
  }
}

/**
 * When what a chat does now began. A turn says it itself. Some agents call a turn complete after
 * each reply while the session goes on, a new turn is known later than its message, and work in
 * the background outlives its turn: none of them has a start of its own, so the row takes the
 * nearest instant its machine names.
 */
export function workOf(
  thread: Pick<
    SidebarThreadSummary,
    "backgroundLiveness" | "latestTurn" | "latestUserMessageAt" | "session"
  >,
): { readonly startedAt: string | null; readonly background: boolean } {
  const { latestTurn, session } = thread;
  const running = session?.orchestrationStatus === "running";
  if (latestTurn?.state === "running") {
    return { startedAt: latestTurn.startedAt ?? latestTurn.requestedAt, background: false };
  }
  const endedAt = latestTurn?.completedAt ?? null;
  if (!running) {
    return thread.backgroundLiveness === "working"
      ? { startedAt: endedAt, background: true }
      : { startedAt: null, background: false };
  }
  // The message that began it, unless the last turn has already answered it.
  const askedAt = epochOf(thread.latestUserMessageAt);
  const asked =
    askedAt !== null && askedAt > (epochOf(endedAt) ?? 0) ? thread.latestUserMessageAt : null;
  return {
    startedAt:
      asked ?? deriveActiveWorkStartedAt(latestTurn ?? null, session, session.updatedAt ?? null),
    background: false,
  };
}

export interface HomeProject {
  readonly key: string;
  readonly label: string;
}

export function buildHomeChat(
  row: InboxThreadRow,
  thread: SidebarThreadSummary,
  project: HomeProject,
): HomeChat {
  const status = statusOf(row, thread);
  const badge = row.changeRequest;
  const limit = status === "failed" ? applicableUsageLimit(thread) : null;
  const error =
    status === "failed" && limit === null
      ? sanitizeThreadErrorMessage(sessionFailureDetail(thread.session))
      : null;
  const work =
    status === "working" ? workOf(thread) : ({ startedAt: null, background: false } as const);
  const changedAt = epochOf(thread.updatedAt) ?? epochOf(row.updatedAt) ?? 0;
  return {
    key: row.key,
    row,
    status,
    shelf: row.attentionState === "active" ? null : row.attentionState,
    changedAt,
    ...work,
    restedAt: epochOf(thread.latestTurn?.completedAt) ?? epochOf(row.updatedAt) ?? changedAt,
    failure: error?.trim() ? oneLine(error) : null,
    limit: limit === null ? null : { resetAt: limit.resetAt },
    queued: thread.followUpQueueSummary?.count ?? 0,
    branch: row.isChat ? null : thread.branch,
    providerLabel: row.providerLabel,
    pullRequest:
      badge === null
        ? null
        : {
            badge,
            failing:
              badge.kind === "pull-request" &&
              thread.pullRequestWatches?.active.some(
                (watch) => `#${watch.number}` === badge.label && watch.failingChecks > 0,
              ) === true,
          },
    projectKey: project.key,
    projectLabel: project.label,
    children: [],
  };
}

const WAITING: ReadonlySet<HomeStatus> = new Set(["approval", "question", "plan", "delivery"]);

/** It waits for the person. A chat on a shelf does not: the person put it there. */
export const isWaiting = (chat: HomeChat) => chat.shelf === null && WAITING.has(chat.status);
const isWorking = (chat: HomeChat) =>
  chat.shelf === null && (chat.status === "working" || chat.status === "connecting");
/** Over or put away: folding it hides nothing the person has to know. */
const isAtRest = (chat: HomeChat) => chat.status === "done" && chat.row.woke !== true;

/** The three sections, and the shelves below them. Every chat is in one, or folded in a parent. */
export interface HomeSections {
  readonly needsYou: ReadonlyArray<HomeChat>;
  readonly working: ReadonlyArray<HomeChat>;
  readonly recent: ReadonlyArray<HomeChat>;
  readonly snoozed: ReadonlyArray<HomeChat>;
  readonly settled: ReadonlyArray<HomeChat>;
  readonly hidden: ReadonlyArray<HomeChat>;
}

function urgencyOf(chat: HomeChat): DelegatedNestingUrgency {
  if (chat.shelf !== null) return chat.shelf;
  if (isWaiting(chat)) return "needs-input";
  return isWorking(chat) ? "active" : "recent";
}

/**
 * Folds delegated chats under the chat that asked for them, where that hides nothing: a chat at
 * rest folds under any parent, a working one only under a parent that works too. One that waits,
 * failed, is pinned, or works for a parent at rest stands on its own, so its section lists it and
 * the section's count is right.
 */
export function nestHomeChats(
  chats: ReadonlyArray<HomeChat>,
  lineageByKey: ReadonlyMap<string, ThreadLineage | null | undefined>,
): ReadonlyArray<HomeChat> {
  if (!chats.some((chat) => isDelegatedThreadLineage(chat.row.lineage))) return chats;
  const plan = (among: ReadonlyArray<HomeChat>, folds: (chat: HomeChat) => boolean) =>
    planDelegatedNesting(
      among.map((chat): DelegatedNestingItem => ({
        key: chat.key,
        environmentId: chat.row.environmentId,
        threadId: chat.row.threadId,
        lineage: chat.row.lineage,
        pinned: chat.row.pinned || !folds(chat),
        urgency: urgencyOf(chat),
      })),
      { lineageByKey },
    ).hostByChildKey;
  const working = plan(chats.filter(isWorking), () => true);
  const resting = plan(
    chats.filter((chat) => !working.has(chat.key)),
    isAtRest,
  );
  if (working.size + resting.size === 0) return chats;
  const childrenByHost = new Map<string, HomeChat[]>();
  const hostOf = (chat: HomeChat) => working.get(chat.key) ?? resting.get(chat.key);
  for (const chat of chats) {
    const host = hostOf(chat);
    if (host === undefined) continue;
    const children = childrenByHost.get(host);
    if (children) children.push(chat);
    else childrenByHost.set(host, [chat]);
  }
  return chats.flatMap((chat) => {
    if (hostOf(chat) !== undefined) return [];
    const children = childrenByHost.get(chat.key);
    return [
      children === undefined
        ? chat
        : {
            ...chat,
            children: children.toSorted(
              (left, right) =>
                right.changedAt - left.changedAt || left.key.localeCompare(right.key),
            ),
          },
    ];
  });
}

type Order = (left: HomeChat, right: HomeChat) => number;
const byKey: Order = (left, right) => left.key.localeCompare(right.key);

/** The longest wait first. A plan stops nothing, so plans come last. */
const waitingOrder: Order = (left, right) =>
  Number(left.status === "plan") - Number(right.status === "plan") ||
  left.changedAt - right.changedAt ||
  byKey(left, right);

const beganAt = (chat: HomeChat) => epochOf(chat.startedAt) ?? chat.changedAt;
/** The newest work first. */
const workingOrder: Order = (left, right) => beganAt(right) - beganAt(left) || byKey(left, right);

const recentRank = (chat: HomeChat) => (chat.status === "failed" ? 0 : chat.row.pinned ? 1 : 2);
/** Failures, then pinned chats, then the newest. */
const recentOrder: Order = (left, right) =>
  recentRank(left) - recentRank(right) || right.restedAt - left.restedAt || byKey(left, right);

/** Sorts nested chats into their sections. A shelf keeps the order it comes in. */
export function buildHomeSections(chats: ReadonlyArray<HomeChat>): HomeSections {
  const on = (shelf: HomeShelf) => chats.filter((chat) => chat.shelf === shelf);
  return {
    needsYou: chats.filter(isWaiting).toSorted(waitingOrder),
    working: chats.filter(isWorking).toSorted(workingOrder),
    recent: chats
      .filter((chat) => chat.shelf === null && !isWaiting(chat) && !isWorking(chat))
      .toSorted(recentOrder),
    snoozed: on("snoozed"),
    settled: on("settled"),
    hidden: on("hidden"),
  };
}

/** The chats the sections list without a shelf: what a project's count counts. */
export const listedChats = ({ needsYou, working, recent }: HomeSections) => [
  ...needsYou,
  ...working,
  ...recent,
];

export interface HomeProjectGroup extends HomeProject {
  readonly chats: ReadonlyArray<HomeChat>;
}

/** The listed chats by project, each group where its first chat stands in the list. */
export function groupByProject(sections: HomeSections): ReadonlyArray<HomeProjectGroup> {
  const groups = new Map<string, HomeProject & { readonly chats: HomeChat[] }>();
  for (const chat of listedChats(sections)) {
    const group = groups.get(chat.projectKey);
    if (group) group.chats.push(chat);
    else {
      groups.set(chat.projectKey, {
        key: chat.projectKey,
        label: chat.projectLabel,
        chats: [chat],
      });
    }
  }
  return [...groups.values()];
}

/** "4 delegated · 2 working · 2 done", for the chats folded under one. */
export function delegatedLine(children: ReadonlyArray<HomeChat>, t: HomeTexts): string {
  const working = children.filter(
    ({ status }) => status === "working" || status === "connecting",
  ).length;
  const done = children.length - working;
  return [
    t("delegated.count", { count: children.length }),
    ...(working > 0 ? [t("delegated.working", { count: working })] : []),
    ...(done > 0 ? [t("delegated.done", { count: done })] : []),
  ].join(" · ");
}

/** What stands next to a chat: its section, its project's group, or a search's hits. */
export type HomeLayout = "section" | "project" | "search";

/** A row's place among its neighbours: lines between rows, round corners at a card's ends. */
export interface HomePlace {
  /** Inside the card of Needs you. */
  readonly card: boolean;
  readonly first: boolean;
  readonly last: boolean;
}

export type HomeItem =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly title: string;
      readonly count: number | null;
      /** The group's first chat, whose project the heading opens. */
      readonly project: HomeChat | null;
    }
  | {
      readonly kind: "working";
      readonly key: string;
      readonly count: number;
      readonly expanded: boolean;
      readonly chats: ReadonlyArray<HomeChat>;
    }
  | {
      readonly kind: "chat";
      readonly key: string;
      readonly chat: HomeChat;
      readonly layout: HomeLayout;
      readonly nested: boolean;
      readonly place: HomePlace;
    }
  | {
      readonly kind: "delegated";
      readonly key: string;
      readonly host: HomeChat;
      readonly expanded: boolean;
      readonly place: HomePlace;
    }
  | {
      /** Chats that wait on another machine or in another project. */
      readonly kind: "outside";
      readonly key: string;
      readonly count: number;
      readonly place: HomePlace;
    }
  | { readonly kind: "note"; readonly key: string; readonly text: string }
  | {
      readonly kind: "shelf";
      readonly key: string;
      readonly shelf: HomeShelf;
      readonly count: number;
      readonly expanded: boolean;
    }
  | { readonly kind: "show-more"; readonly key: string; readonly remaining: number }
  | { readonly kind: "archived"; readonly key: string; readonly count: number }
  | { readonly kind: "add-project"; readonly key: string };

type Unplaced<Item> = Item extends { readonly place: HomePlace } ? Omit<Item, "place"> : never;

const placed = (items: ReadonlyArray<Unplaced<HomeItem>>, card = false): ReadonlyArray<HomeItem> =>
  items.map((item, index) => ({
    ...item,
    place: { card, first: index === 0, last: index === items.length - 1 },
  }));

export interface HomeItemsInput {
  readonly sections: HomeSections;
  readonly filter: ChatsFilter;
  /** Waiting chats the machine and the project leave out. */
  readonly outside: number;
  readonly workingFolded: boolean;
  readonly openShelves: ReadonlySet<HomeShelf>;
  readonly openHosts: ReadonlySet<string>;
  readonly settledVisibleCount: number;
  readonly archivedCount: number;
  readonly t: HomeTexts;
}

/** The list as it stands, from the top. */
export function homeItems(input: HomeItemsInput): ReadonlyArray<HomeItem> {
  const { sections, filter, outside, t } = input;
  const rows = (chats: ReadonlyArray<HomeChat>, layout: HomeLayout) =>
    chats.flatMap((chat): ReadonlyArray<Unplaced<HomeItem>> => {
      const row = { kind: "chat", key: chat.key, chat, layout, nested: false } as const;
      if (chat.children.length === 0) return [row];
      const expanded = input.openHosts.has(chat.key);
      return [
        row,
        { kind: "delegated", key: `delegated:${chat.key}`, host: chat, expanded },
        ...(expanded
          ? chat.children.map((child) => ({
              kind: "chat" as const,
              key: child.key,
              chat: child,
              layout,
              nested: true,
            }))
          : []),
      ];
    });
  const heading = (key: string, title: string): HomeItem => ({
    kind: "heading",
    key: `section:${key}`,
    title,
    count: null,
    project: null,
  });
  const note = (text: string): HomeItem => ({ kind: "note", key: "note", text });
  const shelf = (name: HomeShelf): ReadonlyArray<HomeItem> => {
    const chats = sections[name];
    if (chats.length === 0) return [];
    const expanded = input.openShelves.has(name);
    return [
      { kind: "shelf", key: `section:${name}`, shelf: name, count: chats.length, expanded },
      ...(!expanded ? [] : name === "settled" ? settledRows() : placed(rows(chats, "section"))),
    ];
  };
  const settledRows = (before: ReadonlyArray<HomeChat> = []): ReadonlyArray<HomeItem> => {
    const shown = sections.settled.slice(0, input.settledVisibleCount);
    const remaining = sections.settled.length - shown.length;
    return [
      ...placed(rows([...before, ...shown], "section")),
      ...(remaining > 0
        ? [{ kind: "show-more" as const, key: "settled:show-more", remaining }]
        : []),
    ];
  };
  const archived: ReadonlyArray<HomeItem> =
    input.archivedCount > 0
      ? [{ kind: "archived", key: "archived", count: input.archivedCount }]
      : [];
  const needsYou = placed(
    [
      ...rows(sections.needsYou, "section"),
      ...(outside > 0 ? [{ kind: "outside" as const, key: "outside", count: outside }] : []),
    ],
    true,
  );

  switch (filter) {
    case "needs-you":
      return needsYou.length > 0 ? needsYou : [note(t("note.waiting"))];
    case "working":
      return sections.working.length > 0
        ? placed(rows(sections.working, "section"))
        : [note(t("note.working"))];
    case "done": {
      const done = settledRows(sections.recent.filter((chat) => chat.status === "done"));
      return [
        ...(done.length > 0 ? done : [note(t("note.done"))]),
        ...shelf("snoozed"),
        ...archived,
      ];
    }
    case "by-project":
      return [
        ...groupByProject(sections).flatMap((group): ReadonlyArray<HomeItem> => [
          {
            kind: "heading",
            key: `project:${group.key}`,
            title: group.label,
            count: group.chats.length,
            project: group.chats[0]!.row.isChat ? null : group.chats[0]!,
          },
          ...placed(rows(group.chats, "project")),
        ]),
        { kind: "add-project", key: "add-project" },
      ];
    case "all": {
      const { working } = sections;
      return [
        ...(needsYou.length > 0 ? [heading("needs-you", t("section.needsYou")), ...needsYou] : []),
        ...(working.length > 0
          ? [
              {
                kind: "working" as const,
                key: "section:working",
                count: working.length,
                expanded: !input.workingFolded,
                chats: working,
              },
            ]
          : []),
        ...(input.workingFolded ? [] : placed(rows(working, "section"))),
        heading("recent", t("section.recent")),
        ...(sections.recent.length > 0
          ? placed(rows(sections.recent, "section"))
          : [note(t("note.done"))]),
        ...shelf("snoozed"),
        ...shelf("settled"),
        ...shelf("hidden"),
        ...archived,
      ];
    }
  }
}

/** Search looks at every chat, wherever it stands: by title, project and branch. */
export const SEARCH_LIMIT = 200;

export function searchHomeChats(
  sections: HomeSections,
  query: string,
): { readonly count: number; readonly chats: ReadonlyArray<HomeChat> } {
  const wanted = query.trim().toLowerCase();
  const all = [
    ...listedChats(sections),
    ...sections.snoozed,
    ...sections.settled,
    ...sections.hidden,
  ];
  const found =
    wanted === ""
      ? all
      : all.filter((chat) =>
          [chat.row.title, chat.projectLabel, chat.branch].some((text) =>
            text?.toLowerCase().includes(wanted),
          ),
        );
  return { count: found.length, chats: found.slice(0, SEARCH_LIMIT) };
}

/** The words of `text` a search found, as they stand there. */
export function hitIn(text: string | null, query: string): string | null {
  const wanted = query.trim().toLowerCase();
  const at = wanted === "" || text === null ? -1 : text.toLowerCase().indexOf(wanted);
  return at < 0 ? null : text!.slice(at, at + wanted.length);
}
