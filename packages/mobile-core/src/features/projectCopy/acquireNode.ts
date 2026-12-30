import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import {
  createHostedMutationLeases,
  getHostedEnvironmentSessions,
  hostedCatalogAllowsMutation,
  hostedHubStore,
  hostedSessionMutationReadiness,
} from "@ryco/client-runtime/authorization";
import {
  createEnvironmentApi,
  isSavedEnvironmentSwitchedOff,
} from "@ryco/client-runtime/connection";
import type { ProjectCopyNodeAcquire } from "@ryco/client-runtime/projectCopy/nodeIo";
import type { WorkspaceMachineCatalogEntry } from "@ryco/client-runtime/state/workspace";
import {
  acquireNodeConnection,
  awaitBootstrappedNodeConnection,
  projectCopyNodeRefusal,
  type AcquiredNode,
  type NodeAcquirePorts,
  type NodeCatalogSnapshot,
  type NodeConnectionRegistry,
} from "@ryco/client-runtime/state/nodes";
import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import type { EnvironmentId } from "@ryco/contracts";

import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import { mobileHostedConnectionScopes } from "../../connection/hostedConnectionScopes.ts";
import { getCachedHubNodeRoster } from "../../hostedHub/nodeRoster.ts";
import { subscribeHubLeaseInputs } from "./model/hubLeaseInputs.ts";

/**
 * Acquiring a node for a cross-node project copy on the phone: the shared
 * policy (`acquireNodeConnection`: the 30 s budget, renewal, generation
 * checks) over the phone's connections. A directly paired machine is woken
 * when it has no connection; a Hub machine is held with a `project-copy`
 * scope the Hub coordinator turns into a connection it never displaces
 * (`project-copy-follow` for following an import, which it may). Every call
 * then goes through the connection acquired: a replaced connection fails the
 * call before it is sent, and the copy acquires again and resumes.
 *
 * A Hub machine also waits for its session's mutation lease, by the hosted
 * web's rule: an owner session whose directory is current, whose relay is
 * online, whose node is listed, connectable and not revoked, and whose shell
 * snapshot the phone holds. Every call revalidates it; a renewed, downgraded
 * or interrupted session fails the call and the copy acquires again.
 */

const NO_HOLD = { release: () => undefined } as const;

/** The machines this phone knows, and the Hub's as last reconciled. */
export interface NodeCatalogSource {
  readonly read: () => NodeCatalogSnapshot;
  /** The Hub's machines, empty when signed out: a lease is granted only while they show it open. */
  readonly readHosted: () => ReadonlyArray<WorkspaceMachineCatalogEntry>;
  readonly subscribeHosted: (listener: () => void) => () => void;
}

export interface NodeAcquireDeps {
  /** Asked for with each call: the phone's connections exist after its first screen. */
  readonly registry: () => Pick<PhoneConnectionRegistry, "catalog" | "driver">;
  readonly nodes: NodeCatalogSource;
  readonly newId: () => string;
}

export type NodeAcquirePurpose = "copy" | "follow";

