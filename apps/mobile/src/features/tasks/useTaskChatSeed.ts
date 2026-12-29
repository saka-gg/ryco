import {
  nextFreeTaskBranch,
  selectTaskView,
  useLocalTasksStore,
} from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId } from "@ryco/contracts";
import { useMemo } from "react";

import { readEnvironmentApi } from "../../connection/environmentApi";
import { selectEnvironmentState, useStore } from "../../state/threadsRuntime";
import {
  taskChatSeed,
  type TaskChatSeed,
} from "@ryco/mobile-core/features/tasks/model/taskChatSeedModel";
import { useRetainLocalTasks } from "./useMachineTasks";

/**
 * What a New Task draft opened for a task starts with (`taskChatSeed`), once
 * the machine's tasks are read; null without a task, or while it is unknown.
 */
export function useTaskChatSeed(
  environmentId: EnvironmentId | null,
  taskId: string | null,
): TaskChatSeed | null {
  const active = environmentId !== null && taskId !== null;
  useRetainLocalTasks(active ? [environmentId] : []);
  const task = useLocalTasksStore((state) =>
    active ? selectTaskView(state, environmentId, taskId) : undefined,
  );
  const summaries = useStore((state) =>
    active ? selectEnvironmentState(state, environmentId).sidebarThreadSummaryById : null,
  );
  return useMemo(
    () =>
      task === undefined
        ? null
        : taskChatSeed(task, (threadId) => summaries?.[threadId]?.title ?? null),
    [summaries, task],
  );
}

/**
 * The seeded branch moved past the branches that exist in `cwd` already (a
 * worktree on a taken branch fails); null when the machine can't be asked.
 */
export function nextFreeTaskChatBranch(
  environmentId: EnvironmentId,
  cwd: string,
  seed: Pick<TaskChatSeed, "title" | "startBranches">,
): Promise<string | null> {
  const api = readEnvironmentApi(environmentId);
  if (!api) return Promise.resolve(null);
  return nextFreeTaskBranch(api.vcs, {
    cwd,
    title: seed.title,
    startBranches: seed.startBranches,
  });
}
