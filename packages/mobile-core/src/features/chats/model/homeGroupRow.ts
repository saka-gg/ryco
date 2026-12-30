import { WORK_GROUP_TITLE_MAX_LENGTH } from "@ryco/contracts/thread-work-group";

import {
  archivableChats,
  projectsOf,
  renameTargets,
  settleableChats,
  type HomeGroup,
} from "./homeGroupModel.ts";
import { hitIn, isWorking, type HomeChat, type HomeLayout } from "./homeListModel.ts";
import {
  part,
  waitedMs,
  waitingWord,
  type DetailsFact,
  type RowIcon,
  type RowNow,
  type RowPart,
  type WaitingStatus,
} from "./homeRowModel.ts";
import { agoLabel, durationLabel, epochOf, spokenDuration, type HomeTexts } from "./homeWords.ts";

// What the row of a work group says, its details, and what can be done with it. The counts come
// from `homeGroupModel.ts`; the words are the home's own, in the order of what presses most.

export interface GroupRowFacts {
  readonly t: HomeTexts;
  readonly nowMs: number;
  readonly layout: Exclude<HomeLayout, "member">;
  readonly query: string;
}

/** The button of a group in which a chat waits: it opens that chat. */
export interface GroupWaiting {
  readonly icon: RowIcon;
  readonly label: string;
  /** "Open Build the home screen". */
  readonly accessibilityLabel: string;
  readonly chat: HomeChat;
}

const kindOf = (chat: HomeChat) => chat.status as WaitingStatus;

export function groupWaiting({ waiting }: HomeGroup, t: HomeTexts): GroupWaiting | null {
  const longest = waiting[0];
  if (longest === undefined) return null;
  return {
    icon: kindOf(longest),
    label:
      waiting.length > 1
        ? t("group.waiting", { count: waiting.length })
        : waitingWord(kindOf(longest), t),
    accessibilityLabel: t("group.openWaiting", { title: longest.row.title }),
    chat: longest,
  };
}

/** The end of the title's line where no chat waits: how long the longest work runs. */
export function groupNow(group: HomeGroup, t: HomeTexts): RowNow | null {
  if (group.waiting.length > 0 || group.working === 0) return null;
  const base = { icon: null, tone: "accent", waited: null } as const;
  if (group.runningSince !== null) return { ...base, label: "", startedAt: group.runningSince };
  // Its chats start, or their machine does not say since when they work.
  const starts = group.chats.some(({ status }) => status === "connecting");
  return starts ? { ...base, label: t("row.starting"), startedAt: null } : null;
}

/** "2 h ago", once nothing in it runs. */
const lastActivity = (group: HomeGroup, nowMs: number, t: HomeTexts) =>
  group.working > 0 ? null : agoLabel(group.lastAt, nowMs, t, group.done < group.chats.length);

/** The row's second line. */
export function groupParts(group: HomeGroup, facts: GroupRowFacts): ReadonlyArray<RowPart> {
  const { t, nowMs, layout } = facts;
  const projects = projectsOf(group);
  const isDone = group.done === group.chats.length;
  const ago = lastActivity(group, nowMs, t);
  const parts = [
    // The heading says it there.
    ...(layout === "project"
      ? []
      : [
          part(
            projects.length > 1 ? t("group.projects", { count: projects.length }) : projects[0]!,
          ),
        ]),
    part(t("chats", { count: group.chats.length })),
    ...(group.failed > 0
      ? [part(t("group.failed", { count: group.failed }), { tone: "danger" })]
      : []),
    ...(group.working > 0 ? [part(t("delegated.working", { count: group.working }))] : []),
    ...(group.offline > 0 ? [part(t("group.offline", { count: group.offline }))] : []),
    ...(isDone
      ? [part(t("group.allDone"))]
      : group.done > 0
        ? [part(t("delegated.done", { count: group.done }))]
        : []),
    ...(group.chats[0]!.row.pinned ? [part(t("row.pinned"), { icon: "pinned" })] : []),
    ...(ago === null ? [] : [part(ago)]),
  ];
  return parts.map((of, index) => (index === 0 ? { ...of, icon: "group" as const } : of));
}

const SAY_WAITING = {
  approval: "group.say.approval",
  question: "group.say.question",
  plan: "group.say.plan",
  delivery: "group.say.delivery",
} as const satisfies Record<WaitingStatus, string>;

