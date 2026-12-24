import { type ThreadFilesArrival as Arrival } from "@ryco/mobile-core/features/composer/model/filesArrival";
import { create } from "zustand";

// Keep the move's code out of the thread screen. A move started on this phone
// opens its destination as soon as the shell is ready, before the activities
// that tell every device about the transfer have necessarily arrived.
export const useLocalThreadArrivals = create<Readonly<Record<string, Arrival>>>(() => ({}));

export function beginLocalThreadArrival(threadKey: string, machineLabel: string): () => void {
  const entry = { machineLabel };
  useLocalThreadArrivals.setState({ [threadKey]: entry });
  return () => {
    useLocalThreadArrivals.setState((current) => {
      if (current[threadKey] !== entry) return current;
      const { [threadKey]: _done, ...rest } = current;
      return rest;
    }, true);
  };
}

export { threadFilesArrivalNotice } from "@ryco/mobile-core/features/composer/model/filesArrival";
