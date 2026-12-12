import { EMPTY_LOCAL_TASKS_STATE } from "@ryco/client-runtime/state/tasks";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  WorktreeId,
  type LocalTask,
  type LocalTaskDelegation,
  type ThreadPullRequestWatchShell,
} from "@ryco/contracts";
import type { BoardSource } from "./taskBoard.logic";

export const PROJECT = ProjectId.make("shared-project");
export const THREAD = ThreadId.make("shared-chat");
export const TREE = WorktreeId.make("shared-worktree");
export const THEN = "2026-01-03T19:00:00.000Z";

export function task(taskId: string, patch: Partial<LocalTask> = {}): LocalTask {
  return {
    taskId,
    revision: 1,
    title: taskId,
    notes: "",
    priority: "normal",
    dueAt: null,
    projectId: PROJECT,
    links: [],
    files: [],
    state: "todo",
    createdAt: THEN,
    updatedAt: THEN,
    status: "todo",
    delegations: [],
    ...patch,
  };
}

export function start(status: LocalTaskDelegation["status"]): LocalTaskDelegation {
  return {
    commandId: CommandId.make("command"),
    threadId: THREAD,
    messageId: MessageId.make("message"),
    sequence: 1,
    branch: null,
    dispatched: true,
    status,
    error: null,
    createdAt: THEN,
  };
}

export function source(label: string, tasks: readonly LocalTask[] = []): BoardSource {
  const environmentId = EnvironmentId.make(label);
  return {
    machine: { environmentId, label, connected: true, offline: false },
    tasks: {
      ...EMPTY_LOCAL_TASKS_STATE,
      status: "ready",
      readAt: Date.parse(THEN),
      order: tasks.map((item) => item.taskId),
      tasks: Object.fromEntries(tasks.map((item) => [item.taskId, item])),
    },
    projectById: {
      [PROJECT]: {
        id: PROJECT,
        environmentId,
        name: "Ryco",
        cwd: "/ryco",
        defaultModelSelection: null,
        scripts: [],
      },
    },
    sidebarThreadSummaryById: {},
    worktreeById: {},
  };
}

const watches: ThreadPullRequestWatchShell = {
  active: [
    {
      watchId: "watch",
      number: 7,
      url: "https://github.com/acme/ryco/pull/7",
      worktreeId: TREE,
      startedAt: THEN,
      startedBy: "agent",
      news: false,
      autoFix: null,
      headSha: "abc",
      failingChecks: 3,
      passed: false,
      conflicting: true,
      delivering: false,
      lastChangeAt: THEN,
    },
  ],
  ended: [],
};

export function withChat(
  owner: BoardSource,
  title: string,
  options: { approval?: boolean; hidden?: boolean; watch?: boolean } = {},
): BoardSource {
  const environmentId = owner.machine.environmentId;
  return {
    ...owner,
    sidebarThreadSummaryById: {
      [THREAD]: {
        id: THREAD,
        environmentId,
        projectId: PROJECT,
        title,
        interactionMode: "default",
        session: null,
        createdAt: THEN,
        archivedAt: null,
        hiddenAt: options.hidden ? THEN : null,
        latestTurn: null,
        branch: "feature",
        worktreePath: "/trees/feature",
        worktreeId: TREE,
        latestUserMessageAt: null,
        hasPendingApprovals: !!options.approval,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        ...(options.watch ? { pullRequestWatches: watches } : {}),
      },
    },
    worktreeById: {
      [TREE]: {
        id: TREE,
        environmentId,
        projectId: PROJECT,
        branch: "feature",
        worktreePath: "/trees/feature",
        origin: "pr",
        prNumber: 7,
        prTitle: "Update on " + owner.machine.label,
        prState: options.watch ? "open" : "merged",
        prIsDraft: false,
        issueNumber: null,
        issueTitle: null,
        issueState: null,
        workItemProvider: null,
        workItemKey: null,
        workItemTitle: null,
        workItemState: null,
        workItemStateName: null,
        workItemUrl: null,
        createdAt: THEN,
        updatedAt: THEN,
        archivedAt: null,
        manualPosition: 0,
      },
    },
  };
}

export function asSaved(owner: BoardSource): BoardSource {
  return {
    ...owner,
    machine: { ...owner.machine, connected: false, offline: true },
    tasks: { ...owner.tasks, saved: { ids: new Set(owner.tasks.order), readAt: Date.parse(THEN) } },
  };
}
