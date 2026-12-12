import { subscribeEnvironmentSessionReadiness } from "@ryco/client-runtime/connection";
import type { EnvironmentId } from "@ryco/contracts";

import {
  listEnvironmentConnections,
  readEnvironmentConnection,
  subscribeEnvironmentConnections,
} from "../environments/runtime";
import { subscribeDesktopWorkspaceState } from "./desktopWorkspace";

/**
 * Main can still show a connected machine while the renderer replaces its
 * socket. Only the renderer's accepted shell identifies the current attempt.
 * The workspace's permissions are a separate check for each caller.
 */
export function readDesktopWorkspaceShell(environmentId: EnvironmentId): object | null {
  const connection = readEnvironmentConnection(environmentId);
  return connection?.knownEnvironment.source === "hub-hosted" && connection.sessionReadiness.read()
    ? connection.shellSnapshotReadiness.read()
    : null;
}

/** Observe existing Hub connections and their replacements without creating demand. */
export function subscribeDesktopWorkspaceReadiness(listener: () => void): () => void {
  const stopWorkspace = subscribeDesktopWorkspaceState(listener);
  const stopConnections = subscribeEnvironmentSessionReadiness(
    {
      list: () =>
        listEnvironmentConnections().filter(
          (connection) => connection.knownEnvironment.source === "hub-hosted",
        ),
      subscribe: subscribeEnvironmentConnections,
    },
    listener,
  );
  return () => {
    stopWorkspace();
    stopConnections();
  };
}
