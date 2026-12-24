import type { AdvertisedEndpoint } from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../../test/support/eventually.ts";
import { readAdvertisedAddresses } from "./advertisedAddresses.ts";

const endpointAt = (httpBaseUrl: string): AdvertisedEndpoint => ({
  id: "server-network:1",
  label: "Network",
  provider: { id: "ryco-core", label: "Ryco", kind: "core", isAddon: false },
  httpBaseUrl,
  wsBaseUrl: httpBaseUrl.replace("http", "ws"),
  reachability: "lan",
  compatibility: { hostedHttpsApp: "unknown", desktopApp: "compatible" },
  source: "server",
  status: "available",
});

describe("a machine's advertised addresses", () => {
  it("says whether another device can reach it, once they are read", async () => {
    const changed = vi.fn();
    const loopback = readAdvertisedAddresses(
      async () => [endpointAt("http://127.0.0.1:3773")],
      changed,
    );
    expect([loopback.status(), loopback.reachable()]).toEqual(["loading", true]);
    await loopback.settled();
    expect([loopback.status(), loopback.reachable()]).toEqual(["ready", false]);
    expect(changed).toHaveBeenCalledTimes(1);

    const lan = readAdvertisedAddresses(
      async () => [endpointAt("http://192.168.1.4:3773")],
      changed,
    );
    await lan.settled();
    expect(lan.reachable()).toBe(true);
  });

  it("does not take a failed read for an unreachable machine, and asks again", async () => {
    const read = vi
      .fn<() => Promise<ReadonlyArray<AdvertisedEndpoint>>>()
      .mockRejectedValueOnce(new Error("lost"))
      .mockRejectedValueOnce(new Error("lost again"))
      .mockResolvedValueOnce([endpointAt("http://192.168.1.4:3773")]);
    const addresses = readAdvertisedAddresses(read, () => undefined);
    await eventually(() => expect(addresses.status()).toBe("failed"));
    expect(addresses.reachable()).toBe(true);
    await expect(addresses.settled()).rejects.toThrow("lost again");
    await addresses.settled();
    expect([addresses.status(), addresses.endpoints().length]).toEqual(["ready", 1]);
  });
});
