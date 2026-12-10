import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildCachedNativeBinary,
  desktopBuildArch,
  fingerprint,
  nativeBuildEnvironment,
  swiftModuleCacheDirectory,
  swiftToolchainIdentity,
} from "./native-build-cache.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const desktop = resolve(dirname(scriptPath), "..");

/** SpeechAnalyzer ships in the macOS 26 SDK (Xcode 26). */
const MINIMUM_SDK_MAJOR = 26;

/**
 * Builds `ryco-desktop-speech-helper` (Apple Speech dictation). It targets
 * macOS 13 like the app and checks for macOS 26 at runtime, so it needs the
 * macOS 26 SDK to compile. A packaging build fails without that SDK; a
 * development build only loses on-device dictation and says so. Select a newer
 * Xcode with `xcode-select` or `DEVELOPER_DIR`.
 */
export function buildNativeSpeechHelper(desktopDirectory = desktop, { development = false } = {}) {
  if (process.platform !== "darwin") return;
  const arch = desktopBuildArch({ development });
  const source = join(desktopDirectory, "native/macos/RycoDesktopSpeechHelper.swift");
  const output = join(desktopDirectory, "resources/ryco-desktop-speech-helper");
  const toolchain = swiftToolchainIdentity();
  const sdkMajor = Number.parseInt(toolchain[2] ?? "", 10);
  if (!(sdkMajor >= MINIMUM_SDK_MAJOR)) {
    const message = `The desktop speech helper needs the macOS ${MINIMUM_SDK_MAJOR} SDK (Xcode ${MINIMUM_SDK_MAJOR} or later); the selected SDK is ${toolchain[2] || "unknown"}. Select a newer Xcode with xcode-select or DEVELOPER_DIR.`;
    if (!development) throw new Error(message);
    console.warn(`${message} Skipping it: on-device dictation is unavailable in this build.`);
    return;
  }
  const key = fingerprint(
    "speech-v1",
    arch,
    toolchain,
    nativeBuildEnvironment(),
    readFileSync(source),
    readFileSync(scriptPath),
  );
  const moduleCache = swiftModuleCacheDirectory(toolchain);
  function run(command, args) {
    const result = spawnSync(command, args, {
      cwd: desktopDirectory,
      encoding: "utf8",
      env: {
        ...process.env,
        CLANG_MODULE_CACHE_PATH: moduleCache,
        SWIFT_MODULECACHE_PATH: moduleCache,
      },
    });
    if (result.error || result.status !== 0)
      throw new Error(
        `Desktop speech helper build failed.\n${result.error?.message ?? `${result.stdout ?? ""}${result.stderr ?? ""}`}`,
      );
  }
  return buildCachedNativeBinary({
    name: "speech",
    key,
    output,
    validate: (binary) =>
      spawnSync("codesign", ["--verify", "--strict", binary], { encoding: "utf8" }).status === 0,
    build(binary) {
      // desktopBuildArch only yields arm64 on macOS: the Mac app is Apple Silicon only.
      run("xcrun", [
        "--sdk",
        "macosx",
        "swiftc",
        "-O",
        "-parse-as-library",
        "-target",
        // The app's minimumSystemVersion: older systems launch it and hear "unsupported OS".
        `${arch}-apple-macosx13.0`,
        "-framework",
        "Speech",
        "-framework",
        "AVFoundation",
        source,
        "-o",
        binary,
      ]);
      run("codesign", ["--force", "--sign", "-", "--timestamp=none", binary]);
    },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  buildNativeSpeechHelper(desktop, { development: process.argv.includes("--dev") });
}
