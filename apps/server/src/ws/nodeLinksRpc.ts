import { NODE_LINK_WS_METHODS, NodeLinkRpcError } from "@ryco/contracts/node-links";
import { Effect, Option } from "effect";

import type { NodeLinksShape } from "../nodeLinks/NodeLinksService.ts";
import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/**
 * Linked nodes (`docs/linked-nodes.md`). Every call is an owner call (the shared access policy):
 * a link decides what another machine may do here, and a link's own session is at most an
 * operator, so a linked node never creates or widens links.
 */
export function makeNodeLinksHandlers(ctx: WsRpcContext) {
  const service: Effect.Effect<NodeLinksShape, NodeLinkRpcError> = Option.match(ctx.nodeLinks, {
    onNone: () =>
      Effect.fail(
        new NodeLinkRpcError({
          reason: "storage",
          message: "Linked nodes are unavailable on this node.",
        }),
      ),
    onSome: Effect.succeed,
  });
  const owner = <A, E>(method: string, run: (links: NodeLinksShape) => Effect.Effect<A, E>) =>
    observeRpcEffect(method, ctx.ownerEffect(method, Effect.flatMap(service, run)), {
      "rpc.aggregate": "server",
    });
  return defineWsHandlers({
    [NODE_LINK_WS_METHODS.list]: (_input) =>
      owner(NODE_LINK_WS_METHODS.list, (links) => links.list),
    [NODE_LINK_WS_METHODS.prepareOutbound]: (input) =>
      owner(NODE_LINK_WS_METHODS.prepareOutbound, (links) => links.prepareOutbound(input)),
    [NODE_LINK_WS_METHODS.prepareInbound]: (input) =>
      owner(NODE_LINK_WS_METHODS.prepareInbound, (links) => links.prepareInbound(input)),
    [NODE_LINK_WS_METHODS.addOutbound]: (input) =>
      owner(NODE_LINK_WS_METHODS.addOutbound, (links) => links.addOutbound(input)),
    [NODE_LINK_WS_METHODS.updateOutbound]: (input) =>
      owner(NODE_LINK_WS_METHODS.updateOutbound, (links) => links.updateOutbound(input)),
    [NODE_LINK_WS_METHODS.remove]: (input) =>
      owner(NODE_LINK_WS_METHODS.remove, (links) =>
        (input.direction === "outbound"
          ? links.removeOutbound(input.linkId)
          : links.removeInbound(input.linkId)
        ).pipe(Effect.map((removed) => ({ removed }))),
      ),
  });
}
