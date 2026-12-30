import {
  applicableUsageLimit,
  deriveThreadActivityStatus,
  isDelegatedThreadLineage,
  isThreadFailed,
  planDelegatedNesting,
  sessionFailureDetail,
  type DelegatedNestingItem,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { sanitizeThreadErrorMessage } from "@ryco/client-runtime/errors";
import { deriveActiveWorkStartedAt } from "@ryco/client-runtime/state/session";
import type { ThreadLineage } from "@ryco/contracts/orchestration";

import type { ChatsFilter } from "./chatsListModel.ts";
import { epochOf, type HomeTexts } from "./homeWords.ts";
import type { ChangeRequestBadge } from "./changeRequestBadge.ts";
import type { HomeEntries, HomeEntry, HomeGroup, HomeProjectGroup } from "./homeGroupModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

// The native app's home: which chats stand in which section, in which order, and what a count
// means. The Expo app's list (`chatsListModel.ts`) has its own rules and does not read this.
//
// One rule for counts: a count is always a number of chats, never of groups, those inside a group
// included. The chips, the headings and the lists all read the same `HomeSections`, which hold
// every chat on its own, so they cannot disagree. Under All a work group stands in place of its
// chats (`homeGroupModel.ts`). Delegated chats fold under their parent only on the shelves whose
// chats are in no group, Snoozed and Hidden.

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
export const isWorking = (chat: HomeChat) =>
  chat.shelf === null && (chat.status === "working" || chat.status === "connecting");

/** The three sections, and the shelves below them. Every chat is in one of them. */
export interface HomeSections {
  readonly needsYou: ReadonlyArray<HomeChat>;
  readonly working: ReadonlyArray<HomeChat>;
  readonly recent: ReadonlyArray<HomeChat>;
  readonly settled: ReadonlyArray<HomeChat>;
  /** With the chats another one of the shelf delegated folded under it. */
  readonly snoozed: ReadonlyArray<HomeChat>;
  readonly hidden: ReadonlyArray<HomeChat>;
}

type Lineages = ReadonlyMap<string, ThreadLineage | null | undefined>;

/** Folds the delegated chats of one shelf under the chat of it that asked for them. */
function nestDelegated(
  chats: ReadonlyArray<HomeChat>,
  shelf: HomeShelf,
  lineageByKey: Lineages,
): ReadonlyArray<HomeChat> {
  if (!chats.some((chat) => isDelegatedThreadLineage(chat.row.lineage))) return chats;
  const { hostByChildKey } = planDelegatedNesting(
    chats.map((chat): DelegatedNestingItem => ({
      key: chat.key,
      environmentId: chat.row.environmentId,
      threadId: chat.row.threadId,
      lineage: chat.row.lineage,
      pinned: chat.row.pinned,
      urgency: shelf,
    })),
    { lineageByKey },
  );
  if (hostByChildKey.size === 0) return chats;
  const childrenByHost = new Map<string, HomeChat[]>();
  for (const chat of chats) {
    const host = hostByChildKey.get(chat.key);
    if (host === undefined) continue;
    const children = childrenByHost.get(host);
    if (children) children.push(chat);
    else childrenByHost.set(host, [chat]);
  }
  return chats.flatMap((chat) => {
    if (hostByChildKey.has(chat.key)) return [];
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
export const byKey = (left: { readonly key: string }, right: { readonly key: string }) =>
  left.key.localeCompare(right.key);

/** The longest wait first. A plan stops nothing, so plans come last. */
export const waitingOrder: Order = (left, right) =>
  Number(left.status === "plan") - Number(right.status === "plan") ||
  left.changedAt - right.changedAt ||
  byKey(left, right);

export const beganAt = (chat: HomeChat) => epochOf(chat.startedAt) ?? chat.changedAt;
/** The newest work first. */
const workingOrder: Order = (left, right) => beganAt(right) - beganAt(left) || byKey(left, right);

const recentRank = (chat: HomeChat) => (chat.status === "failed" ? 0 : chat.row.pinned ? 1 : 2);
/** Failures, then pinned chats, then the newest. */
export const recentOrder: Order = (left, right) =>
  recentRank(left) - recentRank(right) || right.restedAt - left.restedAt || byKey(left, right);

/** Sorts chats into their sections. A shelf keeps the order it comes in. */
export function buildHomeSections(
  chats: ReadonlyArray<HomeChat>,
  lineageByKey: Lineages = new Map(),
): HomeSections {
  const on = (shelf: HomeShelf) => chats.filter((chat) => chat.shelf === shelf);
  return {
    needsYou: chats.filter(isWaiting).toSorted(waitingOrder),
    working: chats.filter(isWorking).toSorted(workingOrder),
    recent: chats
      .filter((chat) => chat.shelf === null && !isWaiting(chat) && !isWorking(chat))
      .toSorted(recentOrder),
    settled: on("settled"),
    snoozed: nestDelegated(on("snoozed"), "snoozed", lineageByKey),
    hidden: nestDelegated(on("hidden"), "hidden", lineageByKey),
  };
}

/** The chats the sections list without a shelf. */
export const listedChats = ({ needsYou, working, recent }: HomeSections) => [
  ...needsYou,
  ...working,
  ...recent,
];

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

/** What stands next to a chat: its section, its project's group, a search's hits, or its group. */
export type HomeLayout = "section" | "project" | "search" | "member";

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
      /** The work group it belongs to. */
      readonly group: HomeGroup | null;
      /** The row names its group, rather than only marking that it has one. */
      readonly namesGroup: boolean;
      readonly place: HomePlace;
    }
  | {
      /** A work group in place of its chats, which follow while it is open. */
      readonly kind: "group";
      readonly key: string;
      readonly group: HomeGroup;
      readonly layout: Exclude<HomeLayout, "member">;
      readonly expanded: boolean;
      readonly place: HomePlace;
    }
  | {
      /** The end of a long open group: the rest of its finished chats, and a way to close it. */
      readonly kind: "group-end";
      readonly key: string;
      /** The group's row. */
      readonly groupId: string;
      readonly title: string;
      readonly remaining: number;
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

export type UnplacedHomeItem = Unplaced<HomeItem>;

export const placed = (
  items: ReadonlyArray<Unplaced<HomeItem>>,
  card = false,
): ReadonlyArray<HomeItem> =>
  items.map((item, index) => ({
    ...item,
    place: { card, first: index === 0, last: index === items.length - 1 },
  }));

/** How many chats these rows stand for: a count never counts groups. */
export const chatsIn = (entries: ReadonlyArray<HomeEntry>) =>
  entries.reduce((sum, entry) => sum + ("chats" in entry ? entry.chats.length : 1), 0);

/** A row of a section, with a group's chats while it is open. */
export type EntryRows = (
  entry: HomeEntry,
  layout: Exclude<HomeLayout, "member">,
) => ReadonlyArray<UnplacedHomeItem>;

export interface HomeItemsInput {
  readonly sections: HomeSections;
  /** The sections with a group in place of its chats, for All. */
  readonly entries: HomeEntries;
  readonly projects: ReadonlyArray<HomeProjectGroup>;
  readonly rowsOf: EntryRows;
  readonly groupOf: (chat: HomeChat) => HomeGroup | null;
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
  const chatRow = (chat: HomeChat, nested = false): UnplacedHomeItem => ({
    kind: "chat",
    key: chat.key,
    chat,
    layout: "section",
    nested,
    group: input.groupOf(chat),
    // Next to the group itself a mark says enough.
    namesGroup: filter !== "all",
  });
  /** Every chat on a row of its own. */
  const chatRows = (chats: ReadonlyArray<HomeChat>) => chats.map((chat) => chatRow(chat));
  const entryRows = (
    entries: ReadonlyArray<HomeEntry>,
    layout: "section" | "project" = "section",
  ) => entries.flatMap((entry) => input.rowsOf(entry, layout));
  /** The chats of Snoozed or Hidden, with what they delegated folded under them. */
  const nestedRows = (chats: ReadonlyArray<HomeChat>) =>
    chats.flatMap((chat): ReadonlyArray<UnplacedHomeItem> => {
      if (chat.children.length === 0) return [chatRow(chat)];
      const expanded = input.openHosts.has(chat.key);
      return [
        chatRow(chat),
        { kind: "delegated", key: `delegated:${chat.key}`, host: chat, expanded },
        ...(expanded ? chat.children.map((child) => chatRow(child, true)) : []),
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
  const shelfLine = (name: HomeShelf, count: number): HomeItem => ({
    kind: "shelf",
    key: `section:${name}`,
    shelf: name,
    count,
    expanded: input.openShelves.has(name),
  });
  const shelf = (name: "snoozed" | "hidden"): ReadonlyArray<HomeItem> => {
    const chats = sections[name];
    if (chats.length === 0) return [];
    const count = chats.reduce((sum, { children }) => sum + 1 + children.length, 0);
    return [
      shelfLine(name, count),
      ...(input.openShelves.has(name) ? placed(nestedRows(chats)) : []),
    ];
  };
  const settledRows = <Entry extends HomeEntry>(
    entries: ReadonlyArray<Entry>,
    rowsOf: (entries: ReadonlyArray<Entry>) => ReadonlyArray<UnplacedHomeItem>,
    before: ReadonlyArray<UnplacedHomeItem> = [],
  ): ReadonlyArray<HomeItem> => {
    const remaining = chatsIn(entries.slice(input.settledVisibleCount));
    return [
      ...placed([...before, ...rowsOf(entries.slice(0, input.settledVisibleCount))]),
      ...(remaining > 0
        ? [{ kind: "show-more" as const, key: "settled:show-more", remaining }]
        : []),
    ];
  };
  const settledShelf = (): ReadonlyArray<HomeItem> => {
    const { settled } = input.entries;
    if (settled.length === 0) return [];
    return [
      shelfLine("settled", chatsIn(settled)),
      ...(input.openShelves.has("settled") ? settledRows(settled, entryRows) : []),
    ];
  };
  const archived: ReadonlyArray<HomeItem> =
    input.archivedCount > 0
      ? [{ kind: "archived", key: "archived", count: input.archivedCount }]
      : [];
  const needsYou = placed(
    [
      ...chatRows(sections.needsYou),
      ...(outside > 0 ? [{ kind: "outside" as const, key: "outside", count: outside }] : []),
    ],
    true,
  );

  switch (filter) {
    case "needs-you":
      return needsYou.length > 0 ? needsYou : [note(t("note.waiting"))];
    case "working":
      return sections.working.length > 0
        ? placed(chatRows(sections.working))
        : [note(t("note.working"))];
    case "done": {
      const done = settledRows(
        sections.settled,
        chatRows,
        chatRows(sections.recent.filter((chat) => chat.status === "done")),
      );
      return [
        ...(done.length > 0 ? done : [note(t("note.done"))]),
        ...shelf("snoozed"),
        ...archived,
      ];
    }
    case "by-project":
      return [
        ...input.projects.flatMap((group): ReadonlyArray<HomeItem> => [
          {
            kind: "heading",
            key: `project:${group.key}`,
            title: group.label,
            count: group.count,
            project: group.chat.row.isChat ? null : group.chat,
          },
          ...placed(entryRows(group.entries, "project")),
        ]),
        { kind: "add-project", key: "add-project" },
      ];
    case "all": {
      const { working } = sections;
      const { entries } = input;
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
        ...(input.workingFolded ? [] : placed(entryRows(entries.working))),
        heading("recent", t("section.recent")),
        ...(entries.recent.length > 0 ? placed(entryRows(entries.recent)) : [note(t("note.done"))]),
        ...shelf("snoozed"),
        ...settledShelf(),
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
    ...sections.snoozed.flatMap((chat) => [chat, ...chat.children]),
    ...sections.settled,
    ...sections.hidden.flatMap((chat) => [chat, ...chat.children]),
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
