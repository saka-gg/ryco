import type {
  AgentControlCompletionReturn,
  AgentControlGetProposalInput,
  AgentControlGetProposalResultView,
  AgentControlProposalId,
  AgentControlProposalStreamCompletionReturnsEvent,
  AgentControlProposalStreamEventView,
  EnvironmentId,
} from "@ryco/contracts";

import { agentControlReceiptReconcileTarget, type AgentControlQueueState } from "./logic.ts";

/**
 * The slice of `EnvironmentApi["agentControl"]` the sync needs. Injected so
 * tests and platforms can supply any conforming subscription source.
 */
export interface AgentControlSubscriptionSource {
  readonly subscribeProposals: (
    callback: (event: AgentControlProposalStreamEventView) => void,
    options?: {
      onResubscribe?: () => void;
      onError?: () => void;
    },
  ) => () => void;
  /**
   * The authorized authoritative read a receipt-only update falls back on when
   * this client does not hold its proposal. Without it such receipts wait for
   * the next snapshot.
   */
  readonly getProposal?: (
    input: AgentControlGetProposalInput,
  ) => Promise<AgentControlGetProposalResultView>;
}

export interface AgentControlSyncSink {
  readonly applyStreamEvent: (
    environmentId: EnvironmentId,
    event: AgentControlProposalStreamEventView,
  ) => void;
  readonly clearEnvironment: (environmentId: EnvironmentId) => void;
  /**
   * The environment's queue as the sink holds it, to tell whether a receipt
   * can apply. Without it receipts for proposals the sink lacks are not
   * reconciled (they still apply to the proposals it holds).
   */
  readonly readQueue?: (environmentId: EnvironmentId) => AgentControlQueueState | undefined;
}

/** Waits before reading an unheld proposal again after a failed read. */
export const AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000];

/** Unheld proposals whose receipts one sync keeps while it reads them. */
const RECONCILE_PENDING_LIMIT = 64;

