import { useShallow } from "zustand/react/shallow";

import { getWsConnectionUiState } from "@ryco/client-runtime/rpc";

import { useWsConnectionStatus } from "../rpc/wsConnectionState";
import { savedEnvironmentUiState } from "../features/connection/connectionRows";
import { useSavedEnvironmentSnapshots } from "../features/connection/useSavedEnvironmentSnapshots";
import {
  hostedState,
  selectShellCurrentByEnvironmentId,
} from "@ryco/mobile-core/features/chats/model/homeEnvironmentModel";
import { useMobileHostedConnectionsStore } from "../hostedHub/state";
import {
  hostedWorkspacePhase,
  deriveWorkspaceShellSummary,
  directWorkspaceEnvironment,
  mergeWorkspaceEnvironments,
  projectWorkspaceState,
  type NetworkStatus,
  type WorkspaceEnvironment,
  type WorkspaceState,
} from "@ryco/mobile-core/features/chats/model/workspaceModel";
import { useStore } from "./threadsRuntime";

// §3-1: synthesize the WorkspaceState upstream read from the atom `state/workspace`
// from runtime A's building blocks — the saved-environment catalog stores, the
// per-environment ws status slots, and the active-environment bootstrap flag.
// Saved environments multi-connect, so each environment's reconnecting overlay
// comes from its own slot; only the device-level online/offline signal is global.

export function useWorkspaceState(): WorkspaceState {
  const { records, runtimeById, statuses, hydrated: isReady } = useSavedEnvironmentSnapshots();
  const wsStatus = useWsConnectionStatus();
  // A flat per-environment flag compared shallowly: `environmentStateById`
  // gets a new identity on every streamed shell or orchestration event, and
  // subscribing to it re-rendered every consumer of the workspace state.
  const shellCurrentByEnvironmentId = useStore(useShallow(selectShellCurrentByEnvironmentId));
  const hostedConnections = useMobileHostedConnectionsStore(
    useShallow((state) => state.selectedNodes),
  );

  const wsUiState = getWsConnectionUiState(wsStatus);
  const networkStatus: NetworkStatus = wsUiState === "offline" ? "offline" : "online";

  const environments = Object.values(records).map((record) =>
    directWorkspaceEnvironment(
      record,
      runtimeById[record.environmentId],
      savedEnvironmentUiState(statuses, record.environmentId),
    ),
  );

  // The hosted plane keeps its own stores and never writes to the catalog above,
  // so without this the workspace sees no environments at all on a Hub-relay-only
  // setup and reports "Not connected" over a live relay.
  const hostedEnvironments: WorkspaceEnvironment[] = hostedConnections.map((hosted) => ({
    environmentId: hosted.environmentId,
    environmentLabel: hosted.label,
    connectionState: hostedWorkspacePhase(
      hostedState({
        environmentId: hosted.environmentId,
        label: hosted.label,
        transportStatus: hosted.transportStatus,
        sessionStatus: hosted.sessionStatus,
        role: hosted.effectiveRole,
      }),
    ),
    connectionError: null,
  }));
  const allEnvironments = mergeWorkspaceEnvironments(environments, hostedEnvironments);
  const shellSummary = deriveWorkspaceShellSummary(
    allEnvironments,
    (environmentId) => shellCurrentByEnvironmentId[environmentId] ?? false,
  );

  return projectWorkspaceState({
    isReady,
    networkStatus,
    environments: allEnvironments,
    shellSummary,
  });
}
