import {
  createEnvironmentApiLookup,
  type EnvironmentConnection,
  type EnvironmentConnectionSupervisor,
} from "@ryco/client-runtime/connection";
import type { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import { createKnownEnvironment } from "@ryco/client-runtime/knownEnvironment";
import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";

/**
 * What decides whether a machine takes a change, and what a reviewed send checks again before it
 * goes out: how the machine is reached, the connection itself and its shell.
 */
export type EnvironmentConnectionReading = NonNullable<
  ReturnType<Parameters<typeof captureReviewedSendReadiness>[1]>
> &
  Pick<EnvironmentConnection, "knownEnvironment">;

interface EnvironmentOverride {
  readonly api: EnvironmentApi;
  readonly connection: EnvironmentConnectionReading;
}

const overrides = new Map<EnvironmentId, EnvironmentOverride>();

/** Stands in for a connected machine in tests. Returns the cleanup. */
export function overrideEnvironmentForTests(
  environmentId: EnvironmentId,
  api: EnvironmentApi,
): () => void {
  const generation = {};
  overrides.set(environmentId, {
    api,
    connection: {
      knownEnvironment: createKnownEnvironment({
        label: environmentId,
        target: { httpBaseUrl: "http://127.0.0.1", wsBaseUrl: "ws://127.0.0.1" },
      }),
      shellSnapshotReadiness: { read: () => generation },
    },
  });
  return () => overrides.delete(environmentId);
}

/** Each connected machine's API, over the connections the supervisor holds. */
export function createEnvironmentApis(supervisor: Pick<EnvironmentConnectionSupervisor, "read">) {
  const lookup = createEnvironmentApiLookup({
    canReadConnections: () => true,
    readClient: (environmentId) => supervisor.read(environmentId)?.client ?? null,
  });
  const read = (environmentId: EnvironmentId): EnvironmentApi | undefined =>
    overrides.get(environmentId)?.api ?? lookup.read(environmentId);
  return {
    read,
    /** The machine's API; throws while it has no connection. */
    ensure: (environmentId: EnvironmentId): EnvironmentApi => {
      const api = read(environmentId);
      if (api === undefined) throw new Error("The machine is not connected.");
      return api;
    },
    readConnection: (environmentId: EnvironmentId): EnvironmentConnectionReading | null =>
      overrides.get(environmentId)?.connection ?? supervisor.read(environmentId),
  };
}

export type EnvironmentApis = ReturnType<typeof createEnvironmentApis>;
