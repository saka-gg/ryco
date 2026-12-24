import type { EnvironmentId } from "@ryco/contracts";
import {
  readNodeMethodCapability,
  type NodeMethodCapability,
} from "@ryco/mobile-core/connection/nodeMethodCapability";

import { createMobileConnectionRegistry } from "../runtime/bootstrap";

/** `readNodeMethodCapability` for this app's connections. Read outside React, right before a call. */
export function mobileNodeMethodCapability(
  environmentId: EnvironmentId,
  method: string,
): NodeMethodCapability {
  const connection = createMobileConnectionRegistry().driver.supervisor.read(environmentId);
  return readNodeMethodCapability(connection, environmentId, method);
}
