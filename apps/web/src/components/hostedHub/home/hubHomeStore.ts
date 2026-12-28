import { create } from "zustand";

import { resetHubEntrancesForTests } from "../shell/HubMotion";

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

export function resetHubHomeForTests(): void {
  resetHubEntrancesForTests();
  useHubHomeStore.setState({ openNodeId: null });
}
