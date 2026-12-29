import { dueQuickPicks, type LocalTasksEnvironmentState } from "@ryco/client-runtime/state/tasks";
import type { LocalTaskView } from "@ryco/client-runtime/state/tasks";
import type { SharingPrivacy } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";

import type { TaskGroupRow, TaskGroupSlice } from "./taskGroupsModel.ts";
import {
  buildTaskSections,
  DONE_PREVIEW_COUNT,
  TASK_CHAT_WORDS,
  type TaskEntry,
  type TaskListFilter,
  type TaskRowContext,
  type TaskRowModel,
  type TaskSectionKey,
} from "./tasksListModel.ts";
import type { TaskMachine } from "./tasksMachinesModel.ts";

// What the Tasks list says and in which order its rows come, pure so both
// phone apps show the same: the merged sections as a flat list, a row's line,
// the notice over the list and what stands in for an empty one.

/** One machine's part of the merged list. */
export interface TaskListSlice extends Omit<TaskGroupSlice, "environment"> {
  readonly environment: LocalTasksEnvironmentState;
}

export type TaskListItem =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly section: TaskSectionKey;
      readonly title: string;
      readonly count: number;
    }
  | {
      readonly kind: "row";
      readonly key: string;
      readonly row: TaskRowModel;
      readonly first: boolean;
      readonly last: boolean;
    }
  | {
      readonly kind: "more";
      readonly key: string;
      readonly label: string;
      /** How many `expanded` adds to those that always show. */
      readonly hidden: number;
      readonly expanded: boolean;
    };

function listItems(
  sections: ReturnType<typeof buildTaskSections>,
  showAllDone: boolean,
): ReadonlyArray<TaskListItem> {
  const items: TaskListItem[] = [];
  for (const section of sections) {
    items.push({
      kind: "heading",
      key: `heading:${section.key}`,
      section: section.key,
      title: section.title,
      count: section.count,
    });
    const rows =
      section.key === "done" && !showAllDone
        ? section.rows.slice(0, DONE_PREVIEW_COUNT)
        : section.rows;
    rows.forEach((row, index) =>
      items.push({
        kind: "row",
        key: `row:${row.key}`,
        row,
        first: index === 0,
        last: index === rows.length - 1,
      }),
    );
    if (section.key === "done" && section.rows.length > DONE_PREVIEW_COUNT)
      items.push({
        kind: "more",
        key: "more:done",
        label: showAllDone ? "Show fewer" : `Show ${section.rows.length - DONE_PREVIEW_COUNT} more`,
        hidden: section.rows.length - DONE_PREVIEW_COUNT,
        expanded: showAllDone,
      });
  }
  return items;
}

/** "Saved 10/20/2026, 9:41:00 AM": when this device's copy was read. */
export const taskSavedLabel = (readAt: number) => `Saved ${new Date(readAt).toLocaleString()}`;

/** Every machine's tasks by due day, and each row's task by the row's key. */
export function taskListItems(input: {
  readonly slices: readonly TaskListSlice[];
  readonly filter: TaskListFilter;
  /** Rows of several machines are listed: say which machine each is on. */
  readonly showMachine: boolean;
  readonly nowMs: number;
  readonly showAllDone: boolean;
  readonly privacy: SharingPrivacy;
  /** What a row says of a copy read then; English by default. */
  readonly savedLabel?: (readAt: number) => string;
}): {
  readonly items: ReadonlyArray<TaskListItem>;
  readonly taskByKey: ReadonlyMap<string, LocalTaskView>;
} {
  const { filter, nowMs, privacy } = input;
  const taskByKey = new Map<string, LocalTaskView>();
  const contexts = new Map<string, TaskRowContext>();
  const entries: TaskEntry[] = [];
  for (const slice of input.slices) {
    const environmentId = slice.machine.environmentId;
    if (filter.environmentId !== null && environmentId !== filter.environmentId) continue;
    contexts.set(environmentId, {
      environmentId,
      machineLabel: input.showMachine ? slice.machine.label : null,
      offline: !slice.machine.reachable,
      saved: slice.environment.saved
        ? {
            ids: slice.environment.saved.ids,
            label: (input.savedLabel ?? taskSavedLabel)(slice.environment.saved.readAt),
          }
        : null,
      nowMs,
      projectNames: new Map(
        filter.projectId === null
          ? slice.projects.map((project) => [project.id as string, project.name] as const)
          : [],
      ),
      getSummary: slice.getSummary,
      privacy,
      canStart: slice.projects.length > 0,
    });
    for (const task of slice.tasks) {
      entries.push({ environmentId, task });
      taskByKey.set(`${environmentId}:${task.taskId}`, task);
    }
  }
  const sections = buildTaskSections(entries, filter, (environmentId) =>
    contexts.get(environmentId)!,
  );
  return { items: listItems(sections, input.showAllDone), taskByKey };
}

