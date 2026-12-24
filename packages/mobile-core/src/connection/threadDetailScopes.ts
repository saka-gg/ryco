import type { EnvironmentId, ThreadId } from "@ryco/contracts";

import { mobileHostedConnectionScopes } from "./hostedConnectionScopes.ts";

/**
 * What an open thread asks of a Hub machine: it is connected, and stays so,
 * while the thread is on screen. The provider's status, which the thread's model
 * and account surfaces read, is a scope of its own because another surface may
 * want it without a thread. Neither means anything for a directly paired machine.
 */
export function retainThreadDetailScopes(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): () => void {
  const releaseDetail = mobileHostedConnectionScopes.retain(environmentId, {
    type: "thread-detail",
    threadId,
  });
  const releaseProvider = mobileHostedConnectionScopes.retain(environmentId, {
    type: "provider-status",
  });
  return () => {
    releaseProvider();
    releaseDetail();
  };
}
