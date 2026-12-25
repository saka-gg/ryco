import type { KVService } from "@ryco/client-runtime/platform";

import {
  DEFAULT_TASKS_TAB_STATE,
  sanitizeTasksTabState,
  TASKS_TAB_STATE_KEY,
  type TasksTabState,
} from "./model/tasksMachinesModel.ts";

/**
 * One copy for the app, outliving the tab: the machine and project picked, and
 * whether Done is expanded. Display preferences only.
 */
export function createTasksTabStateStore(kv: KVService) {
  let current: TasksTabState = DEFAULT_TASKS_TAB_STATE;
  let loaded = false;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  function emit(): void {
    for (const listener of listeners) listener();
  }

  function parseSaved(raw: string | null): unknown {
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }

  function load(): void {
    if (loaded || loading !== null) return;
    loading = kv
      .getItem(TASKS_TAB_STATE_KEY)
      .then((raw) => {
        // A change made before the saved state arrived wins over it.
        if (!loaded) current = sanitizeTasksTabState(parseSaved(raw));
      })
      .catch(() => undefined)
      .finally(() => {
        loaded = true;
        emit();
      });
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    load();
    return () => listeners.delete(listener);
  }

  const read = (): TasksTabState => current;
  /** Whether the saved state has been read (the machine picker waits for it). */
  const isLoaded = (): boolean => loaded;

  function update(change: (state: TasksTabState) => TasksTabState): void {
    const next = change(current);
    loaded = true;
    if (next === current) return;
    current = next;
    emit();
    void kv.setItem(TASKS_TAB_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
  }

  return {
    read,
    isLoaded,
    subscribe,
    update,
  };
}
