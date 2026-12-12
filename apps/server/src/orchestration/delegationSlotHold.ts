/**
 * The hold a capped `ryco_create_threads` request (`maxConcurrent`) puts on the follow-up queue
 * of each task that waits for a free slot, and how the node tells it from the other holds.
 *
 * Agent Control's execution queues such a task's first message with this hold; the slot runtime
 * (`agentControl/delegationSlotRuntime.ts`, loaded lazily) releases it, cause by cause, when an
 * earlier task of the same request stops working. `ryco_task_cancel` takes a waiting task's
 * first message out of its queue instead, so it never starts. Boot modules import this file; the
 * runtime gets its values passed in.
 *
 * @module delegationSlotHold
 */
import type {
  CommandId,
  FollowUpQueueHold,
  FollowUpQueueHoldInput,
  MessageId,
  OrchestrationThread,
  QueuedFollowUp,
} from "@ryco/contracts";

import { DELEGATION_SLOT_CAUSE_PREFIX } from "@ryco/shared/delegationSlot";
import { queuedTurnIdleBlocker } from "@ryco/shared/threadSettlement";
import { latestUserMessage } from "./userMessageOrder.ts";

export {
  DELEGATION_SLOT_CAUSE_PREFIX,
  heldOnlyAsGivenUpDelegation,
  heldOnlyForDelegationSlot,
} from "@ryco/shared/delegationSlot";

/** The hold of a task that waits for a free slot of request `proposalId`. */
export const delegationSlotHold = (
  proposalId: string,
  maxConcurrent: number | "machine",
): FollowUpQueueHoldInput => ({
  reason: "paused",
  detail:
    maxConcurrent === "machine"
      ? "Waiting for a delegation slot on this machine."
      : `Waiting for a free slot: this request runs at most ${maxConcurrent} task${
          maxConcurrent === 1 ? "" : "s"
        } at once.`,
  causeKeys: [`${DELEGATION_SLOT_CAUSE_PREFIX}${proposalId}`],
});

/** Whether the task's queue waits for a free slot of request `proposalId`. */
export const waitsForDelegationSlot = (
  hold: Pick<FollowUpQueueHold, "causeKeys"> | null | undefined,
  proposalId: string,
): boolean => hold?.causeKeys.includes(`${DELEGATION_SLOT_CAUSE_PREFIX}${proposalId}`) === true;

/**
 * The removal of a cancelled task's first message from its queue: one id per task, so the cancel
 * and the slot runtime's repair after a restart never remove twice.
 */
export const delegationSlotCancelCommandId = (proposalId: string, threadId: string) =>
  `delegation-slot-cancel:${proposalId}:${threadId}` as CommandId;

/** No user message reached the thread yet: a delegated task whose first message is unsent. */
export const noUserMessageSent = (thread: Pick<OrchestrationThread, "messages">): boolean =>
  !thread.messages.some((message) => message.role === "user");

/**
 * The node budget counts foreground work across local delegations. Use the command model's
 * message anchors and session, avoiding a shell or SQL lookup per historical child. A released
 * queue occupies its slot through drain and the shared turn-start grace before provider binding.
 * The stricter per-request fence checks background work and unanswered questions separately.
 */
export function occupiesNodeDelegationSlot(thread: OrchestrationThread, nowMs: number): boolean {
  if (
    thread.lineage?.relationship !== "delegated" ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null
  )
    return false;
  const queue = thread.followUpQueue;
  if (queue?.hold === null && queue.entries[0]?.status === "queued") return true;
  return (
    queuedTurnIdleBlocker({
      archivedAt: thread.archivedAt,
      sessionStatus: thread.session?.status ?? null,
      latestTurnState: thread.latestTurn?.state ?? null,
      latestTurnRequestedAt: thread.latestTurn?.requestedAt ?? null,
      latestUserMessageAt: latestUserMessage(thread.messages)?.createdAt ?? null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      backgroundLiveness: null,
      nowMs,
    }) !== null
  );
}

/**
 * What cancelling an unsent task takes out of its queue: its first message and the agent's own
 * follow-ups. A person's own entries stay.
 */
export const cancelledTaskEntryIds = (
  entries: ReadonlyArray<Pick<QueuedFollowUp, "messageId" | "author">>,
  firstMessageId: string,
): ReadonlyArray<MessageId> =>
  entries
    .filter((entry) => entry.messageId === firstMessageId || entry.author === "agent")
    .map((entry) => entry.messageId);
