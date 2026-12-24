import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createFakePhoneAlerts,
  startFakeHost,
  type FakeHostOptions,
} from "../../../test/support/fakeHost.ts";
import { settle } from "../../../test/support/eventually.ts";
import type { notificationsContract } from "./contract.ts";

type Settings = (typeof notificationsContract)["topics"]["settings"];
const CHAT = { environmentId: "environment-1", threadId: "thread-1" };

let stop = () => {};
beforeEach(() => vi.resetModules());
afterEach(() => stop());

/** The settings screen of a phone that can receive no push. */
function launch(options: FakeHostOptions = {}) {
  const phone = startFakeHost(options);
  stop = phone.dispose;
  const settings = phone.subscribe("notifications.settings", {});
  const sections = () => phone.value<Settings>(settings).lists.sections;
  return {
    ...phone,
    sections,
    openSettingsLabel: () => phone.value<Settings>(settings).state.openSettingsLabel,
    row: (id: string) =>
      sections()
        .flatMap(({ rows }) => rows)
        .find((row) => row.id === id),
    set: (id: string, isOn: boolean) => phone.run("notifications.setOption", { id, isOn }),
  };
}

const asked = (granted: boolean) => {
  const alerts = createFakePhoneAlerts();
  alerts.granted = false;
  alerts.ask = vi.fn(async () => granted);
  return alerts;
};

describe("the settings screen", () => {
  it("starts with one switch, off, and asks for nothing", async () => {
    const alerts = asked(true);
    const phone = launch({ alerts });
    await phone.until(() => expect(phone.sections()).toHaveLength(1));
    expect(phone.sections()[0]?.rows).toMatchObject([
      { id: "thread-alerts", title: "Thread alerts", isOn: false, enabled: true },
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
      expect(phone.row("thread-alerts")).toMatchObject({ isOn: true });
      expect(phone.sections()[1]?.rows.map(({ id, isOn }) => [id, isOn])).toEqual([
        ["approval", true],
        ["input", true],
        ["plan-ready", true],
        ["completed", true],
        ["failed", true],
        ["stopped", true],
      ]);
    });
    expect(phone.row("background")).toMatchObject({
      isOn: false,
      enabled: false,
      detail: "Not in this build.",
    });
  });

  it("stays off and leads to the system's settings when the permission is refused", async () => {
    const alerts = asked(false);
    const phone = launch({ alerts });
    await phone.set("thread-alerts", true);
    await phone.until(() => {
      expect(phone.row("thread-alerts")).toMatchObject({ isOn: false });
      expect(phone.openSettingsLabel()).toBe("Open iOS Settings");
    });
    // Allowed there, and back in the app.
    alerts.granted = true;
    phone.signal("app-phase", { phase: "background" });
    phone.signal("app-phase", { phase: "active" });
    await phone.until(() => expect(phone.openSettingsLabel()).toBeNull());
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
    await phone.until(() => expect(phone.row("thread-alerts")?.isOn).toBe(true));
    await phone.set("thread-alerts", false);
    await phone.until(() => expect(phone.row("thread-alerts")?.isOn).toBe(false));
    allow(true);
    await turnedOn;
    await settle();
    expect(phone.row("thread-alerts")?.isOn).toBe(false);
  });

  it("keeps the kinds and the sound under the Expo app's names", async () => {
    const phone = launch();
    await phone.set("thread-alerts", true);
    await phone.set("sound", true);
    await phone.set("completed", false);
    await phone.until(() => expect(phone.row("completed")?.isOn).toBe(false));
    await vi.waitFor(() =>
      expect(JSON.stringify([...phone.storage.values()])).toMatch(
        /threadAlerts\\":true.*mutedAlertKinds\\":\[\\"completed/u,
      ),
    );
  });
});

describe("an alert that arrives while the app is in front", () => {
  it("shows unless its chat is on screen", async () => {
    const phone = launch();
    const shows = async (threadId: string | null) => {
      const answer = await phone.run("notifications.presentation", {
        environmentId: threadId === null ? null : CHAT.environmentId,
        threadId,
        remote: true,
      });
      return (answer as { readonly value: { readonly shows: boolean } }).value.shows;
    };
    await phone.run("notifications.showChat", { chat: CHAT });
    expect(await shows("thread-1")).toBe(false);
    expect(await shows("thread-2")).toBe(true);
    // A push that could not be opened names no chat.
    expect(await shows(null)).toBe(true);
    await phone.run("notifications.showChat", { chat: null });
    expect(await shows("thread-1")).toBe(true);
  });
});

describe("a tap on an alert", () => {
  const respond = async (phone: ReturnType<typeof launch>, fields: object = {}) => {
    const answer = await phone.run("notifications.respond", {
      ...CHAT,
      responseId: "alert-1",
      actionId: null,
      text: null,
      turnId: null,
      requestId: null,
      shown: { title: "", body: "", previewsAlways: true },
      ...fields,
    });
    return (answer as { readonly value: { readonly link: string | null } }).value.link;
  };

  it("leads to its chat, once", async () => {
    const phone = launch();
    expect(await respond(phone)).toBe("threads/environment-1/thread-1");
    expect(await respond(phone)).toBeNull();
    expect(await respond(phone, { responseId: "alert-2" })).toBe("threads/environment-1/thread-1");
  });

  it("does nothing for an alert that names no chat, or an action it does not know", async () => {
    const phone = launch();
    expect(await respond(phone, { environmentId: null, threadId: null })).toBeNull();
    expect(await respond(phone, { actionId: "ryco.other" })).toBeNull();
  });
});