export function createNodeAcquire({ registry, nodes, newId }: NodeAcquireDeps) {
  const connections: NodeConnectionRegistry<EnvironmentConnection> = {
    read: (environmentId) => registry().driver.supervisor.read(environmentId),
    subscribe: (listener) => registry().driver.supervisor.subscribe(listener),
    apiOf: (_environmentId, connection) => createEnvironmentApi(connection.client),
  };

  /** Each Hub session's shell snapshot held by the phone: its connection, while it is a Hub one. */
  function hubShellHeld(environmentId: EnvironmentId): boolean {
    const connection = connections.read(environmentId);
    return (
      connection?.knownEnvironment.source === "hub-hosted" &&
      connection.shellSnapshotReadiness.read() !== null
    );
  }

  /**
   * Each Hub session's mutation lease, by the hosted web's own rule
   * (`hostedSessionMutationReadiness` for a native client): granted only while
   * the published Hub machines show it connected and open to changes.
   */
  const hostedLeases = createHostedMutationLeases({
    readAll: () => {
      const hub = hostedHubStore.getState();
      const machines = nodes.readHosted();
      return getHostedEnvironmentSessions()
        .list()
        .map((record) => {
          const current = hostedSessionMutationReadiness({
            hub,
            record,
            client: "native",
            shellHeld: hubShellHeld(record.environmentId),
          });
          return {
            environmentId: record.environmentId,
            snapshotGeneration: record.generation,
            effectiveRole: record.effectiveRole,
            directoryReady: current.directoryReady,
            relayReady: current.relayReady,
            shellReady:
              current.shellReady && hostedCatalogAllowsMutation(machines, record.environmentId),
          };
        });
    },
    subscribe: (listener) =>
      subscribeHubLeaseInputs(
        {
          environmentIds: () =>
            getHostedEnvironmentSessions()
              .list()
              .map((record) => record.environmentId),
          readConnection: (environmentId) => connections.read(environmentId),
          sources: [
            (onChange) => getHostedEnvironmentSessions().subscribe(onChange),
            (onChange) => {
              const unsubscribe = hostedHubStore.subscribe(onChange);
              return () => {
                unsubscribe();
              };
            },
            (onChange) => connections.subscribe(onChange),
            nodes.subscribeHosted,
          ],
        },
        listener,
      ),
  });

  const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

  function timeoutMessageFor(environmentId: EnvironmentId): () => string {
    return () => {
      const node = nodes.read().nodes.find((entry) => entry.environmentId === environmentId);
      return node?.presence === "offline"
        ? translator()("copy.nodeOffline", { machine: node.label })
        : translator()("copy.busy");
    };
  }

  /**
   * A saved machine's connection once it is bootstrapped. The supervisor keeps
   * every saved machine that is switched on connected (and reconnects it), so
   * waiting is all a copy does here.
   */
  function connectSaved(environmentId: EnvironmentId) {
    return (signal: AbortSignal) =>
      awaitBootstrappedNodeConnection(connections, environmentId, signal);
  }

  /**
   * Holds `environmentId` for the copy `copyId` and resolves once calls can be
   * made there, or fails within 30 s. Release the handle when the copy is done
   * with the node.
   */
  async function acquire(
    environmentId: EnvironmentId,
    options?: {
      readonly copyId?: string;
      readonly signal?: AbortSignal;
      /** `copy` by default. */
      readonly purpose?: NodeAcquirePurpose;
    },
  ): Promise<AcquiredNode> {
    const purpose = options?.purpose ?? "copy";
    const record = registry().catalog.get(environmentId);
    if (record && isSavedEnvironmentSwitchedOff(record)) {
      throw new Error(translator()("copy.switchedOff", { machine: record.label }));
    }
    const catalog = nodes.read();
    const node = catalog.nodes.find((entry) => entry.environmentId === environmentId);
    // An id this phone does not know is refused, never guessed at.
    if (!node) throw new Error(translator()("copy.unknownMachine"));
    const owner = catalog.ownerEnvironmentIds.has(environmentId);
    const hostedNode = record
      ? undefined
      : getCachedHubNodeRoster().find((entry) => entry.environmentId === environmentId);
    if (purpose === "copy") {
      const refusal = projectCopyNodeRefusal(node, { hosted: hostedNode !== undefined, owner });
      if (refusal !== null) throw new Error(refusal);
    }
    let ports: NodeAcquirePorts;
    if (record) {
      ports = {
        transport: "direct",
        // A saved connection persists on its own; nothing evicts it.
        retain: () => NO_HOLD,
        connect: connectSaved(environmentId),
        timeoutMessage: timeoutMessageFor(environmentId),
      };
    } else if (hostedNode) {
      ports = {
        transport: "relay",
        retain: (scope) => ({
          release: mobileHostedConnectionScopes.retain(environmentId, {
            type: purpose === "follow" ? "project-copy-follow" : "project-copy",
            copyId: scope.copyId,
          }),
        }),
        // Following an import reads only; a copy and an owner's follow wait for the lease.
        ...(purpose === "copy" || owner
          ? {
              awaitMutationLease: (signal: AbortSignal) =>
                hostedLeases.await(environmentId, signal),
            }
          : {}),
        connect: (signal) => awaitBootstrappedNodeConnection(connections, environmentId, signal),
        timeoutMessage: timeoutMessageFor(environmentId),
      };
    } else {
      throw new Error(translator()("copy.disconnected"));
    }
    return acquireNodeConnection({
      environmentId,
      copyId: options?.copyId ?? newId(),
      label: node.label,
      ports,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  return {
    acquire,
    /** Calls `listener` whenever a node's connection is registered, replaced or removed. */
    subscribeConnections: (listener: () => void) => connections.subscribe(listener),
    /** `acquire` as the shared node IO calls it. */
    acquireForCopy: ((environmentId, options) =>
      acquire(environmentId, options)) as ProjectCopyNodeAcquire,
  };
}

export type NodeAcquire = ReturnType<typeof createNodeAcquire>;
