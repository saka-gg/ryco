import { selectLocalTasksEnvironment, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  applySavedTaskList,
  encodeSavedTaskList,
  parseSavedTaskList,
} from "@ryco/client-runtime/state/tasks/savedTaskList";
import type { EnvironmentId, LocalTask } from "@ryco/contracts";

import type { PreferencesStore } from "../../preferences/preferences.ts";
import type { TaskCacheStorage } from "./cacheStorage.ts";

const WRITE_DELAY_MS = 2_000;

/**
 * The phone keeps each machine's last read task list so an offline machine's
 * tasks still show (read-only). The snapshot runtime purges one machine when
 * removed or revoked, and all copies on opt-out, even before Tasks opens.
 */
export function createTaskCache(deps: {
  readonly storage: TaskCacheStorage;
  readonly preferences: Pick<
    PreferencesStore,
    "isPreferencesHydrated" | "isThreadContentCacheEnabled" | "whenPreferencesHydrated"
  >;
}) {
  const { storage, preferences } = deps;
  const timers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
  const writtenFrom = new Map<EnvironmentId, Readonly<Record<string, LocalTask>>>();
  /** A purge cancels pending reads, including ones waiting for preferences. */
  const reads = new Map<EnvironmentId, Promise<void>>();
  /** Removed machines: a write still on its way must not bring their copy back. */
  const removed = new Set<EnvironmentId>();
  let installed = false;

  const enabled = () =>
    preferences.isPreferencesHydrated() && preferences.isThreadContentCacheEnabled();
  const current = (id: EnvironmentId) =>
    selectLocalTasksEnvironment(useLocalTasksStore.getState(), id);

  /**
   * The machine's tasks on screen are this device's copy, not a read in this
   * session: possibly cut short (`SAVED_TASK_LIST_MAX_TASKS`), so a task missing from
   * it is unknown rather than deleted.
   */
  function isOfflineTaskCopy(environmentId: EnvironmentId): boolean {
    return current(environmentId).saved !== null;
  }

  function schedule(environmentId: EnvironmentId): void {
    if (removed.has(environmentId)) return;
    const pending = timers.get(environmentId);
    if (pending) clearTimeout(pending);
    timers.set(
      environmentId,
      setTimeout(() => {
        timers.delete(environmentId);
        const { readAt, tasks, status } = current(environmentId);
        if (!enabled() || readAt === null || status !== "ready" || isOfflineTaskCopy(environmentId))
          return;
        writtenFrom.set(environmentId, tasks);
        void storage
          .writeTaskCache(environmentId, encodeSavedTaskList(Object.values(tasks), readAt))
          .catch(() => {
            if (writtenFrom.get(environmentId) === tasks) writtenFrom.delete(environmentId);
          });
      }, WRITE_DELAY_MS),
    );
  }

  function forget(environmentId: EnvironmentId): void {
    reads.delete(environmentId);
    const timer = timers.get(environmentId);
    if (timer) clearTimeout(timer);
    timers.delete(environmentId);
    writtenFrom.delete(environmentId);
    // A list shown from the removed copy goes with it. A live one stays.
    useLocalTasksStore.getState().clearSaved(environmentId);
  }

  /** Starts writing copies as task lists are read; idempotent. */
  function installTaskCache(): void {
    if (installed) return;
    installed = true;
    storage.onTaskCachePurge((environmentId) => {
      if (environmentId !== null) {
        removed.add(environmentId);
        return forget(environmentId);
      }
      for (const id of new Set([
        ...reads.keys(),
        ...timers.keys(),
        ...writtenFrom.keys(),
        ...(Object.keys(useLocalTasksStore.getState().byEnvironment) as EnvironmentId[]),
      ]))
        forget(id);
    });
    useLocalTasksStore.subscribe((state, previous) => {
      for (const [id, environment] of Object.entries(state.byEnvironment)) {
        if (environment === previous.byEnvironment[id]) continue;
        const environmentId = id as EnvironmentId;
        if (environment.readAt === null || environment.status !== "ready") continue;
        if (environment.saved) continue;
        if (writtenFrom.get(environmentId) === environment.tasks) continue;
        schedule(environmentId);
      }
    });
  }

  /** Read the saved copy once for concurrent screens. Only a current read may show it. */
  function hydrateTaskCache(environmentId: EnvironmentId): Promise<void> {
    // Shown again, so it was added again.
    removed.delete(environmentId);
    const pending = reads.get(environmentId);
    if (pending) return pending;
    const read: Promise<void> = preferences
      .whenPreferencesHydrated()
      .then(async () => {
        if (
          !enabled() ||
          reads.get(environmentId) !== read ||
          current(environmentId).readAt !== null
        )
          return;
        const raw = await storage.readTaskCache(environmentId);
        if (
          !enabled() ||
          reads.get(environmentId) !== read ||
          current(environmentId).readAt !== null
        )
          return;
        const stored = parseSavedTaskList(raw);
        if (stored === null) return;
        applySavedTaskList(useLocalTasksStore, environmentId, stored);
      })
      .finally(() => {
        if (reads.get(environmentId) === read) reads.delete(environmentId);
      });
    reads.set(environmentId, read);
    return read;
  }

  return {
    isOfflineTaskCopy,
    installTaskCache,
    hydrateTaskCache,
  };
}
