import type {
  DesktopNearbyAnswer,
  DesktopNearbyAsk,
  DesktopNearbyNetworkScan,
  DesktopNearbyTailscaleScan,
} from "@ryco/contracts/desktop-nearby-devices";
import {
  createNearbySide,
  matchesNearbyCommitment,
  nearbyCommitment,
  NEARBY_PATHS,
  type NearbyChannel,
  type NearbyReply,
  openNearbyChannel,
} from "@ryco/shared/nearbyAdding";
import type { NearbyAnnouncement } from "@ryco/shared/nearbyDiscovery";
import { describe, expect, it } from "vite-plus/test";

import { createNearbyDevices, type NearbyDevicesPorts } from "./nearbyDevices.ts";

const HUB = "https://hub.example.test";
const NETWORK = { address: "192.168.1.20", netmask: "255.255.255.0" };
const announcement: NearbyAnnouncement = {
  instanceId: "Zk3v0a1b2c3d4e5f6g7h8i",
  name: "Studio",
  kind: "server",
  version: "0.1.73",
  protocol: 1,
  port: 50_000,
};

/** A device that keeps to the protocol, with a person whose answer the test gives. */
function makeDevice() {
  const own = createNearbySide();
  const device = {
    channel: null as NearbyChannel | null,
    reply: { state: "asking" } as Record<string, unknown>,
    asked: [] as Array<{ address: string; port: number; path: string }>,
    cancelled: 0,
    silent: false,
    commitment: "",
    agree: (hubOrigin = HUB) => {
      device.reply = {
        state: "approving",
        sealed: device.channel!.seal(
          JSON.stringify({ hubOrigin, deviceCode: "WDJB-MJHT", fingerprint: "SHA256:abc" }),
        ),
      };
    },
    post: async (
      address: string,
      port: number,
      path: string,
      body: Readonly<Record<string, unknown>>,
    ): Promise<NearbyReply> => {
      if (device.silent) throw new Error("no answer");
      device.asked.push({ address, port, path });
      if (path === NEARBY_PATHS.start) {
        device.commitment = String(body["commitment"]);
        return {
          status: 200,
          body: { id: "request", key: own.key, commitment: nearbyCommitment("device", own) },
        };
      }
      if (path === NEARBY_PATHS.reveal) {
        const app = { key: String(body["key"]), nonce: String(body["nonce"]) };
        expect(matchesNearbyCommitment(device.commitment, "app", app)).toBe(true);
        device.channel = openNearbyChannel({ own, app, device: own });
        return { status: 200, body: { state: "asking", nonce: own.nonce } };
      }
      if (path === NEARBY_PATHS.cancel) {
        device.cancelled += 1;
        return { status: 200, body: {} };
      }
      return { status: 200, body: device.reply };
    },
  };
  return device;
}

