import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually, settle } from "./support/eventually.ts";
import { createFakePhoneAlerts } from "./support/fakeHost.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

/** Background alerts over a Hub and its machines (`docs/push-alerts.md`). */

const PUSH = { topic: "dev.ryco.app.native", environment: "sandbox" } as const;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

type Launch = NonNullable<Parameters<typeof launchPhone>[1]>;

async function world(options: Partial<Parameters<typeof createPhoneHub>[0]> = {}) {
  const hub = await createPhoneHub({ nodes: 2, pushTopics: [PUSH.topic], ...options });
  cleanups.push(hub.dispose);
  const launch = async (launchOptions: Launch = {}) => {
    const phone = await launchPhone(hub, { push: PUSH, ...launchOptions });
    cleanups.push(phone.dispose);
    return phone;
  };
  return {
    hub,
    launch,
    /** Signed in, with every alert turned on and the machines told about this phone. */
    registered: async () => {
      const phone = await launch();
      await phone.signIn();
      await phone.run("notifications.setOption", { id: "thread-alerts", isOn: true });
      await phone.run("notifications.setOption", { id: "background", isOn: true });
      await eventually(() => {
        expect(hub.push.registration).not.toBeNull();
        expect(hub.push.devices.size).toBe(2);
      });
      return phone;
    },
  };
}

describe("push registration", () => {
  it("tells the Hub the token, topic and environment, and each machine the key", async () => {
    const { hub, registered } = await world();
    const phone = await registered();
    expect(hub.push.registration).toEqual({
      platform: "ios",
      token: phone.alerts.token,
      topic: "dev.ryco.app.native",
      environment: "sandbox",
    });
    const { key } = phone.alerts;
    expect([...hub.push.devices.values()].map(({ publicKey }) => publicKey)).toEqual([
      key?.publicKey,
      key?.publicKey,
    ]);
    expect(key?.enrollmentId).toMatch(/\S/u);
  });

  it("asks for nothing until it is turned on", async () => {
    const { hub, launch } = await world();
    const phone = await launch();
    await phone.signIn();
    await eventually(() => expect(phone.account()).toBe("authenticated"));
    await settle();
    expect(phone.alerts.key).toBeNull();
    expect(hub.requests.filter((request) => request.includes("/push/"))).toEqual([]);
  });

  it("registers nothing with a Hub that cannot send to this build", async () => {
    const { hub, launch } = await world({ pushTopics: ["dev.ryco.app"] });
    const phone = await launch();
    await phone.signIn();
    await phone.run("notifications.setOption", { id: "thread-alerts", isOn: true });
    await phone.run("notifications.setOption", { id: "background", isOn: true });
    await eventually(() => expect(hub.requests).toContain("GET /api/native/push/capability"));
    await settle();
    expect(hub.push.registration).toBeNull();
    expect(phone.alerts.key).toBeNull();
  });

  it("follows a new device token", async () => {
    const { hub, registered } = await world();
    const phone = await registered();
    phone.alerts.token = "b2".repeat(32);
    phone.signal("device-token-changed", {});
    await eventually(() => expect(hub.push.registration?.token).toBe("b2".repeat(32)));
  });

  it("tells each machine which kinds are wanted, and takes it all back when turned off", async () => {
    const { hub, registered } = await world();
    const phone = await registered();
    await phone.run("notifications.setOption", { id: "completed", isOn: false });
    await eventually(() => {
      for (const { kinds } of hub.push.devices.values()) expect(kinds).not.toContain("completed");
    });
    await phone.run("notifications.setOption", { id: "background", isOn: false });
    await eventually(() => {
      expect(hub.push.registration).toBeNull();
      expect(hub.push.devices.size).toBe(0);
      expect(phone.alerts.key).toBeNull();
    });
  });

  it("registers a machine that comes online later", async () => {
    const { hub, launch } = await world();
    hub.setOnline(1, false);
    const phone = await launch();
    await phone.signIn();
    await phone.run("notifications.setOption", { id: "thread-alerts", isOn: true });
    await phone.run("notifications.setOption", { id: "background", isOn: true });
    await eventually(() => expect([...hub.push.devices.keys()]).toEqual([0]));
    hub.setOnline(1, true);
    await phone.run("hub.refreshMachines", {});
    await eventually(() => expect(hub.push.devices.size).toBe(2));
  });

  it("deletes the key on sign-out, and the next sign-in makes a new one", async () => {
    const { hub, registered } = await world();
    const phone = await registered();
    const first = phone.alerts.key?.publicKey;
    await phone.run("hub.signOut", {});
    await eventually(() => expect(phone.alerts.key).toBeNull());
    await phone.signIn();
    await eventually(() => {
      expect(phone.alerts.key).not.toBeNull();
      expect(phone.alerts.key?.publicKey).not.toBe(first);
      expect([...hub.push.devices.values()].map(({ publicKey }) => publicKey)).toEqual([
        phone.alerts.key?.publicKey,
        phone.alerts.key?.publicKey,
      ]);
    });
  });

  it("keeps the key across a launch, and never adopts one of an earlier installation", async () => {
    const { launch, registered } = await world();
    const { dispose, storage, secrets, deviceSecrets, deviceKey, clientCache, alerts } =
      await registered();
    const kept = alerts.key?.publicKey;
    dispose();
    const saved = { secrets, deviceSecrets, deviceKey, clientCache, alerts };
    const again = await launch({ ...saved, storage });
    await eventually(() => expect(again.account()).toBe("authenticated"));
    await settle();
    expect(alerts.key?.publicKey).toBe(kept);
    again.dispose();
    // Reinstalled: the keychain is still there, what the app stored is not.
    await launch({ alerts });
    await eventually(() => expect(alerts.key).toBeNull());
  });
});

