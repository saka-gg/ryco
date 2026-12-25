import {
  hostedBrowserRevalidated,
  hostedHubController,
  hostedHubStore,
  type HostedHubState,
} from "@ryco/client-runtime/authorization";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import { derived, subscribeAll } from "../bridge/source.ts";
import type { PhoneConnectionRegistry } from "../connection/environmentActions.ts";
import {
  mobileHostedConnectionsStore,
  readMobileHostedConnectionCoordinator,
} from "../connection/hostedConnectionCoordinator.ts";
import { mobileHostedConnectionScopes } from "../connection/hostedConnectionScopes.ts";
import { selectShellCurrentByEnvironmentId } from "../features/chats/model/homeEnvironmentModel.ts";
import { hostedDemandCandidates, type HostedDemandCandidate } from "./demandCandidates.ts";
import { getCachedHubNodeRoster, subscribeCachedHubNodeRoster } from "./nodeRoster.ts";
import type { createNodeTrustStore } from "./nodeTrust.ts";
import { resolveLaunchAccountStatus, subscribeHubLaunchState } from "./retainedSessionAccess.ts";
import { isMobileHostedModeAvailable } from "./runtimeAvailability.ts";

/** The Hub's machines on their way back, after the app was away or a connection was lost. */
export interface WorkspaceRecovery {
  readonly reconnecting: ReadonlySet<EnvironmentId>;
  /** It goes wrong. The phone tries again by itself; the person may do so sooner. */
  readonly failing: boolean;
  /** Nothing more happens by itself: what to tell the person. Null while something does. */
  readonly stopped: string | null;
}

const NOTHING: WorkspaceRecovery = { reconnecting: new Set(), failing: false, stopped: null };

type HubState = Pick<
  HostedHubState,
  "accountStatus" | "browserStatus" | "directoryStatus" | "accessRecoveryPending"
>;

/** Only for machines the Hub lists as online: an offline one is not coming back by itself. */
export function deriveWorkspaceRecovery(input: {
  readonly hub: HubState;
  readonly hostedAvailable: boolean;
  /** The app has just started and still asks whether its saved sign-in holds. */
  readonly launching: boolean;
  /** The machines the Hub listed as online last time, for while it has not answered. */
  readonly savedOnline: ReadonlyArray<EnvironmentId>;
  readonly candidates: ReadonlyArray<HostedDemandCandidate>;
  readonly isDemanded: (environmentId: EnvironmentId) => boolean;
  readonly isFailing: (environmentId: EnvironmentId) => boolean;
}): WorkspaceRecovery {
  const { hub } = input;
  if (input.launching) return { ...NOTHING, reconnecting: new Set(input.savedOnline) };
  if (hub.accountStatus === "unavailable") {
    return input.hostedAvailable
      ? { ...NOTHING, failing: true, stopped: "Could not reach your Hub." }
      : NOTHING;
  }
  if (hub.accountStatus !== "authenticated" || hub.browserStatus === "offline") return NOTHING;
  const away = input.candidates.filter((candidate) => candidate.eligible && !candidate.ready);
  // One that refuses this phone is not on its way back.
  const expected = away.filter((candidate) => !candidate.refused);
  const ids = (list: typeof away) => new Set(list.map(({ environmentId }) => environmentId));
  const uncheckable = hub.browserStatus === "stale";
  if (uncheckable && hub.accessRecoveryPending !== true) {
    return { ...NOTHING, failing: true, stopped: "Could not reach your Hub." };
  }
  // Access is checked first, and only then is any machine asked for.
  if (!hostedBrowserRevalidated(hub.browserStatus) || hub.directoryStatus !== "ready") {
    const failing = uncheckable || hub.directoryStatus === "stale";
    const reconnecting = input.candidates.length > 0 ? ids(expected) : new Set(input.savedOnline);
    return { reconnecting, failing, stopped: null };
  }
  const failed = away.filter((candidate) => input.isFailing(candidate.environmentId));
  // Nor, with more machines than connections, one that nobody asks for now.
  const wanted = expected.filter(({ environmentId }) => input.isDemanded(environmentId));
  return {
    reconnecting: ids(wanted),
    failing: failed.length > 0,
    stopped:
      wanted.length === 0 && failed.length > 0 ? "Could not connect to your machines." : null,
  };
}

/** Says how the Hub's machines come back, and starts it over when the person asks. */
export function createWorkspaceRecovery(input: {
  readonly registry: Pick<PhoneConnectionRegistry, "catalog">;
  readonly trust: ReturnType<typeof createNodeTrustStore>;
  readonly retryMachines: () => void;
}) {
  const { trust } = input;
  const { registryStore } = input.registry.catalog;
  const candidates = derived(hostedDemandCandidates);
  return {
    read: (): WorkspaceRecovery => {
      const hub = hostedHubStore.getState();
      const coordinator = readMobileHostedConnectionCoordinator();
      const direct = registryStore.getState().byId;
      return deriveWorkspaceRecovery({
        hub,
        hostedAvailable: isMobileHostedModeAvailable(),
        launching:
          hub.accountStatus !== "authenticating" &&
          resolveLaunchAccountStatus(hub.accountStatus) === "authenticating",
        savedOnline: getCachedHubNodeRoster()
          .filter((node) => node.presenceOnline && direct[node.environmentId] === undefined)
          .map((node) => node.environmentId),
        candidates: candidates({
          nodes: hub.nodes,
          connections: mobileHostedConnectionsStore.getState().selectedNodes,
          refusedEnvironmentIds: mobileHostedConnectionsStore.getState().refusedEnvironmentIds,
          shellCurrentByEnvironmentId: selectShellCurrentByEnvironmentId(useStore.getState()),
          trustByEnvironmentId: trust.read(),
          directEnvironmentIds: new Set(Object.keys(direct)),
        }),
        isDemanded: (id) => coordinator?.isDemanded(id) === true,
        isFailing: (id) => coordinator?.isFailing(id) === true,
      });
    },
    /** Without the threads store, which every caller listens to for its own rows. */
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          (changed) => hostedHubStore.subscribe(changed),
          (changed) => mobileHostedConnectionsStore.subscribe(changed),
          (changed) => registryStore.subscribe(changed),
          subscribeCachedHubNodeRoster,
          subscribeHubLaunchState,
          trust.subscribe,
          mobileHostedConnectionScopes.subscribe,
        ],
        listener,
      ),
    /** Access first, by its one owner; a healthy one is left as it is. */
    retry: async (): Promise<void> => {
      await hostedHubController.recoverAfterConnectivity();
      input.retryMachines();
    },
  };
}
