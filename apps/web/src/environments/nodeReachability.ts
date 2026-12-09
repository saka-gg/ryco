import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import type { EnvironmentId } from "@ryco/contracts";
import { useMemo } from "react";

import { readNodeCatalog, useNodeCatalog } from "./nodeCatalog";

/**
 * Which nodes a new draft can start on right now, read from the node catalog
 * (the primary, saved environments, Desktop Hub machines and hosted nodes).
 *
 * Only a node the catalog reports offline is unreachable: one that is
 * connecting may still take the draft (a hosted node connects for it), and an
 * environment the catalog does not list is left to the attempt itself.
 */

const NO_ENVIRONMENTS: ReadonlySet<EnvironmentId> = new Set();

export function offlineEnvironmentIdsOf(
  nodes: ReadonlyArray<Pick<NodeCatalogEntry, "environmentId" | "presence">>,
): ReadonlySet<EnvironmentId> {
  const offline = nodes.filter((node) => node.presence === "offline");
  return offline.length === 0
    ? NO_ENVIRONMENTS
    : new Set(offline.map((node) => node.environmentId));
}

/** The environments whose node is offline, kept as one set while the catalog reads the same. */
export function useOfflineEnvironmentIds(): ReadonlySet<EnvironmentId> {
  const nodes = useNodeCatalog();
  return useMemo(() => offlineEnvironmentIdsOf(nodes), [nodes]);
}

/**
 * Why nothing can be started on `environmentId`, which has no connection: in
 * the node's own name, instead of the environment id nobody recognizes.
 */
export function unreachableNodeMessage(
  environmentId: EnvironmentId,
  nodes: ReadonlyArray<
    Pick<NodeCatalogEntry, "environmentId" | "label" | "presence">
  > = readNodeCatalog(),
): string {
  const node = nodes.find((entry) => entry.environmentId === environmentId);
  if (!node) return "This device is not connected. Reconnect to it and try again.";
  if (node.presence === "offline") {
    return `${node.label} is offline. Start the thread on another device, or try again once it is back online.`;
  }
  return `${node.label} is not connected yet. Try again in a moment.`;
}
