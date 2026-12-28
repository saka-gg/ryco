/**
 * Serves the owner's guest-sharing RPCs (`WsGuestShareRpcGroup`, `guestShareRpcHandlers.ts`) on
 * a connection.
 *
 * @module ws/guestShareRpc
 */
import { WsGuestShareRpcGroup } from "@ryco/contracts/guest-share";
import { Effect, Layer } from "effect";
import { RpcSerialization } from "effect/rpc";

import { makeGuestShareHandlers } from "./guestShareRpcHandlers.ts";
import type { RpcPrincipal } from "./RpcPrincipal.ts";
import { containHandlerThrows } from "./rpcServerOptions.ts";

export const makeGuestShareWsRpcLayer = (principal: RpcPrincipal) =>
  WsGuestShareRpcGroup.toLayer(
    makeGuestShareHandlers(principal).pipe(Effect.map(containHandlerThrows)),
  ).pipe(Layer.provideMerge(RpcSerialization.layerJson));
