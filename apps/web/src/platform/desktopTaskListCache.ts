/**
 * The Desktop's saved copy of each machine's last read task list, so the
 * Tasks page paints a machine's tasks at launch and after a machine switch
 * instead of starting empty. Display only: a live read replaces it.
 *
 * Main keeps the copy encrypted beside the machine's recent conversations, so
 * it follows the same "keep recent conversations" setting (off: main deletes
 * it with the rest) and the same purges (a removed machine, another account).
 * The shape is the shared `SavedTaskList` the phone keeps too. Desktop-only:
 * loaded with the conversation publisher once the setting keeps copies, never
 * part of the hosted app. It watches the task store, so no task surface loads
 * it: a machine whose tasks a surface starts reading is painted from its copy.
 */
import type { EnvironmentId } from "@ryco/contracts";
import type {
  LocalTasksEnvironmentState,
  LocalTasksStoreState,
} from "@ryco/client-runtime/state/tasks";
import {
  applySavedTaskList,
  boundSavedTaskList,
  decodeSavedTaskList,
} from "@ryco/client-runtime/state/tasks/savedTaskList";

import { readPrimaryEnvironmentDescriptor } from "../environments/primary";
import {
  readDesktopThreadContentCacheEnabled,
  readDesktopWorkspaceState,
  subscribeDesktopThreadContentCacheEnabled,
  subscribeDesktopWorkspaceState,
} from "./desktopWorkspace";

/** A machine's copy is written this long after its tasks last changed. */
export const DESKTOP_TASK_LIST_WRITE_DELAY_MS = 2_000;

const timers = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
/** The task map each machine's copy was last written from (or filled from). */
const writtenFrom = new Map<EnvironmentId, LocalTasksEnvironmentState["tasks"]>();
/** Deleting an entry also revokes permission for its in-flight read to paint. */
const reads = new Map<EnvironmentId, Promise<void>>();
let installed = false;
/**
 * The shared task store, taken from the task surfaces' chunk at install. A
 * static import of the task state from this lazy chunk would make the bundler
 * split the task store out of the chat route's chunk into one of its own,
 * which every chat would then load.
 */
interface TasksStore {
  readonly getState: () => LocalTasksStoreState;
  readonly subscribe: (
    listener: (state: LocalTasksStoreState, previous: LocalTasksStoreState) => void,
  ) => () => void;
}
let tasksStore: TasksStore | null = null;

/** A machine's slice of the task store, or undefined while nothing was asked for it. */
function environmentOf(environmentId: EnvironmentId): LocalTasksEnvironmentState | undefined {
  return tasksStore?.getState().byEnvironment[environmentId];
}
const uninstall: Array<() => void> = [];

function bridge() {
  return globalThis.window?.desktopBridge;
}

/**
 * The machine main keeps the copy under. The local machine's tasks are read
 * from the primary environment; main knows that machine by its catalog id.
 */
function machineIdFor(environmentId: EnvironmentId): EnvironmentId {
  const primary = readPrimaryEnvironmentDescriptor()?.environmentId ?? null;
  const local = readDesktopWorkspaceState().localEnvironmentId;
  return primary !== null && environmentId === primary && local !== null ? local : environmentId;
}

/** The setting, once main answered it (it is read at the bridge's start). */
function whenSettingKnown(): Promise<boolean> {
  const known = readDesktopThreadContentCacheEnabled();
  if (known !== null) return Promise.resolve(known);
  return new Promise((resolve) => {
    const unsubscribe = subscribeDesktopThreadContentCacheEnabled(() => {
      const value = readDesktopThreadContentCacheEnabled();
      if (value === null) return;
      unsubscribe();
      resolve(value);
    });
  });
}

function write(environmentId: EnvironmentId): void {
  const publish = bridge()?.publishDesktopTaskList;
  const state = environmentOf(environmentId);
  if (
    !publish ||
    readDesktopThreadContentCacheEnabled() !== true ||
    state === undefined ||
    state.readAt === null ||
    state.saved ||
    state.status !== "ready"
  )
    return;
  writtenFrom.set(environmentId, state.tasks);
  // Too large for a copy: the kept one goes rather than staying stale.
  const list = boundSavedTaskList(Object.values(state.tasks), state.readAt);
  void publish(machineIdFor(environmentId), list).catch(() => undefined);
}

function schedule(environmentId: EnvironmentId): void {
  const pending = timers.get(environmentId);
  if (pending !== undefined) clearTimeout(pending);
  timers.set(
    environmentId,
    setTimeout(() => {
      timers.delete(environmentId);
      write(environmentId);
    }, DESKTOP_TASK_LIST_WRITE_DELAY_MS),
  );
}

/** Whether the machine's tasks on screen are this device's copy rather than a read in this session. */
export function isDesktopTaskListCopy(environmentId: EnvironmentId): boolean {
  return !!environmentOf(environmentId)?.saved;
}

function forget(environmentId: EnvironmentId) {
  reads.delete(environmentId);
  askedUnder.delete(environmentId);
  writtenFrom.delete(environmentId);
  const pending = timers.get(environmentId);
  if (pending !== undefined) clearTimeout(pending);
  timers.delete(environmentId);
  tasksStore?.getState().clearSaved(environmentId);
}

