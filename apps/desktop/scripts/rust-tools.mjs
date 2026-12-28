import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The toolchain of the desktop's Rust helpers (their rust-toolchain.toml, and the workflows). */
export const RUST_TOOLCHAIN = "1.98.1";

// A rustup.rs install puts the rustup proxies in CARGO_HOME/bin; a package-manager rustup
// (Homebrew on GitHub's macOS images) puts them on PATH instead.
export function rustTool(name) {
  const cargoBin = join(process.env.CARGO_HOME || join(homedir(), ".cargo"), "bin");
  const installed = join(cargoBin, process.platform === "win32" ? `${name}.exe` : name);
  return existsSync(installed) ? installed : name;
}

// Check the target architecture without executing the helper. In particular,
// Windows on Arm can run an x64 executable under emulation, so --hello alone
// cannot establish the architecture of the native artifact.
export function windowsPeMatchesArch(bytes, arch) {
  const machine = arch === "x64" ? 0x8664 : arch === "arm64" ? 0xaa64 : null;
  if (machine === null || bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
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
