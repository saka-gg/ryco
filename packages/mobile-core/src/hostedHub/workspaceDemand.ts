import {
  hostedHubStore,
  retainHostedDirectoryPresenceDemand,
} from "@ryco/client-runtime/authorization";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import { useStore } from "@ryco/client-runtime/state/threads";

import { derived, subscribeAll } from "../bridge/source.ts";
import type { PhoneConnectionRegistry } from "../connection/environmentActions.ts";
import {
  MAX_MOBILE_HOSTED_CONNECTIONS,
  mobileHostedConnectionsStore,
  readMobileHostedConnectionCoordinator,
} from "../connection/hostedConnectionCoordinator.ts";
import { mobileHostedConnectionScopes } from "../connection/hostedConnectionScopes.ts";
import {
  createHostedWorkspaceDiscovery,
  hasMountedHostedWork,
  retainWorkspaceDiscovery,
} from "../connection/hostedWorkspaceDiscovery.ts";
import { selectShellCurrentByEnvironmentId } from "../features/chats/model/homeEnvironmentModel.ts";
import { hostedDemandCandidates, hostedDemandScope } from "./demandCandidates.ts";
import type { createNodeTrustStore } from "./nodeTrust.ts";

/**
 * Asks for the Hub's machines while a list of everybody's work is on screen:
 * as many at once as the connection bound allows, and none beside an open
 * thread. It only states demand; the shared executor and its lifecycle owner
 * decide what is connected, and when.
 */
export function createHostedWorkspaceDemand(input: {
  readonly registry: Pick<PhoneConnectionRegistry, "catalog">;
  readonly appLifecycle: AppLifecycleService;
  readonly trust: ReturnType<typeof createNodeTrustStore>;
}): {
  readonly retain: () => () => void;
  /** The person asks again: for what failed, at once, and for what refused. */
  readonly retry: () => void;
} {
  const { appLifecycle, trust } = input;
  const { registryStore } = input.registry.catalog;
  const discovery = createHostedWorkspaceDiscovery(
    retainWorkspaceDiscovery,
    MAX_MOBILE_HOSTED_CONNECTIONS,
  );
  const candidates = derived(hostedDemandCandidates);
  let holders = 0;
  let stop: (() => void) | null = null;

  const update = () => {
    if (holders === 0) return;
    const hub = hostedHubStore.getState();
    const { authority, current } = hostedDemandScope(hub);
    discovery.update({
      authority,
      active:
        current &&
        appLifecycle.isForeground() &&
        !hasMountedHostedWork(mobileHostedConnectionScopes),
      candidates: candidates({
        nodes: hub.nodes,
        connections: mobileHostedConnectionsStore.getState().selectedNodes,
        refusedEnvironmentIds: mobileHostedConnectionsStore.getState().refusedEnvironmentIds,
        shellCurrentByEnvironmentId: selectShellCurrentByEnvironmentId(useStore.getState()),
        trustByEnvironmentId: trust.read(),
        directEnvironmentIds: new Set(Object.keys(registryStore.getState().byId)),
      }),
    });
  };
  // After the change that caused it: retaining a scope changes the stores listened to here.
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      update();
    });
  };

  return {
    retry: () => {
      discovery.retry();
      readMobileHostedConnectionCoordinator()?.retryFailed();
      schedule();
    },
    retain: () => {
      holders += 1;
      if (stop === null) {
        const stopSources = subscribeAll(
          [
            (listener) => hostedHubStore.subscribe(listener),
            (listener) => mobileHostedConnectionsStore.subscribe(listener),
            (listener) => useStore.subscribe(listener),
            (listener) => registryStore.subscribe(listener),
            (listener) => appLifecycle.subscribe(listener),
            mobileHostedConnectionScopes.subscribe,
            trust.subscribe,
          ],
          schedule,
        );
        // The list shows which machines are online, which the Hub is asked for more often then.
        const releasePresence = retainHostedDirectoryPresenceDemand();
        stop = () => {
          stopSources();
          releasePresence();
        };
        schedule();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        if (holders > 0) return;
        stop?.();
        stop = null;
        discovery.reset();
      };
    },
  };
}
