import {
  groupWorkRows,
  isWorkGroupDone,
  SIDEBAR_UNDO_BATCH_LIMIT,
  visibleWorkGroupRows,
  type SidebarThreadOrStub,
  type WorkGroupSummary,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import { savableThreadLinks } from "../../../persistence/savableThreads.ts";

import {
  beganAt,
  byKey,
  chatsIn,
  isWaiting,
  isWorking,
  listedChats,
  recentOrder,
  waitingOrder,
  type HomeChat,
  type HomeLayout,
  type HomeProject,
  type HomeSections,
  type UnplacedHomeItem,
} from "./homeListModel.ts";
import { epochOf } from "./homeWords.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

// Work groups in the native home: chats that work together stand as one row in the section the
// group belongs to. Which chats form a group is the shared rule (`groupWorkRows`), for web and
// the Expo app too; here is only where a group stands and what its row knows.

/** Whether a group nobody has opened or closed shows its chats. The one place that says so. */
export const GROUPS_START_OPEN = false;

/** Whether the search lists groups by their name, above the chats. The one place that says so. */
export const SEARCH_FINDS_GROUPS = true;

export interface HomeGroup {
  /** The key of its first chat. */
  readonly key: string;
  /** In the order they started, parents before children; two or more. */
  readonly chats: ReadonlyArray<HomeChat>;
  readonly summary: WorkGroupSummary;
  /** Those that wait for the person, the longest wait first. */
  readonly waiting: ReadonlyArray<HomeChat>;
  /** How many work; one whose machine is away counts as `offline` instead: nobody knows it. */
  readonly working: number;
  readonly offline: number;
  readonly failed: number;
  readonly done: number;
  /** Since when its longest work runs, on the machines that are here. */
  readonly runningSince: string | null;
  /** Its newest activity. */
  readonly lastAt: number;
  /** Its first chat started another one: it coordinates, and a pin on it keeps the group. */
  readonly hasCoordinator: boolean;
}

/** One row of a section: a chat on its own, or a group. */
export type HomeEntry = HomeChat | HomeGroup;
export const isGroup = (entry: HomeEntry): entry is HomeGroup => "chats" in entry;

export interface HomeGroupSource {
  /** Every thread, archived and filtered-out ones included, so that chains walk through them. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  /** Machines that are not online: what their chats do is the last this phone heard. */
  readonly away: ReadonlySet<string>;
}

export interface HomeGroups {
  readonly groups: ReadonlyArray<HomeGroup>;
  readonly byChatKey: ReadonlyMap<string, HomeGroup>;
  /** Titles of the chats each one exchanged messages with. */
  readonly messagesByKey: ReadonlyMap<string, ReadonlyArray<string>>;
}

const count = (chats: ReadonlyArray<HomeChat>, is: (chat: HomeChat) => boolean) =>
  chats.reduce((sum, chat) => sum + (is(chat) ? 1 : 0), 0);

function homeGroup(
  chats: ReadonlyArray<HomeChat>,
  summary: WorkGroupSummary,
  away: ReadonlySet<string>,
): HomeGroup {
  const isAway = ({ row }: HomeChat) => away.has(row.environmentId);
  const live = chats.filter((chat) => isWorking(chat) && !isAway(chat));
  return {
    key: chats[0]!.key,
    chats,
    summary,
    waiting: chats.filter(isWaiting).toSorted(waitingOrder),
    working: live.length,
    offline: count(chats, (chat) => isWorking(chat) && isAway(chat)),
    failed: count(chats, ({ status }) => status === "failed"),
    done: count(chats, (chat) => !isWorking(chat) && chat.row.finished === true),
    runningSince: live.reduce<string | null>(
      (first, { startedAt }) =>
        startedAt !== null && (epochOf(startedAt) ?? 0) < (epochOf(first) ?? Infinity)
          ? startedAt
          : first,
      null,
    ),
    lastAt: Math.max(
      ...chats.map((chat) => (chat.status === "done" ? chat.restedAt : chat.changedAt)),
    ),
    // Children follow their parent, so the second chat says whether the first started any.
    hasCoordinator: (summary.members[chats[1]!.key]?.depth ?? 0) > 0,
  };
}

/** The names of the projects its chats are in, each once: two machines may keep the same one. */
export const projectsOf = ({ chats }: Pick<HomeGroup, "chats">): ReadonlyArray<string> => [
  ...new Set(chats.map(({ projectLabel }) => projectLabel)),
];

/** The groups among these chats, by the shared rules. */
export function groupHomeChats(
  chats: ReadonlyArray<HomeChat>,
  { threads, environments, away }: HomeGroupSource,
): HomeGroups {
  const chatByKey = new Map(chats.map((chat) => [chat.key, chat]));
  const plan = groupWorkRows({
    rows: chats.map(({ row }) => row),
    threads,
    environments,
    // Snoozed and hidden chats are out of the way on purpose.
    isEligible: (row: InboxThreadRow) =>
      row.attentionState !== "snoozed" && row.attentionState !== "hidden",
    isFinished: (row) => row.finished === true,
  });
  const groups = plan.groups.map(({ rows, summary }) =>
    homeGroup(
      rows.map(({ key }) => chatByKey.get(key)!),
      summary,
      away,
    ),
  );
  return {
    groups,
    byChatKey: new Map(
      groups.flatMap((group) => group.chats.map(({ key }) => [key, group] as const)),
    ),
    messagesByKey: new Map(
      [...plan.originByKey].flatMap(([key, { messagesWith }]) =>
        messagesWith.length > 0 ? [[key, messagesWith] as const] : [],
      ),
    ),
  };
}

// MARK: Where a group stands

const worksIn = (entry: HomeEntry) =>
  isGroup(entry) ? entry.working + entry.offline > 0 : isWorking(entry);

/** The start of its longest run. One of a machine that is away counts only where none is here. */
function entryBeganAt(entry: HomeEntry): number {
  if (!isGroup(entry)) return beganAt(entry);
  return (
    epochOf(entry.runningSince) ?? Math.min(...entry.chats.filter(isWorking).map(beganAt), Infinity)
  );
}
const workingEntries = (left: HomeEntry, right: HomeEntry) =>
  entryBeganAt(right) - entryBeganAt(left) || byKey(left, right);

const recentRank = (entry: HomeEntry) => {
  if (isGroup(entry)) {
    if (entry.waiting.length > 0) return 0;
    return entry.failed > 0 ? 1 : entry.chats[0]!.row.pinned ? 2 : 3;
  }
  return entry.status === "failed" ? 1 : entry.row.pinned ? 2 : 3;
};
const restedAt = (entry: HomeEntry) => (isGroup(entry) ? entry.lastAt : entry.restedAt);
/** Groups that wait, then what failed, what is pinned, and the newest. */
const recentEntries = (left: HomeEntry, right: HomeEntry) =>
  recentRank(left) - recentRank(right) ||
  (isGroup(left) || isGroup(right)
    ? restedAt(right) - restedAt(left) || byKey(left, right)
    : recentOrder(left, right));

/** The sections of All, with a group in place of its chats. Needs you lists every waiting chat. */
export interface HomeEntries {
  readonly working: ReadonlyArray<HomeEntry>;
  readonly recent: ReadonlyArray<HomeEntry>;
  /** Also the groups whose chats are all settled, where their first one stands. */
  readonly settled: ReadonlyArray<HomeEntry>;
}

const isPutAway = (group: HomeGroup) => group.chats.every(({ shelf }) => shelf === "settled");

export function buildHomeEntries(sections: HomeSections, groups: HomeGroups): HomeEntries {
  const alone = (chats: ReadonlyArray<HomeChat>) =>
    chats.filter(({ key }) => !groups.byChatKey.has(key));
  const placed = new Set<HomeGroup>();
  return {
    working: [...alone(sections.working), ...groups.groups.filter(worksIn)].toSorted(
      workingEntries,
    ),
    recent: [
      ...alone(sections.recent),
      ...groups.groups.filter((group) => !worksIn(group) && !isPutAway(group)),
    ].toSorted(recentEntries),
    settled: sections.settled.flatMap((chat): ReadonlyArray<HomeEntry> => {
      const group = groups.byChatKey.get(chat.key);
      if (group === undefined) return [chat];
      if (!isPutAway(group) || placed.has(group)) return [];
      placed.add(group);
      return [group];
    }),
  };
}

export interface HomeProjectGroup extends HomeProject {
  readonly entries: ReadonlyArray<HomeEntry>;
  readonly count: number;
  /** Any of its chats, whose project the heading opens. */
  readonly chat: HomeChat;
}

/**
 * The listed chats by project, each where its first chat stands in the list. A project groups its
 * own chats: one whose coordinator is in another project stands alone there.
 */
export function buildHomeProjects(
  sections: HomeSections,
  groups: HomeGroups,
  source: HomeGroupSource,
): ReadonlyArray<HomeProjectGroup> {
  const settledByProject = new Map<string, HomeChat[]>();
  for (const chat of sections.settled) {
    const known = settledByProject.get(chat.projectKey);
    if (known) known.push(chat);
    else settledByProject.set(chat.projectKey, [chat]);
  }
  const byProject = new Map<string, HomeChat[]>();
  for (const chat of listedChats(sections)) {
    const known = byProject.get(chat.projectKey);
    if (known) known.push(chat);
    else byProject.set(chat.projectKey, [chat]);
  }
  return [...byProject].map(([key, chats]) => {
    const settled = settledByProject.get(key) ?? [];
    const own = [...chats, ...settled];
    // The whole list's groups hold where they do not reach into another project.
    const reached = own.flatMap((chat) => groups.byChatKey.get(chat.key) ?? []);
    const inside = reached.every((group) => group.chats.every((chat) => chat.projectKey === key));
    const plan: HomeGroups = !inside
      ? groupHomeChats(own, source)
      : { ...groups, groups: [...new Set(reached)] };
    const only = (of: ReadonlyArray<HomeChat>) =>
      of.filter((chat) => chat.projectKey === key && !plan.byChatKey.has(chat.key));
    const { working, recent } = buildHomeEntries(
      { ...sections, working: only(sections.working), recent: only(sections.recent), settled },
      plan,
    );
    const waits = (entry: HomeEntry): entry is HomeGroup =>
      isGroup(entry) && entry.waiting.length > 0;
    const waitOf = (entry: HomeEntry) => (isGroup(entry) ? entry.waiting[0]! : entry);
    const entries = [
      ...[...only(sections.needsYou), ...[...working, ...recent].filter(waits)].toSorted(
        (left, right) => waitingOrder(waitOf(left), waitOf(right)),
      ),
      ...working.filter((entry) => !waits(entry)),
      ...recent.filter((entry) => !waits(entry)),
    ];
    return {
      key,
      label: chats[0]!.projectLabel,
      entries,
      count: chatsIn(entries),
      chat: chats[0]!,
    };
  });
}

// MARK: Open and closed

/** What the person chose for a group; it holds until the group finishes or goes on. */
export interface HomeGroupChoice {
  readonly open: boolean;
  /** Whether the group was finished when the choice was made. */
  readonly done: boolean;
  /** Also its finished chats beyond the first rows. */
  readonly showsAll: boolean;
}

export const isGroupDone = (group: HomeGroup) => isWorkGroupDone(group.summary);

export const isGroupOpen = (group: HomeGroup, choice: HomeGroupChoice | undefined): boolean =>
  choice !== undefined && choice.done === isGroupDone(group) ? choice.open : GROUPS_START_OPEN;

/** The chats an open group lists, and how many finished ones it leaves out. */
export function openGroupChats(
  group: HomeGroup,
  showsAll: boolean,
): {
  readonly chats: ReadonlyArray<HomeChat>;
  readonly remaining: number;
  /** More chats than it lists at first: it closes at its end as well. */
  readonly isLong: boolean;
} {
  const first = visibleWorkGroupRows(group.chats, {
    unfinishedKeys: group.summary.unfinishedKeys,
    showAll: false,
    activeThreadKey: null,
  });
  const chats = showsAll ? group.chats : first;
  return {
    chats,
    remaining: group.chats.length - chats.length,
    isLong: first.length < group.chats.length,
  };
}

// The ids of rows: a waiting chat stands under Needs you and in its group, and a group the search
// found is not the one of the list.
const LISTED = "group:";
const FOUND = "found:";
const MEMBER = "member:";
export const listedGroupId = (group: HomeGroup) => `${LISTED}${group.key}`;
export const foundGroupId = (group: HomeGroup) => `${FOUND}${group.key}`;
export const isFoundGroupId = (rowId: string) => rowId.startsWith(FOUND);
export const isGroupId = (rowId: string) => rowId.startsWith(LISTED) || isFoundGroupId(rowId);
/** The chat a row's id names; for a group its first one. */
export function chatKeyOf(rowId: string): string {
  const prefix = [LISTED, FOUND, MEMBER].find((name) => rowId.startsWith(name));
  return prefix === undefined ? rowId : rowId.slice(prefix.length);
}

// A choice is kept for each chat of the group: its first one, which names the row, may leave it or
// get an older one before it.
const choiceIds = (rowId: string, { chats }: HomeGroup) =>
  chats.map(({ key }) => `${isFoundGroupId(rowId) ? FOUND : LISTED}${key}`);
export function groupChoice(
  choices: ReadonlyMap<string, HomeGroupChoice>,
  rowId: string,
  group: HomeGroup,
): HomeGroupChoice | undefined {
  const ids = new Set(choiceIds(rowId, group));
  // The last one made: a chat may come back that left with an older one.
  return [...choices].findLast(([id]) => ids.has(id))?.[1];
}
export const withGroupChoice = (
  choices: ReadonlyMap<string, HomeGroupChoice>,
  rowId: string,
  group: HomeGroup,
  choice: Omit<HomeGroupChoice, "done">,
): ReadonlyMap<string, HomeGroupChoice> => {
  const next = new Map(choices);
  for (const id of choiceIds(rowId, group)) {
    next.delete(id);
    next.set(id, { ...choice, done: isGroupDone(group) });
  }
  return next;
};

/**
 * The chats that are still in a group once the temporary ones are taken out of this one, with
 * whether that group is finished; null while no chat is temporary. One may be all that held the
 * others together, also while it is not listed itself.
 */
export function doneWithoutTemporary(
  group: HomeGroup,
  threads: ReadonlyArray<SidebarThreadOrStub>,
): ReadonlyMap<string, boolean> | null {
  const temporaryIds = new Set<string>(
    threads.flatMap((thread) =>
      "temporary" in thread && thread.temporary !== undefined ? [thread.id] : [],
    ),
  );
  if (temporaryIds.size === 0) return null;
  const parents = new Map(
    threads.map(({ id, lineage }): [string, string | undefined] => [id, lineage?.parentThreadId]),
  );
  const savable = savableThreadLinks(temporaryIds, (id) => parents.get(id));
  const { groups } = groupWorkRows({
    rows: group.chats.flatMap(({ row }) => (row.temporary === true ? [] : [row])),
    threads: threads.filter(({ id }) => !temporaryIds.has(id)).map(savable),
    environments: [],
    isEligible: () => true,
    isFinished: (row) => row.finished === true,
  });
  return new Map(
    groups.flatMap(({ rows, summary }) =>
      rows.map(({ key }) => [key, isWorkGroupDone(summary)] as const),
    ),
  );
}

/** The rows of a chat on its own or of a group, with its chats while it is open. */
export function entryRows(
  entry: HomeEntry,
  layout: Exclude<HomeLayout, "member">,
  choices: ReadonlyMap<string, HomeGroupChoice>,
): ReadonlyArray<UnplacedHomeItem> {
  if (!isGroup(entry)) {
    return [
      {
        kind: "chat",
        key: entry.key,
        chat: entry,
        layout,
        nested: false,
        group: null,
        namesGroup: false,
      },
    ];
  }
  const key = layout === "search" ? foundGroupId(entry) : listedGroupId(entry);
  const choice = groupChoice(choices, key, entry);
  const expanded = isGroupOpen(entry, choice);
  const row = { kind: "group", key, group: entry, layout, expanded } as const;
  if (!expanded) return [row];
  const { chats, remaining, isLong } = openGroupChats(entry, choice?.showsAll === true);
  return [
    row,
    ...chats.map((chat) => ({
      kind: "chat" as const,
      key: `${MEMBER}${chat.key}`,
      chat,
      layout: "member" as const,
      nested: true,
      group: entry,
      namesGroup: false,
    })),
    ...(isLong
      ? [
          {
            kind: "group-end" as const,
            key: `end:${key}`,
            groupId: key,
            title: entry.summary.title,
            remaining,
          },
        ]
      : []),
  ];
}

// MARK: Search

/** The groups a search finds by their name, the newest first. */
export function searchHomeGroups({ groups }: HomeGroups, query: string): ReadonlyArray<HomeGroup> {
  const wanted = query.trim().toLowerCase();
  if (!SEARCH_FINDS_GROUPS || wanted === "") return [];
  return groups
    .filter(({ summary }) => summary.title.toLowerCase().includes(wanted))
    .toSorted((left, right) => right.lastAt - left.lastAt || byKey(left, right));
}

// MARK: What can be done with a group

/** The chats a title of the person's stands on: the shown one's first. */
const titled = ({ chats, summary }: HomeGroup) =>
  summary.customTitleKeys.flatMap((key) => chats.find((chat) => chat.key === key) ?? []);

/** Where a new name goes. The chat whose title shows keeps it, even when an older one now leads. */
export const renameTargets = (group: HomeGroup) => {
  const custom = titled(group);
  return { rename: custom[0] ?? group.chats[0]!, restore: custom };
};

/** What one way back can cover. The rest is offered again after. */
const together = (chats: ReadonlyArray<HomeChat>) => chats.slice(0, SIDEBAR_UNDO_BATCH_LIMIT);

/** Finished chats that can settle now, together. */
export const settleableChats = ({ chats }: HomeGroup) =>
  together(
    chats.filter(
      ({ row }) =>
        row.finished === true &&
        row.temporary !== true &&
        row.attentionState !== "settled" &&
        row.mutationEnabled &&
        row.canSettle,
    ),
  );

/**
 * Finished chats that can be archived now, together. A temporary one is its machine's to delete.
 * The coordinator goes only when nothing stays: without it the others would be no group.
 */
export function archivableChats(group: HomeGroup): ReadonlyArray<HomeChat> {
  const chats = group.chats.filter(
    ({ row }) => row.finished === true && row.temporary !== true && row.canArchive,
  );
  const all = chats.length === group.chats.length && chats.length <= SIDEBAR_UNDO_BATCH_LIMIT;
  return together(
    group.hasCoordinator && !all ? chats.filter((chat) => chat !== group.chats[0]) : chats,
  );
}
