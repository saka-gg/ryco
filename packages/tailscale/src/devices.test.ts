import { describe, expect, it } from "vite-plus/test";

import { parseTailscaleOwnDevices } from "./devices.ts";

const ME = 6_271_904_113_270_511;
const device = (changes: Record<string, unknown>) => ({
  ID: "nX1",
  PublicKey: "nodekey:0000",
  HostName: "studio-mac-mini",
  DNSName: "studio-mac-mini.tail1234.ts.net.",
  OS: "macOS",
  UserID: ME,
  TailscaleIPs: ["100.101.1.2", "fd7a:115c:a1e0::2"],
  Online: true,
  ExitNode: false,
  ...changes,
});
const status = (peers: ReadonlyArray<Record<string, unknown>>, changes = {}) =>
  JSON.stringify({
    Version: "1.90.9",
    BackendState: "Running",
    Self: device({ ID: "nSelf", HostName: "macbook", TailscaleIPs: ["100.101.1.1"] }),
    Peer: Object.fromEntries(peers.map((peer, index) => [`nodekey:${String(index)}`, peer])),
    ...changes,
  });

describe("parseTailscaleOwnDevices", () => {
  it("lists the person's own computers, by name", () => {
    expect(
      parseTailscaleOwnDevices(
        status([
          device({}),
          device({ ID: "nX2", HostName: "atelier", OS: "windows", Online: false, DNSName: "" }),
        ]),
      ),
    ).toEqual({
      state: "running",
      devices: [
        {
          id: "nX2",
          name: "atelier",
          magicDnsName: null,
          address: "100.101.1.2",
          os: "windows",
          online: false,
        },
        {
          id: "nX1",
          name: "studio-mac-mini",
          magicDnsName: "studio-mac-mini.tail1234.ts.net",
          address: "100.101.1.2",
          os: "darwin",
          online: true,
        },
      ],
    });
  });

  it("leaves out what is not the person's own computer", () => {
    expect(
      parseTailscaleOwnDevices(
        status([
          device({ UserID: 1 }),
          device({ ShareeNode: true }),
          device({ Tags: ["tag:ci"] }),
          device({ OS: "iOS" }),
          device({ TailscaleIPs: ["fd7a:115c:a1e0::2"] }),
          { HostName: "half a device" },
        ]),
      ),
    ).toEqual({ state: "running", devices: [] });
  });

  it("claims nobody's devices for a tagged computer", () => {
    const self = device({ ID: "nSelf", Tags: ["tag:ci"] });
    expect(parseTailscaleOwnDevices(status([device({})], { Self: self }))).toEqual({
      state: "running",
      devices: [],
    });
  });

  it("shows an expired device as one that is not there", () => {
    const parsed = parseTailscaleOwnDevices(status([device({ Expired: true })]));
    expect(parsed).toMatchObject({ devices: [{ online: false }] });
  });

  it("tells a stopped Tailscale from none", () => {
    expect(parseTailscaleOwnDevices(status([], { BackendState: "NeedsLogin" })).state).toBe(
      "stopped",
    );
    expect(parseTailscaleOwnDevices("not json").state).toBe("missing");
  });
});
