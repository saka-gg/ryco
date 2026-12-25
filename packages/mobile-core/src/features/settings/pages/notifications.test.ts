import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { openAlertSettings } from "../../../../test/support/alertSettings.ts";
import { settle } from "../../../../test/support/eventually.ts";
import {
  createFakePhoneAlerts,
  startFakeHost,
  type FakeHostOptions,
} from "../../../../test/support/fakeHost.ts";

let stop = () => {};
beforeEach(() => vi.resetModules());
afterEach(() => stop());

/** The page on a phone that can receive no push. */
function launch(options: FakeHostOptions = {}) {
  const phone = startFakeHost(options);
  stop = phone.dispose;
  return { ...phone, ...openAlertSettings(phone) };
}

const asked = (granted: boolean) => {
  const alerts = createFakePhoneAlerts();
  alerts.granted = false;
  alerts.ask = vi.fn(async () => granted);
  return alerts;
};

describe("the notifications page", () => {
  it("starts with the alerts off beside the Lock Screen's switch, and asks for nothing", async () => {
    const alerts = asked(true);
    const phone = launch({ alerts });
    await phone.until(() => expect(phone.sections()).toHaveLength(2));
    expect(phone.sections()[1]).toMatchObject({
      id: "lock-screen",
      rows: [{ id: "live-activity" }],
    });
    expect(phone.sections()[0]?.rows).toMatchObject([
      { id: "thread-alerts", label: "Thread alerts", isEnabled: true, control: { isOn: false } },
    ]);
    expect(alerts.ask).not.toHaveBeenCalled();
    expect(alerts.key).toBeNull();
  });

  it("asks for the permission when alerts are turned on, then shows the rest", async () => {
    const alerts = asked(true);
    const phone = launch({ alerts });
    await phone.set("thread-alerts", true);
    expect(alerts.ask).toHaveBeenCalledOnce();
    await phone.until(() => {
      expect(phone.isOn("thread-alerts")).toBe(true);
      expect(phone.sections()[1]?.rows.map(({ id }) => [id, phone.isOn(id)])).toEqual([
        ["approval", true],
        ["input", true],
        ["plan-ready", true],
        ["completed", true],
        ["failed", true],
        ["stopped", true],
      ]);
    });
    expect(phone.row("background")).toMatchObject({
      control: { isOn: false },
      isEnabled: false,
      detail: "Not in this build.",
    });
  });

  it("stays off and leads to the system's settings when the permission is refused", async () => {
    const alerts = asked(false);
    const phone = launch({ alerts });
    await phone.set("thread-alerts", true);
    await phone.until(() => {
      expect(phone.isOn("thread-alerts")).toBe(false);
      expect(phone.row("system-settings")).toMatchObject({
        label: "Open iOS Settings",
        control: { kind: "open", target: { kind: "system-notifications" } },
      });
    });
    // Allowed there, and back in the app.
    alerts.granted = true;
    phone.signal("app-phase", { phase: "background" });
    phone.signal("app-phase", { phase: "active" });
    await phone.until(() => expect(phone.row("system-settings")).toBeUndefined());
  });

  it("lets a switch turned off again win over a late permission", async () => {
    const alerts = asked(true);
    let allow = (_granted: boolean) => {};
    alerts.ask = () =>
      new Promise((resolve) => {
        allow = resolve;
      });
    const phone = launch({ alerts });
    const turnedOn = phone.set("thread-alerts", true);
    await phone.until(() => expect(phone.isOn("thread-alerts")).toBe(true));
    await phone.set("thread-alerts", false);
    await phone.until(() => expect(phone.isOn("thread-alerts")).toBe(false));
    allow(true);
    await turnedOn;
    await settle();
    expect(phone.isOn("thread-alerts")).toBe(false);
  });

  it("keeps the kinds and the sound under the Expo app's names", async () => {
    const phone = launch();
    await phone.set("thread-alerts", true);
    await phone.set("sound", true);
    await phone.set("completed", false);
    await phone.until(() => expect(phone.isOn("completed")).toBe(false));
    await vi.waitFor(() =>
      expect(JSON.stringify([...phone.storage.values()])).toMatch(
        /threadAlerts\\":true.*mutedAlertKinds\\":\[\\"completed/u,
      ),
    );
  });
});
