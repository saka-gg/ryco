import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";

/**
 * Takes out of the threads store what only came from this device's copy, once the copy is cleared.
 * Live synchronization keeps what it owns, but the saved bodies it shows go: a later capture would
 * otherwise write them back.
 */
export function evictCachedEnvironmentState(environmentId: EnvironmentId): void {
  const state = useStore.getState();
  const environmentState = state.environmentStateById[environmentId];
  if (environmentState?.hydratedFromCacheAt !== undefined) {
    state.removeEnvironmentState(environmentId);
    return;
  }
  const savedBodies = Object.keys(environmentState?.cachedMessageThreadIds ?? {});
  if (savedBodies.length > 0) {
    state.evictThreadBodies(
      savedBodies.map((threadId) => ({ environmentId, threadId: threadId as ThreadId })),
    );
  }
}
