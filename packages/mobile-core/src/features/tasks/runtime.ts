import {
  createLocalTaskWriter,
  LOCAL_TASKS_FOCUS_REFRESH_MS,
  localTaskErrorMessage,
  retainConnectedLocalTasks,
  type LocalTaskWriteOperation,
  type LocalTaskWriter,
  type LocalTasksConnections,
  type LocalTasksRefreshTriggers,
} from "@ryco/client-runtime/state/tasks";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";

import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { createTaskCache } from "./cache.ts";
import type { TaskDemand } from "./connectionDemand.ts";
import type { TaskTexts } from "./texts.ts";

/** How long a write to a Hub machine waits for its connection to come up. */
const CONNECT_WAIT_MS = 20_000;

type TaskApi = EnvironmentApi["server"];

/**
 * The phone's side of a node's tasks: the shared task sync
 * (`retainConnectedLocalTasks`, the same the web Tasks page uses) bound to
 * the phone's connection supervisor and thread store, and one task writer per
 * machine. Tasks live in memory only (`useLocalTasksStore`): titles, notes and
 * links are the node's content; the only copy on the device is the offline
 * one `cache.ts` keeps under the "keep recent conversations" setting.
 */
export function createTaskRuntime(deps: {
  readonly cache: ReturnType<typeof createTaskCache>;
  readonly demand: Pick<TaskDemand, "isTaskMachineReachable" | "promoteTaskMachine">;
  /** Read when tasks are first kept: the app may build its connections later than this. */
  readonly connections: () => LocalTasksConnections;
  readonly readEnvironmentApi: (environmentId: EnvironmentId) => EnvironmentApi | undefined;
  /** Notifies when any machine's connection is added, replaced or removed. */
  readonly subscribeEnvironmentApis: (listener: () => void) => () => void;
  readonly subscribeAppResume: (listener: () => void) => () => void;
  readonly texts: () => TaskTexts;
  /** Says why a change was not saved. */
  readonly reportFailure: (title: string, message: string) => void;
}) {
  const { cache, demand } = deps;

  /** Coming back to the foreground re-reads the tasks, at most once per 15 s. */
  const refreshOnForeground: LocalTasksRefreshTriggers = (refresh) =>
    deps.subscribeAppResume(() => refresh({ staleAfterMs: LOCAL_TASKS_FOCUS_REFRESH_MS }));

  /**
   * Keeps a machine's tasks live until the returned release is called. Until
   * its first read lands (or while it is offline) its last copy on this device
   * shows, read-only (`cache.ts`).
   */
  function retainMobileLocalTasks(environmentId: EnvironmentId): () => void {
    cache.installTaskCache();
    void cache.hydrateTaskCache(environmentId).catch(() => undefined);
    return retainConnectedLocalTasks(environmentId, {
      connections: deps.connections(),
      threads: useStore,
      triggers: refreshOnForeground,
    });
  }

  const writers = new Map<EnvironmentId, LocalTaskWriter>();
  const failureListeners = new Set<
    (environmentId: EnvironmentId, operation: LocalTaskWriteOperation) => void
  >();

  /**
   * The machine's task methods on its current connection, once it takes changes
   * (`readEnvironmentMutationReady`: connected, its live shell snapshot landed, not
   * a cached copy). A Hub machine that is online but whose connection slot went
   * to another machine is asked for (`promoteTaskMachine`), and the write waits
   * for it; any other machine without a ready connection fails the write at once.
   */
  function readyTaskApi(environmentId: EnvironmentId): TaskApi | undefined {
    return readEnvironmentMutationReady(environmentId)
      ? deps.readEnvironmentApi(environmentId)?.server
      : undefined;
  }

  function taskApi(
    environmentId: EnvironmentId,
  ): TaskApi | undefined | Promise<TaskApi | undefined> {
    const reachable = demand.isTaskMachineReachable(environmentId);
    // Writing keeps it live, so the next write in the queue finds it connected.
    if (reachable) demand.promoteTaskMachine(environmentId);
    const current = readyTaskApi(environmentId);
    if (current || !reachable) return current;
    return new Promise<TaskApi | undefined>((resolve) => {
      const finish = (api: TaskApi | undefined) => {
        clearTimeout(timer);
        unsubscribeApis();
        unsubscribeShell();
        resolve(api);
      };
      const check = () => {
        const api = readyTaskApi(environmentId);
        if (api) finish(api);
      };
      const timer = setTimeout(() => finish(undefined), CONNECT_WAIT_MS);
      // The connection comes first; the live shell snapshot a round trip later.
      const unsubscribeApis = deps.subscribeEnvironmentApis(check);
      const unsubscribeShell = useStore.subscribe(check);
    });
  }

  /**
   * The machine's one task writer, shared by every screen so a task's saves
   * queue behind each other. It sends on the current connection (waiting for a
   * Hub machine's to come up, see `taskApi`), and a failure
   * (already rolled back on screen) is said once, in the node's own words.
   */
  function mobileLocalTaskWriter(environmentId: EnvironmentId): LocalTaskWriter {
    let writer = writers.get(environmentId);
    if (!writer) {
      writer = createLocalTaskWriter({
        api: () => taskApi(environmentId),
        environmentId,
        onError: (cause, operation) => {
          for (const listener of [...failureListeners]) listener(environmentId, operation);
          const t = deps.texts();
          deps.reportFailure(
            operation.kind === "addFile"
              ? t("failed.addFile", { name: operation.name })
              : t(`failed.${operation.kind}`),
            localTaskErrorMessage(cause, t("failed.undone")),
          );
        },
      });
      writers.set(environmentId, writer);
    }
    return writer;
  }

  return {
    retainMobileLocalTasks,
    mobileLocalTaskWriter,
    /** Hears of every write that failed, once its change was rolled back. */
    onWriteFailed: (
      listener: (environmentId: EnvironmentId, operation: LocalTaskWriteOperation) => void,
    ): (() => void) => {
      failureListeners.add(listener);
      return () => {
        failureListeners.delete(listener);
      };
    },
  };
}

export type TaskRuntime = ReturnType<typeof createTaskRuntime>;
