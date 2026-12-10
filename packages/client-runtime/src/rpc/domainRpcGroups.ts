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

const DOMAIN_RPC_GROUPS = [AGENT_CONTROL_RPC_GROUP];

/**
 * Loads every domain group's module, settling when all have (a failed load is
 * retried by its group's next call).
 */
export function prewarmDomainRpcGroups(): Promise<void> {
  return Promise.all(DOMAIN_RPC_GROUPS.map((group) => group.load().catch(() => undefined))).then(
    () => undefined,
  );
}
