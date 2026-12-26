// Explicit, separate build. Never part of npm install, node startup or Desktop packaging.
import { execFileSync } from "node:child_process";
import {
  archiveName,
  previewVersion,
  reviewedCandidate,
  sha256,
  requireAcceptedNotarization,
} from "./macPreviewRelease.ts";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyBundle } from "../src/cli/macPreview.ts";
import pkg from "../package.json" with { type: "json" };
import {
  macBinary,
  macBundle,
  macBundleId,
  macExecutable,
  macManifest,
} from "../src/cli/computerUsePackage.ts";
import {
  COMPUTER_DENYLIST_BUNDLE_IDS,
  COMPUTER_DENYLIST_BUNDLE_PREFIXES,
  COMPUTER_DENYLIST_APP_NAMES,
} from "../src/computer/computerExclusions.ts";

const [output, mode, identity, teamId, profile, ...extra] = process.argv.slice(2);
const release = mode === "--release";
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  !output ||
  extra.length ||
  (release
    ? !identity || identity === "-" || !teamId || !/^[A-Z0-9]{10}$/.test(teamId) || !profile
    : mode !== undefined)
) {
  throw new Error(
    "Usage on macOS arm64: node apps/server/scripts/buildMacPreview.ts NEW_DIRECTORY [--release IDENTITY TEAM_ID NOTARY_PROFILE]",
  );
}
const version = previewVersion(process.env.MAC_PREVIEW_VERSION ?? pkg.version);
const keychain = process.env.MAC_PREVIEW_KEYCHAIN;
const keychainArgs = keychain ? ["--keychain", keychain] : [];
const root = resolve(output);
const source = resolve(import.meta.dirname, "../native/mac-computer-use");
const app = join(root, macBundle);
const contents = join(app, "Contents");
const binary = macBinary(app);
mkdirSync(root, { mode: 0o700 });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(join(contents, "Resources"));
copyFileSync(
  resolve(import.meta.dirname, "../../desktop/resources/icon.icns"),
  join(contents, "Resources", "icon.icns"),
);
const info = {
  CFBundleExecutable: macExecutable,
  CFBundleIdentifier: macBundleId,
  CFBundleIconFile: "icon.icns",
  CFBundleName: macBundle.slice(0, -4),
  CFBundlePackageType: "APPL",
  CFBundleShortVersionString: version,
  CFBundleVersion: version.split("-")[0],
  LSMinimumSystemVersion: "15.2",
  ExcludedIDs: [...COMPUTER_DENYLIST_BUNDLE_IDS],
  ExcludedNames: [...COMPUTER_DENYLIST_APP_NAMES],
  ExcludedPrefixes: COMPUTER_DENYLIST_BUNDLE_PREFIXES,
};
execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", join(contents, "Info.plist"), "-"], {
  input: JSON.stringify(info),
});
const run = (tool: string, ...args: string[]) =>
  execFileSync("/usr/bin/" + tool, args, { stdio: "inherit" });
run(
  "xcrun",
  "swiftc",
  "-O",
  "-target",
  "arm64-apple-macos15.2",
  ...(release ? ["-D", "RYCO_RELEASE"] : []),
  join(source, "main.swift"),
  "-o",
  binary,
);
run(
  "codesign",
  "--force",
  "--options",
  "runtime",
  "--entitlements",
  join(source, "entitlements.plist"),
  ...(release
    ? ["--timestamp", ...keychainArgs, "--sign", identity!]
    : ["--timestamp=none", "--sign", "-"]),
  app,
);
run("codesign", "--verify", "--strict", app);
if (release) {
  const zip = join(root, "preview.zip");
  run("ditto", "-c", "-k", "--keepParent", app, zip);
  const result = execFileSync(
    "/usr/bin/xcrun",
    [
      "notarytool",
      "submit",
      zip,
      "--keychain-profile",
      profile!,
      ...keychainArgs,
      "--wait",
      "--timeout",
      "25m",
      "--output-format",
      "json",
    ],
    { encoding: "utf8" },
  );
  requireAcceptedNotarization(result);
  run("xcrun", "stapler", "staple", app);

  const pin = { ...macManifest(version), teamId: teamId!, sha256: sha256(binary) };
  const archive = join(root, archiveName(version));
  run("ditto", "-c", "-k", "--keepParent", app, archive);
  // Validate what a user actually unpacks, including the stapled ticket.
  const extracted = join(root, "extracted");
  run("ditto", "-x", "-k", archive, extracted);
  const unpacked = join(extracted, macBundle);
  run("xcrun", "stapler", "validate", unpacked);
  await verifyBundle(unpacked, pin);
  const candidate = {
    ...pin,
    archiveSha256: sha256(archive),
    sourceCommit:
      process.env.GITHUB_SHA ??
      execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    runId: process.env.GITHUB_RUN_ID ?? "",
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? "",
  };
  if (process.env.GITHUB_ACTIONS) reviewedCandidate(version, [candidate]);
  writeFileSync(join(root, "candidate-pin.json"), JSON.stringify(candidate, null, 2) + "\n");
}
