import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildComputerUseHelper, windowsPeMatchesArch } from "./build-computer-use-helper.mjs";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

const roots = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

// Header-only fixture: it is data, not a runnable Windows program.
function windowsPeFixture(arch) {
  const bytes = Buffer.alloc(64 + 24 + 112);
  bytes.write("MZ", 0, "ascii");
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(arch === "arm64" ? 0xaa64 : 0x8664, 68);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(0x0002, 86);
  bytes.writeUInt16LE(0x020b, 88);
  return bytes;
}

function fixture(platform, environment = {}, cacheRoot, windowsBinaryArch) {
  const root = mkdtempSync(join(tmpdir(), "ryco-helper-build-test-"));
  roots.push(root);
  const desktop = join(root, "CloudStorage", "Dropbox", "checkout", "apps", "desktop");
  const source = join(desktop, "native", "computer-use-helper");
  mkdirSync(source, { recursive: true });
  mkdirSync(join(desktop, "browser-extension"), { recursive: true });
  writeFileSync(join(desktop, "browser-extension", "manifest.json"), "{}");
  for (const file of ["LICENSE", "UPSTREAM.md"]) writeFileSync(join(source, file), file);
  vi.stubGlobal("process", {
    ...process,
    platform,
    arch: "arm64",
    env: { RYCO_NATIVE_BUILD_CACHE_DIR: cacheRoot ?? join(root, "cache"), ...environment },
  });
  spawnSync.mockImplementation((command, args) => {
    if (args[0] === "+1.98.1") {
      const targetDirectory = args[args.indexOf("--target-dir") + 1];
      const target = args.includes("--target") ? args[args.indexOf("--target") + 1] : "";
      const binary = join(
        targetDirectory,
        target,
        "release",
        `ryco-computer-use${platform === "win32" ? ".exe" : ""}`,
      );
      if (!targetDirectory.startsWith(root)) roots.push(targetDirectory);
      mkdirSync(dirname(binary), { recursive: true });
      writeFileSync(
        binary,
        platform === "win32" ? windowsPeFixture(windowsBinaryArch ?? process.arch) : "helper",
      );
    } else if (args[0] === "--hello") {
      return { status: 0, stdout: JSON.stringify({ protocolVersion: 3 }) };
    }
    return { status: 0, stdout: "toolchain" };
  });
  return { desktop, source };
}

function cargoCalls() {
  return spawnSync.mock.calls.filter(([, args]) => args[0] === "+1.98.1");
}

function lipoCalls() {
  return spawnSync.mock.calls.filter(
    ([command, args]) => command === "xcrun" && args[0] === "lipo",
  );
}

