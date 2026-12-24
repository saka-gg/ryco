import {
  threadForkBoundaryQuote,
  threadForkReplyExcerpt,
  type ChatMessage,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import type {
  ClaudeCacheObservation,
  EnvironmentId,
  ProjectId,
  ServerProvider,
  ThreadId,
} from "@ryco/contracts";
import { type ModelSelection } from "@ryco/contracts/orchestration";

import { claudeCacheSummaryLabel } from "./claudeCacheSummary";
import type { ThreadTitlePillGoal, ThreadTitlePillView } from "./threadContextSheetModel";
import type { ThreadHeaderModel } from "@ryco/mobile-core/features/thread/model/threadHeaderModel";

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

/** The clock the anchor's rows are built with: their positions do not depend on it. */
export const ANCHOR_ROWS_CLOCK = new Date(0).toISOString();
/** How long the message a link opened the thread at stays highlighted. */
export const MESSAGE_ANCHOR_HIGHLIGHT_MS = 2_500;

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
