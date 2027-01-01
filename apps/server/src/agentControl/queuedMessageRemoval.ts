/**
 * A connected app's removal of queued follow-ups (`removeQueuedMessages`): the ones its plan names
 * that are still there and within its reach. Loaded with the first one.
 *
 * The queue moves on by itself, so a message may be sent between the look and the removal. The
 * decider then refuses the whole command, and the removal looks again: what it reports removed is
 * exactly what it took out.
 *
 * @module agentControl/queuedMessageRemoval
 */
import type {
  AgentControlIntegrationId,
  AgentControlPrincipal,
  AgentControlRemoveQueuedMessagesPlan,
  MessageId,
  QueuedFollowUp,
  ThreadQueueRemoveCommand,
} from "@ryco/contracts";
import { Cause, Effect, Exit } from "effect";

/** A message sent at every look is a queue that empties itself: nothing is left to remove then. */
const MAX_ATTEMPTS = 5;

/** Whether `integrationId` may take `entry` out now. */
export const isRemovableBy = (
  entry: Pick<QueuedFollowUp, "status" | "queuedByIntegration">,
  integrationId: AgentControlIntegrationId,
  scope: AgentControlRemoveQueuedMessagesPlan["scope"],
): boolean =>
  entry.status !== "steering" &&
  (scope === "everyone" || entry.queuedByIntegration === integrationId);

export const removeQueuedMessages = <E, R>(input: {
  readonly plan: AgentControlRemoveQueuedMessagesPlan;
  readonly principal: AgentControlPrincipal;
  readonly queued: Effect.Effect<ReadonlyArray<QueuedFollowUp>>;
  readonly remove: (
    command: Pick<ThreadQueueRemoveCommand, "messageIds" | "queuedByIntegration" | "unsentOnly">,
    attempt: number,
  ) => Effect.Effect<unknown, E, R>;
}): Effect.Effect<ReadonlyArray<MessageId>, E | Error, R> =>
  Effect.gen(function* () {
    const { plan, principal } = input;
    if (principal.kind !== "external-integration") {
      return yield* Effect.fail(
        new Error("Only a connected app removes queued messages this way."),
      );
    }
    const { integrationId } = principal;
    const named = new Set<string>(plan.messages.map(({ messageId }) => messageId));
    const removable = Effect.map(input.queued, (entries) =>
      entries
        .filter(
          (entry) => named.has(entry.messageId) && isRemovableBy(entry, integrationId, plan.scope),
        )
        .map(({ messageId }) => messageId),
    );
    let messageIds = yield* removable;
    for (let attempt = 0; messageIds.length > 0; attempt += 1) {
      const removed = yield* Effect.exit(
        input.remove(
          {
            messageIds,
            ...(plan.scope === "own"
              ? { queuedByIntegration: integrationId }
              : { unsentOnly: true as const }),
          },
          attempt,
        ),
      );
      if (Exit.isSuccess(removed)) return messageIds;
      const now = yield* removable;
      // Refused for a reason of its own, not because the queue moved on.
      if (now.length === messageIds.length || attempt + 1 >= MAX_ATTEMPTS) {
        return yield* Effect.failCause(removed.cause as Cause.Cause<E>);
      }
      messageIds = now;
    }
    return [];
  });
