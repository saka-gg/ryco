import { getEnvironmentServerConfigsSnapshot } from "@ryco/client-runtime/rpc";
import type { NodeCatalogSnapshot } from "@ryco/client-runtime/state/nodes";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "../../hostedHub/nodeRoster.ts";
import type { PhoneCore } from "../../runtime.ts";
import { subscribeEnvironmentServerConfigs } from "@ryco/client-runtime/rpc";
import { buildMobileNativeWorkspaceCatalog } from "../chats/model/nativeWorkspaceCatalogModel.ts";
import { connectionRowsSource } from "../connection/connectionRowsSource.ts";
import type { NodeCatalogSource } from "./acquireNode.ts";
import {
  buildPhoneNodeCatalog,
  EMPTY_NODE_CATALOG,
  stableNodeCatalog,
} from "./model/nodeCatalogModel.ts";

const SIGNED_OUT: ReturnType<typeof buildMobileNativeWorkspaceCatalog> = [];

/** Every machine a copy or a move may name: the paired ones and the Hub's, as one list. */
export function createNodeCatalog(core: Pick<PhoneCore, "hub" | "registry">) {
  const rows = connectionRowsSource(core);
  const buildHosted = derived(buildMobileNativeWorkspaceCatalog);
  const readHosted = () => {
    const { selectedNodes, deliveryUnknownEnvironmentIds } =
      mobileHostedConnectionsStore.getState();
    const nodes = getCachedHubNodeRoster();
    return nodes.length === 0
      ? SIGNED_OUT
      : buildHosted({
          nodes,
          connections: selectedNodes,
          trustByEnvironmentId: core.hub.trust.read(),
          deliveryUnknownEnvironmentIds,
        });
  };
  const build = derived(
    (input: {
      readonly rows: ReturnType<typeof rows.read>;
      readonly hosted: ReturnType<typeof readHosted>;
      readonly configs: ReturnType<typeof getEnvironmentServerConfigsSnapshot>;
    }) =>
      buildPhoneNodeCatalog({
        saved: input.rows.map(({ record, runtime, switchedOff }) => ({
          environmentId: record.environmentId,
          label: record.label,
          switchedOff,
          connectionState: runtime.connectionState,
          role: runtime.role,
          descriptor: runtime.descriptor,
          serverConfig: runtime.serverConfig,
          connectedAt: runtime.connectedAt,
          disconnectedAt: runtime.disconnectedAt,
        })),
        hosted: input.hosted === SIGNED_OUT ? null : input.hosted,
        configs: input.configs,
        observedAt: Date.now(),
      }),
  );
  const subscribeHosted = (listener: () => void) =>
    subscribeAll(
      [
        subscribeCachedHubNodeRoster,
        (changed) => mobileHostedConnectionsStore.subscribe(changed),
        core.hub.trust.subscribe,
      ],
      listener,
    );
  let snapshot: NodeCatalogSnapshot = EMPTY_NODE_CATALOG;
  return {
    read: () => {
      snapshot = stableNodeCatalog(
        snapshot,
        build({
          rows: rows.read(),
          hosted: readHosted(),
          configs: getEnvironmentServerConfigsSnapshot(),
        }),
      );
      return snapshot;
    },
    subscribe: (listener: () => void) =>
      subscribeAll([rows.subscribe, subscribeHosted, subscribeEnvironmentServerConfigs], listener),
    readHosted,
    subscribeHosted,
  } satisfies NodeCatalogSource & { readonly subscribe: (listener: () => void) => () => void };
}
