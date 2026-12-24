import {
  resolveHostedRpcCapability,
  type HostedCapabilityKind,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import type { EnvironmentId } from "@ryco/contracts";

import { getMobileHostedConnectionCoordinator } from "./hostedConnectionCoordinator.ts";

export interface NodeMethodCapability {
  /** The machine is reached through the Hub, so its own session decided. */
  readonly hub: boolean;
  readonly allowed: boolean;
  readonly reason: string | null;
  /** `role`: no waiting changes it. */
  readonly kind: HostedCapabilityKind;
}

/**
 * Whether this phone's session on a machine may call `method` now, by the shared hosted
 * capability policy (`resolveHostedRpcCapability`), the phone's counterpart of the web's
 * per-environment `readHostedRpcCapability`. A Hub machine's own session decides: its role there
 * and a fresh, ready relay session. A directly paired machine checks the call itself, as it does
 * for the web outside hosted mode. Read right before a call; `connection` is what the supervisor
 * holds for the machine then.
 */
export function readNodeMethodCapability(
  connection: Pick<EnvironmentConnection, "knownEnvironment"> | null,
  environmentId: EnvironmentId,
  method: string,
): NodeMethodCapability {
  if (connection?.knownEnvironment.source !== "hub-hosted") {
    return { hub: false, allowed: true, reason: null, kind: "ready" };
  }
  const record = getMobileHostedConnectionCoordinator().read(environmentId);
  const { allowed, reason, kind } = resolveHostedRpcCapability({
    hosted: true,
    role: record?.effectiveRole ?? null,
    fresh:
      record?.transportStatus === "online" && record.attemptPrepared && record.sessionEstablished,
    sessionReady: record?.sessionStatus === "ready",
    method,
  });
  return { hub: true, allowed, reason, kind: kind ?? (allowed ? "ready" : "stale") };
}
