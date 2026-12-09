/**
 * Answers the desktop app's preview forwards (`desktopBridge.previewForward`): for each
 * connection a forward carries, a fresh tunnel URL minted from the environment's current
 * connection, or `null` when it has none that carries tunnels (not connected, or a Hub relay).
 * The node checks the session, the port and its setting on every tunnel.
 *
 * Started once per desktop window, apart from the Browser panel: forwards outlive the panel
 * (their tabs do), and their connections keep asking while it is closed.
 */
import { EnvironmentId } from "@ryco/contracts";

import { readEnvironmentConnection } from "../environments/runtime";

export function startPreviewTunnelResolver(): () => void {
  const bridge = window.desktopBridge?.previewForward;
  if (!bridge) return () => undefined;
  return bridge.registerTunnelResolver(async ({ environmentId, port }) => {
    const tunnel = readEnvironmentConnection(EnvironmentId.make(environmentId))?.client
      .previewTunnel;
    return tunnel ? await tunnel.socketUrl(port) : null;
  });
}
