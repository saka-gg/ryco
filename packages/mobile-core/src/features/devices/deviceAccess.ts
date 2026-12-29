import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { ensureDeviceRuntime, useDeviceStateStore } from "@ryco/client-runtime/state/device";
import type { DevicePlatformAvailability, EnvironmentId, ThreadId } from "@ryco/contracts";

import { subscribeAll } from "../../bridge/source.ts";
import type { ThreadMachine } from "../../remoteScreens/threadMachine.ts";

/**
 * Reads already made, by machine, chat and connection generation. Reading a chat's device state
 * lists the machine's simulators, so a chat is read once per connection, and not at all on a
 * machine that said it has no device support; later changes arrive on the event stream.
 */
const readThreads = new Set<string>();
const unsupportedEnvironments = new Set<string>();
const readKey = (environmentId: EnvironmentId, generation: number, threadId?: ThreadId) =>
  JSON.stringify([environmentId, generation, threadId ?? null]);

/** The devices of a chat's machine, kept current while something listens. */
export function createDeviceAccess(machine: ThreadMachine) {
  const { environmentId, threadId } = machine;
  const threadKey = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const environmentState = () => useDeviceStateStore.getState().environmentById[environmentId];
  const api = () => machine.client()?.device ?? null;

  /** Not asked for again from here: a chat that streams would ask with every word. */
  let failedKey: string | null = null;

  const readOnce = () => {
    const generation = environmentState()?.generation;
    const device = api();
    if (device === null || generation === undefined) return;
    const key = readKey(environmentId, generation, threadId);
    if (
      key === failedKey ||
      readThreads.has(key) ||
      unsupportedEnvironments.has(readKey(environmentId, generation))
    ) {
      return;
    }
    readThreads.add(key);
    void device.getThreadState({ threadId }).then(
      (snapshot) => {
        if (snapshot.availability.kind === "unsupported-platform") {
          unsupportedEnvironments.add(readKey(environmentId, generation));
        }
        useDeviceStateStore.getState().applyThreadSnapshot(environmentId, generation, snapshot);
      },
      // The next connection, or the next surface, tries again.
      () => {
        failedKey = key;
        readThreads.delete(key);
      },
    );
  };

  return {
    api,
    environmentState,
    threadState: () => useDeviceStateStore.getState().threadByKey[threadKey] ?? null,
    /** Everything the machine can run. Throws what the machine answered. */
    refresh: async (): Promise<ReadonlyArray<DevicePlatformAvailability> | undefined> => {
      const generation = environmentState()?.generation;
      const device = api();
      if (device === null || generation === undefined) return undefined;
      const [listing, snapshot] = await Promise.all([
        device.list({ includeShutdown: true }),
        device.getThreadState({ threadId }),
      ]);
      const store = useDeviceStateStore.getState();
      store.applyInventory(environmentId, generation, listing.devices, listing.availability);
      store.applyThreadSnapshot(environmentId, generation, snapshot);
      return listing.platforms;
    },
    /** Shows a state an action returned. */
    apply: (
      snapshot: Parameters<
        ReturnType<typeof useDeviceStateStore.getState>["applyThreadSnapshot"]
      >[2],
    ) => {
      const generation = environmentState()?.generation;
      if (generation === undefined) return;
      useDeviceStateStore.getState().applyThreadSnapshot(environmentId, generation, snapshot);
    },
    subscribe: (listener: () => void) => {
      const changed = () => {
        readOnce();
        listener();
      };
      const stop = subscribeAll(
        [
          () => ensureDeviceRuntime(environmentId),
          machine.subscribe,
          (each) => useDeviceStateStore.subscribe(each),
        ],
        changed,
      );
      readOnce();
      return stop;
    },
  };
}

export type DeviceAccess = ReturnType<typeof createDeviceAccess>;
