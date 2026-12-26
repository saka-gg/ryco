import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";

// Proposed standalone packaging contract. Desktop's private helper protocol
// belongs to its signed parent and cannot be reused as a CLI handshake.
const isManifest = Schema.is(
  Schema.Struct({
    kind: Schema.Literal("ryco-cli-computer-use"),
    target: Schema.String,
    version: Schema.String,
    protocol: Schema.Literal(1),
  }),
);
const maxManifestBytes = 4096;

interface Host {
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly baseDir: string;
}

function companionTarget({ platform, arch }: Host) {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "win32" && (arch === "x64" || arch === "arm64")) return `win32-${arch}` as const;
  return null;
}

type Target = NonNullable<ReturnType<typeof companionTarget>>;

type CompanionStatus = "incompatible" | "unreadable" | "missing" | "unverified";

async function inspectCompanion(
  baseDir: string,
  target: Target,
  version: string,
): Promise<CompanionStatus> {
  const root = join(baseDir, "companions", "computer-use");
  const path = join(root, "manifest.json");
  try {
    // All paths are fixed by the CLI. Never follow a manifest-provided path,
    // execute an artifact, or treat a locally supplied signature claim as proof.
    for (const dir of [join(baseDir, "companions"), root]) {
      if (!(await lstat(dir)).isDirectory()) return "incompatible";
    }
    const info = await lstat(path);
    if (!info.isFile() || info.size > maxManifestBytes) return "incompatible";
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let manifest: unknown;
    try {
      const buffer = Buffer.alloc(maxManifestBytes + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead !== info.size) return "unreadable";
      manifest = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    } finally {
      await file.close();
    }
    if (!isManifest(manifest) || manifest.target !== target || manifest.version !== version) {
      return "incompatible";
    }

    let directory = root;
    const mac = target === "darwin-arm64";
    if (mac) {
      for (const component of ["Ryco CLI Computer Use.app", "Contents", "MacOS"]) {
        directory = join(directory, component);
        if (!(await lstat(directory)).isDirectory()) return "incompatible";
      }
    }
    const payload = await lstat(
      join(directory, mac ? "RycoCLIComputerUse" : "ryco-cli-computer-use.exe"),
    );
    if (!payload.isFile() || payload.size === 0) return "incompatible";
    // No standalone release pins or platform signature verifier ship yet.
    return "unverified";
  } catch (error) {
    if (error instanceof SyntaxError) return "incompatible";
    return error instanceof Error && "code" in error && error.code === "ENOENT"
      ? "missing"
      : "unreadable";
  }
}

export async function inspectReadiness(host: Host) {
  const target = companionTarget(host);
  const companion = target
    ? await inspectCompanion(host.baseDir, target, host.version)
    : "unsupported";
  return {
    platform: host.platform,
    arch: host.arch,
    desktop: {
      beta: target === "darwin-arm64" ? "macos-beta" : "unavailable",
      legacyHelper: host.platform === "win32" && target ? "windows-unverified" : "not-checked",
      installation: "not-checked",
    },
    cli: {
      version: host.version,
      target,
      nativeControl: "unavailable",
      companion,
      signature: "unverified",
      permissions: "unverified",
    },
  } as const;
}

export function formatReadiness(report: Awaited<ReturnType<typeof inspectReadiness>>) {
  const { desktop, cli } = report;
  const capability =
    desktop.beta === "macos-beta"
      ? "macOS beta available with local setup"
      : desktop.legacyHelper === "windows-unverified"
        ? "beta unavailable, Windows legacy helper unverified"
        : "beta unavailable";
  return [
    `Platform (Node runtime): ${report.platform} ${report.arch}`,
    `Desktop: ${capability} (installation not checked).`,
    `Standalone CLI ${cli.version}: native control unavailable. No standalone companion has shipped.`,
    `CLI companion: ${cli.companion} (target: ${cli.target ?? "unsupported"}).`,
    "Signature and native permissions: unverified. No helper was started.",
  ].join("\n");
}
