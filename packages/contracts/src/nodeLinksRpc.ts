/**
 * The linked-node RPCs (`nodeLinks.ts`). Every one is an owner call: creating
 * or removing a link decides what another machine may do here.
 *
 * A group of its own, like the project copy RPCs, so the app's boot never
 * loads their schemas. Exported as `@ryco/contracts/node-links-rpc`.
 *
 * @module nodeLinksRpc
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthRpcError } from "./auth.ts";
import {
  NODE_LINK_WS_METHODS,
  NodeLinkAddOutboundInput,
  NodeLinkInvite,
  NodeLinkList,
  NodeLinkOutbound,
  NodeLinkPrepareInboundInput,
  NodeLinkPrepareOutboundInput,
  NodeLinkPrepareOutboundResult,
  NodeLinkRemoveInput,
  NodeLinkRemoveResult,
  NodeLinkRpcError,
  NodeLinkUpdateOutboundInput,
} from "./nodeLinks.ts";

const errors = Schema.Union([NodeLinkRpcError, AuthRpcError]);

export const WsNodeLinksListRpc = Rpc.make(NODE_LINK_WS_METHODS.list, {
  payload: Schema.Struct({}),
  success: NodeLinkList,
  error: errors,
});
export const WsNodeLinksPrepareOutboundRpc = Rpc.make(NODE_LINK_WS_METHODS.prepareOutbound, {
  payload: NodeLinkPrepareOutboundInput,
  success: NodeLinkPrepareOutboundResult,
  error: errors,
});
export const WsNodeLinksPrepareInboundRpc = Rpc.make(NODE_LINK_WS_METHODS.prepareInbound, {
  payload: NodeLinkPrepareInboundInput,
  success: NodeLinkInvite,
  error: errors,
});
export const WsNodeLinksAddOutboundRpc = Rpc.make(NODE_LINK_WS_METHODS.addOutbound, {
  payload: NodeLinkAddOutboundInput,
  success: NodeLinkOutbound,
  error: errors,
});
export const WsNodeLinksUpdateOutboundRpc = Rpc.make(NODE_LINK_WS_METHODS.updateOutbound, {
  payload: NodeLinkUpdateOutboundInput,
  success: NodeLinkOutbound,
  error: errors,
});
export const WsNodeLinksRemoveRpc = Rpc.make(NODE_LINK_WS_METHODS.remove, {
  payload: NodeLinkRemoveInput,
  success: NodeLinkRemoveResult,
  error: errors,
});

export const WsNodeLinksRpcGroup = RpcGroup.make(
  WsNodeLinksListRpc,
  WsNodeLinksPrepareOutboundRpc,
  WsNodeLinksPrepareInboundRpc,
  WsNodeLinksAddOutboundRpc,
  WsNodeLinksUpdateOutboundRpc,
  WsNodeLinksRemoveRpc,
);
