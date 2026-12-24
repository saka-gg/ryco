import { useAtomValue } from "@effect/atom-react";
import {
  seedWsConnectionOnlineStatus,
  wsConnectionOpenedCountAtom,
  wsConnectionStatusAtom,
  wsConnectionStatusForEnvironmentAtom,
  wsConnectionStatusesForEnvironmentsAtom,
  type WsConnectionStatus,
} from "@ryco/client-runtime/rpc";
import type { EnvironmentId } from "@ryco/contracts";

import { mobileAppLifecycle } from "../platform";

export * from "@ryco/client-runtime/rpc";

// Seed the runtime's online-status atom from the RN AppLifecycle adapter. Called
// from the bootstrap, not at import time.
export function initializeWsConnectionState(): void {
  seedWsConnectionOnlineStatus(mobileAppLifecycle);
}

export function useWsConnectionStatus(): WsConnectionStatus {
  return useAtomValue(wsConnectionStatusAtom);
}

/** This environment's own socket status — never another node's last write. */
export function useWsConnectionStatusForEnvironment(
  environmentId: EnvironmentId,
): WsConnectionStatus {
  return useAtomValue(wsConnectionStatusForEnvironmentAtom(environmentId));
}

/**
 * Each listed environment's own socket status, re-rendering when any of them
 * changes. Per-node rows read their status from here: a
 * `getWsConnectionStatusForEnvironment` call in render is cached by React
 * Compiler on the row inputs and never sees the node drop.
 */
export function useWsConnectionStatusesForEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<EnvironmentId, WsConnectionStatus> {
  return useAtomValue(wsConnectionStatusesForEnvironmentsAtom(environmentIds));
}

export function useWsConnectionOpenedCount(): number {
  return useAtomValue(wsConnectionOpenedCountAtom);
}

export { wsUiStateForEnvironment } from "@ryco/mobile-core/features/connection/model/connectionRows";