function forgetAll() {
  const environments = Object.keys(tasksStore?.getState().byEnvironment ?? {}) as EnvironmentId[];
  for (const id of new Set([
    ...environments,
    ...reads.keys(),
    ...askedUnder.keys(),
    ...timers.keys(),
    ...writtenFrom.keys(),
  ]))
    forget(id);
}

/**
 * Starts writing copies as task lists are read, and painting a machine's copy
 * when a surface starts reading its tasks; idempotent. `store` is for tests.
 */
export async function installDesktopTaskListCache(store?: TasksStore): Promise<void> {
  if (installed || !bridge()?.publishDesktopTaskList) return;
  installed = true;
  // From the task surfaces' own chunk, which holds the store already.
  tasksStore = store ?? (await import("../components/tasks/useLocalTasks")).useLocalTasksStore;
  const tasks = tasksStore;
  const unsubscribeTasks = tasks.subscribe((state, previous) => {
    for (const id of Object.keys(previous.byEnvironment)) {
      if (!(id in state.byEnvironment)) forget(id as EnvironmentId);
    }
    if (readDesktopThreadContentCacheEnabled() !== true) return;
    for (const [id, environment] of Object.entries(state.byEnvironment)) {
      if (environment === previous.byEnvironment[id]) continue;
      if (environment.readAt === null) {
        // A surface started reading this machine's tasks: paint its copy meanwhile.
        hydrateOnce(id as EnvironmentId);
        continue;
      }
      if (environment.saved || environment.status !== "ready") continue;
      const environmentId = id as EnvironmentId;
      if (writtenFrom.get(environmentId) === environment.tasks) continue;
      schedule(environmentId);
    }
  });
  const unsubscribeSetting = subscribeDesktopThreadContentCacheEnabled(() => {
    if (readDesktopThreadContentCacheEnabled() !== false) return;
    // A rapid off / on cycle also discards pending reads and writes.
    forgetAll();
  });
  let previous = readDesktopWorkspaceState();
  const unsubscribeWorkspace = subscribeDesktopWorkspaceState(() => {
    const next = readDesktopWorkspaceState();
    const accountChanged = previous.accountId !== next.accountId;
    if (accountChanged || previous.localEnvironmentId !== next.localEnvironmentId) {
      forgetAll();
    } else if (previous.machines !== next.machines) {
      const current = new Map(next.machines.map((machine) => [machine.environmentId, machine]));
      for (const machine of previous.machines) {
        const updated = current.get(machine.environmentId);
        if (!updated || (machine.effectiveRole === "owner" && updated.effectiveRole !== "owner")) {
          forget(machine.environmentId);
          // A retained surface can outlive its grant by one render. Do not retry under that grant.
          askedUnder.set(machine.environmentId, next);
        }
      }
    }
    previous = next;
    if (!accountChanged) retryWaitingMachines();
  });
  uninstall.push(unsubscribeTasks, unsubscribeSetting, unsubscribeWorkspace);
  // Machines whose tasks were asked for before this module loaded.
  retryWaitingMachines();
}

/**
 * The workspace state each machine's copy was last asked for under. Main can
 * answer nothing while its workspace is still starting (the machine not yet in
 * the catalog, the local machine's catalog id not yet known), so a machine is
 * asked again once the workspace state changed, until a read or a copy shows.
 */
const askedUnder = new Map<EnvironmentId, object>();
function hydrateOnce(environmentId: EnvironmentId): void {
  const workspace = readDesktopWorkspaceState();
  if (askedUnder.get(environmentId) === workspace) return;
  askedUnder.set(environmentId, workspace);
  void hydrateDesktopTaskList(environmentId).catch(() => undefined);
}
/** Asks again for every machine still waiting for its first read and without a copy shown. */
function retryWaitingMachines(): void {
  for (const [id, environment] of Object.entries(tasksStore?.getState().byEnvironment ?? {})) {
    const environmentId = id as EnvironmentId;
    if (environment.readAt === null) hydrateOnce(environmentId);
  }
}

/**
 * Shows a machine's saved copy while nothing was read from it in this session
 * (before its first read lands, or while it is offline). A live read wins.
 */
export function hydrateDesktopTaskList(environmentId: EnvironmentId): Promise<void> {
  const pending = reads.get(environmentId);
  if (pending) return pending;
  const read = bridge()?.getDesktopTaskList;
  const store = tasksStore;
  if (!read || !store || (environmentOf(environmentId)?.readAt ?? null) !== null)
    return Promise.resolve();
  const promise: Promise<void> = whenSettingKnown()
    .then(async (enabled) => {
      if (!enabled || reads.get(environmentId) !== promise) return;
      const target = machineIdFor(environmentId);
      const raw = await read(target).catch(() => null);
      if (
        reads.get(environmentId) !== promise ||
        readDesktopThreadContentCacheEnabled() !== true ||
        target !== machineIdFor(environmentId)
      )
        return;
      const saved = decodeSavedTaskList(raw);
      if (saved !== null) applySavedTaskList(store, environmentId, saved);
    })
    .finally(() => {
      if (reads.get(environmentId) === promise) reads.delete(environmentId);
    });
  reads.set(environmentId, promise);
  return promise;
}

/** Forgets the module's state (tests). */
export function resetDesktopTaskListCacheForTests(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  writtenFrom.clear();
  reads.clear();
  askedUnder.clear();
  for (const stop of uninstall.splice(0)) stop();
  installed = false;
  tasksStore = null;
}
