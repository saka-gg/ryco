const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d{2}|[1-9]?\\d)";
const RFC1918 = new RegExp(
  `^(?:10\\.${OCTET}|192\\.168|172\\.(?:1[6-9]|2\\d|3[01]))\\.${OCTET}\\.${OCTET}$`,
  "u",
);

/**
 * A private IPv4 address of a local network (RFC 1918), written plainly. Not
 * link-local, not Tailscale's carrier-grade range, not loopback, and no other
 * spelling of one: what decides over it also reads it from URLs and sockets.
 */
export function isPrivateLanIpv4(address: string): boolean {
  return RFC1918.test(address);
}
