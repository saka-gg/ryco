import type { BackgroundStayPolicy } from "@ryco/client-runtime/connection";
import { createHostedBackgroundStayPolicy } from "@ryco/client-runtime/authorization/hostedBackgroundStay";
import { getHostedEnvironmentSessions, hostedHubStore } from "@ryco/client-runtime/authorization";

import type { BeginBackgroundStay } from "../platform/hubHost.ts";
import { getMobileHostedConnectionCoordinator } from "../connection/hostedConnectionCoordinator.ts";
import { readHostedConnectionHeartbeat } from "./nodeLifecycle.ts";

/**
 * The phone's background stay for Hub connections (findings F1), or undefined
 * where the binary has no background task (Android, older builds): leaving the
 * foreground then suspends at once, as before.
 */
export function createMobileBackgroundStayPolicy(
  begin: BeginBackgroundStay | null,
): BackgroundStayPolicy | undefined {
  if (begin === null) return undefined;
  return createHostedBackgroundStayPolicy({
    readHosted: () => hostedHubStore.getState(),
    sessions: getHostedEnvironmentSessions(),
    beginPlatformStay: begin,
    connectionHeartbeat: readHostedConnectionHeartbeat,
    resumeKept: () => getMobileHostedConnectionCoordinator().reconnectRetainedAfterForeground(),
  });
}
