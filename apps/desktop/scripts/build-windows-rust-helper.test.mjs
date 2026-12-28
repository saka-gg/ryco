import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildNativeSecurityHelper } from "./build-native-security-helper.mjs";
import { buildWindowsFirewallHelper } from "./build-windows-firewall-helper.mjs";
import { windowsPeFixture } from "./windows-pe.fixture.mjs";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

const roots = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function fixture({ platform = "win32", arch = "x64", built = arch, answer } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ryco-windows-helper-"));
  roots.push(root);
  const desktop = join(root, "desktop");
  for (const crate of ["security-helper", "windows-firewall"]) {
    mkdirSync(join(desktop, "native", crate), { recursive: true });
    writeFileSync(join(desktop, "native", crate, "Cargo.toml"), crate);
  }
  vi.stubGlobal("process", {
    ...process,
    platform,
    arch,
    env: { RYCO_NATIVE_BUILD_CACHE_DIR: join(root, "cache") },
  });
  spawnSync.mockImplementation((command, args, options) => {
    if (args[0] === "+1.98.1") {
      const name = options.cwd.endsWith("security-helper")
        ? "ryco-desktop-security-helper.exe"
        : "ryco-windows-firewall.exe";
      const binary = join(args[args.indexOf("--target-dir") + 1], "release", name);
      mkdirSync(dirname(binary), { recursive: true });
      writeFileSync(binary, windowsPeFixture(built));
      return { status: 0 };
    }
    return (
      answer ??
      (options?.input
        ? { status: 0, stdout: '{"ok":false,"error":"invalid_request"}\n' }
        : { status: 1 })
    );
  });
  return desktop;
}

const cargoCalls = () => spawnSync.mock.calls.filter(([, args]) => args[0] === "+1.98.1");

describe("Windows helpers", () => {
  it.each([
    ["security-helper", buildNativeSecurityHelper, "ryco-desktop-security-helper.exe"],
    ["windows-firewall", buildWindowsFirewallHelper, "ryco-windows-firewall.exe"],
  ])("builds the %s once and stages it", (crate, build, binary) => {
    const desktop = fixture();
    build(desktop);
    build(desktop, { development: true });
    expect(cargoCalls()).toHaveLength(1);
    expect(cargoCalls()[0][1]).toEqual(expect.arrayContaining(["--locked", "--release"]));
    expect(readFileSync(join(desktop, "resources", binary))).toEqual(windowsPeFixture("x64"));

    writeFileSync(join(desktop, "native", crate, "new.rs"), "changed");
    build(desktop);
    expect(cargoCalls()).toHaveLength(2);
  });

  it("builds nothing elsewhere, and nothing for another architecture", () => {
    buildNativeSecurityHelper(fixture({ platform: "linux" }));
    buildWindowsFirewallHelper(fixture({ platform: "darwin", arch: "arm64" }));
    const desktop = fixture();
    process.env.RYCO_DESKTOP_ARCH = "arm64";
    expect(() => buildNativeSecurityHelper(desktop)).toThrow("on a arm64 runner");
    expect(cargoCalls()).toHaveLength(0);
  });

  it("refuses a binary of the wrong architecture, or one that does not answer", () => {
    for (const wrong of [{ built: "arm64" }, { answer: { status: 0, stdout: "{}" } }]) {
      const desktop = fixture(wrong);
      expect(() => buildNativeSecurityHelper(desktop)).toThrow(/verification failed/);
      expect(existsSync(join(desktop, "resources", "ryco-desktop-security-helper.exe"))).toBe(
        false,
      );
    }
  });
});
