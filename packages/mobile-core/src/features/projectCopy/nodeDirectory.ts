import {
  subscribeEnvironmentSessionReadiness,
  type EnvironmentConnectionSupervisor,
} from "@ryco/client-runtime/connection";
import { subscribeEnvironmentServerConfigs } from "@ryco/client-runtime/rpc";
import {
  nodeDirectoryEntries,
  readNodeDirectoryFacts,
  selectNodeDirectoryTargets,
  startNodeDirectoryPublisher,
  subscribeNodeDirectoryProjects,
} from "@ryco/client-runtime/state/nodes";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import type { NodePathHints } from "@ryco/contracts/project-copy";

import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import type { createNodeCatalog } from "./nodeCatalog.ts";

/**
 * Publishes this phone's machines to the ones it owns, as the desktop and web do: what an agent
 * there may name in a copy request (`ryco_list_nodes`, `copyProjectToNode`), with each one's code
 * directory and the projects it has. The shared publisher decides what to send and when; this binds
 * it to the phone's catalog, connections, projects and path hints. Returns the stop.
 */
export function startPhoneNodeDirectory({
  catalog,
  supervisor,
  readApi,
}: {
  readonly catalog: Pick<ReturnType<typeof createNodeCatalog>, "read" | "subscribe">;
  readonly supervisor: EnvironmentConnectionSupervisor;
  readonly readApi: (environmentId: EnvironmentId) => EnvironmentApi | undefined;
}): () => void {
  const pathHints = new Map<EnvironmentId, NodePathHints>();
  const pathHintReads = new Set<EnvironmentId>();
  const pathHintListeners = new Set<() => void>();

  const admits = (environmentId: EnvironmentId): boolean =>
    readNodeMethodCapability(
      supervisor.read(environmentId),
      environmentId,
      AGENT_CONTROL_WS_METHODS.publishNodeDirectory,
    ).allowed;

  const connectionFor = (environmentId: EnvironmentId) => {
    const connection = supervisor.read(environmentId);
    // An older node's API has no publish method.
    const publish = readApi(environmentId)?.agentControl?.publishNodeDirectory;
    return connection && publish ? { connection, publish } : null;
  };

  const readFacts = (environmentId: EnvironmentId) =>
    readNodeDirectoryFacts(
      useStore.getState(),
      environmentId,
      pathHints.get(environmentId)?.defaultProjectDirectory ?? null,
    );

  /** Reads the code directory of every owned machine that has none yet (once per connection). */
  const readMissingPathHints = (): void => {
    const { nodes, ownerEnvironmentIds } = catalog.read();
    for (const { environmentId, transport, projectCopySupport } of nodes) {
      if (
        transport === null ||
        projectCopySupport !== "yes" ||
        !ownerEnvironmentIds.has(environmentId) ||
        pathHints.has(environmentId) ||
        pathHintReads.has(environmentId)
      ) {
        continue;
      }
      const read = readApi(environmentId)?.projects.pathHints;
      if (!read) continue;
      pathHintReads.add(environmentId);
      read({}).then(
        (hints) => {
          pathHintReads.delete(environmentId);
          pathHints.set(environmentId, hints);
          for (const listener of [...pathHintListeners]) listener();
        },
        () => {
          // Tried again on the next catalog or connection change.
          pathHintReads.delete(environmentId);
        },
      );
    }
  };

  return startNodeDirectoryPublisher({
    readDescriptor: (environmentId) =>
      supervisor.read(environmentId)?.config.readNodeDescriptor() ?? undefined,
    readEntries: () => nodeDirectoryEntries(catalog.read(), readFacts),
    readTargets: () => selectNodeDirectoryTargets(catalog.read(), { admits, connectionFor }),
    subscribe: (listener) => {
      const onNodes = () => {
        readMissingPathHints();
        listener();
      };
      pathHintListeners.add(listener);
      const unsubscribes = [
        catalog.subscribe(onNodes),
        subscribeEnvironmentServerConfigs(listener),
        subscribeEnvironmentSessionReadiness(supervisor, onNodes),
        subscribeNodeDirectoryProjects(useStore, listener),
      ];
      readMissingPathHints();
      return () => {
        pathHintListeners.delete(listener);
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    now: Date.now,
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
}
