import { appAtomRegistry, wsConnectionOpenedCountAtom } from "@ryco/client-runtime/rpc";
import { mobileHostedConnectionsStore } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";

import { mobileKV } from "../../platform/kv";
import { useStore } from "../../state/threadsRuntime";
import { readThreadOutboxEnvironment } from "../../state/use-thread-outbox-drain";
import { createNewTaskLaunchDeps, isNewTaskThreadStarted } from "./newTaskLaunchRuntime";
import {
  createNewTaskOutboxPersistence,
  drainNewTaskOutbox,
  hasDrainableNewTaskLaunch,
} from "./newTaskOutbox";

const DRAIN_DEBOUNCE_MS = 50;

/**
 * Load the New Task outbox, then start queued tasks whenever a machine's
 * socket opens or the threads store changes (its live shell snapshot lands
 * after the socket opens, and only then is the machine ready). Returns the
 * stop. Loaded after launch by `useNewTaskOutboxDrain`.
 */
export function startNewTaskOutboxDrain(): () => void {
  const persistence = createNewTaskOutboxPersistence(mobileKV);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const drain = () => {
    if (disposed) return;
    drainNewTaskOutbox({
      isEnvironmentReady: (environmentId) =>
        readThreadOutboxEnvironment(environmentId).mutationReady,
      depsFor: createNewTaskLaunchDeps,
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
