/**
 * localNetworkAddresses - The addresses of this machine that another device on
 * the same network reaches.
 *
 * @module localNetworkAddresses
 */
import type { NetworkInterfaceInfo } from "node:os";

import { isPrivateLanIpv4 } from "@ryco/shared/privateAddress";

/**
 * Interfaces that lead into this machine (containers, virtual machines, their
 * bridges), into a VPN, or to a phone tethered over it, never to the network
 * the person's other devices are on.
 */
const NOT_A_LOCAL_NETWORK =
  /^(?:lo\d*|docker|br-|bridge\d|veth(?!ernet)|virbr|vnet|vmnet|vboxnet|lxc|lxd|incus|cni|flannel|cali|cilium|podman|kube|nerdctl|utun|tun|tap|wg|ppp|ipsec|zt|nordlynx|proton|mullvad|awdl|llw|ap\d|vEthernet \((?:Default Switch|WSL|nat|docker))|virtualbox|vmware|hyper-v|tailscale|wireguard|openvpn|zerotier|loopback/iu;

/** This machine's private IPv4 addresses on real networks, each once, in the system's order. */
export function localNetworkAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): ReadonlyArray<string> {
  const addresses = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (NOT_A_LOCAL_NETWORK.test(name)) continue;
    for (const entry of entries ?? []) {
      // `family` was a number in some Node releases.
      const ipv4 = entry.family === "IPv4" || (entry.family as unknown) === 4;
      if (!entry.internal && ipv4 && isPrivateLanIpv4(entry.address)) addresses.add(entry.address);
    }
  }
  return [...addresses];
}
