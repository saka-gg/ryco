import * as fs from "node:fs";
import * as path from "node:path";

import { decodeThirdPartyLicenseManifest } from "@ryco/shared/thirdPartyLicenses";
import { expect, it } from "vite-plus/test";

import { readThirdPartyLicensesConfig } from "../../../scripts/lib/third-party-licenses.ts";
import {
  iphoneLicenses,
  LICENSE_BUNDLE,
  LICENSES_CONFIG,
  REPOSITORY,
} from "../scripts/thirdPartyLicenses.ts";

const IOS = path.join(REPOSITORY, "apps/ios");
const effect = path.join(
  fs.realpathSync(path.resolve(import.meta.dirname, "../node_modules/effect")),
  "dist/Effect.js",
);

/** Files of `apps/ios` the repository has, by their path in it. */
const sources = ["App", "Packages"].flatMap((directory) =>
  fs
    .readdirSync(path.join(IOS, directory), { recursive: true, encoding: "utf8" })
    .map((file) => path.join("apps/ios", directory, file))
    .filter((file) => !file.includes("/.build/") && !file.includes("/Tests/")),
);

const notices = async () =>
  (await readThirdPartyLicensesConfig(LICENSES_CONFIG)).config.customNotices.filter((notice) =>
    notice.bundles?.includes(LICENSE_BUNDLE),
  );

it("lists a bundled package and leaves out one that is not bundled", async () => {
  const { entries } = decodeThirdPartyLicenseManifest(await iphoneLicenses([effect]));
  const packages = entries.filter((entry) => entry.kind === "package").map(({ name }) => name);
  expect(packages).toEqual(["effect"]);
  expect(entries.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["DM Sans", "Oniguruma", "swift-cmark", "T3 Code", "xterm.js"]),
  );
});

it("lists every Swift package from elsewhere, in the version the app builds with", async () => {
  const listed = (await notices()).flatMap((notice) =>
    (notice.nativeDependencies ?? []).map((id) => `${id}@${notice.version}`),
  );
  const packages = [
    ...sources.filter((file) => path.basename(file) === "Package.swift"),
    "apps/ios/project.yml",
  ].map((file) => fs.readFileSync(path.join(REPOSITORY, file), "utf8"));
  const used = packages.flatMap((text) =>
    Array.from(
      text.matchAll(/url: "?(https:[^"\s]+?)(?:\.git)?"?(?:,\s*exact: "([^"]+)")?[)\s]/gu),
      ([, url, version]) => `spm:${url}@${version}`,
    ),
  );
  expect(used).not.toEqual([]);
  expect(used.filter((id) => !listed.includes(id))).toEqual([]);
});

it("lists everything copied into the app that brought a license along", async () => {
  const listed = (await notices()).flatMap((notice) => notice.noticeFiles ?? []);
  const licenses = sources.filter((file) =>
    /(?:licen[cs]e|copying|^ofl)/iu.test(path.basename(file)),
  );
  expect(licenses.length).toBeGreaterThan(3);
  expect(licenses.filter((file) => !file.endsWith(".swift") && !listed.includes(file))).toEqual([]);
});
