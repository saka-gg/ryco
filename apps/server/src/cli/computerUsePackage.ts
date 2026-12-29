import releases from "./macPreviewReleases.json" with { type: "json" };
import { join } from "node:path";

export const companionKind = "ryco-cli-computer-use";
export const companionProtocol = 1;
export const macBundle = "Ryco CLI Computer Use.app";
export const macBundleId = "com.laurinfrank.ryco.cli.computer-use";
export const macExecutable = "RycoCLIComputerUse";
export const companionDirectory = (home: string) => join(home, "companions", "computer-use");
export const macBinary = (app: string) => join(app, "Contents", "MacOS", macExecutable);
export const macManifest = (version: string) => ({
  kind: companionKind,
  target: "darwin-arm64",
  protocol: companionProtocol,
  version,
});

export interface Release {
  readonly version: string;
  readonly kind: string;
  readonly protocol: number;
  readonly target: string;
  readonly teamId: string;
  readonly sha256: string;
}

// The only trust root is the reviewed list shipped in this CLI. A downloaded
// manifest or an environment override can never nominate a signer or hash.
export function approvedRelease(
  version: string,
  pins: readonly Release[] = releases,
): Release | undefined {
  const valid = pins.filter(
    (pin) =>
      pin.kind === companionKind &&
      pin.protocol === companionProtocol &&
      pin.target === "darwin-arm64" &&
      pin.version === version &&
      /^[A-Z0-9]{10}$/.test(pin.teamId) &&
      /^[a-f0-9]{64}$/.test(pin.sha256),
  );
  return valid.length === 1 ? valid[0] : undefined;
}
