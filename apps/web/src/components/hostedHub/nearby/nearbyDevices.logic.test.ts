import type { DesktopNearbyTailscaleDevice } from "@ryco/contracts/desktop-nearby-devices";
import { describe, expect, it } from "vite-plus/test";

import {
  addedAs,
  type KnownDevices,
  newSshHosts,
  plainDeviceName,
  sortTailscaleDevices,
} from "./nearbyDevices.logic";
import { afterLook } from "./useNearbyDevices";

const known: KnownDevices = {
  nodes: [
    { environmentId: "hub_1", label: "Sam's Mac mini · 7K2Q" },
    { environmentId: "hub_2", label: "Workstation" },
  ],
  ownIds: new Set(["env_direct"]),
};
const device = (
  changes: Partial<DesktopNearbyTailscaleDevice> = {},
): DesktopNearbyTailscaleDevice => ({
  id: "n1",
  name: "atelier",
  host: "atelier.tail1234.ts.net",
  address: "100.101.1.2",
  os: "linux",
  online: true,
  ryco: null,
  ...changes,
});
const ryco = (environmentId: string, label: string) => ({
  environmentId,
  label,
  version: "0.1.73",
});

describe("a device the account has already", () => {
  it("is known by its name, however the network spells it", () => {
    expect(addedAs(device({ name: "Sams-Mac-mini" }), known)).toBe("Sam's Mac mini · 7K2Q");
    expect(addedAs(device({ name: "sams-mac-mini.local" }), known)).not.toBeNull();
    expect(plainDeviceName("Sam's Mac mini · 7K2Q")).toBe("Sam's Mac mini");
  });

  it("is known by what its Ryco says, whatever it is called", () => {
    expect(addedAs(device({ ryco: ryco("hub_2", "x") }), known)).toBe("Workstation");
    expect(addedAs(device({ ryco: ryco("env_direct", "Renamed") }), known)).toBe("Renamed");
    expect(addedAs(device({ ryco: ryco("env_new", "atelier") }), known)).toBeNull();
  });
});

describe("the computers on Tailscale", () => {
  it("offers what can be added now first, and nothing twice", () => {
    const { added, offered } = sortTailscaleDevices(
      [
        device({ id: "off", name: "old", online: false }),
        device({ id: "bare", name: "bare" }),
        device({ id: "mini", name: "Sams-Mac-mini" }),
        device({ id: "near", name: "Studio" }),
        device({ id: "ryco", name: "pc", ryco: ryco("env_new", "pc") }),
      ],
      known,
      [
        {
          id: "a",
          name: "studio",
          kind: "server",
          address: "192.168.1.9",
          version: "0.1.73",
          compatibility: "ready",
        },
      ],
    );
    expect(offered.map(({ id }) => id)).toEqual(["ryco", "bare", "off"]);
    expect(added).toEqual(["Sam's Mac mini"]);
  });
});

describe("hosts of the SSH configuration", () => {
  it("leaves out patterns, Git services, known hosts and what is shown or added already", () => {
    const host = (alias: string, source: "ssh-config" | "known-hosts" = "ssh-config") => ({
      alias,
      hostname: alias,
      username: null,
      port: null,
      source,
    });
    expect(
      newSshHosts(
        [
          host("*"),
          host("github.com"),
          host("ssh.dev.azure.com"),
          host("workstation"),
          host("atelier.example.net"),
          host("100.101.1.2"),
          host("10.0.0.4"),
          host("gpu"),
          host("seen-once", "known-hosts"),
        ],
        known,
        [device()],
      ).map(({ alias }) => alias),
    ).toEqual(["10.0.0.4", "gpu"]);
  });
});

describe("a device that stops answering", () => {
  it("keeps its place for two looks, and new ones come after it", () => {
    const found = (id: string) => ({
      id,
      name: id,
      kind: "server" as const,
      address: "192.168.1.9",
      version: "0.1.73",
      compatibility: "ready" as const,
    });
    const ids = (seen: ReturnType<typeof afterLook>) => seen.map(({ device: { id } }) => id);
    let seen = afterLook([], [found("a"), found("b")]);
    seen = afterLook(seen, [found("c"), found("b")]);
    expect(ids(seen)).toEqual(["a", "b", "c"]);
    seen = afterLook(seen, [found("b"), found("c")]);
    expect(ids(seen)).toEqual(["a", "b", "c"]);
    seen = afterLook(seen, [found("b"), found("c")]);
    expect(ids(seen)).toEqual(["b", "c"]);
  });
});
