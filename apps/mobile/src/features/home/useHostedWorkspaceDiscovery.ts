import { useEffect, useState, useSyncExternalStore } from "react";

import { MAX_MOBILE_HOSTED_CONNECTIONS } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";
import { mobileHostedConnectionScopes } from "@ryco/mobile-core/connection/hostedConnectionScopes";
import {
  createHostedWorkspaceDiscovery,
  hasMountedHostedWork,
  retainWorkspaceDiscovery,
} from "@ryco/mobile-core/connection/hostedWorkspaceDiscovery";
import { mobileAppLifecycle } from "../../platform/appLifecycle";
import { useHostedDemandCandidates } from "./useHostedDemandCandidates";

const hasMountedWork = () => hasMountedHostedWork(mobileHostedConnectionScopes);

/**
 * Home needs all machines' metadata, not a manually selected machine: it asks
 * for as many machines at once as the connection bound allows.
 */
export function useHostedWorkspaceDiscovery(focused: boolean): void {
  const [discovery] = useState(() =>
    createHostedWorkspaceDiscovery(retainWorkspaceDiscovery, MAX_MOBILE_HOSTED_CONNECTIONS),
  );
  const foreground = useSyncExternalStore(
    mobileAppLifecycle.subscribe,
    mobileAppLifecycle.isForeground,
  );
  const mountedWork = useSyncExternalStore(mobileHostedConnectionScopes.subscribe, hasMountedWork);
  const { authority, current, candidates } = useHostedDemandCandidates();

  useEffect(() => {
    discovery.update({
      authority,
      active: focused && foreground && current && !mountedWork,
      candidates,
    });
  }, [authority, candidates, current, discovery, focused, foreground, mountedWork]);

  useEffect(() => () => discovery.reset(), [discovery]);
}
