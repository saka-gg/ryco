import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { isHostedHubMode } from "../../env";
import {
  hostedWebConnectionScopes,
  retainHostedWorkspaceVcsScope,
} from "../../hostedHub/hostedConnectionScopes";
import { hostedHubStore } from "../../hostedHub/state";
import {
  readDesktopWorkspaceState,
  retainDesktopWorkspaceInteractiveScope,
  retainDesktopWorkspaceVcsScope,
} from "../../platform/desktopWorkspace";
import type {
  CheckoutEnvironmentSync,
  ProjectCheckoutResolution,
} from "../../projectCheckouts.logic";
import {
  sourceControlReadAdmission,
  subscribeSourceControlReadAdmission,
} from "../../rpc/sourceControlReadAdmission";

function checkoutReadiness(environmentId: EnvironmentId | null) {
  if (!environmentId) return "direct";
  const { key, scope } = sourceControlReadAdmission(environmentId);
  if (key === "direct") return "direct";
  if (key !== null) return "ready";
  if (isHostedHubMode()) {
    if (scope === null) return "unavailable";
    const node = hostedHubStore
      .getState()
      .nodes.find((entry) => entry.environmentId === environmentId);
    return node?.presence.online ? "waiting" : "offline";
  }
  const machine = readDesktopWorkspaceState().machines.find(
    (entry) => entry.environmentId === environmentId,
  );
  // Desktop withholds the role of an offline machine. Its authorized
  // metadata can still explain why the checkout is unavailable.
  if (machine?.canReadMetadata && !machine.online) return "offline";
  return scope === null ? "unavailable" : "waiting";
}

/**
 * One selected checkout is demand. A link can name the machine before its
 * project list arrives, so retain it interactively until we know the cwd.
 * The All repositories list itself never connects any machine.
 */
export function usePullRequestCheckout(
  resolution: ProjectCheckoutResolution | null,
  requestedSync: CheckoutEnvironmentSync,
): ProjectCheckoutResolution | null {
  const option = resolution?.kind === "resolved" ? resolution.option : null;
  const requested =
    resolution?.kind === "waiting" || resolution?.kind === "unavailable"
      ? resolution.requested
      : null;
  const environmentId =
    option?.environmentId ?? (requested?.env as EnvironmentId | undefined) ?? null;
  const cwd = option?.cwd;
  const readiness = useSyncExternalStore(subscribeSourceControlReadAdmission, () =>
    checkoutReadiness(environmentId),
  );
  // Hosted reads can become ready before the project list. Keep the named
  // environment retained across that gap and until the user leaves the link.
  const retain = readiness === "waiting" || readiness === "ready";
  useEffect(() => {
    if (!environmentId || !retain) return;
    if (isHostedHubMode())
      return cwd
        ? retainHostedWorkspaceVcsScope(environmentId, cwd)
        : hostedWebConnectionScopes.retain(environmentId, { type: "interactive" });
    return cwd
      ? retainDesktopWorkspaceVcsScope(environmentId, cwd)
      : retainDesktopWorkspaceInteractiveScope(environmentId);
  }, [cwd, environmentId, retain]);

  return useMemo(() => {
    if (readiness === "direct") return resolution;
    if (readiness === "ready") {
      if (requested && requestedSync !== "synced") return { kind: "waiting", requested };
      return resolution;
    }
    const checkout = requested ?? { env: option?.environmentId, project: option?.projectId };
    if (readiness === "waiting") return { kind: "waiting", requested: checkout };
    return {
      kind: "unavailable",
      requested: checkout,
      reason: readiness === "offline" ? "offline" : "missing",
    };
  }, [option, readiness, requested, requestedSync, resolution]);
}
