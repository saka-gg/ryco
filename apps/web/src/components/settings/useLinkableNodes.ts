import type { Translator } from "@ryco/client-runtime/i18n";
import type { settingsNodeLinksMessages } from "@ryco/client-runtime/i18n/messages/settingsNodeLinks";
import { useSyncExternalStore } from "react";

import { readNodeCatalogSnapshot, subscribeNodeCatalog } from "../../environments/nodeCatalog";
import { readNodeOwnFacts } from "../../environments/nodeLinksAccess";
import {
  buildLinkableNodes,
  sameLinkableNodes,
  type LinkableNode,
} from "./LinkedNodesSettings.logic";

export type NodeLinksTranslator = Translator<typeof settingsNodeLinksMessages.source>;

let snapshot: ReadonlyArray<LinkableNode> = [];

function readLinkableNodes(): ReadonlyArray<LinkableNode> {
  const catalog = readNodeCatalogSnapshot();
  const next = buildLinkableNodes({
    nodes: catalog.nodes,
    ownerEnvironmentIds: catalog.ownerEnvironmentIds,
    ownFacts: readNodeOwnFacts,
  });
  if (!sameLinkableNodes(snapshot, next)) snapshot = next;
  return snapshot;
}

/**
 * Every node this app knows, with its own id and why it can't be linked now. The catalog's
 * subscription also follows server configs, which carry the capability and the own id.
 */
export function useLinkableNodes(): ReadonlyArray<LinkableNode> {
  return useSyncExternalStore(subscribeNodeCatalog, readLinkableNodes, readLinkableNodes);
}

/** Why a node can't be linked, in words; null when it can. */
export function linkableNodeReason(t: NodeLinksTranslator, node: LinkableNode): string | null {
  return node.unavailable === null
    ? null
    : t(`unavailable.${node.unavailable}`, { node: node.label });
}
