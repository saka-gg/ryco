import { useStore as useZustandStore } from "zustand";

import {
  newTaskLaunchStore,
  type NewTaskLaunch,
} from "@ryco/mobile-core/features/newTask/delivery/newTaskLaunchStore";

/** The New Task launches this device holds, by key. */
export function useNewTaskLaunches(): Readonly<Record<string, NewTaskLaunch>> {
  return useZustandStore(newTaskLaunchStore, (state) => state.launchesByKey);
}

export function useNewTaskLaunch(key: string): NewTaskLaunch | undefined {
  return useZustandStore(newTaskLaunchStore, (state) => state.launchesByKey[key]);
}
