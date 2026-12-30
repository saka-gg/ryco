import type { AgentControlOperationId } from "@ryco/contracts";

/** Stable component of the message, thread and worktree ids materialized by an operation. */
export const operationSlug = (operationId: AgentControlOperationId): string =>
  operationId.replaceAll(/[^a-zA-Z0-9-]/g, "-").slice(0, 24);
