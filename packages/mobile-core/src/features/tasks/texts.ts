import { i18n, sourceTranslator } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileTasksMessages } from "@ryco/client-runtime/i18n/messages/mobileTasks";
import {
  dueDayDiff,
  type GroupChat,
  type TaskFileProblem,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";
import type { LocalTaskLink } from "@ryco/contracts";

import { derived } from "../../bridge/source.ts";
import type { TaskGroupRow } from "./model/taskGroupsModel.ts";
import type { TaskDetailNames } from "./model/taskDetailModel.ts";
import type { TaskChipModel } from "./model/tasksListModel.ts";
import { TASKS_WORDS } from "./words.ts";

const translate = derived((input: { readonly snapshot: ReturnType<typeof i18n.getSnapshot> }) =>
  i18n.translator(input.snapshot, mobileTasksMessages),
);

/** The Tasks tab's texts in the language of the moment; the same one until that changes. */
export const taskTexts = {
  read: () => translate({ snapshot: i18n.getSnapshot() }),
  subscribe: i18n.subscribe,
};
export type TaskTexts = ReturnType<typeof taskTexts.read>;
const english = sourceTranslator(mobileTasksMessages);
/** For the Expo app, whose Tasks screens are in English. */
export const englishTaskTexts = (): TaskTexts => english;
type Word = (typeof TASKS_WORDS)[number];

export const taskWords = (t: TaskTexts) =>
  Object.fromEntries(TASKS_WORDS.map((word) => [word, t(`words.${word}`)])) as Record<Word, string>;

/** "Today", "Friday", "Oct 24", "Overdue". */
export function dueDayText(dueAt: string, nowMs: number, t: TaskTexts): string | null {
  const days = dueDayDiff(dueAt, nowMs);
  if (days === null) return null;
  if (days < 0) return t("due.overdue");
  if (days === 0) return t("due.today");
  if (days === 1) return t("due.tomorrow");
  return localeFormatters(i18n.getSnapshot().selection).date(
    dueAt,
    days < 7 ? "weekday" : "monthDay",
  );
}

/** The day on a task's row: "Due tomorrow", "Due Friday", "Overdue". */
export function dueRowText(dueAt: string, nowMs: number, t: TaskTexts): string | null {
  const days = dueDayDiff(dueAt, nowMs);
  const day = dueDayText(dueAt, nowMs, t);
  if (days === null || day === null || days < 0) return day;
  if (days === 0) return t("due.rowToday");
  return days === 1 ? t("due.rowTomorrow") : t("due.row", { day });
}

/** The title of a `taskDueChoices` choice; its id stays what the core reads. */
export function dueChoiceText(id: string, t: TaskTexts): string {
  switch (id) {
    case "Today":
      return t("due.today");
    case "Tomorrow":
      return t("due.tomorrow");
    case "Next week":
      return t("due.nextWeek");
    default:
      return t("due.none");
  }
}

const formatters = () => localeFormatters(i18n.getSnapshot().selection);

/** "Jan 3, 2026, 10:41 AM": when this device's copy was read. */
export const readAtText = (readAt: number): string => formatters().date(readAt, "dateTime");

export function taskChipText(chip: Pick<TaskChipModel, "kind" | "label" | "count">, t: TaskTexts) {
  if (chip.count === undefined) return chip.label;
  return t(chip.kind === "chats" ? "chip.chats" : "chip.files", { count: chip.count });
}

/** "Pinned · Studio · 3 threads · 1 unavailable". */
export function groupInfoText(group: TaskGroupRow, t: TaskTexts): string {
  return [
    group.task.threadGroup === "pinned" ? t("group.pinned") : null,
    group.machine,
    t("group.threads", { count: group.members.length }),
    group.missing ? t("group.unavailable", { count: group.missing }) : null,
    group.task.state === "done" ? t("section.done") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What an assignee edit that did not end in "saved" says; `stale`: the task moved on under it. */
export function assigneeProblemText(
  result: Exclude<TaskSaveResult, "saved"> | null,
  stale: boolean,
  t: TaskTexts,
): string | null {
  if (stale) return t("assignee.changed");
  return result === null ? null : t(`assignee.${result}`);
}

export function taskFileProblemText(problem: TaskFileProblem, t: TaskTexts): string {
  switch (problem.kind) {
    case "count":
      return t("files.count", { count: problem.count });
    case "total":
      return t("files.total", { size: problem.megabytes });
    default:
      return t(`files.${problem.kind}`, { name: problem.name, size: problem.megabytes });
  }
}

/** "512 B", "38 KB", "1.5 MB". */
export function taskFileSizeText(bytes: number): string {
  const { number } = formatters();
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${number(Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${number(megabytes, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

/** What a link without a title of its own is: "Pull request #746", "Branch feature/x". */
function taskLinkText(link: LocalTaskLink, label: string, t: TaskTexts): string {
  switch (link.kind) {
    case "pr":
    case "issue":
      return t(`link.${link.kind}`, { number: link.number });
    case "workItem":
      return `${link.provider === "linear" ? "Linear" : "Jira"} ${link.key}`;
    case "branch":
      return t("link.branch", { name: link.name });
    case "thread":
      return t("words.chat");
    case "url":
      return t("link.url", { url: label });
  }
}

/** A thread of a group as the list and the editor name it. */
export const groupThreadText = (chat: GroupChat | null, t: TaskTexts) =>
  chat === null
    ? { title: t("group.unknownThread"), detail: t("group.unknownThreadDetail") }
    : { title: chat.title, detail: [chat.machine, chat.project].filter(Boolean).join(" · ") };

/** The names of a task's chats and links that have none of their own. */
export function detailNames(t: TaskTexts): TaskDetailNames {
  const nameOf = (machine: string | undefined) => ({
    machine: machine ?? t("link.anotherMachine"),
  });
  return {
    linkedChat: t("link.chat"),
    chat: (number) => t("chat.numbered", { number }),
    chatOn: (machine) => t("link.chatOn", nameOf(machine)),
    link: (link, label) => taskLinkText(link, label, t),
    openOn: (machine) => t("link.openOn", nameOf(machine)),
    livesOn: (machine) => t("link.livesOn", nameOf(machine)),
  };
}
