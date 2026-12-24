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
  threadForkBoundaryQuote,
  threadForkReplyExcerpt,
  type BuildThreadInboxInput,
  type ChatMessage,
  type FailedTurnNotice,
  type Thread,
  type ThreadInboxEntry,
  type ThreadInboxModel,
} from "@ryco/client-runtime/state/threads";
import type {
  ClaudeCacheObservation,
  EnvironmentId,
  MessageId,
  ProjectId,
  ServerProvider,
  ThreadId,
} from "@ryco/contracts";
import { type ModelSelection } from "@ryco/contracts/orchestration";

import {
  toThreadInboxEnvironment,
  type InboxEnvironment,
} from "@ryco/mobile-core/features/chats/model/inboxModel";
import { claudeCacheSummaryLabel } from "./claudeCacheSummary";
import type { ThreadTitlePillGoal, ThreadTitlePillView } from "./threadContextSheetModel";
import type { buildThreadHeaderModel, ThreadHeaderModel } from "./threadHeaderModel";

export {
  SERVER_QUEUE_EDIT_IN_PROGRESS,
  threadSessionPhase,
  threadSessionPolicyModel,
  threadQueuedMessageSteerEligibility,
  queuedRowEditUnavailableReason,
  queuedMessageEditUnavailableReason,
  composerAttachmentsTotalBytes,
  modelPickerSelectionAvailable,
  threadHasStarted,
  localFollowUpQueueRows,
  withUploadedFileTokens,
  serverQueueEditView,
} from "@ryco/mobile-core/features/composer/model/threadComposerModel";

/**
 * The thread screen's (`ThreadDetailScreen.tsx`) decisions that depend only on what they are
 * given: the screen keeps its state, effects and handlers, and calls these with what it read.
 */

export const NO_REVERT_TARGETS: ReadonlyMap<MessageId, number> = new Map();
/** How long a rename's new title is shown before the node's own title, whatever it says. */
export const RENAME_ECHO_WAIT_MS = 15_000;
/** The clock the anchor's rows are built with: their positions do not depend on it. */
export const ANCHOR_ROWS_CLOCK = new Date(0).toISOString();
/** How long the message a link opened the thread at stays highlighted. */
export const MESSAGE_ANCHOR_HIGHLIGHT_MS = 2_500;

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

/** The selected model's context limit, as the provider reports what the model holds. */
export function contextWindowModelLimitOf(
  providers: ReadonlyArray<ServerProvider> | undefined,
  selection: ModelSelection | null,
): number | null {
  return (
    providers
      ?.find((provider) => provider.instanceId === selection?.instanceId)
      ?.models.find((model) => model.slug === selection?.model)?.maxContextTokens ?? null
  );
}

/** The model's own context window option, when the selection sets one. */
export function contextWindowOptionOf(selection: ModelSelection | null) {
  return selection?.options?.find((option) => option.id === "contextWindow")?.value;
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

/** The first delegated chat that waits on the reader, for the floating status. */
export function delegatedChildAttention<Id extends string>(
  rows: ReadonlyArray<{
    readonly tone: string;
    readonly childThreadId: Id | null;
    readonly label: string;
  }>,
): { readonly threadId: Id; readonly title: string } | null {
  const row = rows.find(
    (candidate) => candidate.tone === "attention" && candidate.childThreadId !== null,
  );
  return row?.childThreadId != null ? { threadId: row.childThreadId, title: row.label } : null;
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

/** The fork sheet's request for "Fork from here" on a reply of a turn. */
export function threadForkSheetRequest(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly source: Pick<Thread, "title" | "messages"> | undefined;
  readonly message: ChatMessage;
  readonly turnId: NonNullable<ChatMessage["turnId"]>;
}) {
  const { environmentId, threadId, source, message } = input;
  return {
    environmentId,
    sourceThreadId: threadId,
    sourceTitle: source?.title ?? "",
    messageId: message.id,
    turnId: input.turnId,
    // A page-only turn, or a blank reply under a page, quotes what the turn published.
    excerpt: threadForkReplyExcerpt(threadForkBoundaryQuote(source?.messages ?? [], message.id)),
  };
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

/** The Claude cache line: null for other providers, "Unknown" before the first report. */
export function claudeCacheSummary(
  providerDriver: string | null,
  observation: ClaudeCacheObservation | undefined,
): string | null {
  return providerDriver !== "claudeAgent"
    ? null
    : observation
      ? claudeCacheSummaryLabel(observation)
      : "Unknown";
}

/** The header's title pill, once the header model has every label it shows. */
export function threadTitlePillView(input: {
  readonly title: string | null;
  readonly statusLabel: ThreadTitlePillView["statusLabel"] | null;
  readonly projectLabel: ThreadTitlePillView["projectLabel"] | null;
  readonly worktreeLabel: ThreadTitlePillView["worktreeLabel"] | null;
  readonly branchLabel: ThreadTitlePillView["branchLabel"];
  readonly goal: ThreadTitlePillGoal | null;
  readonly environmentId: EnvironmentId;
  readonly badgeProjectId: ProjectId | null;
  readonly badgeAvatar: string | null;
  readonly badgeName: string | null;
}): ThreadTitlePillView | null {
  const { title, statusLabel, projectLabel, worktreeLabel, badgeName } = input;
  return title === null ||
    statusLabel === null ||
    projectLabel === null ||
    worktreeLabel === null ||
    badgeName === null
    ? null
    : {
        title,
        statusLabel,
        projectLabel,
        worktreeLabel,
        branchLabel: input.branchLabel,
        goal: input.goal,
        badge: {
          environmentId: input.environmentId,
          projectId: input.badgeProjectId,
          customAvatarContentHash: input.badgeAvatar,
          name: badgeName,
        },
      };
}
