import type { WidgetDevice } from "../../src/host/widgetDevice.ts";

/** A phone without widgets and without Live Activities. */
export function createFakeWidgetDevice(): WidgetDevice {
  const nothing = async () => undefined;
  return {
    activitiesEnabled: () => false,
    readPermission: () => false,
    subscribePermission: () => () => undefined,
    startAgentActivity: () => Promise.reject(new Error("No cards.")),
    updateAgentActivity: nothing,
    endAgentActivity: nothing,
    dismissAgentActivities: nothing,
    listAgentActivities: async () => [],
    readSurfaces: async () => ({ kinds: [], hidesPreviews: false }),
    writeTimeline: nothing,
    clear: nothing,
    clearAll: nothing,
  };
}
