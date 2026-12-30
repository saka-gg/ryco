import { startPhoneNodeDirectory } from "@ryco/mobile-core/features/projectCopy/nodeDirectory";

import { readEnvironmentApi } from "../../connection/environmentApi";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import { readMobileNodeCatalog, subscribeMobileNodeCatalog } from "./mobileNodeCatalog";

/** Starts publishing this phone's machines; returns the stop. Called once by the root copy host. */
export function startMobileNodeDirectoryPublisher(): () => void {
  return startPhoneNodeDirectory({
    catalog: { read: readMobileNodeCatalog, subscribe: subscribeMobileNodeCatalog },
    supervisor: createMobileConnectionRegistry().driver.supervisor,
    readApi: readEnvironmentApi,
  });
}
