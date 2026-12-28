/**
 * localNetworkAddresses - The addresses of this machine that another device on
 * the same network reaches.
 *
 * @module localNetworkAddresses
 */
import type { NetworkInterfaceInfo } from "node:os";

import { isPrivateLanIpv4 } from "./privateAddress.ts";

/**
 * Interfaces that lead into this machine (containers, virtual machines, their
 * bridges), into a VPN, or to a phone tethered over it, never to the network
 * the person's other devices are on.
 */
const NOT_A_LOCAL_NETWORK =
  /^(?:lo\d*|docker|br-|bridge\d|veth(?!ernet)|virbr|vnet|vmnet|vboxnet|lxc|lxd|incus|cni|flannel|cali|cilium|podman|kube|nerdctl|utun|tun|tap|wg|ppp|ipsec|zt|nordlynx|proton|mullvad|awdl|llw|ap\d|vEthernet \((?:Default Switch|WSL|nat|docker))|virtualbox|vmware|hyper-v|tailscale|wireguard|openvpn|zerotier|loopback/iu;

export interface LocalNetworkAddress {
  readonly address: string;
  readonly netmask: string;
}

/** This machine's places on real networks, each address once, in the system's order. */
export function localNetworks(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): ReadonlyArray<LocalNetworkAddress> {
  const networks = new Map<string, LocalNetworkAddress>();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (NOT_A_LOCAL_NETWORK.test(name)) continue;
    for (const entry of entries ?? []) {
      // `family` was a number in some Node releases.
      const ipv4 = entry.family === "IPv4" || (entry.family as unknown) === 4;
      if (entry.internal || !ipv4 || !isPrivateLanIpv4(entry.address)) continue;
      if (networks.has(entry.address)) continue;
      networks.set(entry.address, { address: entry.address, netmask: entry.netmask });
    }
  }
  return [...networks.values()];
}

/** This machine's private IPv4 addresses on real networks, each once, in the system's order. */
export function localNetworkAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): ReadonlyArray<string> {
  return localNetworks(interfaces).map((network) => network.address);
}

const ipv4Number = (address: string): number =>
  address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);

/** Whether `address` is another device on the same link: private, and in the network's own range. */
export function isOnLocalNetwork(network: LocalNetworkAddress, address: string): boolean {
  if (!isPrivateLanIpv4(address) || address === network.address) return false;
  const mask = ipv4Number(network.netmask);
  // Bitwise operators take 32 bits as signed; equal results still compare equal.
  return (ipv4Number(address) & mask) === (ipv4Number(network.address) & mask) && mask !== 0;
}