/** "1 needs approval, 3 working, 2 done". One that rests with a message still queued is in none. */
export function groupState(group: HomeGroup, t: HomeTexts): string {
  if (group.done === group.chats.length) return t("group.allDone");
  const waits = (Object.keys(SAY_WAITING) as WaitingStatus[]).flatMap((kind) => {
    const count = group.waiting.filter((chat) => chat.status === kind).length;
    return count > 0 ? [t(SAY_WAITING[kind], { count })] : [];
  });
  return [
    ...waits,
    ...(group.failed > 0 ? [t("group.failed", { count: group.failed })] : []),
    ...(group.working > 0 ? [t("delegated.working", { count: group.working })] : []),
    ...(group.offline > 0 ? [t("group.offline", { count: group.offline })] : []),
    ...(group.done > 0 ? [t("delegated.done", { count: group.done })] : []),
  ].join(", ");
}

/** Everything the row says, for VoiceOver. */
export function groupSentence(group: HomeGroup, { t, nowMs }: GroupRowFacts): string {
  const projects = projectsOf(group);
  const since = epochOf(group.runningSince);
  return [
    t("group.say", { title: group.summary.title }),
    groupState(group, t),
    t("chats", { count: group.chats.length }),
    t("say.project", { name: projects.join(", ") }),
    since === null ? null : t("say.working", { duration: spokenDuration(nowMs - since, t) }),
    group.chats[0]!.row.pinned ? t("row.pinned") : null,
    lastActivity(group, nowMs, t),
  ]
    .filter(Boolean)
    .join(". ");
}

/** What a long press lists of a group. */
export function groupFacts(
  group: HomeGroup,
  { t, nowMs }: Pick<GroupRowFacts, "t" | "nowMs">,
): ReadonlyArray<DetailsFact> {
  const projects = projectsOf(group);
  const { machines } = group.summary;
  const since = epochOf(group.runningSince);
  const listed: ReadonlyArray<readonly [string, string | null]> = [
    [t("fact.state"), groupState(group, t)],
    [t(projects.length > 1 ? "fact.projects" : "fact.project"), projects.join(", ")],
    machines.length > 1
      ? [t("fact.machines"), machines.map(({ label, count }) => `${label} (${count})`).join(", ")]
      : [t("fact.machine"), machines[0]!.label],
    [t("fact.runningFor"), since === null ? null : durationLabel(nowMs - since, t)],
    [t("fact.lastActivity"), agoLabel(group.lastAt, nowMs, t)],
  ];
  return listed.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

// MARK: What can be done with it

export type GroupActionId =
  | "open-waiting"
  | "rename"
  | "default-title"
  | "pin-group"
  | "unpin-group"
  | "settle-finished"
  | "archive-finished";

export interface GroupAction {
  readonly id: GroupActionId;
  readonly title: string;
  readonly shortTitle: string;
  readonly detail: string | null;
  readonly icon: "approval" | "pencil" | "undo" | "pin" | "check" | "archive";
  readonly enabled: boolean;
}

export interface GroupActionFacts {
  readonly t: HomeTexts;
  readonly nowMs: number;
  /** Whether the chat's machine takes a title for its group now. */
  readonly takesTitle: (chat: HomeChat) => boolean;
}

const WAITS_FOR = {
  approval: "group.waitsFor.approval",
  question: "group.waitsFor.question",
  plan: "group.waitsFor.plan",
  delivery: "group.waitsFor.delivery",
} as const satisfies Record<WaitingStatus, string>;

/** What a group offers now, in the order of its menu. */
export function groupActions(
  group: HomeGroup,
  { t, nowMs, takesTitle }: GroupActionFacts,
): ReadonlyArray<GroupAction> {
  const action = (
    id: GroupActionId,
    icon: GroupAction["icon"],
    title: string,
    fields: Partial<GroupAction> = {},
  ): GroupAction => ({
    id,
    icon,
    title,
    shortTitle: title,
    detail: null,
    enabled: true,
    ...fields,
  });
  const [waits] = group.waiting;
  const waited = waits === undefined ? null : waitedMs(waits, nowMs);
  const { rename, restore } = renameTargets(group);
  const settles = settleableChats(group).length;
  const archives = archivableChats(group).length;
  return [
    ...(waits === undefined
      ? []
      : [
          action(
            "open-waiting",
            "approval",
            t("group.openWaiting", { title: t("group.quoted", { title: waits.row.title }) }),
            {
              detail: [
                t(WAITS_FOR[kindOf(waits)]),
                ...(waited === null ? [] : [durationLabel(waited, t)]),
              ].join(", "),
            },
          ),
        ]),
    action("rename", "pencil", t("group.rename"), { enabled: takesTitle(rename) }),
    ...(restore.length > 0
      ? [
          action("default-title", "undo", t("group.defaultTitle"), {
            enabled: restore.every(takesTitle),
          }),
        ]
      : []),
    // A pin on a chat that started none would take it out of the group.
    ...(group.hasCoordinator
      ? [
          group.chats[0]!.row.pinned
            ? action("unpin-group", "pin", t("action.unpin"))
            : action("pin-group", "pin", t("action.pin"), { detail: t("group.pinDetail") }),
        ]
      : []),
    ...(settles > 0
      ? [
          action("settle-finished", "check", t("group.settle", { count: settles }), {
            shortTitle: t("group.settleShort", { count: settles }),
          }),
        ]
      : []),
    ...(archives > 0
      ? [
          action("archive-finished", "archive", t("group.archive", { count: archives }), {
            shortTitle: t("group.archiveShort", { count: archives }),
          }),
        ]
      : []),
  ];
}

export interface GroupNameForm {
  readonly title: string;
  readonly detail: string;
  /** The name as it is. */
  readonly name: string;
  readonly maxLength: number;
  readonly saveLabel: string;
  /** "Use default title"; null while it shows. */
  readonly defaultLabel: string | null;
}

export function groupNameForm(group: HomeGroup, t: HomeTexts): GroupNameForm {
  return {
    title: t("group.renameTitle"),
    detail: t("group.renameDetail"),
    name: group.summary.title,
    maxLength: WORK_GROUP_TITLE_MAX_LENGTH,
    saveLabel: t("group.save"),
    defaultLabel: renameTargets(group).restore.length > 0 ? t("group.defaultTitle") : null,
  };
}

/** What was typed as the name a machine takes: one line, within its length. */
export const groupNameOf = (typed: string) =>
  typed
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, WORK_GROUP_TITLE_MAX_LENGTH)
    .trim();

