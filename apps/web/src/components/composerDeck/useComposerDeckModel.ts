// FILE: useComposerDeckModel.ts
// Purpose: Gathers what the chat view knows into the deck's model. Its own hook, so the model
//          only changes with its parts and not with every render of the chat view.
// Layer: Composer
// Exports: useComposerDeckModel

import { resolveApprovalRedirect } from "@ryco/client-runtime/state/composer";
import type { PendingApproval } from "@ryco/client-runtime/state/session";
import type { TurnId } from "@ryco/contracts";

import type { ComposerDeckModel, DeckGoal } from "./composerDeckContext";

export function useComposerDeckModel(input: {
  /** Off on the frozen phone tier, which keeps its own cards. */
  readonly enabled: boolean;
  readonly environmentId: ComposerDeckModel["environmentId"];
  readonly threadId: ComposerDeckModel["threadId"];
  readonly threadKey: string;
  readonly cwd: string | null;
  readonly watches: ComposerDeckModel["watches"];
  readonly queue: ComposerDeckModel["queue"];
  readonly goal: DeckGoal["goal"] | null | undefined;
  readonly isRunning: boolean;
  readonly onGoalBudgetChange: DeckGoal["onBudgetChange"];
  readonly onGoalEdit: DeckGoal["onEdit"];
  readonly onGoalStatusChange: DeckGoal["onStatusChange"];
  readonly onGoalClear: DeckGoal["onClear"];
  readonly onGoalRetry: DeckGoal["onRetry"];
  readonly pendingApprovals: ReadonlyArray<PendingApproval>;
  readonly respondingRequestIds: ComposerDeckModel["approvals"]["respondingIds"];
  readonly onRespondToApproval: ComposerDeckModel["approvals"]["onRespond"];
  readonly runtimeSessionId: string | null | undefined;
  readonly activeTurnId: TurnId | null | undefined;
  /** A message written now could steer the running turn. */
  readonly canSteer: boolean;
  readonly question: NonNullable<ComposerDeckModel["question"]>["controls"] | null;
  readonly onAnswerQuestion: (text: string) => void;
  readonly onPreviousQuestion: () => void;
  readonly optionalInputs: ComposerDeckModel["optional"]["inputs"];
  readonly session: ComposerDeckModel["optional"]["session"];
  readonly optionalDisabledReason: string | null;
  readonly onRespondToOptional: ComposerDeckModel["optional"]["onRespond"];
  readonly onSendOptionalAsMessage: ComposerDeckModel["optional"]["onSendAsMessage"];
  readonly optionalUploads: ComposerDeckModel["optional"]["uploads"];
  readonly activities: ComposerDeckModel["activities"];
  readonly requestsDisabledReason: string | null;
  readonly showHandler: ComposerDeckModel["showHandler"];
  readonly onFocusMessage: () => void;
  readonly planId: string | null;
  readonly planMarkdown: string | null;
}): ComposerDeckModel | null {
  const { pendingApprovals, respondingRequestIds, runtimeSessionId, activeTurnId, canSteer } =
    input;
  if (!input.enabled) return null;
  return {
    environmentId: input.environmentId,
    threadId: input.threadId,
    threadKey: input.threadKey,
    cwd: input.cwd,
    watches: input.watches,
    queue: input.queue,
    goal: input.goal
      ? {
          goal: input.goal,
          isRunning: input.isRunning,
          onBudgetChange: input.onGoalBudgetChange,
          onEdit: input.onGoalEdit,
          onStatusChange: input.onGoalStatusChange,
          onClear: input.onGoalClear,
          onRetry: input.onGoalRetry,
        }
      : null,
    approvals: {
      pending: pendingApprovals,
      respondingIds: respondingRequestIds,
      onRespond: input.onRespondToApproval,
      canRedirect: (approval) =>
        resolveApprovalRedirect({
          approvals: [approval],
          runtimeSessionId,
          activeTurnId,
          respondingRequestIds,
          steerAllowed: canSteer,
          isSlashCommand: false,
          questionPending: false,
        }).kind === "decline",
    },
    question: input.question
      ? {
          controls: input.question,
          onAnswer: input.onAnswerQuestion,
          onPrevious: input.onPreviousQuestion,
        }
      : null,
    optional: {
      inputs: input.optionalInputs,
      session: input.session,
      disabledReason: input.optionalDisabledReason,
      onRespond: input.onRespondToOptional,
      onSendAsMessage: input.onSendOptionalAsMessage,
      uploads: input.optionalUploads ?? null,
    },
    activities: input.activities,
    requestsDisabledReason: input.requestsDisabledReason,
    showHandler: input.showHandler,
    onFocusMessage: input.onFocusMessage,
    plan:
      input.planId !== null && input.planMarkdown !== null
        ? { id: input.planId, markdown: input.planMarkdown }
        : null,
  };
}
