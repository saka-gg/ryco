import {
  getEnvironmentServerConfigsSnapshot,
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import { CliProxyHubReads, cliProxyHubsSupported } from "@ryco/client-runtime/usage";
import type { EnvironmentId } from "@ryco/contracts";

import type { PhoneCore } from "../../runtime.ts";
import { englishUsage, usageText, type UsageText } from "./texts.ts";

/**
 * An app's CLIProxyAPI hub reads, by the policy every client shares
 * (`@ryco/client-runtime/usage` `CliProxyHubReads`): a read answers again for 30 s, identical
 * reads join, and a node that predates hubs is not asked. The Limits tab reads through it; views
 * that only follow hubs (widgets) read its snapshot. One per app.
 */
export function createCliProxyHubReads(
  readClient: (environmentId: EnvironmentId) => Pick<WsRpcClient, "server"> | null,
  text: () => UsageText = () => englishUsage,
): CliProxyHubReads {
  const reads = new CliProxyHubReads({
    readHubs: (environmentId, input) => {
      const client = readClient(environmentId);
      return client
        ? client.server.readCliProxyHubs(input)
        : Promise.reject(new Error(text().t("error.reconnecting")));
    },
    supportsHubs: (environmentId) =>
      cliProxyHubsSupported(readEnvironmentServerConfig(environmentId)),
  });

  // A node whose config is dropped (released, removed, or its account ended) no longer speaks for
  // its hubs: what it last reported goes with it.
  let knownConfigs = getEnvironmentServerConfigsSnapshot();
  subscribeEnvironmentServerConfigs(() => {
    const next = getEnvironmentServerConfigsSnapshot();
    for (const environmentId of knownConfigs.keys()) {
      if (!next.has(environmentId)) reads.forget(environmentId);
    }
    knownConfigs = next;
  });
  return reads;
}

const readsOf = new WeakMap<object, CliProxyHubReads>();

/** The core's one: what the Limits page and the widget ask for joins. */
export function cliProxyHubReads(core: Pick<PhoneCore, "settings">): CliProxyHubReads {
  const { settings } = core;
  let reads = readsOf.get(settings);
  if (reads === undefined) {
    reads = createCliProxyHubReads(settings.clientOf, usageText);
    readsOf.set(settings, reads);
  }
  return reads;
}