interface PendingReconcile {
  /** Child thread id → the newest receipt seen for it. */
  readonly returns: Map<string, AgentControlCompletionReturn>;
  revision: number;
  updatedAt: string;
  reading: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const bufferedReceipts = (
  proposalId: AgentControlProposalId,
  pending: PendingReconcile,
): AgentControlProposalStreamCompletionReturnsEvent | null => {
  const completionReturns = [...pending.returns.values()];
  return completionReturns.length === 0
    ? null
    : {
        version: 1,
        type: "completionReturns",
        revision: pending.revision,
        proposalId,
        updatedAt: pending.updatedAt,
        completionReturns,
      };
};

/**
 * Subscribe one environment's Agent Control queue into the shared store.
 *
 * The transport resubscribes automatically after reconnects, and the server
 * opens every subscription with a fresh snapshot event, which resets the
 * store's baseline — so replayed or duplicated events are absorbed without
 * polling. Events arrive through the tolerant plan view, so a plan kind this
 * build does not know reaches the store as `unsupported` instead of failing
 * the stream (and clearing the queue).
 *
 * Several syncs for one environment may coexist (e.g. two mounted screens),
 * so stopping deliberately leaves the shared queue state in place for any
 * surviving or future subscriber — the next snapshot replaces it wholesale.
 * Only an authoritative refusal from the server (feature disabled, not
 * authorized) clears the environment's state: nothing may keep rendering
 * proposals the server no longer stands behind.
 *
 * The sync asks for receipt-only delegated-return updates (the transport sets
 * `returnUpdates: "receipt"`; a node that predates it keeps sending whole
 * proposals, which apply as before). A receipt for a proposal the sink does
 * not hold is kept, the proposal is read with `getProposal` (retried, and
 * again after the next snapshot), and the kept receipts apply on top of it:
 * a terminal return is never dropped for want of its proposal.
 */
export function startAgentControlProposalSync(input: {
  readonly environmentId: EnvironmentId;
  readonly source: AgentControlSubscriptionSource;
  readonly sink: AgentControlSyncSink;
  /** Invoked when the subscription fails terminally (e.g. feature disabled). */
  readonly onError?: () => void;
}): () => void {
  const { environmentId, source, sink } = input;
  let stopped = false;
  const pending = new Map<AgentControlProposalId, PendingReconcile>();

  const settle = (proposalId: AgentControlProposalId) => {
    const entry = pending.get(proposalId);
    if (!entry) return;
    pending.delete(proposalId);
    const receipts = bufferedReceipts(proposalId, entry);
    if (receipts) sink.applyStreamEvent(environmentId, receipts);
  };

  const read = (proposalId: AgentControlProposalId, attempt: number) => {
    const entry = pending.get(proposalId);
    const getProposal = source.getProposal;
    if (!entry || entry.reading || !getProposal) return;
    entry.reading = true;
    entry.timer = null;
    getProposal({ proposalId }).then(
      (result) => {
        if (stopped || pending.get(proposalId) !== entry) return;
        entry.reading = false;
        if (result.proposal === null) {
          // The server no longer shows it to this client: nothing to apply to.
          pending.delete(proposalId);
          return;
        }
        sink.applyStreamEvent(environmentId, {
          version: 1,
          type: "proposal",
          revision: 0,
          proposal: result.proposal,
        });
        settle(proposalId);
      },
      () => {
        if (stopped || pending.get(proposalId) !== entry) return;
        entry.reading = false;
        const delay = AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS[attempt];
        // Out of retries the receipts stay kept: the next receipt or snapshot reads again.
        if (delay !== undefined)
          entry.timer = setTimeout(() => read(proposalId, attempt + 1), delay);
      },
    );
  };

  const keepForReconcile = (event: AgentControlProposalStreamCompletionReturnsEvent) => {
    let entry = pending.get(event.proposalId);
    if (!entry) {
      if (pending.size >= RECONCILE_PENDING_LIMIT) {
        // Pathological backlog: the oldest entry's receipts are let go; its proposal's next
        // receipt or the next (reconnect) snapshot brings it back.
        const [oldestId, oldest] = pending.entries().next().value!;
        if (oldest.timer) clearTimeout(oldest.timer);
        pending.delete(oldestId);
      }
      entry = {
        returns: new Map(),
        revision: 0,
        updatedAt: event.updatedAt,
        reading: false,
        timer: null,
      };
      pending.set(event.proposalId, entry);
    }
    for (const result of event.completionReturns) {
      const kept = entry.returns.get(result.childThreadId);
      if (!kept || result.revision > kept.revision) entry.returns.set(result.childThreadId, result);
    }
    entry.revision = Math.max(entry.revision, event.revision);
    if (event.updatedAt > entry.updatedAt) entry.updatedAt = event.updatedAt;
    if (!entry.timer) read(event.proposalId, 0);
  };

  /** After a snapshot: kept receipts of proposals it brought apply; the others are read again. */
  const retryPending = () => {
    const queue = sink.readQueue?.(environmentId);
    // Deleting the visited entry (settle) is safe while iterating a Map.
    for (const [proposalId, entry] of pending) {
      if (queue?.proposalsById[proposalId] !== undefined) {
        if (entry.timer) clearTimeout(entry.timer);
        if (!entry.reading) settle(proposalId);
        continue;
      }
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      read(proposalId, 0);
    }
  };

  const dropPending = () => {
    for (const entry of pending.values()) if (entry.timer) clearTimeout(entry.timer);
    pending.clear();
  };

  const unsubscribe = source.subscribeProposals(
    (event) => {
      if (stopped) return;
      const queue =
        event.type === "completionReturns" ? sink.readQueue?.(environmentId) : undefined;
      const reconcile = queue ? agentControlReceiptReconcileTarget(queue, event) : null;
      if (reconcile !== null && event.type === "completionReturns") {
        keepForReconcile(event);
        return;
      }
      sink.applyStreamEvent(environmentId, event);
      if (pending.size === 0) return;
      if (event.type === "snapshot") retryPending();
      else if (event.type === "proposal") {
        // The stream brought the proposal itself: what was kept for it applies now.
        const entry = pending.get(event.proposal.proposalId);
        if (entry && !entry.reading) {
          if (entry.timer) clearTimeout(entry.timer);
          settle(event.proposal.proposalId);
        }
      }
    },
    {
      onError: () => {
        if (stopped) return;
        // The server stands behind none of it now, the kept receipts included.
        dropPending();
        sink.clearEnvironment(environmentId);
        input.onError?.();
      },
    },
  );

  return () => {
    if (stopped) return;
    stopped = true;
    dropPending();
    unsubscribe();
  };
}
