import {
  parseSelectedStatusNodeFrame,
  SELECTED_STATUS_RELAY_FEATURE,
  SELECTED_STATUS_RELAY_TYPE,
  type SelectedStatus,
} from "@ryco/contracts/selected-status-relay";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { RpcPrincipal } from "../ws/RpcPrincipal.ts";
import type { SelectedStatusStagingOptions } from "./RelayConnectionSession.ts";
import type { SelectedStatusLocalSelection } from "./SelectedStatusPublicationGate.ts";

/** Internal, owner-approved record. This module has no request parsing or approval endpoint. */
export interface SelectedStatusLocalApproval {
  readonly approvedBy: RpcPrincipal;
  readonly enrolledAccountId: string;
  readonly selection: SelectedStatusLocalSelection;
  readonly expiresAtMs: number;
}

const matches = (left: SelectedStatusLocalSelection, right: SelectedStatusLocalSelection) =>
  left.grantId === right.grantId &&
  left.accountId === right.accountId &&
  left.projectId === right.projectId &&
  left.threadId === right.threadId;

function isLocalOwner(principal: RpcPrincipal): boolean {
  return (
    principal.transport === "direct" &&
    principal.peer === "local" &&
    principal.role === "owner" &&
    principal.canManageLocalAccess &&
    principal.directSessionId !== undefined &&
    principal.nodeLink === undefined &&
    principal.linkedDeviceFingerprintHex === undefined
  );
}

/**
 * Bind one independently approved selection to the optional relay publisher. The caller must
 * resolve the enrolled account and authenticated direct-local owner server-side. The current
 * approval supplier must return the exact live record or null on revoke, teardown or account
 * switch. A durable revision allocator is mandatory; do not reconstruct an old grant after
 * a process or store loses its revision history.
 */
export function bindSelectedStatusLocalAuthority(input: {
  readonly sql: SqlClient.SqlClient;
  readonly currentApproval: () => SelectedStatusLocalApproval | null;
  readonly nextRevision: SelectedStatusStagingOptions["nextRevision"];
  readonly now?: () => number;
}): SelectedStatusStagingOptions | undefined {
  const { currentApproval, nextRevision, sql, now = Date.now } = input;
  const approval = currentApproval();
  if (approval === null) return undefined;
  const { approvedBy, enrolledAccountId, expiresAtMs } = approval;
  const selection = Object.freeze({ ...approval.selection });
  const ownerSessionId = approvedBy.directSessionId;
  let invalidated = false;
  // Consent/identity prerequisite. Projection visibility itself is checked in readStatus.
  const ownsVisibleSelection = (candidate: SelectedStatusLocalSelection) => {
    invalidated ||=
      currentApproval() !== approval ||
      approval.approvedBy !== approvedBy ||
      !isLocalOwner(approvedBy) ||
      ownerSessionId !== approvedBy.directSessionId ||
      enrolledAccountId !== selection.accountId ||
      approval.enrolledAccountId !== enrolledAccountId ||
      approval.expiresAtMs !== expiresAtMs ||
      !Number.isSafeInteger(expiresAtMs) ||
      !(now() < expiresAtMs) ||
      !matches(approval.selection, selection);
    return !invalidated && matches(candidate, selection);
  };
  if (
    !ownsVisibleSelection(selection) ||
    !selection.accountId ||
    !selection.projectId ||
    !selection.threadId ||
    parseSelectedStatusNodeFrame(
      {
        type: SELECTED_STATUS_RELAY_TYPE,
        publication: { type: "withdraw", grantId: selection.grantId },
      },
      {
        sender: "node",
        advertisedByNode: [SELECTED_STATUS_RELAY_FEATURE],
        acknowledgedByHub: [SELECTED_STATUS_RELAY_FEATURE],
      },
    ) === null
  )
    return undefined;

  const readStatus = async (candidate: SelectedStatusLocalSelection, signal: AbortSignal) => {
    if (signal.aborted || !ownsVisibleSelection(candidate)) return null;
    // Do not load a thread shell, turn payload, transcripts or any display fields.
    const rows = await Effect.runPromise(
      sql<{ readonly state: SelectedStatus }>`
        SELECT CASE
          WHEN session.status = 'running' AND session.active_turn_id IS NOT NULL THEN 'running'
          WHEN EXISTS (
            SELECT 1 FROM projection_turns AS pending
            WHERE pending.thread_id = thread.thread_id AND pending.state = 'pending'
          ) THEN 'queued'
          WHEN thread.latest_turn_id IS NULL THEN 'idle'
          WHEN turn.state = 'running' THEN 'running'
          WHEN turn.state = 'completed' THEN 'completed'
          WHEN turn.state = 'error' THEN 'failed'
          WHEN turn.state = 'interrupted' THEN 'cancelled'
          ELSE 'unknown'
        END AS state
        FROM projection_threads AS thread
        INNER JOIN projection_projects AS project ON project.project_id = thread.project_id
        LEFT JOIN projection_turns AS turn ON turn.thread_id = thread.thread_id
          AND turn.turn_id = thread.latest_turn_id
        LEFT JOIN projection_thread_sessions AS session ON session.thread_id = thread.thread_id
        WHERE thread.thread_id = ${selection.threadId} AND project.project_id = ${selection.projectId}
          AND thread.hidden_at IS NULL AND thread.archived_at IS NULL
          AND thread.trashed_at IS NULL AND thread.deleted_at IS NULL
          AND project.deleted_at IS NULL
        LIMIT 1
      `,
      { signal },
    );
    return signal.aborted || !ownsVisibleSelection(candidate) ? null : (rows[0]?.state ?? null);
  };
  return {
    selection,
    authority: { ownsVisibleSelection, readStatus },
    nextRevision: (candidate) => (ownsVisibleSelection(candidate) ? nextRevision(selection) : null),
  };
}
