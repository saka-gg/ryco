// The app's `tsconfig` is the react-native one, which resolves no Node builtins;
// this test runs under Node, so it pulls the types in for itself.
/// <reference types="node" />
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vite-plus/test";

/**
 * `ReadAloudSpeaker.swift` is AVFoundation only, so a Mac typechecks it without
 * Expo: against the iOS Simulator SDK where Xcode is installed, else as Mac
 * Catalyst (the same AVFoundation API) with the Command Line Tools. Elsewhere
 * (CI on Linux) it is skipped and the iOS build covers compilation. The module
 * bridge (`RycoReadAloudModule.swift`) needs ExpoModulesCore and is compiled by
 * the app build only.
 */
const SPEAKER = join(fileURLToPath(new URL("..", import.meta.url)), "ios/ReadAloudSpeaker.swift");

function sdkPath(sdk: string): string | null {
  if (process.platform !== "darwin") return null;
  const result = spawnSync("xcrun", ["--sdk", sdk, "--show-sdk-path"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

const arch = process.arch === "arm64" ? "arm64" : "x86_64";
const simulatorSdk = sdkPath("iphonesimulator");
const macSdk = simulatorSdk === null ? sdkPath("macosx") : null;
const target =
  simulatorSdk !== null
    ? { sdk: simulatorSdk, triple: `${arch}-apple-ios16.4-simulator` }
    : macSdk !== null
      ? { sdk: macSdk, triple: `${arch}-apple-ios16.4-macabi` }
      : null;

describe.skipIf(target === null)("the read-aloud speaker's Swift", () => {
  it("typechecks for the app's lowest iOS version", () => {
    execFileSync(
      "xcrun",
      ["swiftc", "-typecheck", "-sdk", target!.sdk, "-target", target!.triple, SPEAKER],
      { stdio: "pipe" },
    );
  }, 180_000);
});
