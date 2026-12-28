import type { DesktopDiscoveredSshHost } from "@ryco/contracts";
import type {
  DesktopNearbyFailure,
  DesktopNearbyNetworkDevice,
  DesktopNearbyTailscaleDevice,
} from "@ryco/contracts/desktop-nearby-devices";

/** What the Hub adds to a name nobody chose: " · 7K2Q" (`HubEnrollmentLabel.ts`). */
const AUTOMATIC_TAG = / · [0-9A-HJKMNP-TV-Z]{4}$/u;

/** A device's name without what the Hub or the network put behind it. */
export function plainDeviceName(label: string): string {
  return label.replace(AUTOMATIC_TAG, "").replace(/\.local$/iu, "");
}

/** Equal for "Sam's Mac mini", "Sams-Mac-mini.local" and "sams-mac-mini · 7K2Q". */
const nameKey = (label: string): string =>
  plainDeviceName(label)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** What the account and this app know, for telling a found device from a new one. */
export interface KnownDevices {
  readonly nodes: ReadonlyArray<{ readonly environmentId: string; readonly label: string }>;
  /**
   * The ids the account's devices go by themselves, which the Hub's differ
   * from: known for the ones this app has a direct way to.
   */
  readonly ownIds: ReadonlySet<string>;
}

/** The account's device that a found one is, as far as it can be told; its name on the account. */
export function addedAs(
  device: Pick<DesktopNearbyTailscaleDevice, "name" | "ryco">,
  known: KnownDevices,
): string | null {
  const { ryco } = device;
  const names = new Set([nameKey(device.name), ...(ryco === null ? [] : [nameKey(ryco.label)])]);
  names.delete("");
  const node = known.nodes.find(
    (candidate) =>
      candidate.environmentId === ryco?.environmentId || names.has(nameKey(candidate.label)),
  );
  if (node !== undefined) return node.label;
  return ryco !== null && known.ownIds.has(ryco.environmentId) ? ryco.label : null;
}

/** Tailscale's computers: the ones to offer, those that can be used now first, and the added ones. */
export function sortTailscaleDevices(
  devices: ReadonlyArray<DesktopNearbyTailscaleDevice>,
  known: KnownDevices,
  onNetwork: ReadonlyArray<DesktopNearbyNetworkDevice>,
): {
  readonly offered: ReadonlyArray<DesktopNearbyTailscaleDevice>;
  readonly added: ReadonlyArray<string>;
} {
  const nearby = new Set(onNetwork.map((device) => nameKey(device.name)));
  const offered: DesktopNearbyTailscaleDevice[] = [];
  const added = new Set<string>();
  for (const device of devices) {
    const label = addedAs(device, known);
    if (label !== null) added.add(plainDeviceName(label));
    // Found on the network as well: that way adds it, with one press.
    else if (!nearby.has(nameKey(device.name))) offered.push(device);
  }
  const rank = (device: DesktopNearbyTailscaleDevice) =>
    device.online ? (device.ryco === null ? 1 : 0) : 2;
  return {
    offered: offered.toSorted((left, right) => rank(left) - rank(right)),
    added: [...added],
  };
}

const firstLabel = (host: string) => host.split(".", 1)[0]!;
/** They stand in the configuration for their key, and are nobody's computer. */
const GIT_HOSTS =
  /^(?:.+\.)?(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|sr\.ht|dev\.azure\.com|visualstudio\.com)$/iu;
const IP_ADDRESS = /^[\d.]+$|:/u;

/** Hosts of the SSH configuration that no other group shows and the account does not have. */
export function newSshHosts(
  hosts: ReadonlyArray<DesktopDiscoveredSshHost>,
  known: KnownDevices,
  shown: ReadonlyArray<{ readonly name: string; readonly address: string }>,
): ReadonlyArray<DesktopDiscoveredSshHost> {
  const names = new Set(
    [...known.nodes.map((node) => node.label), ...shown.map((d) => d.name)].map(nameKey),
  );
  const addresses = new Set(shown.map((device) => device.address));
  return hosts.filter(
    ({ alias, hostname, source }) =>
      // Known hosts hold every Git service a person ever used; what they named themselves is theirs.
      source === "ssh-config" &&
      !/[*?!]/u.test(alias) &&
      !GIT_HOSTS.test(alias) &&
      !addresses.has(hostname) &&
      !(IP_ADDRESS.test(alias) ? false : names.has(nameKey(firstLabel(alias)))),
  );
}

export function networkDeviceDetail(device: DesktopNearbyNetworkDevice): string {
  const kind = device.kind === "app" ? "Ryco app" : "Ryco server";
  return `${kind} ${device.version} · ${device.address}`;
}

const SYSTEMS = { darwin: "macOS", linux: "Linux", windows: "Windows" } as const;

export function tailscaleDeviceDetail(device: DesktopNearbyTailscaleDevice): string {
  if (!device.online) return `${SYSTEMS[device.os]} · offline, so nobody can tell if it runs Ryco`;
  return device.ryco === null
    ? `${SYSTEMS[device.os]} · no Ryco answered`
    : `${SYSTEMS[device.os]} · runs Ryco ${device.ryco.version}, but not on this account`;
}

/** Why a device was not added, and what helps. */
export function nearbyFailureText(
  failure: DesktopNearbyFailure | "mismatch" | "unknown",
  name: string,
): string {
  switch (failure) {
    case "busy":
      return `${name} is talking to somebody else right now. Try again in a moment.`;
    case "declined":
      return `Somebody at ${name} said no.`;
    case "added":
      return `${name} has an account by now. If it is yours, it shows on your home page; if not, choose Leave this Hub on it first.`;
    case "expired":
      return `Nobody answered at ${name} in time.`;
    case "unreachable":
      return `${name} does not answer any more. Check that Ryco is still open there and on the same network.`;
    case "other-hub":
      return `${name} joins another Hub than this app. Set the same Hub address on both.`;
    case "mismatch":
      return `The Hub has other details about ${name} than the device itself. Nothing was added.`;
    case "unknown":
      return `The Hub did not say whether ${name} was added. Look on your home page before you try again.`;
    case "failed":
      return `${name} could not get a code from the Hub. Check its connection to the internet.`;
  }
}

/** Read as two groups, like the device shows them. */
export const spacedCode = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;
