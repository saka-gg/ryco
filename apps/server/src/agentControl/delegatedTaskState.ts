/**
 * Where a delegated task's return stands, as the delegation slots and the task tools read it.
 *
 * Apart from `delegatedTaskControl.ts` (status, acknowledgement and cancel, with the thread reads
 * behind them, which load with the Agent Control tools), so the delegation slots the server starts
 * with need only these.
 *
 * @module delegatedTaskState
 */
import type { CompletionReturnRecord } from "../persistence/Layers/AgentControlCompletionReturns.ts";

export const DELEGATED_TASK_CANCEL_DETAIL =
  "Cancelled by the delegating chat with ryco_task_cancel. No result will be returned automatically.";

/** The return was cancelled with `ryco_task_cancel` (not by the chat's Stop, archive or delete). */
export const cancelledByDelegatingChat = (
  record: Pick<CompletionReturnRecord, "status" | "detail">,
) => record.status === "cancelled" && record.detail === DELEGATED_TASK_CANCEL_DETAIL;

/**
 * The delegating chat no longer waits for the task's return: cancelled with `ryco_task_cancel`,
 * by the chat's Stop, archive or delete, past its time limit, or settled otherwise. A task in this
 * state whose first message was never sent (a capped request's task waiting for a slot) never
 * starts.
 */
export const noLongerAwaited = (record: Pick<CompletionReturnRecord, "status">) =>
  record.status !== "waiting";
