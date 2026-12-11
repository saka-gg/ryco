import { lazyRpcGroup } from "./lazyRpcGroup.ts";

/**
 * The RPC groups a client loads on first use instead of at boot, one per domain
 * the first screen does not call (`@ryco/contracts/node-rpc` lists what a node
 * serves). `createWsRpcClient` sends each domain's calls through its group;
 * `prewarmDomainRpcGroups` loads them all once the app is idle, so a first call
 * rarely waits for its module.
 */
export const AGENT_CONTROL_RPC_GROUP = lazyRpcGroup(() =>
  import("@ryco/contracts/agent-control-rpc").then((module) => module.WsAgentControlRpcGroup),
);

export const NODE_SETTINGS_RPC_GROUP = lazyRpcGroup(() =>
  import("@ryco/contracts/node-settings-rpc").then((module) => module.WsNodeSettingsRpcGroup),
);

export const WORK_TRACKING_RPC_GROUP = lazyRpcGroup(() =>
  import("@ryco/contracts/work-tracking-rpc").then((module) => module.WsWorkTrackingRpcGroup),
);

export const MCP_APP_RPC_GROUP = lazyRpcGroup(() =>
  import("@ryco/contracts/mcp-app-rpc").then((module) => module.WsMcpAppRpcGroup),
);

/**
 * Linked nodes' owner RPCs. Only Settings calls them, so the idle prewarm leaves
 * them out: their schemas load with the first call.
 */
export const NODE_LINKS_RPC_GROUP = lazyRpcGroup(() =>
  import("@ryco/contracts/node-links-rpc").then((module) => module.WsNodeLinksRpcGroup),
);

const DOMAIN_RPC_GROUPS = [
  AGENT_CONTROL_RPC_GROUP,
  NODE_SETTINGS_RPC_GROUP,
  WORK_TRACKING_RPC_GROUP,
  MCP_APP_RPC_GROUP,
];

/**
 * Loads every domain group's module, settling when all have (a failed load is
 * retried by its group's next call).
 */
export function prewarmDomainRpcGroups(): Promise<void> {
  return Promise.all(DOMAIN_RPC_GROUPS.map((group) => group.load().catch(() => undefined))).then(
    () => undefined,
  );
}
