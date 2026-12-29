import {
  compareThreadGroups,
  groupAttentionCount,
  groupMembers,
  isThreadGroup,
  resolveGroupChat,
  type GroupChat,
  type LocalTaskView,
  type LocalTasksEnvironmentState,
} from "@ryco/client-runtime/state/tasks";
import {
  SHARING_PRIVACY_OFF,
  type SharingPrivacy,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@ryco/contracts";

import { taskMatchesQuery, type TaskListFilter } from "./tasksListModel.ts";
import type { TaskMachine } from "./tasksMachinesModel.ts";

type GroupRead = Pick<LocalTasksEnvironmentState, "saved" | "status" | "readAt" | "truncated">;

export interface TaskGroupSlice {
  readonly machine: TaskMachine;
  readonly environment: GroupRead;
  readonly tasks: ReadonlyArray<LocalTaskView>;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly name: string }>;
  readonly getSummary: (id: ThreadId) => SidebarThreadSummary | undefined;
}

export interface TaskGroupRow {
  readonly key: string;
  readonly owner: EnvironmentId;
  readonly machine: string;
  readonly task: LocalTaskView;
  readonly savedAt: number | null;
  readonly writable: boolean;
  readonly members: ReturnType<typeof groupMembers>;
  readonly attention: number;
  readonly missing: number;
}

/** Never turn a display preference into a write to a disconnected or older node. */
export function canEditTaskGroup(
  machine: TaskMachine | undefined,
  environment: GroupRead,
  task: LocalTaskView,
): boolean {
  return machine?.groupAccess === "write" && isCurrentGroupTask(environment, task);
}

export function isCurrentGroupTask(environment: GroupRead, task: LocalTaskView) {
  return (
    environment.status === "ready" &&
    environment.readAt !== null &&
    !environment.saved &&
    !environment.truncated &&
    !task.creating &&
    !task.saving
  );
}

/**
 * Resolve just the members each group names, never the whole thread store.
 * A project/machine filter selects groups by *owner*. A live member on
 * another machine still opens there, even when the owner is offline.
 */
export function buildTaskGroups(
  slices: readonly TaskGroupSlice[],
  filter: TaskListFilter,
  privacy: SharingPrivacy = SHARING_PRIVACY_OFF,
): TaskGroupRow[] {
  const sources = new Map(
    slices
      .filter(({ machine }) => machine.groupAccess !== undefined)
      .map(
        ({ machine, getSummary, projects }) =>
          [
            machine.environmentId,
            { machine, getSummary, projects: new Map(projects.map(({ id, name }) => [id, name])) },
          ] as const,
      ),
  );
  const readChat = (ref: ScopedThreadRef): GroupChat | null => {
    const source = sources.get(ref.environmentId);
    if (!source) return null;
    const summary = source.getSummary(ref.threadId);
    if (!summary) return null;
    return resolveGroupChat(
      ref,
      summary,
      source.machine.label,
      source.projects.get(summary.projectId) ?? "",
      privacy,
    );
  };
  const groups: TaskGroupRow[] = [];
  const query = filter.query.toLowerCase().trim();
  for (const { machine, environment, tasks } of slices) {
    const owner = machine.environmentId;
    if (filter.environmentId !== null && owner !== filter.environmentId) continue;
    for (const task of tasks) {
      if (
        !isThreadGroup(task) ||
        (filter.projectId !== null && task.projectId !== filter.projectId)
      )
        continue;
      const members = groupMembers(owner, task, readChat);
      if (
        query &&
        !taskMatchesQuery(task, query) &&
        !members.some(
          ({ chat }) =>
            chat &&
            [chat.title, chat.project, chat.machine].some((text) =>
              text.toLowerCase().includes(query),
            ),
        )
      )
        continue;
      const savedAt = environment.saved?.ids.has(task.taskId)
        ? environment.saved.readAt
        : !machine.connected || environment.status !== "ready"
          ? environment.readAt
          : null;
      groups.push({
        key: JSON.stringify([owner, task.taskId]),
        owner,
        machine: machine.label,
        task,
        savedAt,
        writable: canEditTaskGroup(machine, environment, task),
        members,
        attention: groupAttentionCount(members),
        missing: members.filter((member) => !member.chat).length,
      });
    }
  }
  return groups.toSorted(
    (left, right) =>
      compareThreadGroups(left.task, right.task) || left.owner.localeCompare(right.owner),
  );
}

export type TaskGroupItem =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly group: TaskGroupRow;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "member";
      readonly key: string;
      readonly chat: GroupChat | null;
      readonly last: boolean;
    };

/** Flatten the expanded group so the list virtualizes long delegation histories too. */
export function taskGroupItems(
  groups: readonly TaskGroupRow[],
  expandedKey: string | null,
): TaskGroupItem[] {
  const items: TaskGroupItem[] = [];
  for (const group of groups) {
    const expanded = group.key === expandedKey;
    items.push({ kind: "group", key: `group:${group.key}`, group, expanded });
    if (expanded)
      group.members.forEach(({ key, chat }, i) =>
        items.push({
          kind: "member",
          key: JSON.stringify([group.key, key]),
          chat,
          last: i === group.members.length - 1,
        }),
      );
  }
  return items;
}
