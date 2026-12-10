/**
 * The preview tunnel: one WebSocket on the node's own origin that carries one TCP connection to
 * one of the node's loopback ports, so a client can show a dev server that runs on another
 * machine. The node picks the address itself (`127.0.0.1`, then `::1`); a client names only a
 * port. Nothing a client sends can make the node dial another host: the tunnel is never an open
 * proxy.
 *
 * The socket carries raw bytes both ways (binary messages only), so HTTP keep-alive, streaming
 * responses and WebSocket upgrades (HMR) pass through untouched, with the `Host` and `Origin`
 * headers the local browser sent.
 *
 * A refusal is an HTTP answer to the upgrade, never a close after it: the tunnel's only client is
 * the desktop app's forwarder, which reads the status and the refusal header, and a port with
 * nothing listening must not look like a lost session.
 *
 * @module previewTunnel
 */
import { isLoopbackHostname } from "./loopbackHost.ts";

export const PREVIEW_TUNNEL_WS_PATH = "/ws/preview-tunnel";

/** The only query parameters the tunnel accepts; anything else is refused. */
export const PREVIEW_TUNNEL_PARAMS = {
  port: "port",
  /** The short-lived socket token every authenticated socket carries. */
  wsToken: "wsToken",
} as const;

/**
 * What the desktop forwarder answers for an environment whose loopback is this computer's (a
 * saved route back to this machine): there the page opens without a forward. Shared, so the
 * window can tell that refusal from the others after it crossed the IPC boundary as plain text.
 */
export const PREVIEW_FORWARD_SAME_MACHINE_MESSAGE =
  "This environment runs on this computer: open its localhost directly.";

/** Set on every refusal, with the reason as its value. */
export const PREVIEW_TUNNEL_REFUSAL_HEADER = "x-ryco-preview-tunnel-refused";

export type PreviewTunnelRefusal =
  /** Port forwarding is turned off on the node (`previewPortForwarding`). */
  | "disabled"
  /** The session may not forward ports: the terminal tier (operators and owners) only. */
  | "forbidden"
  /** The port is the node's own server, which never takes a tunnelled connection. */
  | "forbidden-port"
  /** A missing or malformed port, or a parameter the tunnel does not take (such as a host). */
  | "invalid-request"
  /** Nothing accepts connections on the port's loopback addresses. */
  | "not-listening"
  /** The session or the node has as many tunnels open as it allows. */
  | "capacity";

export const PREVIEW_TUNNEL_REFUSAL_STATUS: Readonly<Record<PreviewTunnelRefusal, number>> = {
  disabled: 403,
  forbidden: 403,
  "forbidden-port": 403,
  "invalid-request": 400,
  "not-listening": 502,
  capacity: 503,
};

const REFUSALS = new Set<string>(Object.keys(PREVIEW_TUNNEL_REFUSAL_STATUS));

export function isPreviewTunnelRefusal(value: unknown): value is PreviewTunnelRefusal {
  return typeof value === "string" && REFUSALS.has(value);
}

/** The node dials these, in order, and nothing else. */
export const PREVIEW_TUNNEL_TARGET_HOSTS = ["127.0.0.1", "::1"] as const;

/** Tunnels one session may hold open at once; a page opens a handful, HMR one more. */
export const PREVIEW_TUNNEL_MAX_PER_SESSION = 128;
/** Tunnels the node holds open at once, across sessions. */
export const PREVIEW_TUNNEL_MAX_OPEN = 512;

/** A TCP port: decimal digits only, 1 to 65535. */
export function parsePreviewTunnelPort(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^[1-9]\d{0,4}$/u.test(value)) return null;
  const port = Number(value);
  return port <= 65_535 ? port : null;
}

/**
 * The tunnel's request: exactly one `port`, the socket token, and nothing else. A `host` (or any
 * other parameter) is refused rather than ignored, so a client that believes it can pick the
 * target finds out at once.
 */
export function parsePreviewTunnelRequest(
  params: URLSearchParams,
): { readonly port: number } | { readonly refusal: "invalid-request" } {
  const allowed = new Set<string>(Object.values(PREVIEW_TUNNEL_PARAMS));
  for (const key of params.keys()) {
    if (!allowed.has(key)) return { refusal: "invalid-request" };
  }
  const ports = params.getAll(PREVIEW_TUNNEL_PARAMS.port);
  const port = ports.length === 1 ? parsePreviewTunnelPort(ports[0]) : null;
  return port === null ? { refusal: "invalid-request" } : { port };
}

/**
 * The loopback port a preview address names, or `null` when it is not an `http(s)` address of
 * this machine. `0.0.0.0` counts: dev servers print it, and on the node it reaches loopback. An
 * address without a port names the scheme's default.
 */
export function previewLoopbackPort(address: string): number | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (!isLoopbackHostname(url.hostname, { unspecified: true, localhostSubdomains: true })) {
    return null;
  }
  if (url.port === "") return url.protocol === "https:" ? 443 : 80;
  return parsePreviewTunnelPort(url.port);
}

/**
 * The address a forwarded preview opens on this machine: the same path, query and fragment on
 * `localhost` at the forward's local port. `localhost` rather than the typed host, so a page
 * that was opened as `0.0.0.0` or `127.0.0.1` lands on the origin dev servers expect.
 */
export function forwardedPreviewUrl(address: string, localPort: number): string {
  const url = new URL(address);
  url.hostname = "localhost";
  url.port = String(localPort);
  return url.toString();
}

/**
 * Whether `url` is a tunnel socket URL for exactly `port`: a WebSocket scheme, the tunnel path,
 * no credentials in the authority. What the desktop forwarder checks before it dials a URL the
 * renderer handed it.
 */
export function isPreviewTunnelUrlFor(url: unknown, port: number): url is string {
  if (typeof url !== "string" || url.length > 8192) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "ws:" || parsed.protocol === "wss:") &&
      parsed.pathname === PREVIEW_TUNNEL_WS_PATH &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.searchParams.getAll(PREVIEW_TUNNEL_PARAMS.port).join() === String(port)
    );
  } catch {
    return false;
  }
}
