import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatReadiness, inspectReadiness } from "./computerUseReadiness.ts";

const version = "1.2.3";
const manifest = { kind: "ryco-cli-computer-use", version, target: "win32-x64", protocol: 1 };

describe("standalone Computer Use readiness", () => {
  let baseDir: string;
  let root: string;
  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), "ryco-readiness-"));
    root = join(baseDir, "companions", "computer-use");
  });
  afterEach(() => rmSync(baseDir, { recursive: true, force: true }));

  const inspect = (platform = "win32", arch = "x64") =>
    inspectReadiness({ platform, arch, version, baseDir });
  function writeManifest(text: string) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "manifest.json"), text);
  }

  it.each([
    ["darwin", "arm64", "darwin-arm64"],
    ["win32", "x64", "win32-x64"],
    ["win32", "arm64", "win32-arm64"],
  ])("separates Desktop from CLI on %s %s", async (platform, arch, target) => {
    const mac = platform === "darwin";
    const absent = await inspect(platform, arch);
    expect(absent.cli).toMatchObject({
      target,
      companion: "missing",
      nativeControl: "unavailable",
    });
    expect(absent.cli.localPreview).toBe(mac ? "no-approved-release" : "unsupported");
    expect(absent.desktop.beta).toBe(mac ? "macos-beta" : "unavailable");
    expect(formatReadiness(absent)).toContain(
      mac ? "macOS beta" : "Windows legacy helper unverified",
    );

    // Self-reported trust, grants and paths have no authority.
    writeManifest(
      JSON.stringify({
        ...manifest,
        target,
        signed: true,
        permissions: "granted",
        path: "private-name",
      }),
    );
    expect((await inspect(platform, arch)).cli.companion).toBe("missing");
    const directory = mac ? join(root, "Ryco CLI Computer Use.app", "Contents", "MacOS") : root;
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, mac ? "RycoCLIComputerUse" : "ryco-cli-computer-use.exe"),
      "fixture",
    );
    const report = await inspect(platform, arch);
    expect(report.cli).toMatchObject({
      target,
      version,
      companion: "unverified",
      signature: "unverified",
      permissions: "unverified",
      nativeControl: "unavailable",
    });
    expect(JSON.stringify(report)).not.toContain("private-name");
  });

  it.each([
    ["linux", "x64"],
    ["darwin", "x64"],
    ["win32", "ia32"],
    ["freebsd", "arm64"],
  ])("skips artifact checks on %s %s", async (platform, arch) => {
    writeManifest("malformed");
    expect((await inspect(platform, arch)).cli).toMatchObject({
      target: null,
      companion: "unsupported",
      nativeControl: "unavailable",
    });
  });

  it.each([
    { target: "win32-arm64" },
    { target: "darwin-arm64" },
    { version: "1.2.4" },
    { protocol: "1" },
    { protocol: 2 },
    { kind: "desktop" },
  ])("rejects incompatible metadata %j", async (changes) => {
    writeManifest(JSON.stringify({ ...manifest, ...changes }));
    expect((await inspect()).cli.companion).toBe("incompatible");
  });

  it.each(["{", "null", "{}", " ".repeat(4097)])(
    "rejects malformed or oversized metadata %#",
    async (text) => {
      writeManifest(text);
      expect((await inspect()).cli.companion).toBe("incompatible");
    },
  );

  it("rejects a linked companion directory", async () => {
    mkdirSync(join(baseDir, "companions"));
    symlinkSync(baseDir, root, "junction");
    expect((await inspect()).cli.companion).toBe("incompatible");
  });
});
