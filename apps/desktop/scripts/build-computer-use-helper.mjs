import { spawnSync } from "node:child_process";
import { mkdirSync, copyFileSync, cpSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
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
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Check the target architecture without executing the helper. In particular,
// Windows on Arm can run an x64 executable under emulation, so --hello alone
// cannot establish the architecture of the native artifact.
export function windowsPeMatchesArch(bytes, arch) {
  const machine = arch === "x64" ? 0x8664 : arch === "arm64" ? 0xaa64 : null;
  if (machine === null || bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a)
    return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pe = header.getUint32(0x3c, true);
  if (pe < 64 || pe > bytes.length - 26) return false;
  if (header.getUint32(pe, true) !== 0x00004550 || header.getUint16(pe + 4, true) !== machine)
    return false;
  const optionalSize = header.getUint16(pe + 20, true);
  const characteristics = header.getUint16(pe + 22, true);
  // PE32+ fixed optional header, executable image rather than DLL, and bounds.
  return (
    optionalSize >= 112 &&
    optionalSize <= bytes.length - pe - 24 &&
    (characteristics & 0x0002) !== 0 &&
    (characteristics & 0x2000) === 0 &&
    header.getUint16(pe + 24, true) === 0x020b
  );
}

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
    "1.98.1",
    process.platform,
    arch,
    process.platform === "darwin" ? swiftToolchainIdentity() : [],
    nativeBuildEnvironment(),
    readFileSync(fileURLToPath(import.meta.url)),
  );
  // Retain compiler intermediates outside cloud checkouts across worktrees.
  const targetDirectory = process.env.CARGO_TARGET_DIR
    ? resolve(source, process.env.CARGO_TARGET_DIR)
    : join(nativeBuildCacheDirectory(), "cargo", "computer-use-1.98.1", cacheKey);
  // A rustup.rs install puts the rustup proxies in CARGO_HOME/bin; a package-manager rustup
  // (Homebrew on GitHub's macOS images) puts them on PATH instead.
  const cargoBin = join(process.env.CARGO_HOME || join(homedir(), ".cargo"), "bin");
  const rustTool = (name) => {
    const installed = join(cargoBin, process.platform === "win32" ? `${name}.exe` : name);
    return existsSync(installed) ? installed : name;
  };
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
    "+1.98.1",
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
        run(rustup, ["target", "add", "--toolchain", "1.98.1", target]);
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
