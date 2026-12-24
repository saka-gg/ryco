import { resolveHostedRpcCapability } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import { createMobileConnectionRegistry } from "../runtime/bootstrap";
import { getMobileHostedConnectionCoordinator } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";

/**
 * Whether this phone's session on a machine may call `method` now, by the shared hosted
 * capability policy (`resolveHostedRpcCapability`), the phone's counterpart of the web's
 * per-environment `readHostedRpcCapability`. A Hub machine's own session decides: its role there
 * and a fresh, ready relay session. A directly paired machine checks the call itself, as it does
 * for the web outside hosted mode. Read outside React, right before a call.
 */
export function mobileNodeMethodCapability(
  environmentId: EnvironmentId,
  method: string,
): {
  /** The machine is reached through the Hub, so its own session decided. */
  readonly hub: boolean;
  readonly allowed: boolean;
  readonly reason: string | null;
} {
  const connection = createMobileConnectionRegistry().driver.supervisor.read(environmentId);
  if (!connection || connection.knownEnvironment.source !== "hub-hosted") {
    return { hub: false, allowed: true, reason: null };
  }
  const record = getMobileHostedConnectionCoordinator().read(environmentId);
  const capability = resolveHostedRpcCapability({
    hosted: true,
    role: record?.effectiveRole ?? null,
    fresh:
      record?.transportStatus === "online" && record.attemptPrepared && record.sessionEstablished,
    sessionReady: record?.sessionStatus === "ready",
    method,
  });
  return { hub: true, allowed: capability.allowed, reason: capability.reason };
}
