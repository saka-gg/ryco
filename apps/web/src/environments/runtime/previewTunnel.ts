/**
 * Preview tunnel URLs for a direct connection (`@ryco/shared/previewTunnel`): the connection's
 * own authenticated socket URL, moved to the tunnel path, carrying the port and its fresh token
 * and nothing else (the node refuses any other parameter). Each call mints a new token, so each
 * forwarded connection follows the route the environment uses now.
 *
 * Hosted connections have none: a Hub relay channel carries RPC, never the node's sockets.
 */
import { PREVIEW_TUNNEL_PARAMS, PREVIEW_TUNNEL_WS_PATH } from "@ryco/shared/previewTunnel";

export function previewTunnelSocketUrl(
  socketUrl: (pathname: typeof PREVIEW_TUNNEL_WS_PATH) => Promise<string>,
): (port: number) => Promise<string> {
  return async (port) => {
    const authenticated = new URL(await socketUrl(PREVIEW_TUNNEL_WS_PATH));
    const token = authenticated.searchParams.get(PREVIEW_TUNNEL_PARAMS.wsToken);
    if (!token) throw new Error("The environment gave no socket token.");
    const url = new URL(authenticated.origin);
    url.protocol = authenticated.protocol;
    url.pathname = PREVIEW_TUNNEL_WS_PATH;
    url.searchParams.set(PREVIEW_TUNNEL_PARAMS.port, String(port));
    url.searchParams.set(PREVIEW_TUNNEL_PARAMS.wsToken, token);
    return url.toString();
  };
}
