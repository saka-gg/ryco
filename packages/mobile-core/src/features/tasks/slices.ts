import {
  selectLocalTasksEnvironment,
  taskSummaryReaders,
  taskViewsOf,
  useLocalTasksStore,
  type LocalTasksEnvironmentState,
} from "@ryco/client-runtime/state/tasks";
import {
  fullThreadEntry,
  selectEnvironmentState,
  selectProjectsAcrossEnvironments,
  useStore,
  type Project,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import { derived } from "../../bridge/source.ts";
import type { TaskMachine } from "./model/tasksMachinesModel.ts";
import type { TaskListSlice } from "./model/tasksListView.ts";

type Machines = ReadonlyArray<TaskMachine>;
type Summaries = ReturnType<ReturnType<typeof taskSummaryReaders>[number]>;

/** The machine's projects a task can belong to, in the order the node lists them. */
export function createTaskProjects() {
  const projectsOf = derived(
    (input: { readonly environmentId: EnvironmentId | null; readonly all: readonly Project[] }) =>
      excludeChatProjects(
        input.all.filter((project) => project.environmentId === input.environmentId),
      ),
  );
  return (environmentId: EnvironmentId | null) =>
    projectsOf({ environmentId, all: selectProjectsAcrossEnvironments(useStore.getState()) });
}

/**
 * What the stores hold of each machine's tasks, the same value until one of them changes: a
 * thread no task names moves nothing.
 */
export function createTaskSlices() {
  const readersOf = derived(
    (input: {
      readonly machines: Machines;
      readonly environments: ReadonlyArray<LocalTasksEnvironmentState>;
    }) => taskSummaryReaders(input.machines, input.environments),
  );
  const slicesOf = derived(
    (input: {
      readonly machines: Machines;
      readonly environments: ReadonlyArray<LocalTasksEnvironmentState>;
      readonly summaries: ReadonlyArray<Summaries>;
      readonly projects: ReadonlyArray<Project>;
    }): ReadonlyArray<TaskListSlice> =>
      input.machines.map((machine, index) => {
        const environment = input.environments[index]!;
        const summaries = input.summaries[index]!;
        return {
          machine,
          environment,
          tasks: taskViewsOf(machine.environmentId, environment),
          projects: excludeChatProjects(
            input.projects.filter((project) => project.environmentId === machine.environmentId),
          ),
          getSummary: (threadId) => fullThreadEntry(summaries[threadId]),
        };
      }),
  );
  return (machines: Machines): ReadonlyArray<TaskListSlice> => {
    const tasks = useLocalTasksStore.getState();
    const state = useStore.getState();
    const environments = machines.map(({ environmentId }) =>
      selectLocalTasksEnvironment(tasks, environmentId),
    );
    const readers = readersOf({ machines, environments });
    return slicesOf({
      machines,
      environments,
      summaries: machines.map(({ environmentId }, index) =>
        readers[index]!(selectEnvironmentState(state, environmentId).sidebarThreadSummaryById),
      ),
      projects: selectProjectsAcrossEnvironments(state),
    });
  };
}
