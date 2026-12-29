import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  searchTasks,
  type TaskSearch,
} from "@ryco/mobile-core/features/tasks/model/taskSearchModel";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { selectProjectsAcrossEnvironments, useStore } from "../../state/threadsRuntime";
import { useRetainLocalTasks, useTaskMachines } from "./useMachineTasks";

/** `searchTasks` over the machines' tasks, kept live while there is something to search. */
export function useTaskSearch(query: string): TaskSearch {
  const machines = useTaskMachines();
  const active = query.trim().length > 0;
  useRetainLocalTasks(active ? machines.map((machine) => machine.environmentId) : [], {
    demand: active,
  });
  const byEnvironment = useLocalTasksStore((state) => state.byEnvironment);
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  return useMemo(
    () => searchTasks({ query, machines, byEnvironment, projects, nowMs: Date.now() }),
    [byEnvironment, machines, projects, query],
  );
}
