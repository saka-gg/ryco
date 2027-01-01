// FILE: composerDeckContext.ts
// Purpose: What the chat view hands the deck on the composer. It travels by context, so the
//          composer itself does not render again for every step of an agent or a check.
// Layer: Composer
// Exports: ComposerDeckContext, ComposerDeckModel and its parts, UserActionShowHandler

import type { PendingApproval, PendingUserInput } from "@ryco/client-runtime/state/session";
import type { resolveOptionalAnswerRoute } from "@ryco/client-runtime/state/user-input";
import type { FollowUpQueueRow } from "@ryco/client-runtime/state/message-queue";
import type { UserActionRequestView } from "@ryco/client-runtime/userActionRequests";
import type {
  ApprovalRequestId,
  ApprovalResponseIdentity,
  EnvironmentId,
  OrchestrationThreadActivity,
  ProviderApprovalDecision,
  ThreadGoal,
  ThreadGoalStatus,
  ThreadId,
  ThreadPullRequestWatchShell,
} from "@ryco/contracts";
import { createContext } from "react";

import type { ComposerQueuedMessagesProps } from "../chat/ComposerQueuedMessages";
import type { OptionalQuestionDelivery } from "../chat/optionalQuestionAnswer";
import type { PendingQuestionControls } from "../chat/usePendingQuestion";

/**
 * Opens a request's tab or terminal on this client, when it can: the surface's own code (the
 * Browser panel, the terminal drawer) decides. `null` when this client cannot show it, and the
 * request says where to continue instead.
 */
export type UserActionShowHandler = (request: UserActionRequestView) => (() => void) | null;

export interface DeckQueue extends ComposerQueuedMessagesProps {
  /** Puts a message at this place among those of its own kind (the node's, or this tab's). */
  readonly onPlace: (row: FollowUpQueueRow, index: number) => void;
}

export interface DeckGoal {
  readonly goal: ThreadGoal;
  readonly isRunning: boolean;
  readonly onBudgetChange: (tokenBudget: number | null) => Promise<boolean>;
  readonly onEdit: () => void;
  readonly onStatusChange: (status: ThreadGoalStatus) => void;
  readonly onClear: () => void;
  readonly onRetry: () => void;
}

export interface DeckApprovals {
  readonly pending: ReadonlyArray<PendingApproval>;
  readonly respondingIds: ReadonlyArray<ApprovalRequestId>;
  readonly onRespond: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
    identity?: ApprovalResponseIdentity,
  ) => Promise<void>;
  /** A message can decline this approval and steer the turn (`resolveApprovalRedirect`). */
  readonly canRedirect: (approval: PendingApproval) => boolean;
}

export interface DeckQuestion {
  readonly controls: PendingQuestionControls;
  readonly onAnswer: (text: string) => void;
  readonly onPrevious: () => void;
}

export interface DeckOptionalQuestions extends OptionalQuestionDelivery {
  /** Oldest first, as the thread's activities derive them. */
  readonly inputs: ReadonlyArray<PendingUserInput>;
  /** The thread's session, for how an answer reaches the agent. */
  readonly session: Parameters<typeof resolveOptionalAnswerRoute>[0]["session"];
  /** Why answering is unavailable right now; null when it is. */
  readonly disabledReason: string | null;
}

export interface ComposerDeckModel {
  readonly environmentId: EnvironmentId;
  /** Null for a draft: it has a queue, but nothing that runs. */
  readonly threadId: ThreadId | null;
  readonly threadKey: string;
  /** The checkout pull requests are read from. */
  readonly cwd: string | null;
  readonly watches: ThreadPullRequestWatchShell | null | undefined;
  readonly queue: DeckQueue;
  readonly goal: DeckGoal | null;
  readonly approvals: DeckApprovals;
  readonly question: DeckQuestion | null;
  readonly optional: DeckOptionalQuestions;
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  /** Why the connection cannot answer a request right now, when it cannot. */
  readonly requestsDisabledReason: string | null;
  readonly showHandler: UserActionShowHandler;
  /** Puts the keyboard into the message, for an answer in the reader's own words. */
  readonly onFocusMessage: () => void;
  readonly plan: { readonly id: string; readonly markdown: string } | null;
}

/** Null on the frozen phone tier, which keeps its own cards. */
export const ComposerDeckContext = createContext<ComposerDeckModel | null>(null);
