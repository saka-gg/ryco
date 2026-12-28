import { spawnSync } from "node:child_process";
import { mkdirSync, copyFileSync, cpSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
  buildCachedNativeBinary,
  desktopBuildArch,
  fingerprint,
  nativeBuildCacheDirectory,
  nativeBuildEnvironment,
  sourceTreeFingerprint,
  swiftToolchainIdentity,
} from "./native-build-cache.mjs";
import { RUST_TOOLCHAIN, rustTool, windowsPeMatchesArch } from "./rust-tools.mjs";
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function buildComputerUseHelper(desktopDirectory = desktop, { development = false } = {}) {
  const source = join(desktopDirectory, "native/computer-use-helper");
  // arm64 on macOS (the Mac app is Apple Silicon only); the host's x64 or arm64 elsewhere.
  const arch = desktopBuildArch({ development });
  const inputs = sourceTreeFingerprint(
    source,
    process.env.CARGO_TARGET_DIR ? [resolve(source, process.env.CARGO_TARGET_DIR)] : [],
  );
  const cacheKey = fingerprint(
    "computer-use-v2",
    inputs,
    RUST_TOOLCHAIN,
    process.platform,
    arch,
    process.platform === "darwin" ? swiftToolchainIdentity() : [],
    nativeBuildEnvironment(),
    readFileSync(fileURLToPath(import.meta.url)),
  );
  // Retain compiler intermediates outside cloud checkouts across worktrees.
  const targetDirectory = process.env.CARGO_TARGET_DIR
    ? resolve(source, process.env.CARGO_TARGET_DIR)
    : join(nativeBuildCacheDirectory(), "cargo", `computer-use-${RUST_TOOLCHAIN}`, cacheKey);
  const cargo = rustTool("cargo");
  const rustup = rustTool("rustup");
  function run(command, args) {
    const built = spawnSync(command, args, { cwd: source, stdio: "inherit" });
    if (built.error || built.status !== 0)
      throw new Error(
        `Computer-use helper command failed: ${command} ${args.join(" ")} (${built.error?.message ?? `exit ${built.status ?? built.signal}`}).`,
        { cause: built.error },
      );
  }
  const buildArguments = [
    `+${RUST_TOOLCHAIN}`,
    "build",
    "--locked",
    "--release",
    "--target-dir",
    targetDirectory,
  ];
  const suffix = process.platform === "win32" ? ".exe" : "";
  const output = join(desktopDirectory, "resources", `ryco-computer-use-helper${suffix}`);
  mkdirSync(dirname(output), { recursive: true });
  const handshake = (binary) => {
    try {
      if (process.platform === "win32" && !windowsPeMatchesArch(readFileSync(binary), arch))
        return false;
      const checked = spawnSync(binary, ["--hello"], { encoding: "utf8" });
      return checked.status === 0 && JSON.parse(checked.stdout).protocolVersion === 3;
    } catch {
      return false;
    }
  };
  if (process.platform !== "darwin" && arch !== process.arch)
    throw new Error(`Build the native helper on a ${arch} runner; this runner is ${process.arch}.`);
  buildCachedNativeBinary({
    name: "computer-use",
    key: cacheKey,
    output,
    validate: handshake,
    build(binary) {
      if (process.platform === "darwin") {
        const target = "aarch64-apple-darwin";
        run(rustup, ["target", "add", "--toolchain", RUST_TOOLCHAIN, target]);
        run(cargo, [...buildArguments, "--target", target]);
        copyFileSync(join(targetDirectory, target, "release/ryco-computer-use"), binary);
      } else {
        run(cargo, buildArguments);
        copyFileSync(join(targetDirectory, "release", `ryco-computer-use${suffix}`), binary);
      }
    },
  });
  cpSync(
    join(desktopDirectory, "browser-extension"),
    join(desktopDirectory, "resources/browser-extension"),
    {
      recursive: true,
    },
  );
  const licenses = join(desktopDirectory, "resources/computer-use-licenses");
  mkdirSync(licenses, { recursive: true });
  for (const file of ["LICENSE", "UPSTREAM.md"])
    copyFileSync(join(source, file), join(licenses, file));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildComputerUseHelper(desktop, { development: process.argv.includes("--dev") });
}
