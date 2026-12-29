import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCachedNativeBinary,
  desktopBuildArch,
  fingerprint,
  nativeBuildCacheDirectory,
  nativeBuildEnvironment,
  sourceTreeFingerprint,
} from "./native-build-cache.mjs";
import { RUST_TOOLCHAIN, rustTool, windowsPeMatchesArch } from "./rust-tools.mjs";

/**
 * Builds one of the small Windows helpers (`native/<source>`) into
 * `resources/<binary>.exe`, or reuses it. Windows only, on a runner of the
 * architecture it is for.
 */
export function buildWindowsRustHelper({ desktopDirectory, source, binary, development, answers }) {
  const directory = join(desktopDirectory, "native", source);
  const arch = desktopBuildArch({ development });
  if (arch !== process.arch)
    throw new Error(`Build the ${source} on a ${arch} runner; this runner is ${process.arch}.`);
  const key = fingerprint(
    `${source}-v1`,
    sourceTreeFingerprint(
      directory,
      process.env.CARGO_TARGET_DIR ? [resolve(directory, process.env.CARGO_TARGET_DIR)] : [],
    ),
    RUST_TOOLCHAIN,
    process.platform,
    arch,
    nativeBuildEnvironment(),
    readFileSync(fileURLToPath(import.meta.url)),
  );
  // Cargo's intermediates stay outside the checkout and are shared by worktrees.
  const targetDirectory = process.env.CARGO_TARGET_DIR
    ? resolve(directory, process.env.CARGO_TARGET_DIR)
    : join(nativeBuildCacheDirectory(), "cargo", `${source}-${RUST_TOOLCHAIN}`, key);
  const output = join(desktopDirectory, "resources", `${binary}.exe`);
  mkdirSync(dirname(output), { recursive: true });
  return buildCachedNativeBinary({
    name: source,
    key,
    output,
    validate(candidate) {
      try {
        return windowsPeMatchesArch(readFileSync(candidate), arch) && answers(candidate);
      } catch {
        return false;
      }
    },
    build(candidate) {
      const built = spawnSync(
        rustTool("cargo"),
        [`+${RUST_TOOLCHAIN}`, "build", "--locked", "--release", "--target-dir", targetDirectory],
        { cwd: directory, stdio: "inherit" },
      );
      if (built.error || built.status !== 0)
        throw new Error(
          `The ${source} did not build (${built.error?.message ?? `exit ${built.status ?? built.signal}`}).`,
          { cause: built.error },
        );
      copyFileSync(join(targetDirectory, "release", `${binary}.exe`), candidate);
    },
  });
}