function make(ports: Partial<NearbyDevicesPorts> = {}) {
  const device = makeDevice();
  let now = 0;
  const call = createNearbyDevices({
    hubOrigin: () => HUB,
    name: () => "MacBook Pro",
    readNetworks: () => [NETWORK],
    askEveryNetwork: async () => [{ announcement, address: "192.168.1.9" }],
    post: device.post,
    nowMs: () => now,
    pause: async (ms) => {
      now += ms;
    },
    ...ports,
  });
  return {
    device,
    scan: () => call({ method: "scanNetwork" }) as Promise<DesktopNearbyNetworkScan>,
    tailscale: () => call({ method: "scanTailscale" }) as Promise<DesktopNearbyTailscaleScan>,
    ask: (id = announcement.instanceId) => call({ method: "ask", id }) as Promise<DesktopNearbyAsk>,
    answer: () => call({ method: "answer" }) as Promise<DesktopNearbyAnswer>,
    cancel: () => call({ method: "cancel" }) as Promise<void>,
    call,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

describe("looking at the network", () => {
  it("shows what answered, and talks to nobody", async () => {
    const nearby = make();
    expect(await nearby.scan()).toEqual({
      state: "ready",
      devices: [
        {
          id: announcement.instanceId,
          name: "Studio",
          kind: "server",
          address: "192.168.1.9",
          version: "0.1.73",
          compatibility: "ready",
        },
      ],
    });
    expect(nearby.device.asked).toEqual([]);
  });

  it("says which side is behind, and does not ask such a device", async () => {
    const nearby = make({
      askEveryNetwork: async () => [
        { announcement: { ...announcement, protocol: 2 }, address: "192.168.1.9" },
      ],
    });
    expect((await nearby.scan()).devices[0]?.compatibility).toBe("app-too-old");
    expect((await nearby.ask()).ok).toBe(false);
    expect(nearby.device.asked).toEqual([]);
  });

  it("knows a computer without a local network", async () => {
    const nearby = make({ readNetworks: () => [], askEveryNetwork: async () => [] });
    expect(await nearby.scan()).toEqual({ state: "no-network", devices: [] });
  });
});

describe("asking a device", () => {
  it("shows the digits the device shows, and hands on its code after the person agreed", async () => {
    const { answer, ask, device, scan } = make();
    await scan();
    const asked = await ask();
    expect(asked).toEqual({ ok: true, code: device.channel!.code });
    const answered = answer();
    device.agree();
    expect(await answered).toEqual({
      ok: true,
      deviceCode: "WDJB-MJHT",
      fingerprint: "SHA256:abc",
    });
    expect(device.asked[0]).toEqual({
      address: "192.168.1.9",
      port: 50_000,
      path: NEARBY_PATHS.start,
    });
  });

  it("goes only to a device it was just shown", async () => {
    const found = [{ announcement, address: "192.168.1.9" }];
    const { ask, device, pass, scan } = make({ askEveryNetwork: async () => found.splice(0) });
    await scan();
    expect(await ask("192.168.1.1")).toEqual({ ok: false, failure: "unreachable" });
    expect((await ask()).ok).toBe(true);
    device.asked.length = 0;
    pass(60_000);
    await scan();
    expect(await ask()).toEqual({ ok: false, failure: "unreachable" });
    expect(device.asked.map(({ path }) => path)).toEqual([NEARBY_PATHS.cancel]);
  });

  it("adds no device that joins another Hub, and lets it go", async () => {
    const { answer, ask, device, scan } = make();
    await scan();
    await ask();
    device.agree("https://other.example.test");
    expect(await answer()).toEqual({ ok: false, failure: "other-hub" });
    expect(device.cancelled).toBe(1);
  });

  it("passes on a no, a silence and a device that went away", async () => {
    const { answer, ask, device, scan } = make();
    await scan();
    await ask();
    device.reply = { state: "declined" };
    expect(await answer()).toEqual({ ok: false, failure: "declined" });
    await ask();
    device.reply = { state: "asking" };
    expect(await answer()).toEqual({ ok: false, failure: "expired" });
    await ask();
    device.silent = true;
    expect(await answer()).toEqual({ ok: false, failure: "unreachable" });
  });

  it("ends when the person here leaves", async () => {
    const { answer, ask, cancel, device, scan } = make();
    await scan();
    await ask();
    const answered = answer();
    await cancel();
    expect(await answered).toEqual({ ok: false, failure: "cancelled" });
    expect(device.cancelled).toBe(1);
  });

  it("lets go of a device that answers after the person went on to another", async () => {
    const first = makeDevice();
    const second = makeDevice();
    let reached = false;
    let firstAnswers: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      firstAnswers = resolve;
    });
    const { answer, ask, cancel, scan } = make({
      askEveryNetwork: async () => [
        { announcement, address: "192.168.1.9" },
        { announcement: { ...announcement, instanceId: "other" }, address: "192.168.1.10" },
      ],
      post: async (address, port, path, body) => {
        if (address === "192.168.1.10") return second.post(address, port, path, body);
        if (path === NEARBY_PATHS.start) {
          reached = true;
          await slow;
        }
        return first.post(address, port, path, body);
      },
    });
    await scan();
    const asked = ask();
    await expect.poll(() => reached).toBe(true);
    await cancel();
    expect(await ask("other")).toMatchObject({ ok: true });
    firstAnswers();
    expect(await asked).toEqual({ ok: false, failure: "cancelled" });
    // The first one stops showing the request; the second one still has it.
    expect([first.cancelled, second.cancelled]).toEqual([1, 0]);
    second.agree();
    expect(await answer()).toMatchObject({ ok: true, deviceCode: "WDJB-MJHT" });
  });

  it("answers nothing but its own calls", async () => {
    const { call } = make();
    expect(() => call({ method: "ask", id: "a", address: "10.0.0.1" })).toThrow();
    expect(() => call({ method: "post" })).toThrow();
  });
});

describe("looking at Tailscale", () => {
  it("asks only the computers that are there what runs on them", async () => {
    const asked: string[] = [];
    const nearby = make({
      readTailscale: async () => ({
        state: "running",
        devices: [
          {
            id: "n1",
            name: "studio",
            magicDnsName: "studio.tail1234.ts.net",
            address: "100.101.1.2",
            os: "linux",
            online: true,
          },
          {
            id: "n2",
            name: "atelier",
            magicDnsName: null,
            address: "100.101.1.3",
            os: "windows",
            online: false,
          },
        ],
      }),
      readRyco: async (device) => {
        asked.push(device.name);
        return { environmentId: "env_1", label: "Studio", version: "0.1.73" };
      },
    });
    const { devices } = await nearby.tailscale();
    expect(asked).toEqual(["studio"]);
    expect(devices.map(({ host, ryco }) => ({ host, version: ryco?.version ?? null }))).toEqual([
      { host: "studio.tail1234.ts.net", version: "0.1.73" },
      { host: "100.101.1.3", version: null },
    ]);
  });

  it("tells Tailscale switched off from no Tailscale", async () => {
    const stopped = make({ readTailscale: async () => ({ state: "stopped" }) });
    expect(await stopped.tailscale()).toEqual({ state: "stopped", devices: [] });
  });
});