/** At most this many chips show on a row; the rest are counted. */
export const TASK_ROW_CHIP_LIMIT = 4;

/** The row's meta line: where the task lives, then its due day (said in the due tone). */
export function taskRowMeta(row: TaskRowModel): {
  readonly place: string;
  readonly due: string | null;
} {
  const place = [
    row.machineLabel,
    row.projectName,
    row.assignee,
    row.savedLabel ?? (row.offline ? "Offline" : null),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  if (row.dueLabel === null || row.done) return { place, due: null };
  if (row.dueLabel === "Overdue") return { place, due: "Overdue" };
  const near = row.dueLabel === "Today" || row.dueLabel === "Tomorrow";
  return { place, due: `Due ${near ? row.dueLabel.toLowerCase() : row.dueLabel}` };
}

/** The whole row as a screen reader says it. */
export function taskRowAccessibilityLabel(row: TaskRowModel): string {
  return [
    row.title,
    row.readOnly ? "read-only" : null,
    row.priorityMark === "urgent" ? "urgent" : row.priorityMark === "high" ? "high priority" : null,
    row.meta,
    row.chatWord ? TASK_CHAT_WORDS[row.chatWord] : null,
  ]
    .filter(Boolean)
    .join(", ");
}

export const taskCheckLabel = (title: string, checked: boolean) =>
  checked ? `Reopen ${title}` : `Complete ${title}`;

export const taskChatButton = (row: Pick<TaskRowModel, "title" | "chatAction">) =>
  row.chatAction === null
    ? null
    : row.chatAction.kind === "open"
      ? { label: "Chat", accessibilityLabel: `Open the chat of ${row.title}` }
      : { label: "Start", accessibilityLabel: `Start a chat for ${row.title}` };

/** The days a task's due menu offers; "none" takes the date away. */
export function taskDueChoices(nowMs: number): ReadonlyArray<{
  /** Keyed by label: on a Sunday, Tomorrow and Next week are the same day. */
  readonly id: string;
  readonly title: string;
}> {
  return [
    ...dueQuickPicks(nowMs).map((pick) => ({ id: pick.label, title: pick.label })),
    { id: "none", title: "No date" },
  ];
}

/** The list's two orders, as its segmented control names them. */
export const TASK_LIST_MODES = [
  { value: "list", label: "By due date" },
  { value: "groups", label: "Thread groups" },
] as const;

export type TaskListMode = (typeof TASK_LIST_MODES)[number]["value"];

export const TASK_MACHINE_PICKER_TITLE = "Show tasks from";

export const taskSearchPlaceholder = (mode: TaskListMode) =>
  mode === "groups" ? "Group or thread name" : "Title, notes, links";

export const taskProjectFilterLabel = (projectName: string | null) =>
  projectName === null ? "Filter by project" : `Project filter, ${projectName}`;

export const taskGroupPinLabel = (pinned: boolean) => (pinned ? "Unpin group" : "Pin group");

export const EMPTY_TASK_GROUP = "No linked threads yet.";

/** "Pinned · Studio · 3 threads · 1 unavailable". */
export function taskGroupInfo(group: TaskGroupRow): string {
  const count = group.members.length;
  return [
    group.task.threadGroup === "pinned" ? "Pinned" : null,
    group.machine,
    count === 1 ? "1 thread" : `${count} threads`,
    group.missing ? `${group.missing} unavailable` : null,
    group.task.state === "done" ? "Done" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export const taskGroupAttention = (group: TaskGroupRow): string | null =>
  group.attention === 0
    ? null
    : group.attention === 1
      ? "1 thread needs attention"
      : `${group.attention} threads need attention`;

export interface TaskPickerProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly name: string;
  readonly machineLabel: string;
}

/** The projects the filter offers: the filtered machine's, or every machine's. */
export function taskFilterProjects(
  slices: readonly TaskListSlice[],
  filterMachine: TaskMachine | null,
): ReadonlyArray<TaskPickerProject> {
  return slices.flatMap((slice) =>
    filterMachine !== null && slice.machine.environmentId !== filterMachine.environmentId
      ? []
      : slice.projects.map((project) => ({
          environmentId: slice.machine.environmentId,
          id: project.id,
          name: project.name,
          machineLabel: slice.machine.label,
        })),
  );
}

function offlineNotice(slices: readonly TaskListSlice[]): string | null {
  const offline = slices.filter((slice) => !slice.machine.reachable);
  if (offline.length === 0) return null;
  return `${offline.map((slice) => slice.machine.label).join(", ")} ${
    offline.length === 1 ? "is" : "are"
  } offline. ${
    offline.some((slice) => slice.environment.readAt !== null)
      ? "Their tasks show as last read and can't change until they're back."
      : "Their tasks show once they're back."
  }`;
}

/** Which empty list it is, for an app with its own words. */
export type TasksEmptyKind =
  | "noMachine"
  | "loading"
  | "unread"
  | "noGroupMatch"
  | "noGroups"
  | "offline"
  | "noResults"
  | "project"
  | "none";

export interface TasksEmptyText {
  readonly kind: TasksEmptyKind;
  readonly variant: "plain" | "card";
  readonly title: string;
  readonly detail: string;
  /** "Add a task", while a machine takes one. */
  readonly actionLabel: string | null;
}

export interface TasksListStatus {
  /** A machine that takes a new task is there. */
  readonly canAdd: boolean;
  /** Nothing has been read yet and an answer is on its way: placeholders stand in for rows. */
  readonly loading: boolean;
  readonly offlineNotice: string | null;
  readonly groupNotice: string | null;
  readonly readError: string | null;
  /** What an empty list says; shown only while there is no row. */
  readonly empty: TasksEmptyText;
}

/** The notices over the list and what an empty one says. */
export function tasksListStatus(input: {
  readonly machines: ReadonlyArray<TaskMachine>;
  /** The machines the list shows now. */
  readonly slices: readonly TaskListSlice[];
  readonly groupsOnly: boolean;
  readonly searching: boolean;
  readonly query: string;
  readonly projectFiltered: boolean;
  readonly tabStateLoaded: boolean;
}): TasksListStatus {
  const { machines, slices, groupsOnly } = input;
  const canAdd = machines.some((machine) => machine.reachable);
  const firstRead = slices.every((slice) => slice.environment.readAt === null);
  const error =
    slices.find((slice) => slice.environment.status === "error" && slice.environment.error)
      ?.environment.error ?? null;
  const loading =
    machines.length > 0 &&
    !(error !== null && firstRead) &&
    firstRead &&
    slices.some((slice) => (groupsOnly ? slice.machine.connected : slice.machine.reachable));
  const say = (
    kind: TasksEmptyKind,
    title: string,
    detail: string,
    more?: Partial<TasksEmptyText>,
  ): TasksEmptyText => ({
    kind,
    variant: "plain",
    title,
    detail,
    actionLabel: null,
    ...more,
  });
  const empty = (): TasksEmptyText => {
    if (machines.length === 0)
      return input.tabStateLoaded
        ? say(
            "noMachine",
            "No machine with tasks",
            "Tasks live on your machines. Pair a machine you own, or sign in to your Hub, to see their tasks here.",
          )
        : say("loading", "Loading…", "");
    if (error !== null && firstRead)
      return say("unread", "Tasks could not be read", error.message || "Pull to try again.", {
        variant: "card",
      });
    const searched = input.searching && input.query.trim().length > 0;
    if (groupsOnly)
      return searched
        ? say("noGroupMatch", "No matching groups", "Try a different group or thread name.")
        : say(
            "noGroups",
            "No thread groups here",
            "Open a task on a connected machine and choose Listed or Pinned under Thread group.",
          );
    if (firstRead) return say("offline", "Machine offline", "Reconnect it to read its tasks.");
    if (searched) return say("noResults", "No results", "No task matches the search.");
    return say(
      input.projectFiltered ? "project" : "none",
      input.projectFiltered ? "No tasks in this project" : "No tasks yet",
      "Jot down what needs doing; start an agent chat from any task when you are ready.",
      { actionLabel: canAdd ? "Add a task" : null },
    );
  };
  return {
    canAdd,
    loading,
    offlineNotice: groupsOnly ? null : offlineNotice(slices),
    groupNotice:
      groupsOnly &&
      slices.some((slice) => !slice.machine.groupAccess || slice.environment.truncated)
        ? "Some machines or tasks are unavailable. Only connected machines show thread titles."
        : null,
    readError: firstRead ? null : (error?.message ?? null),
    empty: empty(),
  };
}
