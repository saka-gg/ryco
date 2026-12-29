import type { ThreadFilesArrival } from "./model/filesArrival.ts";

/**
 * The chats this phone moved to another machine whose files are still on their way. Each opens
 * before the activities that tell every device about the transfer have arrived.
 */
export function createLocalArrivals() {
  const arrivals = new Map<string, ThreadFilesArrival>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    read: (threadKey: string): ThreadFilesArrival | undefined => arrivals.get(threadKey),
    begin: (threadKey: string, machineLabel: string): (() => void) => {
      const arrival = { machineLabel };
      arrivals.set(threadKey, arrival);
      notify();
      return () => {
        if (arrivals.get(threadKey) !== arrival) return;
        arrivals.delete(threadKey);
        notify();
      };
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
