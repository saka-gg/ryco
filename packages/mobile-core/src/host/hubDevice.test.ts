import { describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../test/support/eventually.ts";
import { createHubDevice, type HubBuildConfig } from "./hubDevice.ts";
import { createHostInflater } from "./inflate.ts";
import { createHostServices } from "./services.ts";

const BUILD: HubBuildConfig = {
  hostedAppUrl: null,
  hub: { baseUrl: "https://hub.example.test", relyingParty: "hub.example.test" },
  variant: "production",
  appVersion: "1.0.0",
  buildNumber: "42",
  deviceLabel: "Test phone",
};

/** The device over a host that records every call and answers when a test does. */
function setUp() {
  const callService = vi.fn<(id: number, name: string, payload: string) => void>();
  const cancelService = vi.fn<(id: number) => void>();
  const { services, settle } = createHostServices({ callService, cancelService });
  return {
    device: createHubDevice(services, BUILD, null),
    cancelService,
    calls: () => callService.mock.calls.map(([, name]) => name),
    answer: (name: string, result: unknown) => {
      const call = callService.mock.calls.findLast((entry) => entry[1] === name);
      if (call === undefined) throw new Error(`${name} was not called.`);
      settle(call[0], { result });
    },
  };
}

describe("the sign-in page", () => {
  const URL = "https://hub.example.test/native/authorize/one";
  const CALLBACK = "ryco://hosted/complete";

  it("answers with the URL it ended on", async () => {
    const { device, answer } = setUp();
    const result = device.browser().open(URL, CALLBACK);
    answer("authorization-browser.open", { outcome: "success", url: `${CALLBACK}?code=1` });
    expect(await result).toEqual({ type: "success", url: `${CALLBACK}?code=1` });
  });

  it("is closed by an abort, without waiting for the host to say so", async () => {
    const { device, cancelService } = setUp();
    const controller = new AbortController();
    const result = device.browser().open(URL, CALLBACK, controller.signal);
    controller.abort();
    expect(await result).toEqual({ type: "cancel" });
    expect(cancelService).toHaveBeenCalledTimes(1);
  });

  it("never opens for an attempt that is already over", async () => {
    const { device, calls } = setUp();
    expect(await device.browser().open(URL, CALLBACK, AbortSignal.abort())).toEqual({
      type: "cancel",
    });
    expect(calls()).toEqual([]);
  });
});

describe("a passkey ceremony", () => {
  it("answers with the credential", async () => {
    const { device, answer } = setUp();
    const result = device.passkeys().get({ challenge: "one" });
    answer("passkeys.get", { response: '{"id":"credential"}', error: null });
    expect(await result).toEqual({ id: "credential" });
  });

  it("rejects with the host's code and nothing else", async () => {
    const { device, answer } = setUp();
    const result = device.passkeys().create({ challenge: "one" });
    answer("passkeys.create", { response: null, error: "UserCancelled" });
    await expect(result).rejects.toEqual({ error: "UserCancelled" });
  });
});

describe("a background stay", () => {
  it("gives the time back once, when the app returns", async () => {
    const { device, answer, cancelService } = setUp();
    const expire = vi.fn();
    const stay = device.beginBackgroundStay()?.(expire);
    stay?.end();
    stay?.end();
    answer("background-stay.hold", { end: "released" });
    await Promise.resolve();
    expect(cancelService).toHaveBeenCalledTimes(1);
    expect(expire).not.toHaveBeenCalled();
    expect(stay?.expiredByPlatform()).toBe(false);
  });

  it.each(["refused", "expired"])("ends the stay when iOS answers %s", async (end) => {
    const { device, answer } = setUp();
    const expire = vi.fn();
    const stay = device.beginBackgroundStay()?.(expire);
    answer("background-stay.hold", { end });
    await eventually(() => expect(expire).toHaveBeenCalledTimes(1));
    expect(stay?.expiredByPlatform()).toBe(true);
  });
});

it("reports a key outside secure hardware as no key", async () => {
  const { device, answer } = setUp();
  const key = device.deviceKey().ensureKey();
  answer("device-key.describe", { publicKey: "BA==", hardwareBacked: false });
  expect((await key).backing).toBe("unavailable");
});

it("has no Hub in a build without one", () => {
  const { services } = createHostServices({ callService: vi.fn(), cancelService: vi.fn() });
  expect(createHubDevice(services, { ...BUILD, hub: null }, null).build().hosted).toBeNull();
});

it("knows which build of its version it is", () => {
  expect(setUp().device.build()).toMatchObject({ appVersion: "1.0.0", buildNumber: "42" });
});

it("matches each inflated payload with its request", async () => {
  const inflateStart = vi.fn<(id: number, body: Uint8Array, limit: number) => void>();
  const { inflateRaw, callbacks } = createHostInflater({ inflateStart });
  const first = inflateRaw(Uint8Array.of(1), 10);
  const second = inflateRaw(Uint8Array.of(2), 10);
  const [one, two] = inflateStart.mock.calls.map(([id]) => id);
  callbacks.inflateFailed(two!, "Too large.");
  callbacks.inflated(one!, Uint8Array.of(7).buffer);
  callbacks.inflated(one!, Uint8Array.of(8).buffer);
  expect(await first).toEqual(Uint8Array.of(7));
  await expect(second).rejects.toThrow("Too large.");
});
