/**
 * Receipt-only delegated-return updates for one proposal subscription.
 *
 * Every delegated-return transition republishes its whole proposal on the
 * in-process feed (`completionReturnPublish.ts`), plan and all. A subscriber
 * that asked for `returnUpdates: "receipt"` gets, instead, only the per-child
 * returns that moved since what this subscription already sent it. The
 * subscription keeps the baseline: the snapshot it opened with, then every
 * whole proposal it sent. A change the baseline cannot vouch for goes out
 * whole, exactly as before:
 *
 *   - any change that is not returns-only (a status transition, a new proposal);
 *   - a returns-only change of a proposal this subscription never sent, or
 *     forgot (the baseline is bounded), or whose status differs from the one
 *     it sent (the publisher re-reads the proposal, so it may carry a status
 *     transition whose own event is still on its way).
 *
 * A returns-only change in which no child's revision moved sends nothing:
 * the client would discard it anyway (equal revisions lose).
 *
 * Receipts carry each child's whole current return with its durable
 * revision, so the client applies them with the same rule as the returns
 * inside a whole proposal and ends with the same state. Nothing the
 * subscriber was not already sent goes out: a receipt is a field-for-field
 * subset of the whole proposal the same subscription would otherwise get.
 *
 * @module agentControl/proposalReturnReceipts
 */
import type {
  AgentControlCompletionReturn,
  AgentControlProposal,
  AgentControlProposalStatus,
  AgentControlProposalStreamEvent,
} from "@ryco/contracts";

import type { AgentControlProposalQueueStreamEvent } from "./Services/AgentControlProposalEvents.ts";

/** Proposals one subscription remembers; the least recently changed are forgotten first. */
export const RETURN_RECEIPT_BASELINE_LIMIT = 512;

interface ProposalBaseline {
  readonly status: AgentControlProposalStatus;
  /** Child thread id → the return revision this subscription last sent. */
  readonly returnRevisions: Map<string, number>;
}

const baselineOf = (proposal: AgentControlProposal): ProposalBaseline => ({
  status: proposal.status,
  returnRevisions: new Map(
    (proposal.completionReturns ?? []).map((result) => [result.childThreadId, result.revision]),
  ),
});

/** A change event as the wire carries it, without the in-process flag. */
const wholeProposalEvent = (
  event: Extract<AgentControlProposalQueueStreamEvent, { type: "proposal" }>,
): AgentControlProposalStreamEvent => ({
  version: 1,
  type: "proposal",
  revision: event.revision,
  proposal: event.proposal,
});

/**
 * One subscription's projector: feed it the subscription's events in order;
 * it returns what to send for each (none, one whole proposal, or one receipt
 * event). Stateful, so make one per subscription.
 */
export const makeReturnReceiptProjector = (limit: number = RETURN_RECEIPT_BASELINE_LIMIT) => {
  const baselines = new Map<string, ProposalBaseline>();
  const remember = (proposal: AgentControlProposal) => {
    baselines.delete(proposal.proposalId);
    baselines.set(proposal.proposalId, baselineOf(proposal));
    if (baselines.size > limit) {
      const oldest = baselines.keys().next();
      if (!oldest.done) baselines.delete(oldest.value);
    }
  };

  return (
    event: AgentControlProposalQueueStreamEvent,
  ): ReadonlyArray<AgentControlProposalStreamEvent> => {
    if (event.type === "snapshot") {
      // A snapshot is the client's new baseline, replacing its state wholesale.
      baselines.clear();
      for (const proposal of [...event.queue.active, ...event.queue.recent]) remember(proposal);
      return [event];
    }
    const baseline = baselines.get(event.proposal.proposalId);
    if (
      event.completionReturnsOnly !== true ||
      baseline === undefined ||
      baseline.status !== event.proposal.status
    ) {
      remember(event.proposal);
      return [wholeProposalEvent(event)];
    }
    const changed: AgentControlCompletionReturn[] = [];
    for (const result of event.proposal.completionReturns ?? []) {
      const sent = baseline.returnRevisions.get(result.childThreadId);
      if (sent !== undefined && result.revision <= sent) continue;
      changed.push(result);
      baseline.returnRevisions.set(result.childThreadId, result.revision);
    }
    // Recently changed proposals are the last to be forgotten.
    baselines.delete(event.proposal.proposalId);
    baselines.set(event.proposal.proposalId, baseline);
    if (changed.length === 0) return [];
    return [
      {
        version: 1,
        type: "completionReturns",
        revision: event.revision,
        proposalId: event.proposal.proposalId,
        updatedAt: event.proposal.updatedAt,
        completionReturns: changed,
      },
    ];
  };
};
