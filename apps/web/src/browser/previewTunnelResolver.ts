/**
 * Answers the desktop app's preview forwards (`desktopBridge.previewForward`): for each
 * connection a forward carries, a fresh tunnel URL minted from the environment's current
 * connection, or `null` when it has none that carries tunnels (not connected, or a Hub relay).
 * The node checks the session, the port and its setting on every tunnel.
 *
 * It also ends forwards with their environment: when an environment with forwards is no longer
 * connected (disconnected, removed, signed out), its forwards stop and close what they carry.
 * A reconnect within the same connection keeps them.
 *
 * Started once per desktop window, apart from the Browser panel: forwards outlive the panel
 * (their tabs do), and their connections keep asking while it is closed.
 */
import { EnvironmentId } from "@ryco/contracts";

import {
  listEnvironmentConnections,
  readEnvironmentConnection,
  subscribeEnvironmentConnections,
} from "../environments/runtime";

/** The forwarded environments that have no connection any more. */
export function disconnectedForwardEnvironments(
  forwarded: Iterable<string>,
  connected: ReadonlySet<string>,
): string[] {
  return [...new Set(forwarded)].filter((environmentId) => !connected.has(environmentId));
}

export function startPreviewTunnelResolver(): () => void {
  const bridge = window.desktopBridge?.previewForward;
  if (!bridge) return () => undefined;
  // A document that starts over (a reload) holds nothing yet: drop the previous one's holds.
  void bridge.releaseHolds().catch(() => undefined);
  const unregister = bridge.registerTunnelResolver(async ({ environmentId, port }) => {
    const tunnel = readEnvironmentConnection(EnvironmentId.make(environmentId))?.client
      .previewTunnel;
    return tunnel ? await tunnel.socketUrl(port) : null;
  });

  let forwarded: ReadonlyArray<string> = [];
  const stopDisconnected = () => {
    if (forwarded.length === 0) return;
    const connected = new Set<string>(
      listEnvironmentConnections().map((connection) => connection.environmentId),
    );
    for (const environmentId of disconnectedForwardEnvironments(forwarded, connected)) {
      void bridge.stopEnvironment(environmentId).catch(() => undefined);
    }
  };
  const unsubscribeForwards = bridge.onChange((forwards) => {
    forwarded = forwards.map((forward) => forward.environmentId);
    stopDisconnected();
  });
  const unsubscribeConnections = subscribeEnvironmentConnections(stopDisconnected);
  return () => {
    unregister();
    unsubscribeForwards();
    unsubscribeConnections();
  };
}
