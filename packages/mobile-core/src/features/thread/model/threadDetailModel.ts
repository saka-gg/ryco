import {
  deriveRevertTurnCountByUserMessageId,
  findLatestProposedPlan,
  hasActionableProposedPlan,
  inferCheckpointTurnCountByTurnId,
  isLatestTurnSettled,
} from "@ryco/client-runtime/state/session";
import {
  buildThreadInbox,
  deriveUndoTurnCountByTurnId,
  type BuildThreadInboxInput,
  type FailedTurnNotice,
  type Thread,
  type ThreadInboxEntry,
  type ThreadInboxModel,
} from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

import { toThreadInboxEnvironment, type InboxEnvironment } from "../../chats/model/inboxModel.ts";
import type { buildThreadHeaderModel, ThreadHeaderModel } from "./threadHeaderModel.ts";

/** The thread screen's decisions that depend only on what they are given. */

export const NO_REVERT_TARGETS: ReadonlyMap<MessageId, number> = new Map();
/** How long a rename's new title is shown before the node's own title, whatever it says. */
export const RENAME_ECHO_WAIT_MS = 15_000;

/** An action's failure, as its alert says it (kept out of the component for React Compiler). */
export function actionFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed.";
}

/**
 * The thread's settlement model, evaluated at the current time but never
 * before `notBeforeMs` (the last scheduled evaluation). The clock is read here
 * rather than in the component: React Compiler would cache a render-time
 * `Date.now()` once per screen instance, so every input change would evaluate
 * settle, snooze and auto-settle against the time the screen opened.
 */
export function buildThreadSettlementModel(
  {
    environment,
    ...input
  }: Omit<BuildThreadInboxInput, "nowMs" | "environments"> & {
    readonly environment: InboxEnvironment;
  },
  notBeforeMs: number,
) {
  return buildThreadInbox({
    ...input,
    environments: [toThreadInboxEnvironment(environment)],
    nowMs: Math.max(notBeforeMs, Date.now()),
  });
}

/** The thread's own inbox entry, whichever shelf it is on. */
export function firstThreadSettlementEntry(
  model: ThreadInboxModel | null,
): ThreadInboxEntry | null {
  return model?.active[0] ?? model?.settled[0] ?? model?.snoozed[0] ?? model?.hidden[0] ?? null;
}

/** What the header's Settle / Move to Active reads from the thread's inbox entry. */
export function threadHeaderSettlement(
  entry: ThreadInboxEntry,
): NonNullable<Parameters<typeof buildThreadHeaderModel>[0]["settlement"]> {
  return {
    attentionState: entry.lifecycle.classification === "settled" ? "settled" : "active",
    // A working task files: the node settles it when the work ends.
    canSettle: entry.lifecycle.eligibility.canSettle || entry.lifecycle.settleFiles === true,
    settlementBlocker: entry.lifecycle.settlementBlocker,
    mutationEnabled: entry.mutationEnabled,
    mutationBlocker: entry.mutationBlocker,
  };
}

/** "Edit from here": each sent message's revert target (shared with web). */
export function revertTurnCountByUserMessageIdOf(
  messages: Thread["messages"] | undefined,
  turnDiffSummaries: Thread["turnDiffSummaries"] | undefined,
): ReadonlyMap<MessageId, number> {
  if (!messages || !turnDiffSummaries) return NO_REVERT_TARGETS;
  return deriveRevertTurnCountByUserMessageId({
    messages,
    turnDiffSummaryByAssistantMessageId: new Map(
      turnDiffSummaries.flatMap((summary) =>
        summary.assistantMessageId ? [[summary.assistantMessageId, summary] as const] : [],
      ),
    ),
    inferredCheckpointTurnCountByTurnId: inferCheckpointTurnCountByTurnId(turnDiffSummaries),
  });
}

