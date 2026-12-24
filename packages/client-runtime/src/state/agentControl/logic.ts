/**
 * Pure Agent Control proposal-queue state: hydration from queue snapshots,
 * per-proposal deduplicated change-event application, and selectors.
 *
 * Receipt-only `completionReturns` events update the returns of a proposal the
 * state already holds, with the same per-child revision rule the returns
 * inside a whole proposal follow, so either stream ends in the same state.
 *
 * The server is the only policy authority — this module never decides
 * anything; it renders what the server published. Every change event
 * carries the full proposal document, so applying state is an upsert
 * keyed by `proposalId`:
 *
 *   - A snapshot replaces the environment's state wholesale (server
 *     revisions are per-process, not durable, so each snapshot is a fresh
 *     baseline).
 *   - Per proposal, a document may never move backward through the legal
 *     status progression (pending → approved → executing → terminal, each
 *     status entered at most once). Ordering by status rather than by
 *     event revision makes replayed, duplicated, or reordered deliveries
 *     all harmless — a stale document simply loses the upsert.
 *   - Terminal proposals stay as bounded history; the oldest are pruned.
 *
 * Documents are the tolerant wire view: a plan kind this build does not know
 * is kept as `unsupported`, so it still shows (and can be rejected) instead of
 * failing the stream.
 */
import type { ThreadId, ThreadLineage } from "@ryco/contracts";
import {
  type AgentControlCompletionReturn,
  type AgentControlProposalId,
  type AgentControlProposalStatus,
  type AgentControlProposalStreamEventView,
  type AgentControlProposalView,
} from "@ryco/contracts/agent-control";
import {
  AGENT_CONTROL_QUEUE_RECENT_LIMIT_DEFAULT,
  AGENT_CONTROL_TERMINAL_PROPOSAL_STATUSES,
} from "@ryco/contracts/agent-control-constants";

import { isDelegatedThreadLineage } from "../threads/threadLineage.ts";

export interface AgentControlQueueState {
  /** Whether a snapshot has been applied since (re)subscribing. */
  readonly hydrated: boolean;
  /** Highest observed change revision; informational, not used to drop. */
  readonly revision: number;
  readonly proposalsById: Readonly<Record<string, AgentControlProposalView>>;
}

export const EMPTY_AGENT_CONTROL_QUEUE_STATE: AgentControlQueueState = {
  hydrated: false,
  revision: 0,
  proposalsById: {},
};

/** Terminal proposals kept as local history before pruning the oldest. */
export const AGENT_CONTROL_CLIENT_HISTORY_LIMIT = AGENT_CONTROL_QUEUE_RECENT_LIMIT_DEFAULT;

const TERMINAL_STATUSES: ReadonlySet<AgentControlProposalStatus> = new Set(
  AGENT_CONTROL_TERMINAL_PROPOSAL_STATUSES,
);

