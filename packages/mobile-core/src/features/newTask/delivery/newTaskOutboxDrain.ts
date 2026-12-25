import { appAtomRegistry, wsConnectionOpenedCountAtom } from "@ryco/client-runtime/rpc";
import type { KVService } from "@ryco/client-runtime/platform";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import { mobileHostedConnectionsStore } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";

import type { NewTaskLaunchDeps } from "./newTaskLaunch.ts";
import { isNewTaskThreadStarted } from "./newTaskLaunchRuntime.ts";
import { newTaskLaunchStore } from "./newTaskLaunchStore.ts";
import {
  createNewTaskOutboxPersistence,
  drainNewTaskOutbox,
  hasDrainableNewTaskLaunch,
} from "./newTaskOutbox.ts";

const DRAIN_DEBOUNCE_MS = 50;

export interface NewTaskOutboxDrainDeps {
  readonly kv: KVService;
  /** The message outbox's gate: the machine is connected and its shell snapshot is current. */
  readonly isEnvironmentReady: (environmentId: EnvironmentId) => boolean;
  readonly launchDeps: (environmentId: EnvironmentId) => NewTaskLaunchDeps;
}

/**
 * Load the New Task outbox, then start queued tasks whenever a machine's
 * socket opens or the threads store changes (its live shell snapshot lands
 * after the socket opens, and only then is the machine ready). Returns the
 * stop.
 */
export function startNewTaskOutboxDrain(deps: NewTaskOutboxDrainDeps): () => void {
  const persistence = createNewTaskOutboxPersistence(deps.kv);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const drain = () => {
    if (disposed) return;
    drainNewTaskOutbox({
      isEnvironmentReady: deps.isEnvironmentReady,
      depsFor: deps.launchDeps,
      isThreadStarted: isNewTaskThreadStarted,
    });
  };
  // The store changes every frame while a reply streams; with no launch waiting there is nothing
  // to start, and the first change after one is queued schedules the drain.
  const schedule = () => {
    if (timer !== null || !hasDrainableNewTaskLaunch()) return;
    timer = setTimeout(() => {
      timer = null;
      drain();
    }, DRAIN_DEBOUNCE_MS);
  };
  void persistence.hydrate().then(drain);
  const unsubscribers = [
    // One queued just as its machine came back, or let go by a New Task screen that held it.
    newTaskLaunchStore.subscribe(schedule),
    useStore.subscribe(schedule),
    appAtomRegistry.subscribe(wsConnectionOpenedCountAtom, schedule),
    // A Hub machine's session is ready only after its shell arrived.
    mobileHostedConnectionsStore.subscribe(schedule),
  ];
  return () => {
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    for (const unsubscribe of unsubscribers) unsubscribe();
    persistence.dispose();
  };
}
