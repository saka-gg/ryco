import { hostedHubStore, subscribeHostedAccountEnded } from "@ryco/client-runtime/authorization";
import { bindClientVisibility, forgetEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import type { PhoneConnectionRegistry } from "../connection/environmentActions.ts";
import type { HubDevice } from "../host/hubDevice.ts";
import { installHubHost, installHubPlane } from "../platform/hubHost.ts";
import { mobileRuntimeStartupBarrier } from "../runtime/startupBarrier.ts";
import type { SnapshotDb } from "../persistence/snapshotDb.ts";
import type { CorePlatform } from "../runtime.ts";
import { startHubAccountRuntime } from "./accountRuntime.ts";
import { startHostedAppLifecycle } from "./appLifecycle.ts";
import { getCachedHubNodeRoster, subscribeCachedHubNodeRoster } from "./nodeRoster.ts";
import { createNodeTrustStore } from "./nodeTrust.ts";
import { installHubRosterMirror } from "./rosterMirror.ts";
import { createHubRosterStorage } from "./rosterStorage.ts";
import { installHubSelectionPersistence } from "./selectionPersistence.ts";
import { createHostedWorkspaceDemand } from "./workspaceDemand.ts";
import { createWorkspaceRecovery } from "./workspaceRecovery.ts";

export interface PhoneHub {
  /** How far the roster's machines are trusted, kept current while somebody listens. */
  readonly trust: ReturnType<typeof createNodeTrustStore>;
  /** Asks for every machine's work until released; see `createHostedWorkspaceDemand`. */
  readonly retainWorkspace: () => () => void;
  /** What the machines' connections are coming back from, for the list to say. */
  readonly recovery: ReturnType<typeof createWorkspaceRecovery>;
  readonly start: () => () => void;
}

/**
 * The Hub plane beside the direct one, on the same catalog, supervisor and
 * threads store: a machine reached through the relay is registered with the
 * supervisor like a paired one, so no list, thread or composer tells them apart.
 *
 * It composes and decides nothing. One owner recovers hosted sessions
 * (`appLifecycle.ts` over the shared controller); the direct plane's driver runs
 * beside it and never reaches a machine through the relay.
 */
export function createPhoneHub(
  platform: Omit<CorePlatform, "hub"> & { readonly hub: HubDevice },
  registry: PhoneConnectionRegistry,
  db: SnapshotDb,
  /** Removes what this phone stored of a machine: a sign-out leaves nothing of it behind. */
  forgetStored: (environmentId: EnvironmentId) => void,
): PhoneHub {
  const { appLifecycle, kv, secretKV } = platform;
  const { catalog } = registry;
  let stopVisibility: (() => void) | null = null;

  installHubHost({
    ...platform.hub,
    kv: () => kv,
    secretKV: () => secretKV,
    appLifecycle: () => appLifecycle,
  });
  installHubPlane({
    connections: () => registry,
    directHttpClient: () => platform.httpClient,
    bindClientVisibility: () => {
      stopVisibility ??= bindClientVisibility(appLifecycle);
    },
    // The features that own these stores bring them once they exist in this app.
    applyTerminalEvent: () => undefined,
    clearCheckpointDiffs: () => undefined,
  });

  const trust = createNodeTrustStore({
    targets: getCachedHubNodeRoster,
    subscribeTargets: subscribeCachedHubNodeRoster,
  });
  const demand = createHostedWorkspaceDemand({ registry, appLifecycle, trust });

  return {
    trust,
    retainWorkspace: demand.retain,
    recovery: createWorkspaceRecovery({ registry, trust, retryMachines: demand.retry }),
    start: () => {
      let stopped = false;
      const rosterStorage = createHubRosterStorage({ db, now: () => Date.now() });
      // The relay waits for the saved machines: it never reaches one the direct plane owns.
      void mobileRuntimeStartupBarrier.beginHydration(
        () => catalog.waitForHydration(),
        () => undefined,
      );
      const stops = [
        startHubAccountRuntime({ registry, kv }),
        startHostedAppLifecycle(),
        installHubRosterMirror({
          store: hostedHubStore,
          subscribeAccountEnded: subscribeHostedAccountEnded,
          now: () => Date.now(),
          hasDirectEnvironment: (environmentId) => catalog.get(environmentId) !== null,
          forgetEnvironment: (environmentId) => {
            useStore.getState().removeEnvironmentState(environmentId);
            forgetEnvironmentServerConfig(environmentId);
            forgetStored(environmentId);
          },
          loadStored: async () => {
            await catalog.requireStoredRecords();
            return await rosterStorage.load();
          },
          onChanged: rosterStorage.save,
        }),
        rosterStorage.dispose,
        installHubSelectionPersistence({ kv, store: hostedHubStore }),
      ];
      // The transport, the relay and its encryption, evaluated only from here on.
      void import("./runtime.ts")
        .then(({ ensureMobileHostedSession }) =>
          stopped ? undefined : ensureMobileHostedSession(() => !stopped),
        )
        .catch((error: unknown) => console.error("The Hub session could not be set up.", error));
      return () => {
        stopped = true;
        for (const stop of stops.reverse()) stop();
        stopVisibility?.();
        stopVisibility = null;
        mobileRuntimeStartupBarrier.reset();
      };
    },
  };
}
