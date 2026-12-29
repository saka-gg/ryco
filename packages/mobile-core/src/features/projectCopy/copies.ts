import type { createProjectCopyNodeIo } from "@ryco/client-runtime/projectCopy/nodeIo";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";

import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createNodeAcquire } from "./acquireNode.ts";
import { createNodeCatalog } from "./nodeCatalog.ts";

/** What moves work between two machines: which there are, holding both, and the calls to them. */
export function createCopyNodes({
  platform: { randomUUID: newId },
  registry,
  hub,
  apis,
}: Pick<PhoneCore, "hub" | "platform" | "registry"> & { readonly apis: EnvironmentApis }) {
  const catalog = createNodeCatalog({ hub, registry });
  const nodes = createNodeAcquire({ registry: () => registry, nodes: catalog, newId });
  return {
    catalog,
    ...nodes,
    /** One copy's calls to its machines; the caller disposes it. */
    createIo: async () => {
      const nodeIo = await import("@ryco/client-runtime/projectCopy/nodeIo");
      return makeIo(nodeIo.createProjectCopyNodeIo);
    },
    makeIo,
  };

  function makeIo(create: typeof createProjectCopyNodeIo) {
    return create({
      acquire: nodes.acquireForCopy,
      readApi: apis.read,
      readCachedConfig: (environmentId) => readEnvironmentServerConfig(environmentId) ?? null,
      subscribeConnections: nodes.subscribeConnections,
      uuid: newId,
    });
  }
}

export type CopyNodes = ReturnType<typeof createCopyNodes>;
