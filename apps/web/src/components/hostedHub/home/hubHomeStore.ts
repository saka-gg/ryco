import type { EnvironmentId } from "@ryco/contracts";
import { create } from "zustand";

import { resetHubEntrancesForTests } from "../shell/HubMotion";

/**
 * What the home remembers between visits, in memory only: the device whose
 * projects and threads it shows, so Back from a thread returns to the same view.
 */
interface HubHomeStore {
  readonly openNodeId: string | null;
  /** A device settings asked home to show, by its environment: settings lists more than the Hub. */
  readonly requestedEnvironmentId: EnvironmentId | null;
  readonly setOpenNodeId: (nodeId: string | null) => void;
}

export const useHubHomeStore = create<HubHomeStore>((set) => ({
  openNodeId: null,
  requestedEnvironmentId: null,
  setOpenNodeId: (openNodeId) => set({ openNodeId, requestedEnvironmentId: null }),
}));

/** Home shows this device, once it is opened and lists it. */
export function openHomeDevice(environmentId: EnvironmentId): void {
  useHubHomeStore.setState({ requestedEnvironmentId: environmentId });
}

export function resetHubHomeForTests(): void {
  resetHubEntrancesForTests();
  useHubHomeStore.setState({ openNodeId: null, requestedEnvironmentId: null });
}
