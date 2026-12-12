import {
  resolveHostedEnvironmentRpcCapability,
  selectHostedSharedCapabilityState,
} from "@ryco/client-runtime/authorization/capabilities";
import { hostedRoleAllows } from "@ryco/shared/rpcAccessPolicy";
import type { KeyedQueryAdmission } from "@ryco/client-runtime/rpc";
import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { isHostedHubMode } from "~/env";
import { getPrimaryKnownEnvironment } from "~/environments/primary";
import { getSavedEnvironmentRecord, readEnvironmentConnection } from "~/environments/runtime";
import { getHostedEnvironmentSessions, hostedHubStore } from "~/hostedHub/state";
import { readDesktopWorkspaceState } from "~/platform/desktopWorkspace";
import {
  readDesktopWorkspaceShell,
  subscribeDesktopWorkspaceReadiness,
} from "~/platform/desktopWorkspaceReadiness";

const DIRECT = { key: "direct", scope: "direct" } as const;
const REFUSED = { key: null, scope: null } as const;
const shellGenerations = new WeakMap<object, number>();
let nextShellGeneration = 0;

/** Desktop's main process can list a cached checkout before the renderer has a socket. */
function desktopReadAdmission(environmentId: EnvironmentId): KeyedQueryAdmission {
  if (!globalThis.window?.desktopBridge?.getDesktopWorkspaceState) return DIRECT;
  const workspace = readDesktopWorkspaceState();
  if (environmentId === getPrimaryKnownEnvironment()?.environmentId) return DIRECT;
  const connection = readEnvironmentConnection(environmentId);
  if (connection && connection.knownEnvironment.source !== "hub-hosted") return DIRECT;
  const machine = workspace.machines.find((candidate) => candidate.environmentId === environmentId);
  if (!machine) return !connection && getSavedEnvironmentRecord(environmentId) ? DIRECT : REFUSED;
  if (
    !workspace.accountId ||
    !machine.canReadMetadata ||
    !hostedRoleAllows(machine.effectiveRole, WS_METHODS.sourceControlGetChangeRequestDetail, true)
  )
    return REFUSED;
  const scope = JSON.stringify([workspace.accountId, machine.nodeId, environmentId]);
  const shell = readDesktopWorkspaceShell(environmentId);
  if (workspace.status !== "ready" || !machine.canConnect || !shell) return { key: null, scope };
  // A socket replacement can arrive without a visible disconnected state.
  // The accepted shell is a stable token for exactly one socket attempt.
  let generation = shellGenerations.get(shell);
  if (generation === undefined) {
    generation = ++nextShellGeneration;
    shellGenerations.set(shell, generation);
  }
  return { key: JSON.stringify([scope, generation, machine.effectiveRole]), scope };
}

/**
 * Source-control queries share read authority from the canonical RPC policy.
 *
 * Each environment is judged by its own session: the selected one mirrors it
 * into the shared hosted state, any other one has its own session record. A
 * warm environment the cursor is not on is admitted once its own session is
 * ready, and its key carries that session's generation so a new session fences
 * the reads of the old one.
 */
export function sourceControlReadAdmission(environmentId: EnvironmentId): KeyedQueryAdmission {
  if (!isHostedHubMode()) return desktopReadAdmission(environmentId);
  const state = hostedHubStore.getState();
  const method = WS_METHODS.sourceControlGetChangeRequestDetail;
  const node = state.nodes.find((candidate) => candidate.environmentId === environmentId);
  const selected = state.selectedNode?.environmentId === environmentId;
  const record = selected ? undefined : getHostedEnvironmentSessions().read(environmentId);
  const sessionRole = selected ? state.effectiveRole : (record?.effectiveRole ?? null);
  const generation = selected ? state.generation : (record?.generation ?? null);
  const presence = selected ? state.selectedNode?.presence : node?.presence;
  const role = sessionRole ?? node?.effectiveRole ?? null;
  // The selected environment mirrors a revoking relay close into the shared
  // selection status; any other one carries it on its own record.
  const revokedByRelay = selected
    ? state.selectionStatus === "revoked" || state.selectionStatus === "authorization-removed"
    : record?.failure?.kind === "revoked" || record?.failure?.kind === "authorization-removed";
  const scope =
    state.account &&
    state.session &&
    node &&
    node.revokedAt === null &&
    !revokedByRelay &&
    state.accountStatus !== "signed-out" &&
    state.accountStatus !== "signing-out" &&
    state.accountStatus !== "session-expired" &&
    hostedRoleAllows(role, method, true)
      ? JSON.stringify([
          state.account.id,
          state.session.id,
          state.session.activeSpaceId,
          environmentId,
        ])
      : null;
  if (
    scope === null ||
    state.accountStatus !== "authenticated" ||
    !presence?.online ||
    !resolveHostedEnvironmentRpcCapability({
      hosted: true,
      method,
      shared: selectHostedSharedCapabilityState(state, environmentId),
      record,
      environmentId,
    }).allowed
  )
    return { key: null, scope };
  return { key: JSON.stringify([scope, generation, sessionRole]), scope };
}

/** Admission follows the workspace directory and every environment's session. */
export function subscribeSourceControlReadAdmission(listener: () => void): () => void {
  if (!isHostedHubMode() && globalThis.window?.desktopBridge?.getDesktopWorkspaceState) {
    return subscribeDesktopWorkspaceReadiness(listener);
  }
  const unsubscribeHub = hostedHubStore.subscribe(listener);
  const unsubscribeSessions = getHostedEnvironmentSessions().subscribe(listener);
  return () => {
    unsubscribeHub();
    unsubscribeSessions();
  };
}