describe("a build without push", () => {
  it("reads no token and makes no key", async () => {
    const { hub, launch } = await world();
    const alerts = createFakePhoneAlerts();
    const phone = await launch({ push: null, alerts });
    await phone.signIn();
    await phone.run("notifications.setOption", { id: "thread-alerts", isOn: true });
    await phone.run("notifications.setOption", { id: "background", isOn: true });
    await eventually(() => expect(phone.account()).toBe("authenticated"));
    await settle();
    expect(alerts.key).toBeNull();
    expect(hub.push.registration).toBeNull();
  });
});

describe("what was tapped before a sign-out", () => {
  it("never runs in the next session", async () => {
    const { hub, launch } = await world({ role: "owner" });
    const phone = await launch();
    await phone.signIn();
    await eventually(() => expect(phone.chatsOf(hub.environmentIds[0]!)).not.toEqual([]));
    const reply = (responseId: string, threadId: string) =>
      phone.run("notifications.respond", {
        environmentId: hub.environmentIds[0],
        threadId,
        responseId,
        actionId: "ryco.reply",
        text: "Go on",
        turnId: null,
        requestId: null,
        shown: { title: "", body: "", previewsAlways: true },
      });
    hub.setReachable(false);
    await reply("alert-1", "thread-0-0");
    await phone.run("hub.signOut", {});
    await eventually(() => expect(phone.account()).toBe("signed-out"));
    hub.setReachable(true);
    // Tapped while nobody is signed in: the link waits, the reply does not.
    expect(await reply("alert-2", "thread-0-1")).toMatchObject({
      value: { link: expect.stringContaining("thread-0-1") },
    });
    await phone.signIn();
    await eventually(() => expect(phone.account()).toBe("authenticated"));
    await settle();
    expect(hub.commands).toEqual([]);
  });
});

describe("the badge", () => {
  it("shows with alerts on, and goes with them and with the account", async () => {
    const { registered } = await world();
    const phone = await registered();
    await eventually(() => expect(phone.alerts.badge).not.toBeNull());
    phone.alerts.badge = 7;
    await phone.run("hub.signOut", {});
    await eventually(() => expect(phone.alerts.badge).toBe(0));
  });
});
