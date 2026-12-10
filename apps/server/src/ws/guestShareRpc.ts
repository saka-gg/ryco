/**
 * Serves the owner's guest-sharing RPCs (`WsGuestShareRpcGroup`, `guestShareRpcHandlers.ts`) on
 * a connection.
 *
 * @module ws/guestShareRpc
 */
import { WsGuestShareRpcGroup } from "@ryco/contracts/guest-share";
import { Layer } from "effect";
import { RpcSerialization } from "effect/rpc";

import { makeGuestShareHandlers } from "./guestShareRpcHandlers.ts";
import type { RpcPrincipal } from "./RpcPrincipal.ts";

export const makeGuestShareWsRpcLayer = (principal: RpcPrincipal) =>
  WsGuestShareRpcGroup.toLayer(makeGuestShareHandlers(principal)).pipe(
    Layer.provideMerge(RpcSerialization.layerJson),
  );
