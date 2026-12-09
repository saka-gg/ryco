import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildNativeSpeechHelper } from "./build-native-speech-helper.mjs";
vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));
let root;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  if (root) rmSync(root, { recursive: true, force: true });
});
function fixture(sdkVersion = "27.0") {
  root = mkdtempSync(join(tmpdir(), "ryco-speech-build-test-"));
  const desktop = join(root, "desktop");
  mkdirSync(join(desktop, "native/macos"), { recursive: true });
  writeFileSync(join(desktop, "native/macos/RycoDesktopSpeechHelper.swift"), "source");
  vi.stubGlobal("process", {
    ...process,
    platform: "darwin",
    arch: "arm64",
    env: { RYCO_NATIVE_BUILD_CACHE_DIR: join(root, "cache") },
  });
  spawnSync.mockImplementation((command, args) => {
    const index = args.indexOf("-o");
    if (index >= 0) writeFileSync(args[index + 1], "binary");
    if (args.includes("--show-sdk-version")) return { status: 0, stdout: sdkVersion };
    return { status: 0, stdout: "toolchain" };
  });
  return desktop;
}
function compilerCalls() {
  return spawnSync.mock.calls.filter(([, args]) => args.includes("-target"));
}

describe("native speech helper", () => {
  it("builds for the app's oldest macOS with the Speech framework and caches it", () => {
    const desktop = fixture();
    buildNativeSpeechHelper(desktop, { development: true });
    buildNativeSpeechHelper(desktop);
    expect(compilerCalls()).toHaveLength(1);
    const args = compilerCalls()[0][1];
    expect(args).toContain("arm64-apple-macosx13.0");
    expect(args).toContain("-parse-as-library");
    expect(args).toContain("Speech");
    expect(existsSync(join(desktop, "resources/ryco-desktop-speech-helper"))).toBe(true);
  });
  it("refuses a packaging build without the macOS 26 SDK", () => {
    const desktop = fixture("15.5");
    expect(() => buildNativeSpeechHelper(desktop)).toThrow(/macOS 26 SDK/);
    expect(compilerCalls()).toHaveLength(0);
  });
  it("skips a development build without the macOS 26 SDK", () => {
    const desktop = fixture("15.5");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(buildNativeSpeechHelper(desktop, { development: true })).toBeUndefined();
    expect(compilerCalls()).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/on-device dictation is unavailable/));
  });
});
