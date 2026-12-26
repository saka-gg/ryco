import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { constants, statSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type Release,
  companionDirectory,
  companionKind,
  companionProtocol,
  macBinary,
  macBundle,
  macBundleId,
  macExecutable,
  macManifest,
} from "./computerUsePackage.ts";

const environment = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" };
function system(tool: string, args: string[]) {
  return execFileSync("/usr/" + tool, args, {
    env: environment,
    timeout: 30000,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  }).trim();
}

export function requireLocalMac(interactive: boolean) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Preview requires a native macOS arm64 CLI.");
  if (
    !interactive ||
    process.env.SSH_CONNECTION ||
    process.env.SSH_TTY ||
    process.env.SSH_CLIENT ||
    !process.getuid?.() ||
    statSync("/dev/console").uid !== process.getuid() ||
    process.getuid() !== process.geteuid?.()
  ) {
    throw new Error("Use a local interactive terminal as the signed-in Mac user.");
  }
  const [major, minor] = system("bin/sw_vers", ["-productVersion"]).split(".").map(Number);
  if (!(major && (major > 15 || (major === 15 && minor !== undefined && minor >= 2)))) {
    throw new Error("The Mac companion requires macOS 15.2 or newer.");
  }
}

export function verifyMacSignature(app: string, teamId: string) {
  const requirement = `anchor apple generic and identifier "${macBundleId}" and certificate leaf[subject.OU] = "${teamId}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and notarized`;
  system("bin/codesign", ["--verify", "--strict", "--all-architectures", "-R=" + requirement, app]);
  system("sbin/spctl", ["--assess", "--type", "execute", app]);
}

// No plug-ins, nested helpers, links or alternate executables. Check the
// source before copying and the final installation again before each launch.
export async function verifyBundle(app: string, pin: Release, verify = verifyMacSignature) {
  const layout: Record<string, string[]> = {
    "": ["Contents"],
    // stapler writes the ticket directly under Contents. The identically named
    // file under _CodeSignature is the signed resource seal. Require both.
    Contents: ["Info.plist", "MacOS", "Resources", "_CodeSignature", "CodeResources"],
    "Contents/MacOS": [macExecutable],
    "Contents/Resources": ["icon.icns"],
    "Contents/_CodeSignature": ["CodeResources"],
  };
  const invalid = new Error(
    "The app layout, architecture or digest does not match the approved release.",
  );
  for (const [dir, names] of Object.entries(layout)) {
    const path = join(app, dir);
    if (!(await lstat(path)).isDirectory() || (await readdir(path)).length !== names.length)
      throw invalid;
    for (const name of names) {
      if (Object.hasOwn(layout, dir ? dir + "/" + name : name)) continue;
      const info = await lstat(join(path, name));
      if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > 32 * 1024 * 1024)
        throw invalid;
    }
  }
  const file = await open(
    macBinary(app),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024 || stat.size < 32) throw invalid;
    const bytes = Buffer.alloc(stat.size);
    if ((await file.read(bytes)).bytesRead !== stat.size) throw invalid;
    if (
      bytes.readUInt32LE(0) !== 0xfeedfacf ||
      bytes.readUInt32LE(4) !== 0x0100000c ||
      bytes.readUInt32LE(12) !== 2 ||
      createHash("sha256").update(bytes).digest("hex") !== pin.sha256
    )
      throw invalid;
  } finally {
    await file.close();
  }
  try {
    verify(app, pin.teamId);
  } catch {
    throw new Error("Mac signature, notarization or Gatekeeper assessment failed.");
  }
}

async function ownedDirectory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    throw new Error(
      "Use a user-owned Ryco home without shared write access or linked directories.",
    );
}

const macInstaller = {
  verify: verifyMacSignature,
  copy: (from: string, to: string) => {
    system("bin/ditto", [from, to]);
  },
};

export async function installPreview(
  baseDir: string,
  source: string,
  pin: Release,
  installer = macInstaller,
) {
  const app = resolve(source);
  await verifyBundle(app, pin, installer.verify);
  const parent = join(baseDir, "companions");
  const destination = companionDirectory(baseDir);
  await mkdir(baseDir, { recursive: true, mode: 0o700 });
  await ownedDirectory(baseDir);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await ownedDirectory(parent);
  if ((await readdir(parent)).includes("computer-use"))
    throw new Error("A companion is already installed. Remove it locally before replacing it.");
  const staging = await mkdtemp(join(parent, ".preview-"));
  try {
    const staged = join(staging, macBundle);
    installer.copy(app, staged);
    await verifyBundle(staged, pin, installer.verify);
    await writeFile(join(staging, "manifest.json"), JSON.stringify(macManifest(pin.version)), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(staging, destination);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function runPreview(baseDir: string, pin: Release, signal: AbortSignal) {
  const root = companionDirectory(baseDir);
  for (const path of [baseDir, join(baseDir, "companions"), root]) await ownedDirectory(path);
  // Keep the release verifier usable on a clean signing runner without npm dependencies.
  const { inspectReadiness } = await import("./computerUseReadiness.ts");
  const report = await inspectReadiness({
    baseDir,
    platform: process.platform,
    arch: process.arch,
    version: pin.version,
  });
  if (report.cli.companion !== "unverified")
    throw new Error("Install the matching Mac preview companion first.");
  const app = join(root, macBundle);
  await verifyBundle(app, pin);
  signal.throwIfAborted();
  const child = spawn(macBinary(app), [], {
    cwd: "/",
    env: environment,
    stdio: ["pipe", "pipe", "ignore"],
    signal,
  });
  await previewSession(child, pin.version);
}

interface PreviewProcess extends Pick<EventEmitter, "once"> {
  readonly stdin: Writable;
  readonly stdout: Readable;
  kill(): void;
}

export function previewSession(child: PreviewProcess, version: string) {
  return new Promise<void>((resolve, reject) => {
    const expected = `${companionKind} ${companionProtocol} ${version} single-window-preview\n`;
    let hello = "";
    let accepted = false;
    let finished = false;
    const fail = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      reject(new Error("The local Mac preview stopped unexpectedly or failed its handshake."));
    };
    let timer = setTimeout(fail, 10000);
    child.once("error", fail);
    child.stdin.once("error", fail);
    child.stdout.once("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      if (finished) return;
      hello += chunk.toString("utf8");
      if (accepted || !expected.startsWith(hello)) return fail();
      if (hello !== expected) return;
      clearTimeout(timer);
      timer = setTimeout(fail, 75000);
      accepted = true;
      child.stdin.write("preview\n");
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (accepted && code === 0) {
        finished = true;
        resolve();
      } else fail();
    });
  });
}
