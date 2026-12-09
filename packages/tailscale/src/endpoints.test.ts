import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  makeCachedTailscaleStatusReader,
  resolveTailscaleAdvertisedEndpoints,
} from "./endpoints.ts";
import type { TailscaleStatus } from "./tailscale.ts";

const status: TailscaleStatus = {
  magicDnsName: "box.tail.ts.net",
  tailnetIpv4Addresses: [],
  tailnetAddresses: [],
};

describe("makeCachedTailscaleStatusReader", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks again after five seconds when there was no status", async () => {
    const read = vi.fn().mockResolvedValue(null);
    const cached = makeCachedTailscaleStatusReader(read);

    await cached();
    await cached();
    expect(read).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5_001);
    await cached();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps a real status for a minute", async () => {
    const read = vi.fn().mockResolvedValue(status);
    const cached = makeCachedTailscaleStatusReader(read);

    await cached();
    vi.advanceTimersByTime(5_001);
    await cached();
    expect(read).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(55_000);
    await cached();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("asks again after five seconds when the read failed", async () => {
    const read = vi.fn().mockRejectedValue(new Error("spawn failed"));
    const cached = makeCachedTailscaleStatusReader(read);

    await expect(cached()).rejects.toThrow("spawn failed");
    await expect(cached()).rejects.toThrow("spawn failed");
    expect(read).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5_001);
    await expect(cached()).rejects.toThrow("spawn failed");
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("resolveTailscaleAdvertisedEndpoints", () => {
  it("resolves Tailscale endpoints as add-on advertised endpoints", async () => {
    await expect(
      resolveTailscaleAdvertisedEndpoints({
        port: 3773,
        networkInterfaces: {
          tailscale0: [
            {
              address: "100.100.100.100",
              family: "IPv4",
              internal: false,
              netmask: "255.192.0.0",
              cidr: "100.100.100.100/10",
              mac: "00:00:00:00:00:00",
            },
          ],
        },
        statusJson: JSON.stringify({ Self: { DNSName: "desktop.tail.ts.net." } }),
      }),
    ).resolves.toEqual([
      {
        id: "tailscale-ip:http://100.100.100.100:3773",
        label: "Tailscale IP",
        provider: {
          id: "tailscale",
          label: "Tailscale",
          kind: "private-network",
          isAddon: true,
        },
        httpBaseUrl: "http://100.100.100.100:3773/",
        wsBaseUrl: "ws://100.100.100.100:3773/",
        reachability: "private-network",
        compatibility: {
          hostedHttpsApp: "mixed-content-blocked",
          desktopApp: "compatible",
        },
        source: "desktop-addon",
        status: "available",
        description: "Reachable from devices on the same Tailnet.",
      },
      {
        id: "tailscale-magicdns:https://desktop.tail.ts.net/",
        label: "Tailscale HTTPS",
        provider: {
          id: "tailscale",
          label: "Tailscale",
          kind: "private-network",
          isAddon: true,
        },
        httpBaseUrl: "https://desktop.tail.ts.net/",
        wsBaseUrl: "wss://desktop.tail.ts.net/",
        reachability: "private-network",
        compatibility: {
          hostedHttpsApp: "requires-configuration",
          desktopApp: "compatible",
        },
        source: "desktop-addon",
        status: "unavailable",
        description: "MagicDNS hostname. Configure Tailscale Serve for HTTPS access.",
      },
    ]);
  });

  it("marks the Tailscale HTTPS endpoint available after Serve is enabled and reachable", async () => {
    await expect(
      resolveTailscaleAdvertisedEndpoints({
        port: 3773,
        networkInterfaces: {},
        statusJson: JSON.stringify({ Self: { DNSName: "desktop.tail.ts.net." } }),
        serveEnabled: true,
        probe: async () => true,
      }),
    ).resolves.toEqual([
      {
        id: "tailscale-magicdns:https://desktop.tail.ts.net/",
        label: "Tailscale HTTPS",
        provider: {
          id: "tailscale",
          label: "Tailscale",
          kind: "private-network",
          isAddon: true,
        },
        httpBaseUrl: "https://desktop.tail.ts.net/",
        wsBaseUrl: "wss://desktop.tail.ts.net/",
        reachability: "private-network",
        compatibility: {
          hostedHttpsApp: "compatible",
          desktopApp: "compatible",
        },
        source: "desktop-addon",
        status: "available",
        description: "HTTPS endpoint served by Tailscale Serve.",
      },
    ]);
  });

  it("uses an injected MagicDNS reader when tailscale status JSON is omitted", async () => {
    let readCount = 0;
    const endpoints = await resolveTailscaleAdvertisedEndpoints({
      port: 3773,
      networkInterfaces: {},
      readMagicDnsName: async () => {
        readCount += 1;
        return "desktop.tail.ts.net";
      },
    });

    expect(readCount).toBe(1);
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]?.id).toBe("tailscale-magicdns:https://desktop.tail.ts.net/");
  });
});
