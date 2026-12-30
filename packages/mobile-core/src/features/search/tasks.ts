import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import { selectProjectsAcrossEnvironments, useStore } from "@ryco/client-runtime/state/threads";

import { derived } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { searchTasks } from "../tasks/model/taskSearchModel.ts";
import { taskSearchGroup } from "./model/taskSearchSource.ts";
import type { SearchSource } from "./source.ts";
import { searchText, type SearchText } from "./texts.ts";

/**
 * Tasks: those of every machine the phone may show tasks of, kept live while they are searched.
 * The Hub's machines are asked for them only then.
 */
export function openTaskSearch(core: Pick<PhoneCore, "tasks">, onChange: () => void): SearchSource {
  const { machines } = core.tasks;
  const surface = core.tasks.openSurface();
  const nowMs = Date.now();
  const answerOf = derived(
    (input: Omit<Parameters<typeof searchTasks>[0], "nowMs"> & { readonly t: SearchText }) =>
      taskSearchGroup(searchTasks({ ...input, nowMs }), input.t),
  );
  let query: string | null = null;
  const stop = machines.subscribe(onChange);

  return {
    ask: (request) => {
      query = request.scopes.has("tasks") ? request.query : null;
      surface.show(
        query === null
          ? { environmentIds: [], priority: null }
          : {
              environmentIds: machines.read().map((machine) => machine.environmentId),
              priority: [],
            },
      );
    },
    read: () =>
      query === null
        ? []
        : [
            answerOf({
              t: searchText(),
              query,
              machines: machines.read(),
              byEnvironment: useLocalTasksStore.getState().byEnvironment,
              projects: selectProjectsAcrossEnvironments(useStore.getState()),
            }),
          ],
    close: () => {
      stop();
      surface.close();
    },
  };
}
