import { subscribeEnvironmentSessionReadiness } from "@ryco/client-runtime/connection";
import type { EnvironmentId } from "@ryco/contracts";

import { subscribeNodeCatalog } from "./nodeCatalog";
import {
  listEnvironmentConnections,
  readEnvironmentConnection,
  subscribeEnvironmentConnections,
} from "./runtime";

/** Peers use their own server ids for links, even when reached by a Hub alias. */
export function readNodeDescriptor(environmentId: EnvironmentId) {
  return readEnvironmentConnection(environmentId)?.config.readNodeDescriptor() ?? undefined;
}

/** Follow catalog, server config and session changes in either arrival order. */
export function subscribeNodeIdentities(listener: () => void): () => void {
  const stopCatalog = subscribeNodeCatalog(listener);
  const stopSessions = subscribeEnvironmentSessionReadiness(
    { list: listEnvironmentConnections, subscribe: subscribeEnvironmentConnections },
    listener,
  );
  return () => {
    stopCatalog();
    stopSessions();
  };
}
