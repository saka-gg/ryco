// The Mac signing runner only needs Node, Swift and Apple's tools. Keep this
// module dependency-free, including the code it shares with the CLI.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { approvedRelease, type Release } from "../src/cli/computerUsePackage.ts";
import releases from "../src/cli/macPreviewReleases.json" with { type: "json" };

// Parse the output of security find-identity, never a caller-provided identity.
export function developerIdentity(listing: string, teamId: string): string {
  const identities = listing.split(/\r?\n/).flatMap((line) => {
    const match =
      /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$/.exec(
        line,
      );
    return match?.[1] && match[2] === teamId ? [match[1]] : [];
  });
  if (identities.length !== 1 || !identities[0]) {
    throw new Error("Expected one matching Developer ID Application certificate.");
  }
  return identities[0];
}

export function requireAcceptedNotarization(result: string) {
  if (JSON.parse(result)?.status !== "Accepted") {
    throw new Error("Apple did not accept the preview app.");
  }
}

export interface PreviewCandidate extends Release {
  readonly archiveSha256: string;
  readonly sourceCommit: string;
  readonly runId: string;
  readonly attempt: string;
}

export function previewVersion(raw: string): string {
  const version = raw.replace(/^v/, "");
  if (
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(
      version,
    ) ||
    version.length > 100 ||
    version.includes("-nightly.") ||
    version
      .split("-")
      .slice(1)
      .join("-")
      .split(".")
      .some((part) => /^0\d+$/.test(part))
  ) {
    throw new Error("Expected an exact stable or prerelease version, e.g. 1.2.3 or 1.2.3-beta.1.");
  }
  return version;
}

export const archiveName = (version: string) =>
  `ryco-preview-${previewVersion(version)}-darwin-arm64.zip`;
export const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

export function reviewedCandidate(version: string, pins: readonly PreviewCandidate[] = releases) {
  const matching = pins.filter((pin) => pin.version === version);
  if (!matching.length) return undefined;
  const [pin] = matching;
  if (
    !pin ||
    matching.length !== 1 ||
    !approvedRelease(previewVersion(version), matching) ||
    !/^[a-f0-9]{64}$/.test(pin.archiveSha256) ||
    !/^[a-f0-9]{40}$/.test(pin.sourceCommit) ||
    !/^[1-9]\d*$/.test(pin.runId) ||
    !/^[1-9]\d*$/.test(pin.attempt)
  ) {
    throw new Error("Invalid or ambiguous reviewed Mac preview release.");
  }
  return pin;
}

interface CandidateRun {
  readonly id: number;
  readonly path: string;
  readonly event: string;
  readonly head_branch: string;
  readonly head_sha: string;
  readonly head_repository: { readonly full_name: string } | null;
  readonly conclusion: string | null;
  readonly run_attempt: number;
}

export function assertCandidateRun(pin: PreviewCandidate, run: CandidateRun) {
  if (
    String(run.id) !== pin.runId ||
    run.path !== ".github/workflows/mac-preview-release.yml" ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.head_repository?.full_name !== "saka-gg/ryco" ||
    run.head_sha !== pin.sourceCommit ||
    String(run.run_attempt) !== pin.attempt ||
    run.conclusion !== "success"
  ) {
    throw new Error("Mac preview must come from the approved successful main signing run.");
  }
}

export function verifyCandidateFiles(dir: string, pin: PreviewCandidate) {
  const archive = join(dir, archiveName(pin.version));
  const metadata = join(dir, "candidate-pin.json");
  const info = lstatSync(archive);
  const manifest = lstatSync(metadata);
  if (
    !info.isFile() ||
    info.size === 0 ||
    info.size > 64 * 1024 * 1024 ||
    !manifest.isFile() ||
    manifest.size > 4096 ||
    sha256(archive) !== pin.archiveSha256
  ) {
    throw new Error("Mac preview archive failed integrity checks.");
  }
  const candidate = JSON.parse(readFileSync(metadata, "utf8"));
  if (!isDeepStrictEqual(candidate, pin)) {
    throw new Error("Downloaded Mac preview metadata differs from the reviewed pin.");
  }
}

// Only the matching archive is copied to the unified workflow's desktop-*
// artifacts. Release jobs never re-sign, so the pinned executable stays identical.
export function prepareRelease(
  version: string,
  dir: string,
  pins: readonly PreviewCandidate[] = releases,
  github: (args: string[]) => string = (args) => execFileSync("gh", args, { encoding: "utf8" }),
) {
  const pin = reviewedCandidate(version, pins);
  if (!pin) return;
  if (
    process.env.GITHUB_REPOSITORY !== "saka-gg/ryco" ||
    process.env.GITHUB_REF !== "refs/heads/main"
  ) {
    throw new Error("Release the approved Mac preview from main.");
  }
  const run = github([
    "api",
    `repos/saka-gg/ryco/actions/runs/${pin.runId}/attempts/${pin.attempt}`,
  ]);
  assertCandidateRun(pin, JSON.parse(run));
  github([
    "run",
    "download",
    pin.runId,
    "--repo",
    "saka-gg/ryco",
    "--name",
    `mac-preview-${version}-${pin.attempt}`,
    "--dir",
    dir,
  ]);
  verifyCandidateFiles(dir, pin);
  appendFileSync(
    process.env.GITHUB_OUTPUT!,
    `archive=${archiveName(version)}\narchive_sha256=${pin.archiveSha256}\n`,
  );
}

if (import.meta.main) {
  const [, , mode, input, dir] = process.argv;
  if (mode === "version" && input) {
    const version = previewVersion(input);
    if (reviewedCandidate(version)) throw new Error("This version already has an approved pin.");
    process.stdout.write(version);
  } else if (mode === "identity" && input) {
    process.stdout.write(developerIdentity(readFileSync(0, "utf8"), input));
  } else if (mode === "prepare" && input && dir) {
    prepareRelease(input, dir);
  } else
    throw new Error("Expected version VERSION, identity TEAM_ID or prepare VERSION DIRECTORY.");
}
