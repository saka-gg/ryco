/**
 * Codex optional questions that outlive their turn. An answer sent after the question's turn
 * ended is the message of an ordinary `thread.turn.start` (it starts the next turn, resuming the
 * session), and the same commit records the question answered in the durable question ledger:
 * the card leaves every client and a second answer is refused. While the question's turn still
 * runs, `thread.user-input.respond` steers that turn through the provider's process-local
 * delivery authority instead. Thread windows carry every open question along, however much the
 * agent did since (`openThreadRequests.ts`).
 *
 * Loaded on demand (`import()`): it imports no runtime values, so it stays off the boot path.
 *
 * @module optionalQuestionAnswers
 */
import type {
  EventId,
  OptionalQuestionTurnAnswer,
  OrchestrationEvent,
  ThreadId,
  ThreadTurnStartCommand,
} from "@ryco/contracts";

import type { ProjectionThreadUserInputRequest } from "../persistence/Services/ProjectionThreadUserInputRequests.ts";

export const OPTIONAL_ANSWER_NOT_OPEN =
  "This question was already answered, dismissed or cleared. Refresh the thread to see its current state.";

/**
 * Why the node refuses `answer` as the message of a new turn, or null when it takes it. Read
 * from the question's ledger row inside the commit's transaction, so two answers racing each
 * other cannot both pass.
 */
export function optionalAnswerClaimBlocker(
  row: ProjectionThreadUserInputRequest | undefined,
  threadId: ThreadId,
  answer: OptionalQuestionTurnAnswer,
): string | null {
  if (!row || row.threadId !== threadId || !row.isPending) return OPTIONAL_ANSWER_NOT_OPEN;
  if (row.nonBlocking !== true) {
    return "Only an optional question can be answered with a new message. Answer this one in its card.";
  }
  if (
    row.userInputIdentity === undefined ||
    row.userInputIdentity.requestEventId !== answer.userInputIdentity.requestEventId ||
    row.userInputIdentity.runtimeSessionId !== answer.userInputIdentity.runtimeSessionId
  ) {
    return "This question changed. Refresh the thread before answering it.";
  }
  // A steer of it may be on its way, or may have arrived: an answer is never sent twice.
  if (row.responseState !== undefined && row.responseState !== "retryable") {
    return "An answer to this question was already sent. Wait for it to settle; it is never sent twice.";
  }
  if (Object.keys(answer.answers).length === 0) {
    return "An empty answer would dismiss the question. Dismiss it instead.";
  }
  return null;
}

/**
 * The event that settles the question in the ledger, committed with the turn start whose
 * message carries the answer. It names the identity the claim checked, so it settles exactly
 * that question.
 */
export function optionalAnswerResolvedEvent(
  base: Omit<OrchestrationEvent, "sequence" | "type" | "payload">,
  command: Pick<ThreadTurnStartCommand, "commandId" | "threadId" | "message" | "createdAt"> & {
    readonly optionalAnswer: OptionalQuestionTurnAnswer;
  },
): Omit<OrchestrationEvent, "sequence"> {
  const answer = command.optionalAnswer;
  return {
    ...base,
    type: "thread.activity-appended",
    payload: {
      threadId: command.threadId,
      activity: {
        id: `optional-answer:${command.commandId}` as EventId,
        kind: "user-input.resolved",
        tone: "info",
        summary: "Answered with a new message",
        payload: {
          requestId: answer.requestId,
          userInputIdentity: answer.userInputIdentity,
          ...(answer.userInputIdentity.runtimeSessionId !== undefined
            ? { runtimeSessionId: answer.userInputIdentity.runtimeSessionId }
            : {}),
          answers: answer.answers,
          messageId: command.message.messageId,
        },
        turnId: null,
        createdAt: command.createdAt,
      },
    },
  };
}