export function isTerminalAgentControlStatus(status: AgentControlProposalStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/**
 * Position in the one-way status progression from the server's legal
 * transition table. All terminal statuses share a rank: a proposal enters
 * exactly one of them, so equal-rank documents are identical.
 */
const STATUS_PROGRESSION_RANK: Record<AgentControlProposalStatus, number> = {
  "pending-user-approval": 0,
  approved: 1,
  executing: 2,
  rejected: 3,
  expired: 3,
  completed: 3,
  failed: 3,
  cancelled: 3,
};

const hasPendingReturns = (proposal: AgentControlProposalView) =>
  proposal.completionReturns?.some(
    (result) =>
      result.status === "waiting" || result.status === "ready" || result.status === "dispatching",
  ) ?? false;

function mergeCompletionReturns(
  current: AgentControlProposalView["completionReturns"],
  incoming: AgentControlProposalView["completionReturns"],
): AgentControlProposalView["completionReturns"] {
  if (!incoming?.length) return current;
  const byChild = new Map((current ?? []).map((result) => [result.childThreadId, result]));
  let changed = false;
  for (const result of incoming) {
    const previous = byChild.get(result.childThreadId);
    if (
      previous &&
      (result.revision <= previous.revision ||
        result.parentThreadId !== previous.parentThreadId ||
        result.parentTurnId !== previous.parentTurnId ||
        result.initialMessageId !== previous.initialMessageId)
    )
      continue;
    byChild.set(result.childThreadId, result);
    changed = true;
  }
  return changed ? [...byChild.values()] : current;
}

function pruneTerminalHistory(
  proposalsById: Readonly<Record<string, AgentControlProposalView>>,
): Readonly<Record<string, AgentControlProposalView>> {
  const terminal = Object.values(proposalsById).filter(
    (proposal) => isTerminalAgentControlStatus(proposal.status) && !hasPendingReturns(proposal),
  );
  if (terminal.length <= AGENT_CONTROL_CLIENT_HISTORY_LIMIT) {
    return proposalsById;
  }
  const dropped = terminal
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(AGENT_CONTROL_CLIENT_HISTORY_LIMIT);
  const next = { ...proposalsById };
  for (const proposal of dropped) {
    delete next[proposal.proposalId];
  }
  return next;
}

export function applyAgentControlStreamEvent(
  state: AgentControlQueueState,
  event: AgentControlProposalStreamEventView,
): AgentControlQueueState {
  if (event.type === "snapshot") {
    const proposalsById: Record<string, AgentControlProposalView> = {};
    for (const proposal of [...event.queue.active, ...event.queue.recent]) {
      proposalsById[proposal.proposalId] = proposal;
    }
    return {
      hydrated: true,
      revision: event.queue.revision,
      proposalsById,
    };
  }

  // Change events before the first snapshot have no state to update; the
  // snapshot that follows will cover them.
  if (!state.hydrated) {
    return state;
  }
  if (event.type === "completionReturns") {
    const current = state.proposalsById[event.proposalId];
    // Without the proposal there is nothing to apply the receipts to; the
    // sync reads it (`agentControlReceiptReconcileTarget`).
    if (current === undefined) return state;
    const completionReturns = mergeCompletionReturns(
      current.completionReturns,
      event.completionReturns,
    );
    if (completionReturns === current.completionReturns) return state;
    return {
      hydrated: true,
      revision: Math.max(state.revision, event.revision),
      proposalsById: pruneTerminalHistory({
        ...state.proposalsById,
        [current.proposalId]: {
          ...current,
          completionReturns,
          updatedAt: event.updatedAt > current.updatedAt ? event.updatedAt : current.updatedAt,
        },
      }),
    };
  }
  let next = event.proposal;
  const current = state.proposalsById[next.proposalId];
  if (current !== undefined) {
    const currentRank = STATUS_PROGRESSION_RANK[current.status];
    const nextRank = STATUS_PROGRESSION_RANK[next.status];
    // Stale document from a reordered delivery: the progression never
    // moves backward, so the lower-ranked document loses.
    if (nextRank < currentRank) {
      return state;
    }
    const completionReturns = mergeCompletionReturns(
      current.completionReturns,
      next.completionReturns,
    );
    if (nextRank === currentRank) {
      // Dispatch status and child completion are independent lifecycles.
      // Durable per-child revisions survive reconnect and clock changes.
      if (completionReturns === current.completionReturns) return state;
      next = {
        ...current,
        completionReturns,
        updatedAt: next.updatedAt > current.updatedAt ? next.updatedAt : current.updatedAt,
      };
    } else if (completionReturns) {
      next = { ...next, completionReturns };
    }
  }
  return {
    hydrated: true,
    revision: Math.max(state.revision, event.revision),
    proposalsById: pruneTerminalHistory({
      ...state.proposalsById,
      [next.proposalId]: next,
    }),
  };
}

/**
 * The proposal a receipt-only event needs read whole before it can apply: one
 * this hydrated state does not hold (it fell out of the local history, or the
 * subscription's baseline outlived the state it was sent into). Receipts never
 * carry the plan or status, so they are not guessed into a proposal; null when
 * the event applies as it is (or, before hydration, the coming snapshot covers it).
 */
export function agentControlReceiptReconcileTarget(
  state: AgentControlQueueState,
  event: AgentControlProposalStreamEventView,
): AgentControlProposalId | null {
  if (event.type !== "completionReturns" || !state.hydrated) return null;
  return state.proposalsById[event.proposalId] === undefined ? event.proposalId : null;
}

/** Non-terminal proposals, oldest first — the live queue. */
export function selectActiveAgentControlProposals(
  state: AgentControlQueueState,
): ReadonlyArray<AgentControlProposalView> {
  return Object.values(state.proposalsById)
    .filter(
      (proposal) => !isTerminalAgentControlStatus(proposal.status) || hasPendingReturns(proposal),
    )
    .toSorted(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.proposalId.localeCompare(right.proposalId),
    );
}

/** Terminal proposals, most recently updated first — the history. */
export function selectRecentAgentControlProposals(
  state: AgentControlQueueState,
): ReadonlyArray<AgentControlProposalView> {
  return Object.values(state.proposalsById)
    .filter(
      (proposal) => isTerminalAgentControlStatus(proposal.status) && !hasPendingReturns(proposal),
    )
    .toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        right.proposalId.localeCompare(left.proposalId),
    );
}

