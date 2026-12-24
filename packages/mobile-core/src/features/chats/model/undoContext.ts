import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import type {
  SidebarUndoContext,
  SidebarUndoLocalContext,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, NodeSessionRole, ScopedThreadRef } from "@ryco/contracts";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";

import { nodeRoleAllows } from "../../../connection/nodeRoleAccess.ts";

/** Whether a session on a directly paired machine may send thread commands; the node checks again. */
export function directRoleMayDispatch(role: NodeSessionRole | null): boolean {
  return role === null || nodeRoleAllows(role, ORCHESTRATION_WS_METHODS.dispatchCommand);
}

/**
 * What the shared Undo history needs to send a thread command and to undo it:
 * the machine's accepted shell generation, its API and the thread's ordering
 * fields. Null unless the machine is live, its session is ready and this device
 * may dispatch.
 */
export function readThreadUndoContext(
  target: ScopedThreadRef,
  sources: {
    readonly connection: Pick<
      EnvironmentConnection,
      "sessionReadiness" | "shellSnapshotReadiness"
    > | null;
    readonly api: EnvironmentApi | undefined;
    readonly readLocalContext: (target: ScopedThreadRef) => SidebarUndoLocalContext | null;
    readonly mayDispatch: () => boolean;
    /** The node keeps Undo receipts (`threadSidebarUndo`). */
    readonly supported: boolean;
  },
): SidebarUndoContext | null {
  const { api, connection } = sources;
  const generation = connection?.shellSnapshotReadiness.read();
  const local = sources.readLocalContext(target);
  if (!connection || !generation || !api || !local || !connection.sessionReadiness.read()) {
    return null;
  }
  if (!sources.mayDispatch()) return null;
  return {
    generation,
    api,
    threadRevision: local.threadRevision,
    parentRevision: local.parentRevision,
    threadTitle: local.threadTitle,
    supported: sources.supported,
  };
}

/** What a failed Undo says. */
export function undoFailureAlert(error: unknown): {
  readonly title: string;
  readonly message: string;
} {
  return {
    title: "Could not undo task action",
    message:
      error instanceof Error
        ? error.message
        : "The request failed. Check the current task state before trying again.",
  };
}
