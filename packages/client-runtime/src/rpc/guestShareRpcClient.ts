import {
  GUEST_SHARE_WS_METHODS,
  type GuestShareThreadState,
  WsGuestShareRpcGroup,
} from "@ryco/contracts/guest-share";
import type * as Effect from "effect/Effect";
import * as RpcClient from "effect/rpc/RpcClient";

import type { SubscriptionFailureKind, WsTransport } from "./wsTransport.ts";

/**
 * The owner's guest-sharing RPCs' client. `createWsRpcClient` loads this module
 * with the first call, so their schemas never load at boot; the client rides
 * the connection's own socket (`RpcTransport.withClient`).
 */
export const makeGuestShareRpcProtocolClient = RpcClient.make(WsGuestShareRpcGroup);
type GuestShareRpcClientFactory = typeof makeGuestShareRpcProtocolClient;
export type GuestShareRpcProtocolClient =
  GuestShareRpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

type GuestTag = keyof GuestShareRpcProtocolClient & string;
type GuestInput<TTag extends GuestTag> = Parameters<GuestShareRpcProtocolClient[TTag]>[0];
type GuestUnaryMethod<TTag extends GuestTag> = GuestShareRpcProtocolClient[TTag] extends (
  input: any,
  options?: any,
) => Effect.Effect<infer TSuccess, any, any>
  ? (input: GuestInput<TTag>) => Promise<TSuccess>
  : never;

export interface GuestShareStreamOptions {
  readonly onResubscribe?: () => void;
  readonly onError?: (kind?: SubscriptionFailureKind) => void;
}

/** What `WsRpcClient["guestShare"]` exposes; see `createWsRpcClient`. */
export interface GuestShareRpcMethods {
  readonly create: GuestUnaryMethod<typeof GUEST_SHARE_WS_METHODS.create>;
  readonly revoke: GuestUnaryMethod<typeof GUEST_SHARE_WS_METHODS.revoke>;
  readonly revokeAll: GuestUnaryMethod<typeof GUEST_SHARE_WS_METHODS.revokeAll>;
  readonly removeGuest: GuestUnaryMethod<typeof GUEST_SHARE_WS_METHODS.removeGuest>;
  readonly decideMessage: GuestUnaryMethod<typeof GUEST_SHARE_WS_METHODS.decideMessage>;
  readonly subscribe: (
    input: GuestInput<typeof GUEST_SHARE_WS_METHODS.subscribe>,
    listener: (state: GuestShareThreadState) => void,
    options?: GuestShareStreamOptions,
  ) => () => void;
}

export function createGuestShareRpcMethods(
  transport: Pick<WsTransport, "withClient">,
): GuestShareRpcMethods {
  const guest = transport.withClient(makeGuestShareRpcProtocolClient);
  return {
    create: (input) => guest.request((client) => client[GUEST_SHARE_WS_METHODS.create](input)),
    revoke: (input) => guest.request((client) => client[GUEST_SHARE_WS_METHODS.revoke](input)),
    revokeAll: (input) =>
      guest.request((client) => client[GUEST_SHARE_WS_METHODS.revokeAll](input)),
    removeGuest: (input) =>
      guest.request((client) => client[GUEST_SHARE_WS_METHODS.removeGuest](input)),
    decideMessage: (input) =>
      guest.request((client) => client[GUEST_SHARE_WS_METHODS.decideMessage](input)),
    subscribe: (input, listener, options) =>
      guest.subscribe((client) => client[GUEST_SHARE_WS_METHODS.subscribe](input), listener, {
        ...options,
        tag: GUEST_SHARE_WS_METHODS.subscribe,
      }),
  };
}