/**
 * A run waiting for the user, as a device's Agent Control queue holds it: an
 * automation run whose approval is still pending. It is the same run a
 * checkout's snapshot says is "pending-approval" (`dueScheduleRuns`); the
 * queue is what every project on the device shares, so counts across
 * projects (the sidebar's badge) read it from here. It lives with the queue
 * logic, not in `automationCentre.ts`: that module imports the schedule rows
 * (`automationSchedules.ts`), which the web shell loads only with the
 * Automations dialog.
 */
export function isWaitingAutomationRun(proposal: AgentControlProposalView): boolean {
  return proposal.status === "pending-user-approval" && proposal.plan.kind === "automationRun";
}

/** Runs waiting for approval in the given environments' queues. */
export function waitingAutomationRunCount(
  queues: Readonly<
    Record<string, { readonly proposalsById: Readonly<Record<string, AgentControlProposalView>> }>
  >,
  environmentIds: readonly string[],
): number {
  let count = 0;
  for (const environmentId of environmentIds)
    for (const proposal of Object.values(queues[environmentId]?.proposalsById ?? {}))
      if (isWaitingAutomationRun(proposal)) count += 1;
  return count;
}

/**
 * Live proposals raised from inside `threadId` — the thread-local card
 * shows the caller thread its own outstanding requests.
 */
export function selectAgentControlProposalsForThread(
  state: AgentControlQueueState,
  threadId: ThreadId,
): ReadonlyArray<AgentControlProposalView> {
  return [
    ...selectActiveAgentControlProposals(state),
    ...selectRecentAgentControlProposals(state).filter(
      (proposal) => proposal.completionReturns?.length,
    ),
  ].filter(
    (proposal) =>
      proposal.principal.kind === "provider-session" && proposal.principal.threadId === threadId,
  );
}

export interface AgentControlThreadActivity {
  readonly pending: ReadonlyArray<AgentControlProposalView>;
  /** Latest first, including running actions and terminal history. */
  readonly activity: ReadonlyArray<AgentControlProposalView>;
  /** Latest accepted manager, hidden when it is the same thread as `delegatedFromThreadId`. */
  readonly managerThreadId: ThreadId | null;
  /** Creator: server lineage, else the accepted `createThreads` receipt (pre-lineage threads). */
  readonly delegatedFromThreadId: ThreadId | null;
}

/** External clients have no caller thread, so their live requests need an environment surface. */
export function selectAgentControlExternalActivity(
  state: AgentControlQueueState,
): AgentControlThreadActivity {
  const active = selectActiveAgentControlProposals(state).filter(
    (proposal) => proposal.principal.kind === "external-integration",
  );
  return {
    pending: active.filter((proposal) => proposal.status === "pending-user-approval"),
    activity: active
      .filter((proposal) => proposal.status !== "pending-user-approval")
      .toSorted(
        (left, right) =>
          right.updatedAt.localeCompare(left.updatedAt) ||
          right.proposalId.localeCompare(left.proposalId),
      ),
    managerThreadId: null,
    delegatedFromThreadId: null,
  };
}

const principalThreadId = (proposal: AgentControlProposalView | undefined): ThreadId | null =>
  proposal?.principal.kind === "provider-session" ? proposal.principal.threadId : null;

