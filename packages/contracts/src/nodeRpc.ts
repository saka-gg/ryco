/**
 * The whole RPC API a node serves, assembled from its groups.
 *
 * Clients do not build one client for all of it: the app's own RPC client is
 * built from the core group (`WsRpcGroup`, with the device group on hosted
 * connections, `WsHostedRpcGroup`), and each domain group below loads with its
 * first call and gets its own client on the same socket (`lazyRpcGroup.ts` in
 * `@ryco/client-runtime`). That keeps the domains' schemas out of the app's boot.
 * Only servers and tests import this module.
 *
 * The explicit annotations keep the merged unions within the compiler's
 * serializable type limit.
 *
 * Exported as `@ryco/contracts/node-rpc`, not from the package root.
 *
 * @module nodeRpc
 */
import type * as RpcGroup from "effect/rpc/RpcGroup";

import { WsAgentControlRpcGroup } from "./agentControlRpc.ts";
import { WsMcpAppRpcGroup } from "./mcpAppRpc.ts";
import { WsNodeLinksRpcGroup } from "./nodeLinksRpc.ts";
import { WsNodeSettingsRpcGroup } from "./nodeSettingsRpc.ts";
import { WsWorkTrackingRpcGroup } from "./workTrackingRpc.ts";
import { WsGuestShareRpcGroup } from "./guestShare.ts";
import { WsProjectCopyRpcGroup } from "./projectCopyRpc.ts";
import { WsHostedRpcGroup, WsRpcGroup } from "./rpc.ts";

/** The domain groups clients load on first use; the node serves them with the core group. */
type DomainRpcs =
  | RpcGroup.Rpcs<typeof WsProjectCopyRpcGroup>
  | RpcGroup.Rpcs<typeof WsAgentControlRpcGroup>
  | RpcGroup.Rpcs<typeof WsNodeSettingsRpcGroup>
  | RpcGroup.Rpcs<typeof WsWorkTrackingRpcGroup>
  | RpcGroup.Rpcs<typeof WsMcpAppRpcGroup>
  | RpcGroup.Rpcs<typeof WsNodeLinksRpcGroup>;

/**
 * The application group: what a node's application handlers serve (every group
 * but the device and guest-sharing RPCs, which have handler layers of their own).
 */
export const WsApplicationRpcGroup: RpcGroup.RpcGroup<
  RpcGroup.Rpcs<typeof WsRpcGroup> | DomainRpcs
> = WsRpcGroup.merge(
  WsProjectCopyRpcGroup,
  WsAgentControlRpcGroup,
  WsNodeSettingsRpcGroup,
  WsWorkTrackingRpcGroup,
  WsMcpAppRpcGroup,
  WsNodeLinksRpcGroup,
);

/**
 * Everything a current node serves on its main socket and its relay channels:
 * the hosted group (application and device RPCs), the domain groups and the
 * owner's guest-sharing RPCs (`@ryco/contracts/guest-share`).
 */
export const WsNodeRpcGroup: RpcGroup.RpcGroup<
  RpcGroup.Rpcs<typeof WsHostedRpcGroup> | DomainRpcs | RpcGroup.Rpcs<typeof WsGuestShareRpcGroup>
> = WsHostedRpcGroup.merge(
  WsProjectCopyRpcGroup,
  WsAgentControlRpcGroup,
  WsNodeSettingsRpcGroup,
  WsWorkTrackingRpcGroup,
  WsMcpAppRpcGroup,
  WsNodeLinksRpcGroup,
  WsGuestShareRpcGroup,
);
