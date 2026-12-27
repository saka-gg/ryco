import { create } from "zustand";

/**
 * What the home remembers between visits, in memory only: the device whose
 * projects and threads it shows, so Back from a thread returns to the same view.
 */
interface HubHomeStore {
  readonly openNodeId: string | null;
  readonly setOpenNodeId: (nodeId: string | null) => void;
}

export const useHubHomeStore = create<HubHomeStore>((set) => ({
  openNodeId: null,
  setOpenNodeId: (openNodeId) => set({ openNodeId }),
}));

let entrancePlayed = false;

/** Whether this visit plays the entrance: only the first one after a page load. */
export function takeHomeEntrance(): boolean {
  if (entrancePlayed) return false;
  entrancePlayed = true;
  return true;
}

export function resetHubHomeForTests(): void {
  entrancePlayed = false;
  useHubHomeStore.setState({ openNodeId: null });
}
