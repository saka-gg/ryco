/**
 * The linked-node RPC method names (`nodeLinks.ts`), on their own so the RPC access policy can
 * classify them without loading the links' schemas into every client's app shell.
 *
 * @module nodeLinkMethods
 */
export const NODE_LINK_WS_METHODS = {
  list: "nodeLinks.list",
  prepareOutbound: "nodeLinks.prepareOutbound",
  prepareInbound: "nodeLinks.prepareInbound",
  addOutbound: "nodeLinks.addOutbound",
  updateOutbound: "nodeLinks.updateOutbound",
  remove: "nodeLinks.remove",
} as const;
