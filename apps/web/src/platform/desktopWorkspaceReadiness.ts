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
  let stops: Array<() => void> = [];
  const bind = () => {
    for (const stop of stops) stop();
    stops = listEnvironmentConnections()
      .filter((connection) => connection.knownEnvironment.source === "hub-hosted")
      .map((connection) => connection.sessionReadiness.subscribe(listener));
  };
  const stopWorkspace = subscribeDesktopWorkspaceState(listener);
  const stopConnections = subscribeEnvironmentConnections(() => {
    bind();
    listener();
  });
  bind();
  return () => {
    stopWorkspace();
    stopConnections();
    for (const stop of stops) stop();
  };
}
