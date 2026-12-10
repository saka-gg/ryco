import { useAtomValue } from "@effect/atom-react";
import { isUnsupportedRpcError } from "@ryco/client-runtime/errors";
import { createKeyedQueryRegistry, defineKeyedQueryByInput } from "@ryco/client-runtime/rpc";
import type { DiagnosticsHostResources, EnvironmentId } from "@ryco/contracts";
import { useEffect } from "react";

import { readEnvironmentApi } from "~/environmentApi";
import { webAppLifecycle } from "~/platform/appLifecycle";

/** How often an open machine-load view reads; the node reuses a sample for 5 s. */
export const MACHINE_LOAD_POLL_MS = 5_000;
/** How often the machine warnings read while the app is in the foreground. */
export const HOST_PRESSURE_POLL_MS = 30_000;
/** Consecutive failures double the cadence up to this factor. */
const MAX_FAILURE_BACKOFF = 8;

type HostResourcesRead =
  | { readonly status: "ok"; readonly resources: DiagnosticsHostResources }
  | { readonly status: "unsupported" };

export interface HostResourcesState {
  /** The last sample; kept through a failed read so a view does not blink. */
  readonly data: DiagnosticsHostResources | null;
  /** The node predates `server.getHostResources`: nothing polls it again. */
  readonly unsupported: boolean;
  readonly error: Error | null;
}

const INITIAL_STATE: HostResourcesState = Object.freeze({
  data: null,
  unsupported: false,
  error: null,
});

const hostResourcesRegistry = createKeyedQueryRegistry<HostResourcesState>({
  labelPrefix: "host-resources",
  initialState: INITIAL_STATE,
  gcTime: 60_000,
  maxEntries: 16,
  // Reads stop while the app is in the background or offline.
  lifecycle: webAppLifecycle,
  pollJitterRatio: 0.1,
  buildFetchingState: (current) => current,
  buildSuccessState: (data) => {
    const read = data as HostResourcesRead;
    return read.status === "ok"
      ? { data: read.resources, unsupported: false, error: null }
      : { data: null, unsupported: true, error: null };
  },
  buildErrorState: (current, error) => ({ ...current, error }),
  isErrorState: (state) => state.error !== null,
  // What subscribers' cadences see: the read as `run` returned it.
  selectPollData: (state): HostResourcesRead | null =>
    state.unsupported
      ? { status: "unsupported" }
      : state.data !== null
        ? { status: "ok", resources: state.data }
        : null,
  onRunEnd: (controller, outcome) => {
    controller.consecutiveFailures =
      outcome === "success" ? 0 : (controller.consecutiveFailures as number) + 1;
  },
  adjustPollDelay: (baseDelayMs, controller) =>
    baseDelayMs *
    Math.min(MAX_FAILURE_BACKOFF, 2 ** Math.max(0, controller.consecutiveFailures as number)),
});

const hostResourcesQuery = defineKeyedQueryByInput<
  EnvironmentId | null,
  HostResourcesRead,
  HostResourcesState,
  { consecutiveFailures: number },
  EnvironmentId
>(
  hostResourcesRegistry,
  {
    label: "sample",
    // A second view mounting within this window shares the read the first one made.
    staleTime: MACHINE_LOAD_POLL_MS - 1_000,
    isEnabled: (environmentId): environmentId is EnvironmentId => environmentId !== null,
    buildKey: (environmentId) => environmentId,
    resolveEnvironmentId: (environmentId) => environmentId,
    createControllerFields: () => ({ consecutiveFailures: 0 }),
    run: async (environmentId) => {
      const read = readEnvironmentApi(environmentId)?.server?.getHostResources;
      if (!read) throw new Error("This node is not connected.");
      try {
        return { status: "ok", resources: await read() };
      } catch (error) {
        if (isUnsupportedRpcError(error)) return { status: "unsupported" };
        throw error;
      }
    },
  },
  (controller) =>
    !controller.hasData || Date.now() - controller.lastFetchedAt >= controller.staleTime,
);

/**
 * The node's machine load while the caller is mounted, read every `intervalMs` while the app is
 * in the foreground (the fastest mounted caller sets the pace). Null reads nothing.
 */
export function useHostResources(
  environmentId: EnvironmentId | null,
  intervalMs: number,
): HostResourcesState {
  useEffect(
    () =>
      hostResourcesQuery.watch(environmentId, {
        resolveIntervalMs: (read) => (read?.status === "unsupported" ? false : intervalMs),
        // Back in the foreground, a view shows a fresh sample rather than waiting a whole cadence.
        shouldRefreshOnLifecycle: (context) =>
          context.data?.status !== "unsupported" &&
          Date.now() - context.lastFetchedAt >= context.staleTime,
      }),
    [environmentId, intervalMs],
  );
  return useAtomValue(hostResourcesQuery.atomFor(environmentId));
}

export function resetHostResourcesForTests(): void {
  hostResourcesRegistry.resetForTests();
}
