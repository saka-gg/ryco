import type { Translator } from "@ryco/client-runtime/i18n";
import type { settingsNodeLinksMessages } from "@ryco/client-runtime/i18n/messages/settingsNodeLinks";
import { useSyncExternalStore } from "react";

import { readNodeCatalogSnapshot } from "../../environments/nodeCatalog";
import { subscribeNodeIdentities } from "../../environments/nodeIdentity";
import { readNodeHubFacts, readNodeOwnFacts } from "../../environments/nodeLinksAccess";
import {
  buildLinkableNodes,
  sameLinkableNodes,
  type HubRegistrationNote,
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
    hub: readNodeHubFacts(),
  });
  if (!sameLinkableNodes(snapshot, next)) snapshot = next;
  return snapshot;
}

/**
 * Every node this app knows, with its own and Hub ids and why it can't be linked now. The
 * catalog's subscription also follows server configs, which carry the capability and the own
 * id, and Desktop's Hub machines, which carry the Hub ids.
 */
export function useLinkableNodes(): ReadonlyArray<LinkableNode> {
  return useSyncExternalStore(subscribeNodeIdentities, readLinkableNodes, readLinkableNodes);
}

/** Why a node can't be linked, in words; null when it can. */
export function linkableNodeReason(t: NodeLinksTranslator, node: LinkableNode): string | null {
  return node.unavailable === null
    ? null
    : t(`unavailable.${node.unavailable}`, { node: node.label });
}

/** How a direction's Hub registration went, in words. */
export function hubRegistrationText(
  t: NodeLinksTranslator,
  note: HubRegistrationNote,
  names: { readonly node: string; readonly peer: string },
): string {
  switch (note.kind) {
    case "registered":
      return note.hubOnly ? t("hub.registeredOnly", names) : t("hub.registered");
    case "skipped":
      return note.hubOnly ? t("hub.skippedOnly", names) : t("hub.skipped");
    case "failed":
      return t("hub.failed", { message: note.message });
  }
}
