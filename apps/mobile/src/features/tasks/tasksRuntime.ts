import { createEnvironmentApi } from "@ryco/client-runtime/connection";
import type { LocalTasksConnections } from "@ryco/client-runtime/state/tasks";
import { createTaskRuntime } from "@ryco/mobile-core/features/tasks/runtime";
import { englishTaskTexts } from "@ryco/mobile-core/features/tasks/texts";
import { Alert } from "react-native";

import { subscribeAppStateResume } from "../../connection/appStateResume";
import { readEnvironmentApi, subscribeEnvironmentApis } from "../../connection/environmentApi";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import "../../state/threadsRuntime";
import { taskCache } from "./taskCache";
import { taskDemand } from "./taskConnectionDemand";

let connections: LocalTasksConnections | null = null;

// Built on first use: the registry's driver imports modules that import this one.
function mobileConnections(): LocalTasksConnections {
  if (connections) return connections;
  const supervisor = createMobileConnectionRegistry().driver.supervisor;
  connections = {
    read: (environmentId) => supervisor.read(environmentId),
    subscribe: (listener) => supervisor.subscribe(listener),
    readApi: (_environmentId, client) => (client ? createEnvironmentApi(client).server : undefined),
  };
  return connections;
}

/** The task sync and writers of this app's connections (`createTaskRuntime`). */
export const taskRuntime = createTaskRuntime({
  cache: taskCache,
  demand: taskDemand,
  connections: mobileConnections,
  readEnvironmentApi,
  subscribeEnvironmentApis,
  subscribeAppResume: (listener) => subscribeAppStateResume(() => listener()),
  texts: englishTaskTexts,
  reportFailure: (title, message) => Alert.alert(title, message),
});

export const { retainMobileLocalTasks, mobileLocalTaskWriter } = taskRuntime;