/** "Undo file changes": the checkpoint before each reply's turn, by the reply's message id. */
export function undoTurnCountByReplyIdOf(
  turnDiffSummaries: Thread["turnDiffSummaries"],
): ReadonlyMap<MessageId, number> {
  const byTurnId = deriveUndoTurnCountByTurnId({
    turnDiffSummaries,
    inferredCheckpointTurnCountByTurnId: inferCheckpointTurnCountByTurnId(turnDiffSummaries),
  });
  return new Map(
    turnDiffSummaries.flatMap((summary) => {
      const turnCount = byTurnId.get(summary.turnId);
      return summary.assistantMessageId && turnCount !== undefined
        ? [[summary.assistantMessageId, turnCount] as const]
        : [];
    }),
  );
}

/** The failed turn's notice, unless it was dismissed for that turn. */
export function visibleFailedTurnNotice(
  notice: FailedTurnNotice | null,
  dismissedTurnId: string | null,
): FailedTurnNotice | null {
  return notice && notice.turnId !== dismissedTurnId ? notice : null;
}

/** The error banner leaves out what the failed-turn notice already says. */
export function threadErrorBannerMessage(
  visibleError: string | null,
  failedNotice: FailedTurnNotice | null,
): string | null {
  return failedNotice !== null && visibleError === failedNotice.detail ? null : visibleError;
}

/** What the floating status capsule over the composer says waits on the reader. */
export function floatingThreadAttention(input: {
  readonly approvals: number;
  readonly agentControlProposals: number;
  readonly userInputs: number;
  readonly secretRequests: number;
  /** A browser tab or terminal handed to the reader (a sign-in, a code): it waits for input. */
  readonly userActionRequests: number;
}): "approval" | "question" | null {
  return input.approvals > 0 || input.agentControlProposals > 0
    ? "approval"
    : input.userInputs > 0 || input.secretRequests > 0 || input.userActionRequests > 0
      ? "question"
      : null;
}

/**
 * The plan the settled latest turn proposed and nobody implemented, while the chat can take a
 * turn (`canTakeTurn`): Implement is offered on it (the shared rule web's plan follow-up reads).
 */
export function actionableThreadPlanId(
  thread: Pick<Thread, "latestTurn" | "session" | "proposedPlans"> | undefined,
  canTakeTurn: boolean,
): string | null {
  const latestTurnSettled = thread
    ? isLatestTurnSettled(thread.latestTurn, thread.session ?? null)
    : false;
  const latestPlan =
    thread && latestTurnSettled
      ? findLatestProposedPlan(thread.proposedPlans, thread.latestTurn?.turnId ?? null)
      : null;
  return latestPlan !== null && hasActionableProposedPlan(latestPlan) && canTakeTurn
    ? latestPlan.id
    : null;
}

/** The workspace tools the header menu offers for this thread. */
export function threadWorkspaceTools(input: {
  readonly headerModel: Pick<ThreadHeaderModel, "filesVisible" | "terminalVisible"> | null;
  readonly capabilities:
    | {
        readonly projectContentSearch?: boolean | undefined;
        readonly threadLocalServers?: boolean | undefined;
        readonly worktreeNotes?: boolean | undefined;
      }
    | undefined;
  readonly nodeBrowserAvailable: boolean;
  readonly hasProject: boolean;
  /** A real checkout (a project-less chat has no repository). */
  readonly hasCheckout: boolean;
  readonly deviceAvailability: { readonly kind: string } | null;
}) {
  const { headerModel, capabilities } = input;
  return {
    findInFiles: headerModel?.filesVisible === true && capabilities?.projectContentSearch === true,
    scripts: headerModel?.terminalVisible === true && input.hasProject,
    servers: capabilities?.threadLocalServers === true || input.nodeBrowserAvailable,
    notes: input.hasCheckout && capabilities?.worktreeNotes === true,
    devices:
      input.deviceAvailability !== null && input.deviceAvailability.kind !== "unsupported-platform",
  };
}
