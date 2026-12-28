import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vite-plus/test";

import { isOnLocalNetwork, localNetworkAddresses } from "./localNetworkAddresses.ts";

const common = { netmask: "255.255.255.0", mac: "02:00:00:00:00:01", cidr: null };
const ipv4 = (address: string, internal = false): NetworkInterfaceInfo => ({
  ...common,
  address,
  family: "IPv4",
  internal,
});

describe("localNetworkAddresses", () => {
  it("lists every real network's private address, and none that leads into this machine or a VPN", () => {
    expect(
      localNetworkAddresses({
        lo: [ipv4("127.0.0.1", true)],
        en0: [
          ipv4("192.168.1.20"),
          { ...common, address: "fe80::1", family: "IPv6", internal: false, scopeid: 4 },
        ],
        en7: [ipv4("10.0.0.5")],
        br0: [ipv4("192.168.1.30")],
        "Wi-Fi": [ipv4("172.20.1.9")],
        eth9: [ipv4("203.0.113.7"), ipv4("169.254.3.3")],
        docker0: [ipv4("172.17.0.1")],
        "br-4f2a": [ipv4("172.18.0.1")],
        veth12: [ipv4("172.19.0.1")],
        bridge100: [ipv4("192.168.64.1")],
        utun4: [ipv4("10.8.0.2")],
        wg0: [ipv4("10.9.0.2")],
        tailscale0: [ipv4("100.64.0.7")],
        "vEthernet (WSL (Hyper-V firewall))": [ipv4("172.28.0.1")],
        "vEthernet (External)": [ipv4("192.168.2.4")],
        // A Windows PC that came from an older version, and its own hotspot.
        "Local Area Connection 2": [ipv4("192.168.3.4")],
        "Local Area Connection* 10": [ipv4("192.168.137.1")],
        "VMware Network Adapter VMnet8": [ipv4("192.168.99.1")],
      }),
    ).toEqual([
      "192.168.1.20",
      "10.0.0.5",
      "192.168.1.30",
      "172.20.1.9",
      "192.168.2.4",
      "192.168.3.4",
    ]);
  });
});

describe("isOnLocalNetwork", () => {
  it("takes only another private address of the same link", () => {
    const network = { address: "192.168.1.20", netmask: "255.255.255.0" };
    expect(isOnLocalNetwork(network, "192.168.1.21")).toBe(true);
    expect(isOnLocalNetwork(network, "192.168.1.20")).toBe(false);
    expect(isOnLocalNetwork(network, "192.168.2.21")).toBe(false);
    expect(isOnLocalNetwork(network, "8.8.8.8")).toBe(false);
    expect(isOnLocalNetwork(network, "100.64.0.9")).toBe(false);
    expect(isOnLocalNetwork(network, "::ffff:192.168.1.21")).toBe(false);
    expect(isOnLocalNetwork({ address: "10.1.2.3", netmask: "255.0.0.0" }, "10.200.0.1")).toBe(
      true,
    );
    expect(isOnLocalNetwork({ address: "10.1.2.3", netmask: "0.0.0.0" }, "10.200.0.1")).toBe(false);
  });
});
