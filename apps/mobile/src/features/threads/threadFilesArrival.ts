import { threadFilesArriving } from "@ryco/shared/threadFork";
import { create } from "zustand";

type Arrival = { readonly machineLabel: string };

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

/** A notice also blocks Send. The shared thread activities take over at live detail. */
export function threadFilesArrivalNotice(
  activities: Parameters<typeof threadFilesArriving>[0] | undefined,
  liveDetailLoaded: boolean,
  local: Arrival | undefined,
): string | null {
  const arriving =
    (activities && threadFilesArriving(activities)) ?? (liveDetailLoaded ? null : local);
  if (!arriving) return null;
  const next = local
    ? "If the transfer fails, you’ll return to the original thread with your draft."
    : "You can keep typing while you wait.";
  return `Files still arriving from ${arriving.machineLabel}. Send will be available when they’re here. ${next}`;
}
