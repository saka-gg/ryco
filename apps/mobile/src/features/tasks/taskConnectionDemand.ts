import { createTaskDemand } from "@ryco/mobile-core/features/tasks/connectionDemand";
import type { EnvironmentId } from "@ryco/contracts";
import { useSyncExternalStore } from "react";

import { mobileAppLifecycle } from "../../platform/appLifecycle";

/** This app's Hub connection leases for its Tasks surfaces (`createTaskDemand`). */
export const taskDemand = createTaskDemand(mobileAppLifecycle);

export const { registerTaskConnectionDemand, setTaskDemandHub, rereadTaskMachines } = taskDemand;

export function useReachableTaskMachines(): ReadonlySet<EnvironmentId> {
  return useSyncExternalStore(
    taskDemand.subscribeReachableTaskMachines,
    taskDemand.reachableTaskMachines,
    taskDemand.reachableTaskMachines,
  );
}
