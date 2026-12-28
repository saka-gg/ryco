import * as FS from "node:fs";
import * as Path from "node:path";

import { LOCAL_NETWORK_PORTS, NEARBY_PORTS } from "@ryco/shared/localNetworkAddresses";
import { describe, expect, it, vi } from "vite-plus/test";

import { createWindowsFirewall, type RunFirewallHelper } from "./windowsFirewall.ts";

function firewall(answer: RunFirewallHelper) {
  const run = vi.fn(answer);
  const openExternal = vi.fn(async () => undefined);
  const call = createWindowsFirewall({
    resourcesPath: "/resources",
    executable: "C:\\Users\\Ada\\AppData\\Local\\Programs\\Ryco\\Ryco Nightly.exe",
    openExternal,
    run,
  });
  return { call, run, openExternal };
}

describe("createWindowsFirewall", () => {
  it("asks about this app only, and never for more than it was asked to", async () => {
    const { call, run } = firewall(async () => '{"state":"closed"}\r\n');
    await expect(call("state")).resolves.toBe("closed");
    expect(run.mock.calls).toEqual([
      ["/resources/ryco-windows-firewall.exe", ["status", "Ryco Nightly.exe"], 10_000],
    ]);
    await expect(call("remove")).rejects.toThrow();
    await expect(call({ method: "allow" })).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("shows one prompt however often the button is pressed, and says when it was declined", async () => {
    let answer: (output: string) => void = () => undefined;
    const { call, run } = firewall(() => new Promise((resolve) => (answer = resolve)));
    const presses = [call("allow"), call("allow")];
    answer('{"state":"declined"}');
    await expect(Promise.all(presses)).resolves.toEqual(["declined", "declined"]);
    expect(run.mock.calls.map(([, args]) => args)).toEqual([["allow", "Ryco Nightly.exe"]]);

    const again = call("allow");
    answer('{"state":"open"}');
    await expect(again).resolves.toBe("open");
  });

  it("does not guess when the tool is missing or says something else", async () => {
    for (const output of ["", "{}", '{"state":"fine"}', "null", '{"state":"declined"}']) {
      await expect(firewall(async () => output).call("state")).resolves.toBe("unknown");
    }
    const missing = firewall(async () => {
      throw new Error("ENOENT");
    });
    await expect(missing.call("state")).resolves.toBe("unknown");
  });

  it("opens Windows' own network page", async () => {
    const { call, openExternal } = firewall(async () => "");
    await call("openNetworkSettings");
    expect(openExternal).toHaveBeenCalledWith("ms-settings:network-status");
  });

  it("names the ports the node listens on", () => {
    const policy = FS.readFileSync(
      Path.join(import.meta.dirname, "../native/windows-firewall/src/policy.rs"),
      "utf8",
    );
    const last = NEARBY_PORTS.first + NEARBY_PORTS.count - 1;
    expect(LOCAL_NETWORK_PORTS.first + LOCAL_NETWORK_PORTS.count).toBe(NEARBY_PORTS.first);
    expect(policy).toContain(
      `TCP_PORTS: &str = "${String(LOCAL_NETWORK_PORTS.first)}-${String(last)}"`,
    );
    expect(policy).toContain(`MAIN_PORT: u16 = ${String(LOCAL_NETWORK_PORTS.first)};`);
  });
});
