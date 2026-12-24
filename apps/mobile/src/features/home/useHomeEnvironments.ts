import {
  getReportedThreadCapabilitiesSnapshot,
  getShellSettlementRulesSnapshot,
  subscribeReportedThreadCapabilities,
} from "@ryco/client-runtime/rpc";
import { useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "@ryco/mobile-core/hostedHub/nodeRoster";
import { useMobileHostedConnectionsStore } from "../../hostedHub/state";
import { useEnvironmentsWithApi } from "../../connection/useEnvironmentApi";
import { selectCacheHydratedEnvironmentIds, useStore } from "../../state/threadsRuntime";
import { useSavedEnvironments } from "../connection/useConnectionController";
import {
  buildHomeEnvironments,
  directHomeEnvironments,
  homeLastSeenClock,
  selectShellCurrentByEnvironmentId,
} from "@ryco/mobile-core/features/chats/model/homeEnvironmentModel";
import { useAuthoritativeNodeTrust } from "./useAuthoritativeNodeTrust";
import { hostedHomeEnvironments } from "@ryco/mobile-core/features/chats/model/hostedHomeEnvironmentsModel";

export function useHomeEnvironments(options?: {
  /**
   * A clock the calling screen keeps ticking. Without it a cached Hub node's
   * "Offline · last seen …" text is computed once and only refreshes when the
   * list itself changes.
   */
  readonly nowMs?: number;
}) {
  const { rows: directRows } = useSavedEnvironments();
  const hosted = useMobileHostedConnectionsStore(
    useShallow((state) => ({
      selectedNodes: state.selectedNodes,
      deliveryUnknownEnvironmentIds: state.deliveryUnknownEnvironmentIds,
    })),
  );
  // Wave 2: the persisted Hub node roster puts every known node in the list —
  // not just the selected one — so cached content always has a label to render
  // against; cache-provenance ids mark which environments are last-known state.
  const rosterNodes = useSyncExternalStore(subscribeCachedHubNodeRoster, getCachedHubNodeRoster);
  const cacheProvenanceEnvironmentIds = useStore(useShallow(selectCacheHydratedEnvironmentIds));
  const shellCurrentByEnvironmentId = useStore(useShallow(selectShellCurrentByEnvironmentId));
  // Changes only when a node's thread capabilities or auto-settle rule do, not on config pushes.
  const reportedThreadCapabilities = useSyncExternalStore(
    subscribeReportedThreadCapabilities,
    getReportedThreadCapabilitiesSnapshot,
    getReportedThreadCapabilitiesSnapshot,
  );
  const shellSettlementRules = useSyncExternalStore(
    subscribeReportedThreadCapabilities,
    getShellSettlementRulesSnapshot,
    getShellSettlementRulesSnapshot,
  );
  // Wave 4: trust is keyed by the roster's Hub-minted node id, which is why the
  // roster records go in whole rather than the environment ids alone. The store
  // snapshot is a stable reference between commits, so this does not re-derive
  // per render.
  const authoritativeTrustByEnvironmentId = useAuthoritativeNodeTrust(rosterNodes);
  // Subscribed: a `readEnvironmentApi` call inside the memo below would be
  // cached on its inputs, so a node whose client registered after them would
  // keep reading as unavailable.
  const environmentsWithApi = useEnvironmentsWithApi();
  const hostedInputs = useMemo(
    () =>
      hostedHomeEnvironments({
        roster: rosterNodes,
        connections: hosted.selectedNodes,
        deliveryUnknownEnvironmentIds: hosted.deliveryUnknownEnvironmentIds,
        trustByEnvironmentId: authoritativeTrustByEnvironmentId,
        shellCurrentByEnvironmentId,
        environmentsWithApi,
      }),
    [
      authoritativeTrustByEnvironmentId,
      environmentsWithApi,
      hosted,
      rosterNodes,
      shellCurrentByEnvironmentId,
    ],
  );
  const lastSeenNow = homeLastSeenClock(options?.nowMs, rosterNodes.length);

  return useMemo(
    () =>
      buildHomeEnvironments({
        reportedThreadCapabilities,
        shellSettlementRules,
        direct: directHomeEnvironments(directRows, {
          shellCurrentByEnvironmentId,
          environmentsWithApi,
        }),
        ...hostedInputs,
        cacheProvenanceEnvironmentIds,
        ...(lastSeenNow === undefined ? {} : { now: lastSeenNow }),
      }),
    [
      cacheProvenanceEnvironmentIds,
      directRows,
      environmentsWithApi,
      hostedInputs,
      lastSeenNow,
      reportedThreadCapabilities,
      shellCurrentByEnvironmentId,
      shellSettlementRules,
    ],
  );
}
