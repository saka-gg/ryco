import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { macManifest } from "../src/cli/computerUsePackage.ts";
import {
  archiveName,
  assertCandidateRun,
  developerIdentity,
  prepareRelease,
  previewVersion,
  requireAcceptedNotarization,
  reviewedCandidate,
  type PreviewCandidate,
} from "./macPreviewRelease.ts";

const version = "1.2.3-rc.1";
const archive = "synthetic ZIP";
const pin = {
  ...macManifest(version),
  teamId: "TESTTEAM01",
  sha256: "1".repeat(64),
  archiveSha256: createHash("sha256").update(archive).digest("hex"),
  sourceCommit: "2".repeat(40),
  runId: "456",
  attempt: "2",
};
const run = {
  id: 456,
  run_attempt: 2,
  head_branch: "main",
  head_sha: pin.sourceCommit,
  head_repository: { full_name: "saka-gg/ryco" },
  conclusion: "success",
  path: ".github/workflows/mac-preview-release.yml",
  event: "workflow_dispatch",
};

describe("Mac preview candidates", () => {
  it("uses the CLI version, including the prerelease suffix", () => {
    expect(previewVersion("v1.2.3")).toBe("1.2.3");
    expect(archiveName(version)).toBe("ryco-preview-1.2.3-rc.1-darwin-arm64.zip");
    expect(reviewedCandidate(version, [pin])).toEqual(pin);
    expect(reviewedCandidate("1.2.3", [pin])).toBeUndefined();
    expect(() => reviewedCandidate(version, [pin, pin])).toThrow("ambiguous");
  });

  it.each([
    "",
    "latest",
    "1.2.03",
    "1.0.0-rc.01",
    "1.0.0-nightly.20260203.4",
    "../1.0.0",
    "1.2.3\nother=bad",
  ])("rejects version %j", (value) => {
    expect(() => previewVersion(value)).toThrow();
  });

  it("selects exactly one Developer ID Application fingerprint from the expected team", () => {
    const fingerprint = "A".repeat(40);
    const valid = `  1) ${fingerprint} "Developer ID Application: Example (TESTTEAM01)"`;
    const other = valid.replace("TESTTEAM01", "TESTTEAM02");
    expect(
      developerIdentity([other, valid, "  2 valid identities found"].join("\n"), pin.teamId),
    ).toBe(fingerprint);
    for (const lines of [
      "",
      other,
      valid + "\n" + valid,
      valid.replace("Developer ID Application", "Apple Development"),
      valid.replace(fingerprint, "invalid"),
    ]) {
      expect(() => developerIdentity(lines, pin.teamId)).toThrow("one matching");
    }
  });

  it("requires a final Accepted result from notarytool", () => {
    requireAcceptedNotarization('{"status":"Accepted"}');
    for (const result of ["{}", "not JSON", '{"status":"Invalid"}', '{"status":"In Progress"}']) {
      expect(() => requireAcceptedNotarization(result)).toThrow();
    }
  });

  it.each([
    { target: "win32-arm64" },
    { protocol: 2 },
    { teamId: "unknown" },
    { sha256: "" },
    { archiveSha256: "" },
    { sourceCommit: "main" },
    { runId: "../1" },
    { attempt: "0" },
  ])("rejects invalid pin %j", (change) => {
    expect(() => reviewedCandidate(version, [{ ...pin, ...change }])).toThrow();
  });

  it.each([
    { id: 1 },
    { run_attempt: 1 },
    { head_branch: "topic" },
    { head_sha: "3".repeat(40) },
    { head_repository: { full_name: "fork/ryco" } },
    { head_repository: null },
    { event: "pull_request" },
    { path: ".github/workflows/release.yml" },
    { conclusion: "failure" },
    { conclusion: null },
  ])("rejects unrelated or incomplete runs %j", (change) => {
    expect(() => assertCandidateRun(pin, { ...run, ...change })).toThrow();
  });
});

describe("Mac preview promotion", () => {
  let dir: string;
  let output: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ryco-preview-release-"));
    output = join(dir, "outputs");
    vi.stubEnv("GITHUB_REPOSITORY", "saka-gg/ryco");
    vi.stubEnv("GITHUB_REF", "refs/heads/main");
    vi.stubEnv("GITHUB_OUTPUT", output);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  function github(metadata: PreviewCandidate, contents = archive) {
    return vi.fn((args: string[]) => {
      if (args[0] === "api") return JSON.stringify(run);
      writeFileSync(join(dir, "candidate-pin.json"), JSON.stringify(metadata));
      writeFileSync(join(dir, archiveName(version)), contents);
      return "";
    });
  }
  it("leaves unpinned releases alone without using GitHub", () => {
    const api = github(pin);
    prepareRelease("1.2.3", dir, [pin], api);
    expect(api).not.toHaveBeenCalled();
    expect(existsSync(output)).toBe(false);
  });
  it("does not promote a candidate from another branch", () => {
    vi.stubEnv("GITHUB_REF", "refs/heads/topic");
    const api = github(pin);
    expect(() => prepareRelease(version, dir, [pin], api)).toThrow("main");
    expect(api).not.toHaveBeenCalled();
  });
  it("promotes exactly the reviewed bytes from the selected attempt", () => {
    const api = github(pin);
    prepareRelease(version, dir, [pin], api);
    expect(api).toHaveBeenNthCalledWith(1, [
      "api",
      "repos/saka-gg/ryco/actions/runs/456/attempts/2",
    ]);
    expect(api).toHaveBeenNthCalledWith(2, [
      "run",
      "download",
      "456",
      "--repo",
      "saka-gg/ryco",
      "--name",
      "mac-preview-1.2.3-rc.1-2",
      "--dir",
      dir,
    ]);
    expect(readFileSync(output, "utf8")).toEqual(
      `archive=${archiveName(version)}\narchive_sha256=${pin.archiveSha256}\n`,
    );
  });
  it("fails closed on missing assets, changed archive or mismatched executable metadata", () => {
    for (const api of [
      () => JSON.stringify(run),
      github(pin, "other bytes"),
      github({ ...pin, sha256: "f".repeat(64) }),
    ]) {
      expect(() => prepareRelease(version, dir, [pin], api)).toThrow();
      expect(existsSync(output)).toBe(false);
    }
  });
});
