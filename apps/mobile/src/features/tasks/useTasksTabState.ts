import { createTasksTabStateStore } from "@ryco/mobile-core/features/tasks/tabState";
import type { TasksTabState } from "@ryco/mobile-core/features/tasks/model/tasksMachinesModel";
import { useSyncExternalStore } from "react";

import { mobileKV } from "../../platform/kv";

const store = createTasksTabStateStore(mobileKV);

export const updateTasksTabState = store.update;

export function useTasksTabState(): TasksTabState {
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}

/** Whether the saved state has been read (the machine picker waits for it). */
export function useTasksTabStateLoaded(): boolean {
  return useSyncExternalStore(store.subscribe, store.isLoaded, store.isLoaded);
}
