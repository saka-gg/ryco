import { describe, expect, it } from "vite-plus/test";

import { isPrivateLanIpv4 } from "./privateAddress.ts";

describe("isPrivateLanIpv4", () => {
  it("takes RFC 1918 addresses written plainly, and nothing else", () => {
    for (const address of [
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.9",
      "172.31.4.5",
      "192.168.1.20",
    ]) {
      expect(isPrivateLanIpv4(address), address).toBe(true);
    }
    for (const address of [
      "127.0.0.1",
      "169.254.1.1",
      "100.64.0.7",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "8.8.8.8",
      "192.168.1",
      "192.168.1.256",
      "192.168.01.2",
      "192.168.1.20:3783",
      "::ffff:192.168.1.20",
      "192.168.1.20.example.com",
      "localhost",
      "",
    ]) {
      expect(isPrivateLanIpv4(address), address).toBe(false);
    }
  });
});
