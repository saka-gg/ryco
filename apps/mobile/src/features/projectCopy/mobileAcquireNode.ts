import { createNodeAcquire } from "@ryco/mobile-core/features/projectCopy/acquireNode";

import { uuidv4 } from "../../lib/uuid";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import {
  readMobileHostedMachines,
  readMobileNodeCatalog,
  subscribeMobileHostedMachines,
} from "./mobileNodeCatalog";

/** `createNodeAcquire` over this app's connections and machines. */
const nodes = createNodeAcquire({
  registry: createMobileConnectionRegistry,
  nodes: {
    read: readMobileNodeCatalog,
    readHosted: readMobileHostedMachines,
    subscribeHosted: subscribeMobileHostedMachines,
  },
  newId: uuidv4,
});

export const acquireMobileNode = nodes.acquire;
export const mobileProjectCopyAcquire = nodes.acquireForCopy;
export const subscribeMobileNodeConnections = nodes.subscribeConnections;
