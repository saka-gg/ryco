import {
  hostedDemandCandidates,
  hostedDemandScope,
  type HostedDemandCandidate,
  type HostedDemandCandidates,
} from "@ryco/mobile-core/hostedHub/demandCandidates";
import { selectShellCurrentByEnvironmentId } from "@ryco/mobile-core/features/chats/model/homeEnvironmentModel";
import { useShallow } from "zustand/react/shallow";

import { useHostedHubStore, useMobileHostedConnectionsStore } from "../../hostedHub/state";
import { useStore } from "../../state/threadsRuntime";
import { useSavedEnvironments } from "../connection/useConnectionController";
import { useAuthoritativeNodeTrust } from "./useAuthoritativeNodeTrust";

export type { HostedDemandCandidate, HostedDemandCandidates };

/** `hostedDemandCandidates` over the app's stores. */
export function useHostedDemandCandidates(): HostedDemandCandidates {
  const hosted = useHostedHubStore(
    useShallow((state) => ({ ...hostedDemandScope(state), nodes: state.nodes })),
  );
  const connections = useMobileHostedConnectionsStore((state) => state.selectedNodes);
  const refusedEnvironmentIds = useMobileHostedConnectionsStore(
    (state) => state.refusedEnvironmentIds,
  );
  const shellCurrent = useStore(useShallow(selectShellCurrentByEnvironmentId));
  const trust = useAuthoritativeNodeTrust(
    hosted.nodes.map((node) => ({ nodeId: node.id, environmentId: node.environmentId })),
  );
  const { rows: direct } = useSavedEnvironments();

  // The React Compiler memoizes this on its inputs, so the result keeps its identity between renders.
  return {
    authority: hosted.authority,
    current: hosted.current,
    candidates: hostedDemandCandidates({
      nodes: hosted.nodes,
      connections,
      refusedEnvironmentIds,
      shellCurrentByEnvironmentId: shellCurrent,
      trustByEnvironmentId: trust,
      directEnvironmentIds: new Set(direct.map((row) => row.record.environmentId)),
    }),
  };
}