/** Thread presentation only; never grants authority or changes server policy. */
export function selectAgentControlThreadActivity(
  state: AgentControlQueueState,
  threadId: ThreadId | null,
  lineage?: ThreadLineage | null,
): AgentControlThreadActivity {
  if (threadId === null) {
    return { pending: [], activity: [], managerThreadId: null, delegatedFromThreadId: null };
  }
  const proposals = Object.values(state.proposalsById).toSorted(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) ||
      right.proposalId.localeCompare(left.proposalId),
  );
  const local = proposals.filter(
    (proposal) =>
      proposal.principal.kind === "provider-session" && proposal.principal.threadId === threadId,
  );
  // Infer the last known manager only from accepted thread-management work.
  // Device/project operations and unaccepted requests do not establish a manager,
  // and neither does a message: a delegated task reporting back to its parent, or
  // any chat writing to another, directs nothing (the target shows the sender).
  // Child-return progress updates updatedAt long after the management action.
  // Order accepted work by its stable decision time, not that independent lifecycle.
  const managers = proposals
    .filter((proposal) => {
      if (
        proposal.principal.kind !== "provider-session" ||
        proposal.principal.threadId === threadId ||
        ("node" in proposal.plan && proposal.plan.node !== undefined) ||
        !["approved", "executing", "completed"].includes(proposal.status)
      )
        return false;
      switch (proposal.plan.kind) {
        case "createThreads":
          return (
            proposal.completionReturns?.some((result) => result.childThreadId === threadId) ||
            (proposal.result?.outcome === "completed" &&
              proposal.result.createdThreadIds?.includes(threadId)) ||
            proposal.result?.execution?.affectedThreadIds.includes(threadId)
          );
        case "interruptThread":
        case "updateThread":
        case "pullRequestWatch":
          return proposal.plan.threadId === threadId;
        default:
          return false;
      }
    })
    .toSorted(
      (left, right) =>
        (right.decidedAt ?? right.createdAt).localeCompare(left.decidedAt ?? left.createdAt) ||
        right.proposalId.localeCompare(left.proposalId),
    );
  // "Created by" and "currently directed by" are different facts. Server lineage
  // wins for the creator; the receipt inference covers pre-lineage children.
  const latestManager = principalThreadId(managers[0]);
  const inferredCreator = principalThreadId(
    managers.find((proposal) => proposal.plan.kind === "createThreads"),
  );
  const delegatedFromThreadId = isDelegatedThreadLineage(lineage)
    ? lineage.parentThreadId
    : inferredCreator;
  return {
    pending: local.filter((proposal) => proposal.status === "pending-user-approval").toReversed(),
    activity: local.filter((proposal) => proposal.status !== "pending-user-approval"),
    managerThreadId: latestManager === delegatedFromThreadId ? null : latestManager,
    delegatedFromThreadId,
  };
}

/**
 * The returns of `parentThreadId`'s delegated threads, one per child (the
 * server keys returns by child). They live on the parent's own `createThreads`
 * proposals; a child created without `returnToOrigin` has none.
 */
export function selectCompletionReturnsByChildThreadId(
  proposals: ReadonlyArray<AgentControlProposalView>,
  parentThreadId: ThreadId,
): ReadonlyMap<ThreadId, AgentControlCompletionReturn> {
  const byChild = new Map<ThreadId, AgentControlCompletionReturn>();
  for (const proposal of proposals) {
    for (const result of proposal.completionReturns ?? []) {
      if (result.parentThreadId !== parentThreadId) continue;
      const previous = byChild.get(result.childThreadId);
      if (previous === undefined || result.revision > previous.revision) {
        byChild.set(result.childThreadId, result);
      }
    }
  }
  return byChild;
}

/** The return reporting `childThreadId` to the thread that delegated it, if one was requested. */
export function findCompletionReturnForChild(
  state: AgentControlQueueState,
  childThreadId: ThreadId,
): AgentControlCompletionReturn | null {
  let found: AgentControlCompletionReturn | null = null;
  for (const proposal of Object.values(state.proposalsById)) {
    for (const result of proposal.completionReturns ?? []) {
      if (
        result.childThreadId === childThreadId &&
        (found === null || result.revision > found.revision)
      ) {
        found = result;
      }
    }
  }
  return found;
}
