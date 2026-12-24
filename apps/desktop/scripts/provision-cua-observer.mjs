import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import release from "../src/cuaObserverRelease.json" with { type: "json" };

// Stage separately from the input driver's cache. Its provenance covers only
// the patched binary, and must never vouch for a standalone release.
const destination = fileURLToPath(new URL("../resources/cua-driver/", import.meta.url));
mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(join(destination, ".observer-"));
try {
  const archive = process.env.RYCO_CUA_OBSERVER_ARCHIVE || join(staging, "release.tar.gz");
  if (!process.env.RYCO_CUA_OBSERVER_ARCHIVE) {
    const tag = "cua-driver-rs-v" + release.version;
    const asset = "cua-driver-rs-" + release.version + "-darwin-arm64-binary.tar.gz";
    execFileSync("curl", [
      "--fail",
      "--location",
      "--proto",
      "=https",
      "--retry",
      "3",
      "--max-time",
      "180",
      "--output",
      archive,
      "https://github.com/trycua/cua/releases/download/" + tag + "/" + asset,
    ]);
  }
  if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== release.sha256)
    throw new Error("Cua observer archive checksum mismatch");
  execFileSync("tar", ["-xzf", archive, "-C", staging, "cua-driver"]);
  const binary = join(staging, "cua-driver");
  chmodSync(binary, 0o755);
  const architectures = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim();
  if (!architectures.split(/\s+/).includes("arm64"))
    throw new Error(`Expected an arm64 Cua driver, found ${architectures}.`);
  execFileSync("codesign", [
    "--force",
    "--identifier",
    "com.laurinfrank.ryco.cua.observer",
    "--sign",
    process.env.RYCO_CUA_SIGN_IDENTITY || "-",
    binary,
  ]);
  renameSync(binary, join(destination, "cua-observer"));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