/** "A", "A and B", "A, B and C", "A, B and 3 more". */
function titlesOf(chats: ReadonlyArray<HomeChat>, t: HomeTexts): string {
  const titles = chats.map(({ row }) => t("group.quoted", { title: row.title }));
  if (titles.length > 3) {
    return t("line.namesAndMore", {
      name: titles.slice(0, 2).join(", "),
      count: titles.length - 2,
    });
  }
  return joined(titles, t);
}
const joined = (texts: ReadonlyArray<string>, t: HomeTexts) =>
  texts.length < 2
    ? (texts[0] ?? "")
    : t("line.and", { first: texts.slice(0, -1).join(", "), second: texts.at(-1)! });

export interface ArchiveQuestion {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  /** The chats it names: only these go. */
  readonly keys: ReadonlyArray<string>;
}

/**
 * Names what goes and what stays. Null when nothing can go any more.
 *
 * @param holds Whether these chats are one group without the others: one of those may link them.
 */
export function archiveQuestion(
  group: HomeGroup,
  t: HomeTexts,
  holds: (staying: ReadonlyArray<HomeChat>) => boolean,
): ArchiveQuestion | null {
  const going = archivableChats(group);
  if (going.length === 0) return null;
  const count = going.length;
  const staying = group.chats.filter((chat) => !going.includes(chat));
  const working = staying.filter(isWorking).length;
  const waiting = group.waiting.length;
  const other = staying.length - working - waiting;
  const stays = [
    ...(working > 0 ? [t("group.stayWorking", { count: working })] : []),
    ...(waiting > 0 ? [t("group.stayWaiting", { count: waiting })] : []),
    ...(other > 0 ? [t("group.stayOther", { count: other })] : []),
  ];
  return {
    title: t("group.archiveAsk", { count }),
    message: [
      t("group.archiveGo", { count, titles: titlesOf(going, t) }),
      // One chat alone is no group.
      ...(staying.length === 1 ? [t("group.archiveLeft", { title: titlesOf(staying, t) })] : []),
      ...(staying.length > 1
        ? [
            t(holds(staying) ? "group.archiveStay" : "group.archiveApart", {
              chats: joined(stays, t),
            }),
          ]
        : []),
      t("group.archiveRestore", { count }),
    ].join(" "),
    confirmLabel: t("group.archiveShort", { count }),
    keys: going.map(({ key }) => key),
  };
}

export const groupTitleHit = (group: HomeGroup, query: string) => hitIn(group.summary.title, query);
