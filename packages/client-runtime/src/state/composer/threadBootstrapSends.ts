import type { ThreadId } from "@ryco/contracts/base-schemas";

/**
 * First sends that create their thread (`bootstrap.createThread`) and that the
 * node has not confirmed yet.
 *
 * The node creates such a thread before it starts the turn; when anything
 * after the create fails, it deletes the thread again and then rejects the
 * send. Clients therefore see `thread.created` (the draft starts promoting),
 * then `thread.deleted`, and the rejection arrives before or after that
 * deletion. That deletion is the send's own rollback, not the user's: the
 * draft that sent must survive it, so the failed send can restore its prompt
 * there and the user can send again (the node lets a draft re-create its
 * deleted id).
 *
 * An entry lives from the turn start until the node confirms it ("sending"),
 * and after a rejection until the deletion that rollback produces is seen
 * ("failed"). A send that succeeded leaves none, so a later deletion of its
 * thread is a real one. Keyed by thread id alone: a draft's id is
 * client-generated and unique across environments.
 */
type BootstrapSendState = "sending" | "failed";

const unconfirmedBootstrapSends = new Map<ThreadId, BootstrapSendState>();

/** Runs a thread-creating turn start, recording it as unconfirmed until it resolves. */
export async function trackThreadBootstrapSend<T>(
  threadId: ThreadId,
  send: () => Promise<T>,
): Promise<T> {
  unconfirmedBootstrapSends.set(threadId, "sending");
  try {
    const result = await send();
    unconfirmedBootstrapSends.delete(threadId);
    return result;
  } catch (error) {
    unconfirmedBootstrapSends.set(threadId, "failed");
    throw error;
  }
}

/**
 * Whether the deletion of `threadId` rolls back a first send that is still
 * unconfirmed (in flight, or rejected and not yet rolled back). Consumes a
 * rejected send's entry: its rollback deletes the thread once.
 */
export function claimBootstrapRollbackDeletion(threadId: ThreadId): boolean {
  const state = unconfirmedBootstrapSends.get(threadId);
  if (state === undefined) return false;
  if (state === "failed") unconfirmedBootstrapSends.delete(threadId);
  return true;
}

/** The thread's first send is settled for good (its thread started): nothing left to roll back. */
export function forgetThreadBootstrapSend(threadId: ThreadId): void {
  unconfirmedBootstrapSends.delete(threadId);
}

/** Test seam: forgets every recorded send. */
export function resetThreadBootstrapSendsForTest(): void {
  unconfirmedBootstrapSends.clear();
}
