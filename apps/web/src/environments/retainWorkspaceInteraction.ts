import type { EnvironmentId } from "@ryco/contracts";

import { isHostedHubMode } from "../env";
import { hostedWebConnectionScopes } from "../hostedHub/hostedConnectionScopes";
import { retainDesktopWorkspaceInteractiveScope } from "../platform/desktopWorkspace";

/** Keep the requested device in demand without navigating to it or granting access. */
export function retainWorkspaceInteraction(environmentId: EnvironmentId): () => void {
  return isHostedHubMode()
    ? hostedWebConnectionScopes.retain(environmentId, { type: "interactive" })
    : retainDesktopWorkspaceInteractiveScope(environmentId);
}
