// FILE: carriedForkCandidates.ts
// Purpose: This client's view of the other machines a conversation can go to:
//          their connection, role, capabilities, providers and projects, read
//          from this client's own stores. "Continue on another machine" (the
//          fork dialog) and "Continue on another computer" (the move dialog)
//          both list targets from it.
// Layer: Web UI, in those dialogs' lazy chunks only.

import { resolveChatsAvailability } from "@ryco/client-runtime/state/composer";
import type { CarriedForkTargetCandidate } from "@ryco/client-runtime/state/threads/carriedFork";
import type { ServerConfig } from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import {
  listEnvironmentConnections,
  subscribeEnvironmentConnections,
  useSavedEnvironmentRuntimeStore,
} from "../../environments/runtime";
import {
  readEnvironmentServerConfig,
  useEnvironmentServerConfig,
} from "../../hooks/useChatsAvailability";
import { selectEnvironmentState, type AppState, useStore } from "../../store";
import {
  readCarriedForkTargetsAccess,
  subscribeCarriedForkTargetsAccess,
} from "./carriedForkTargetAccess";

/** A candidate, plus what a move ("Continue on another computer") also needs to know. */
export interface CarriedForkCandidate extends CarriedForkTargetCandidate {
  /** Connected now; a move lists a disconnected machine, disabled. */
  readonly connected: boolean;
  /** Takes a carried workspace (`threadForkCarriedWorkspace`) through project copy transfers. */
  readonly workspaceSupported: boolean;
}

let cachedConnections = listEnvironmentConnections();
function readConnections() {
  const next = listEnvironmentConnections();
  if (
    next.length !== cachedConnections.length ||
    next.some((connection, index) => connection !== cachedConnections[index])
  ) {
    cachedConnections = next;
  }
  return cachedConnections;
}

export function providersOf(config: ServerConfig | null): CarriedForkTargetCandidate["providers"] {
  return (config?.providers ?? []).map((provider) => ({
    instanceId: provider.instanceId,
    driver: provider.driver,
    enabled: provider.enabled,
    label: provider.displayName ?? provider.instanceId,
  }));
}

/** This client's view of the other machines, read from its own stores. */
export function useCarriedForkCandidates(): ReadonlyArray<CarriedForkCandidate> {
  const connections = useSyncExternalStore(subscribeEnvironmentConnections, readConnections);
  const environmentIds = useMemo(
    () => connections.map((connection) => connection.environmentId),
    [connections],
  );
  const subscribeAccess = useCallback(
    (listener: () => void) => subscribeCarriedForkTargetsAccess(environmentIds, listener),
    [environmentIds],
  );
  const access = useSyncExternalStore(subscribeAccess, () =>
    readCarriedForkTargetsAccess(environmentIds),
  );
  const saved = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryConfig = useEnvironmentServerConfig(primaryEnvironmentId);
  const projectRecords = useStore(
    useShallow((state: AppState) =>
      connections.map(
        (connection) => selectEnvironmentState(state, connection.environmentId).projectById,
      ),
    ),
  );
  return useMemo(() => {
    return connections.map((connection, index): CarriedForkCandidate => {
      const environmentId = connection.environmentId;
      const config =
        environmentId === primaryEnvironmentId
          ? primaryConfig
          : (saved[environmentId]?.serverConfig ?? readEnvironmentServerConfig(environmentId));
      const capabilities = config?.environment.capabilities;
      const candidateAccess = access[index] ?? { hosted: true as const, allowed: false };
      return {
        environmentId,
        label: connection.knownEnvironment.label,
        access: candidateAccess,
        connected: candidateAccess.hosted
          ? candidateAccess.allowed
          : candidateAccess.phase === "connected",
        workspaceSupported:
          capabilities?.threadForkCarriedWorkspace === true && capabilities?.projectCopy === true,
        supported: capabilities?.threadForkCarried === true,
        chatsAvailable: resolveChatsAvailability(config).available,
        providers: providersOf(config),
        projects: Object.values(projectRecords[index] ?? {}).flatMap((project) =>
          project
            ? [
                {
                  id: project.id,
                  cwd: project.cwd,
                  repositoryIdentity: project.repositoryIdentity ?? null,
                  isChat: isChatProject(project),
                },
              ]
            : [],
        ),
      };
    });
  }, [access, connections, primaryConfig, primaryEnvironmentId, projectRecords, saved]);
}
