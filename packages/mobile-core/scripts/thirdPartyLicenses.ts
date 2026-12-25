/**
 * The open source licenses of the SwiftUI app: the npm packages in the core's bundle, and what the
 * app has from elsewhere (Swift packages, vendored C, fonts, icons, adapted code), which
 * `third-party-licenses.config.json` lists as the notices of `iphone`.
 *
 * Every build of the app makes the list again from the modules it has just bundled, so it cannot
 * fall behind. `test/thirdPartyLicenses.test.ts` holds the rest of it to the app's sources.
 */
import * as path from "node:path";

import {
  encodeThirdPartyLicenseManifest,
  type EncodedThirdPartyLicenseManifest,
} from "@ryco/shared/thirdPartyLicenses";

import {
  findUnlistedBundledPackages,
  generateThirdPartyLicenseManifest,
} from "../../../scripts/lib/third-party-licenses.ts";

const root = path.resolve(import.meta.dirname, "..");
export const REPOSITORY = path.resolve(root, "../..");
export const LICENSES_CONFIG = path.join(REPOSITORY, "third-party-licenses.config.json");
export const LICENSE_BUNDLE = "iphone";

/** Fails when a bundled package has no notice to ship. */
export async function iphoneLicenses(
  modules: Iterable<string>,
): Promise<EncodedThirdPartyLicenseManifest> {
  // The module ids of a build may end in a query.
  const files = [...modules].map((id) => id.replace(/\?.*$/u, ""));
  const manifest = await generateThirdPartyLicenseManifest({
    configFile: LICENSES_CONFIG,
    packageManifests: [{ bundle: LICENSE_BUNDLE, path: path.join(root, "package.json") }],
  });
  const unlisted = await findUnlistedBundledPackages(manifest, files);
  if (unlisted.length > 0) {
    throw new Error(`The core bundles packages without a license notice: ${unlisted.join(", ")}`);
  }
  const bundled = new Set(await findUnlistedBundledPackages({ entries: [] }, files));
  return encodeThirdPartyLicenseManifest({
    ...manifest,
    // The runtime packages also have dependencies only a server or a browser uses.
    entries: manifest.entries.filter(
      (entry) => entry.kind !== "package" || bundled.has(`${entry.name}@${entry.version ?? ""}`),
    ),
  });
}
