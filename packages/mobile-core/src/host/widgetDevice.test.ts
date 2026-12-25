import { describe, expect, it, vi } from "vite-plus/test";

import { createWidgetDevice } from "./widgetDevice.ts";

type Services = Parameters<typeof createWidgetDevice>[0];

function setup() {
  const widgets = {
    installed: vi.fn(async () => ({ kinds: ["agent-activity"] })),
    writeTimeline: vi.fn(async () => ({})),
    clear: vi.fn(async () => ({})),
  };
  const activity = {
    list: vi.fn(async () => ({ cards: [{ activityId: "a", updatedAt: 5, staleAt: null }] })),
    start: vi.fn(async () => ({ activityId: "a" })),
    update: vi.fn(async () => ({})),
    end: vi.fn(async () => ({})),
    dismissAll: vi.fn(async () => ({})),
  };
  return {
    widgets,
    activity,
    ...createWidgetDevice({ widgets, "live-activity": activity } as unknown as Services),
  };
}

describe("createWidgetDevice", () => {
  it("does not know the permission before the host says it", () => {
    const { device, receive } = setup();
    expect(device.readPermission()).toBeNull();
    expect(device.activitiesEnabled()).toBe(false);
    expect(receive("live-activity-permission", { allowed: true })).toBe(true);
    expect(device.activitiesEnabled()).toBe(true);
  });

  it("hands the tokens that came before to who listens later, without those of ended cards", () => {
    const { device, receive } = setup();
    receive("live-activity-token", { activityId: "a", token: "aa" });
    receive("live-activity-token", { activityId: "b", token: "bb" });
    receive("live-activity-token", { activityId: "a", token: null });
    receive("live-activity-start-token", { token: "cc" });
    const heard = vi.fn();
    const heardStart = vi.fn();
    const listening = device.addListener!("onAgentActivityPushToken", heard);
    device.addListener!("onAgentActivityPushToStartToken", heardStart);
    expect(heard.mock.calls).toEqual([[{ id: "b", token: "bb" }]]);
    expect(heardStart.mock.calls).toEqual([[{ token: "cc" }]]);
    receive("live-activity-token", { activityId: "b", token: null });
    expect(heard).toHaveBeenLastCalledWith({ id: "b", token: "" });
    listening.remove();
    receive("live-activity-token", { activityId: "c", token: "dd" });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("leaves the other signals to others", () => {
    expect(setup().receive("app-phase", { phase: "active" })).toBe(false);
  });

  it("names a card as the runtime does and clears every kind at once", async () => {
    const { device, widgets, activity } = setup();
    expect(await device.listAgentActivities()).toEqual([{ id: "a", updatedAt: 5 }]);
    await device.endAgentActivity("a", null, null);
    expect(activity.end).toHaveBeenCalledWith({ activityId: "a", state: null, dismissAt: null });
    await device.clearAll();
    expect(widgets.clear).toHaveBeenCalledWith({ kind: null });
  });
});