describe("computer-use helper build", () => {
  it("builds the Apple Silicon macOS helper outside a cloud checkout and stages it", () => {
    const f = fixture("darwin");
    buildComputerUseHelper(f.desktop);
    const calls = cargoCalls();
    expect(calls).toHaveLength(1);
    const [, args, options] = calls[0];
    const targetDirectory = args[args.indexOf("--target-dir") + 1];
    expect(isAbsolute(targetDirectory)).toBe(true);
    expect(targetDirectory.startsWith(f.desktop)).toBe(false);
    expect(args[args.indexOf("--target") + 1]).toBe("aarch64-apple-darwin");
    expect(args).toContain("--locked");
    expect(options.cwd).toBe(f.source);
    expect(lipoCalls()).toHaveLength(0);
    expect(readFileSync(join(f.desktop, "resources", "ryco-computer-use-helper"), "utf8")).toBe(
      "helper",
    );
    expect(
      readFileSync(join(f.desktop, "resources", "computer-use-licenses", "LICENSE"), "utf8"),
    ).toBe("LICENSE");
    expect(
      readFileSync(join(f.desktop, "resources", "browser-extension", "manifest.json"), "utf8"),
    ).toBe("{}");
  });

  it.each(["darwin", "linux", "win32"])(
    "stages from a relative CARGO_TARGET_DIR on %s",
    (platform) => {
      const f = fixture(platform, { CARGO_TARGET_DIR: "custom-target" });
      buildComputerUseHelper(f.desktop);
      for (const [, args] of cargoCalls()) {
        expect(args[args.indexOf("--target-dir") + 1]).toBe(join(f.source, "custom-target"));
      }
      const suffix = platform === "win32" ? ".exe" : "";
      expect(
        readFileSync(join(f.desktop, "resources", `ryco-computer-use-helper${suffix}`)),
      ).toEqual(platform === "win32" ? windowsPeFixture("arm64") : Buffer.from("helper"));
    },
  );

  it("reuses verified binaries across worktrees and rebuilds changed sources", () => {
    const first = fixture("darwin");
    const cache = process.env.RYCO_NATIVE_BUILD_CACHE_DIR;
    buildComputerUseHelper(first.desktop);
    buildComputerUseHelper(first.desktop);
    const second = fixture("darwin", {}, cache);
    buildComputerUseHelper(second.desktop);
    expect(cargoCalls()).toHaveLength(1);
    writeFileSync(join(second.source, "new.rs"), "changed source");
    buildComputerUseHelper(second.desktop);
    expect(cargoCalls()).toHaveLength(2);
  });

  it("shares one arm64 macOS build between development and normal builds", () => {
    const f = fixture("darwin");
    buildComputerUseHelper(f.desktop, { development: true });
    buildComputerUseHelper(f.desktop);
    expect(cargoCalls()).toHaveLength(1);
    expect(cargoCalls()[0][1]).toContain("aarch64-apple-darwin");
    expect(lipoCalls()).toHaveLength(0);
  });

  it.each(["x64", "universal"])("refuses a %s macOS helper build", (arch) => {
    const f = fixture("darwin", { RYCO_DESKTOP_ARCH: arch });
    expect(() => buildComputerUseHelper(f.desktop, { development: true })).toThrow(
      /Apple Silicon \(arm64\) only/,
    );
    expect(() => buildComputerUseHelper(f.desktop)).toThrow(/Apple Silicon \(arm64\) only/);
    expect(cargoCalls()).toHaveLength(0);
  });

  it("refuses a development build from an Intel or Rosetta host Node on macOS", () => {
    const f = fixture("darwin");
    vi.stubGlobal("process", { ...process, arch: "x64" });
    expect(() => buildComputerUseHelper(f.desktop, { development: true })).toThrow(
      /Apple Silicon \(arm64\) only/,
    );
    expect(cargoCalls()).toHaveLength(0);
  });

  it.each(["linux", "win32"])("keeps building the host x64 or arm64 helper on %s", (platform) => {
    const f = fixture(platform);
    vi.stubGlobal("process", { ...process, arch: "x64" });
    buildComputerUseHelper(f.desktop);
    expect(cargoCalls()).toHaveLength(1);
    expect(cargoCalls()[0][1]).not.toContain("--target");
    const other = fixture(platform, { RYCO_DESKTOP_ARCH: "arm64" });
    vi.stubGlobal("process", { ...process, arch: "x64" });
    expect(() => buildComputerUseHelper(other.desktop)).toThrow(
      "Build the native helper on a arm64 runner",
    );
    expect(() =>
      buildComputerUseHelper(fixture(platform, { RYCO_DESKTOP_ARCH: "universal" }).desktop),
    ).toThrow("expected arm64 or x64");
  });

  it.each(["x64", "arm64"])("accepts only the requested Windows PE architecture (%s)", (arch) => {
    const bytes = windowsPeFixture(arch);
    expect(windowsPeMatchesArch(bytes, arch)).toBe(true);
    expect(windowsPeMatchesArch(bytes, arch === "x64" ? "arm64" : "x64")).toBe(false);
    expect(windowsPeMatchesArch(bytes, "ia32")).toBe(false);
    expect(windowsPeMatchesArch(bytes.subarray(0, 63), arch)).toBe(false);
    expect(windowsPeMatchesArch(bytes.subarray(0, bytes.length - 1), arch)).toBe(false);
    // Verify that a view into a larger buffer uses the view's own bounds.
    expect(windowsPeMatchesArch(Buffer.concat([Buffer.alloc(7), bytes]).subarray(7), arch)).toBe(
      true,
    );
  });

  it.each([
    [0, 0, 1],
    [0x3c, 0, 4],
    [0x3c, 0xffffffff, 4],
    [64, 0, 4],
    [84, 0, 2],
    [86, 0, 2],
    [86, 0x2002, 2],
    [88, 0x010b, 2],
  ])("rejects a malformed Windows PE header at byte %s (%s)", (offset, value, width) => {
    const bytes = windowsPeFixture("arm64");
    bytes.writeUIntLE(value, offset, width);
    expect(windowsPeMatchesArch(bytes, "arm64")).toBe(false);
  });

  it("refuses a wrong-architecture Windows helper before --hello or staging", () => {
    const f = fixture("win32", {}, undefined, "x64");
    expect(() => buildComputerUseHelper(f.desktop)).toThrow(
      /Native computer-use artifact verification failed/,
    );
    expect(cargoCalls()).toHaveLength(1);
    expect(spawnSync.mock.calls.filter(([, args]) => args[0] === "--hello")).toHaveLength(0);
    expect(existsSync(join(f.desktop, "resources", "ryco-computer-use-helper.exe"))).toBe(false);
  });

  it("runs rustup and cargo from PATH when CARGO_HOME has no rustup proxies", () => {
    const cargoHome = mkdtempSync(join(tmpdir(), "ryco-helper-cargo-home-"));
    roots.push(cargoHome);
    const f = fixture("darwin", { CARGO_HOME: cargoHome });
    buildComputerUseHelper(f.desktop);
    expect(spawnSync).toHaveBeenCalledWith(
      "rustup",
      ["target", "add", "--toolchain", "1.98.1", "aarch64-apple-darwin"],
      expect.anything(),
    );
    expect(cargoCalls().map(([command]) => command)).toEqual(["cargo"]);
  });

  it("runs the rustup proxies in CARGO_HOME/bin when they are installed there", () => {
    const cargoHome = mkdtempSync(join(tmpdir(), "ryco-helper-cargo-home-"));
    roots.push(cargoHome);
    mkdirSync(join(cargoHome, "bin"));
    for (const tool of ["cargo", "rustup"]) writeFileSync(join(cargoHome, "bin", tool), "");
    const f = fixture("darwin", { CARGO_HOME: cargoHome });
    buildComputerUseHelper(f.desktop);
    expect(spawnSync).toHaveBeenCalledWith(
      join(cargoHome, "bin", "rustup"),
      ["target", "add", "--toolchain", "1.98.1", "aarch64-apple-darwin"],
      expect.anything(),
    );
    expect(cargoCalls().map(([command]) => command)).toEqual([join(cargoHome, "bin", "cargo")]);
  });

  it("reports a failed Cargo command without diagnosing a missing toolchain", () => {
    const f = fixture("darwin");
    spawnSync.mockImplementation((command, args) => ({
      status: args[0] === "+1.98.1" ? 1 : 0,
      stdout: "toolchain",
    }));
    expect(() => buildComputerUseHelper(f.desktop)).toThrow(/cargo \+1\.98\.1 build .*exit 1/);
    expect(lipoCalls()).toHaveLength(0);
  });
});
