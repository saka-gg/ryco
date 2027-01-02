import { pendingRequestActivityInOrchestrationOrder } from "@ryco/shared/threadActivity";
import {
  isApprovalActivity,
  readApprovalActivityPayload,
  readUserInputActivityPayload,
  type ActivityPayloadView,
  type ApprovalActivityPayload,
  type RequestActivityPayload,
} from "@ryco/shared/threadActivityPayloads";
import {
  ApprovalResponseIdentity,
  ApprovalResponseState,
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  USER_ACTION_REQUESTED_ACTIVITY_KIND,
  USER_ACTION_RESOLVED_ACTIVITY_KIND,
} from "@ryco/contracts";
import { matchesApprovalAttempt, sameApprovalIdentity } from "../approvalResponses.ts";
import {
  ApprovalRequestId,
  type ChatAttachment,
  DEFAULT_AGENT_TOKEN_MODE,
  DEFAULT_PROJECT_METADATA_DIR,
  type MessageId,
  type OrchestrationEvent,
  type OrchestrationEventType,
  ThreadId,
} from "@ryco/contracts";
import { derivePendingThreadRequestState } from "@ryco/shared/pendingThreadRequests";
import { projectKindOf } from "@ryco/shared/projectKind";
import {
  checkpointStatusToTurnState,
  laterIsoTimestamp,
  mergeReleasedTurn,
} from "@ryco/shared/turnFinalization";
import { Effect, FileSystem, Layer, Option, Path, Stream, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { toPersistenceSqlError, type ProjectionRepositoryError } from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionPendingApprovalRepository } from "../../persistence/Services/ProjectionPendingApprovals.ts";
import { ProjectionProjectRepository } from "../../persistence/Services/ProjectionProjects.ts";
import { ProjectionStateRepository } from "../../persistence/Services/ProjectionState.ts";
import { ProjectionThreadActivityRepository } from "../../persistence/Services/ProjectionThreadActivities.ts";
import { type ProjectionThreadActivity } from "../../persistence/Services/ProjectionThreadActivities.ts";
import {
  type ProjectionThreadMessage,
  ProjectionThreadMessageRepository,
} from "../../persistence/Services/ProjectionThreadMessages.ts";
import {
  type ProjectionThreadProposedPlan,
  ProjectionThreadProposedPlanRepository,
} from "../../persistence/Services/ProjectionThreadProposedPlans.ts";
import { ProjectionThreadPullRequestWatchRepository } from "../../persistence/Services/ProjectionThreadPullRequestWatches.ts";
import { ProjectionThreadSessionRepository } from "../../persistence/Services/ProjectionThreadSessions.ts";
import { ProjectionThreadUserInputRequestRepository } from "../../persistence/Services/ProjectionThreadUserInputRequests.ts";
import {
  type ProjectionTurn,
  ProjectionTurnRepository,
} from "../../persistence/Services/ProjectionTurns.ts";
import { ProjectionThreadRepository } from "../../persistence/Services/ProjectionThreads.ts";
import { ProjectionWorktreeRepository } from "../../persistence/Services/ProjectionWorktrees.ts";
import { ProjectionPendingApprovalRepositoryLive } from "../../persistence/Layers/ProjectionPendingApprovals.ts";
import { ProjectionProjectRepositoryLive } from "../../persistence/Layers/ProjectionProjects.ts";
import { ProjectionStateRepositoryLive } from "../../persistence/Layers/ProjectionState.ts";
import { ProjectionThreadActivityRepositoryLive } from "../../persistence/Layers/ProjectionThreadActivities.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { ProjectionThreadProposedPlanRepositoryLive } from "../../persistence/Layers/ProjectionThreadProposedPlans.ts";
import { loadFollowUpQueueProjection } from "../../persistence/followUpQueueProjectionLoader.ts";
import { loadCommandWatchProjection } from "../../persistence/commandWatchProjectionLoader.ts";
import { ProjectionThreadPullRequestWatchRepositoryLive } from "../../persistence/Layers/ProjectionThreadPullRequestWatches.ts";
import { ProjectionThreadSessionRepositoryLive } from "../../persistence/Layers/ProjectionThreadSessions.ts";
import { ProjectionThreadUserInputRequestRepositoryLive } from "../../persistence/Layers/ProjectionThreadUserInputRequests.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import { ProjectionThreadRepositoryLive } from "../../persistence/Layers/ProjectionThreads.ts";
import { ProjectionWorktreeRepositoryLive } from "../../persistence/Layers/ProjectionWorktrees.ts";
import { ProjectAvatarStore } from "../../project/Services/ProjectAvatarStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  isServerPerfProfileEnabled,
  recordServerPerf,
} from "../../observability/PerfInstrumentation.ts";
import {
  OrchestrationProjectionPipeline,
  type OrchestrationProjectionPipelineShape,
} from "../Services/ProjectionPipeline.ts";
import {
  attachmentRelativePath,
  parseAttachmentIdFromRelativePath,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import {
  applyThreadShellSummaryTransition,
  pendingStateDelta,
  userInputActivityPendingState,
} from "../threadShellSummaryProjection.ts";
import {
  projectCreatedWorktreePullRequests,
  projectWorktreeSourceControlState,
} from "../worktreePullRequestProjection.ts";
import { projectionLineageColumns } from "../threadLineage.ts";
import {
  countsTowardUserRecency,
  inheritedTurnOutcomes,
  isForkBaseItemId,
  isInheritedTurnRow,
} from "../forkInheritance.ts";
import { turnStartEndedMessageId } from "../providerEffectIntents.ts";
import { isAttachmentOnlyMessage } from "@ryco/shared/turnReply";
import { ORCHESTRATION_PROJECTOR_NAMES, type ProjectorName } from "../projectorNames.ts";

/**
 * Exhaustive routing table for durable orchestration events. Adding an event
 * type requires an explicit decision here, including an intentional empty
 * route for command/reactor-only events that do not alter a projection.
 */
export const ORCHESTRATION_EVENT_PROJECTORS = {
  "project.created": [ORCHESTRATION_PROJECTOR_NAMES.projects],
  "project.meta-updated": [ORCHESTRATION_PROJECTOR_NAMES.projects],
  "project.avatar-set": [ORCHESTRATION_PROJECTOR_NAMES.projects],
  "project.deleted": [ORCHESTRATION_PROJECTOR_NAMES.projects],
  "thread.created": [
    ORCHESTRATION_PROJECTOR_NAMES.threadMessages,
    ORCHESTRATION_PROJECTOR_NAMES.threadProposedPlans,
    ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
    ORCHESTRATION_PROJECTOR_NAMES.threadSessions,
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.pendingApprovals,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.deleted": [
    ORCHESTRATION_PROJECTOR_NAMES.threads,
    ORCHESTRATION_PROJECTOR_NAMES.threadPullRequestWatches,
    ORCHESTRATION_PROJECTOR_NAMES.threadCommandWatches,
    ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues,
  ],
  "thread.trashed": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.untrashed": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.archived": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.unarchived": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.meta-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.project-moved": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.runtime-mode-set": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.interaction-mode-set": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.token-mode-set": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.tool-overrides-set": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.snoozed": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.unsnoozed": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.settled": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.unsettled": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.settle-deferred": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.hidden": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.unhidden": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  // Only `tags_json`: tags are not thread activity, so `updated_at` stays.
  "thread.tags-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  // Only `work_group_json`, for the same reason.
  "thread.work-group-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  // Only `temporary_json`, for the same reason.
  "thread.temporary-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  // Only `with_bot_json`, for the same reason.
  "thread.bot-membership-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.usage-limit-set": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.usage-limit-cleared": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.goal-updated": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  "thread.goal-cleared": [ORCHESTRATION_PROJECTOR_NAMES.threads],
  // Its own table only: watch progress is not thread activity, so `projection_threads` (and
  // its `updated_at`) stays untouched.
  "thread.pull-request-watch-updated": [ORCHESTRATION_PROJECTOR_NAMES.threadPullRequestWatches],
  "thread.command-watch-updated": [ORCHESTRATION_PROJECTOR_NAMES.threadCommandWatches],
  // Their own tables only: the queue is not thread activity, so `projection_threads` (and its
  // `updated_at`) stays untouched; shells read the queue's summary from its tables.
  "thread.queue-entry-added": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-entry-edited": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-reordered": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-entries-removed": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-entry-failed": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-held": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.queue-released": [ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues],
  "thread.context-handoff-requested": [],
  "thread.turn-steer-requested": [],
  "thread.turn-steer-accepted": [],
  "thread.turn-steer-rejected": [],
  "thread.message-sent": [
    ORCHESTRATION_PROJECTOR_NAMES.threadMessages,
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.turn-start-requested": [ORCHESTRATION_PROJECTOR_NAMES.threadTurns],
  "thread.turn-interrupt-requested": [
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.approval-response-requested": [
    ORCHESTRATION_PROJECTOR_NAMES.pendingApprovals,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.user-input-response-requested": [
    ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.checkpoint-revert-requested": [],
  "thread.reverted": [
    ORCHESTRATION_PROJECTOR_NAMES.threadMessages,
    ORCHESTRATION_PROJECTOR_NAMES.threadProposedPlans,
    ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.session-stop-requested": [],
  "thread.session-set": [
    ORCHESTRATION_PROJECTOR_NAMES.threadSessions,
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.proposed-plan-upserted": [
    ORCHESTRATION_PROJECTOR_NAMES.threadProposedPlans,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.turn-diff-completed": [
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "thread.activity-appended": [
    ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
    ORCHESTRATION_PROJECTOR_NAMES.pendingApprovals,
    ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
    ORCHESTRATION_PROJECTOR_NAMES.threads,
  ],
  "worktree.created": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.archived": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.metaUpdated": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.sourceControlStateUpdated": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.restored": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.deleted": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.checkoutRemoved": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.checkoutRestored": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.relocated": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "thread.attachedToWorktree": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "thread.statusBucketOverridden": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "thread.manualPositionSet": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
  "worktree.manualPositionSet": [ORCHESTRATION_PROJECTOR_NAMES.worktrees],
} as const satisfies Record<OrchestrationEventType, ReadonlyArray<ProjectorName>>;

/** Events replayed per transaction when lagging projectors catch up at boot. */
export const BOOTSTRAP_REPLAY_BATCH_SIZE = 500;
const BOOTSTRAP_REPLAY_PROGRESS_LOG_INTERVAL_MS = 5_000;

/** Every event type routed to at least one of the projectors. */
export function projectorEventTypes(
  projectorNames: ReadonlyArray<ProjectorName>,
): ReadonlyArray<OrchestrationEventType> {
  const wanted = new Set<ProjectorName>(projectorNames);
  return (
    Object.entries(ORCHESTRATION_EVENT_PROJECTORS) as Array<
      [OrchestrationEventType, ReadonlyArray<ProjectorName>]
    >
  ).flatMap(([type, routed]) => (routed.some((name) => wanted.has(name)) ? [type] : []));
}

interface ProjectorDefinition {
  readonly name: ProjectorName;
  readonly apply: (
    event: OrchestrationEvent,
    attachmentSideEffects: ProjectionEventContext,
  ) => Effect.Effect<void, ProjectionRepositoryError>;
}

interface ProjectionEventContext {
  readonly deletedThreadIds: Set<string>;
  readonly prunedThreadRelativePaths: Map<string, Set<string>>;
  readonly postCommitEffects: Array<Effect.Effect<void, unknown>>;
  pendingApprovalDelta: number;
  pendingUserInputDelta: number;
}

const materializeAttachmentsForProjection = Effect.fn("materializeAttachmentsForProjection")(
  (input: { readonly attachments: ReadonlyArray<ChatAttachment> }) =>
    Effect.succeed(input.attachments.length === 0 ? [] : input.attachments),
);

function activityRequestId(
  payload: Pick<RequestActivityPayload, "requestId"> | undefined,
): ApprovalRequestId | null {
  return payload?.requestId !== undefined ? ApprovalRequestId.make(payload.requestId) : null;
}

function isStalePendingApprovalFailureDetail(detail: string | null): boolean {
  if (detail === null) {
    return false;
  }
  return (
    detail.includes("stale pending approval request") ||
    detail.includes("unknown pending approval request") ||
    detail.includes("unknown pending permission request") ||
    detail.includes("unknown pending codex approval request")
  );
}

function derivePendingUserInputStatesFromActivities(
  activities: ReadonlyArray<ProjectionThreadActivity>,
): Map<
  ApprovalRequestId,
  { readonly isPending: boolean; readonly updatedAt: string; readonly nonBlocking?: boolean }
> {
  const states = new Map<
    ApprovalRequestId,
    { readonly isPending: boolean; readonly updatedAt: string; readonly nonBlocking?: boolean }
  >();
  const ordered = [...activities].toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.activityId.localeCompare(right.activityId),
  );

  for (const activity of ordered) {
    const payload = readUserInputActivityPayload(activity);
    const requestId = activityRequestId(payload);
    if (requestId === null) {
      continue;
    }
    const detail = payload?.detail?.toLowerCase() ?? null;

    const isPending = userInputActivityPendingState({
      kind: activity.kind,
      detail,
    });
    if (isPending !== null) {
      states.set(requestId, {
        isPending,
        updatedAt: activity.createdAt,
        nonBlocking:
          activity.kind === "user-input.requested"
            ? payload?.nonBlocking === true
            : (states.get(requestId)?.nonBlocking ?? false),
      });
    }
  }

  return states;
}

function bucketCount(count: number): string {
  if (count <= 0) return "0";
  if (count < 100) return "1-99";
  if (count < 1_000) return "100-999";
  if (count < 10_000) return "1000-9999";
  return "10000-plus";
}

function deriveHasActionableProposedPlan(input: {
  readonly latestTurnId: string | null;
  readonly proposedPlans: ReadonlyArray<ProjectionThreadProposedPlan>;
}): boolean {
  const sorted = [...input.proposedPlans].toSorted(
    (left, right) =>
      left.updatedAt.localeCompare(right.updatedAt) || left.planId.localeCompare(right.planId),
  );

  let latestForTurn: ProjectionThreadProposedPlan | null = null;
  if (input.latestTurnId !== null) {
    for (let index = sorted.length - 1; index >= 0; index -= 1) {
      const plan = sorted[index];
      if (plan?.turnId === input.latestTurnId) {
        latestForTurn = plan;
        break;
      }
    }
  }
  if (latestForTurn !== null) {
    return latestForTurn.implementedAt === null;
  }

  const latestPlan = sorted.at(-1) ?? null;
  return latestPlan !== null && latestPlan.implementedAt === null;
}

/**
 * A fork's inherited history predates all its checkpoints and always survives a revert. It is
 * kept apart so it cannot fill the count-based fallback for the thread's own messages.
 */
function retainProjectionMessagesAfterRevert(
  threadId: string,
  messages: ReadonlyArray<ProjectionThreadMessage>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionThreadMessage> {
  const keptOwnMessageIds = new Set(
    retainOwnProjectionMessagesAfterRevert(
      messages.filter((message) => !isForkBaseItemId(threadId, message.messageId)),
      turns,
      turnCount,
    ).map((message) => message.messageId),
  );
  return messages.filter(
    (message) =>
      isForkBaseItemId(threadId, message.messageId) || keptOwnMessageIds.has(message.messageId),
  );
}

function retainOwnProjectionMessagesAfterRevert(
  messages: ReadonlyArray<ProjectionThreadMessage>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionThreadMessage> {
  const retainedMessageIds = new Set<string>();
  const retainedTurnIds = new Set<string>();
  const keptTurns = turns.filter(
    (turn) =>
      turn.turnId !== null &&
      turn.checkpointTurnCount !== null &&
      turn.checkpointTurnCount <= turnCount,
  );
  for (const turn of keptTurns) {
    if (turn.turnId !== null) {
      retainedTurnIds.add(turn.turnId);
    }
    if (turn.pendingMessageId !== null) {
      retainedMessageIds.add(turn.pendingMessageId);
    }
    if (turn.assistantMessageId !== null) {
      retainedMessageIds.add(turn.assistantMessageId);
    }
  }

  for (const message of messages) {
    if (message.role === "system") {
      retainedMessageIds.add(message.messageId);
      continue;
    }
    if (message.turnId !== null && retainedTurnIds.has(message.turnId)) {
      retainedMessageIds.add(message.messageId);
    }
  }

  const retainedUserCount = messages.filter(
    (message) => message.role === "user" && retainedMessageIds.has(message.messageId),
  ).length;
  const missingUserCount = Math.max(0, turnCount - retainedUserCount);
  if (missingUserCount > 0) {
    const fallbackUserMessages = messages
      .filter(
        (message) =>
          message.role === "user" &&
          !retainedMessageIds.has(message.messageId) &&
          (message.turnId === null || retainedTurnIds.has(message.turnId)),
      )
      .toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.messageId.localeCompare(right.messageId),
      )
      .slice(0, missingUserCount);
    for (const message of fallbackUserMessages) {
      retainedMessageIds.add(message.messageId);
    }
  }

  const retainedAssistantCount = messages.filter(
    (message) => message.role === "assistant" && retainedMessageIds.has(message.messageId),
  ).length;
  const missingAssistantCount = Math.max(0, turnCount - retainedAssistantCount);
  if (missingAssistantCount > 0) {
    const fallbackAssistantMessages = messages
      .filter(
        (message) =>
          message.role === "assistant" &&
          !retainedMessageIds.has(message.messageId) &&
          (message.turnId === null || retainedTurnIds.has(message.turnId)),
      )
      .toSorted(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.messageId.localeCompare(right.messageId),
      )
      .slice(0, missingAssistantCount);
    for (const message of fallbackAssistantMessages) {
      retainedMessageIds.add(message.messageId);
    }
  }

  return messages.filter((message) => retainedMessageIds.has(message.messageId));
}

function retainProjectionActivitiesAfterRevert(
  threadId: string,
  activities: ReadonlyArray<ProjectionThreadActivity>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionThreadActivity> {
  const retainedTurnIds = new Set<string>(
    turns
      .filter(
        (turn) =>
          turn.turnId !== null &&
          turn.checkpointTurnCount !== null &&
          turn.checkpointTurnCount <= turnCount,
      )
      .flatMap((turn) => (turn.turnId === null ? [] : [turn.turnId])),
  );
  return activities.filter(
    (activity) =>
      activity.turnId === null ||
      isForkBaseItemId(threadId, activity.activityId) ||
      retainedTurnIds.has(activity.turnId),
  );
}

function retainProjectionProposedPlansAfterRevert(
  threadId: string,
  proposedPlans: ReadonlyArray<ProjectionThreadProposedPlan>,
  turns: ReadonlyArray<ProjectionTurn>,
  turnCount: number,
): ReadonlyArray<ProjectionThreadProposedPlan> {
  const retainedTurnIds = new Set<string>(
    turns
      .filter(
        (turn) =>
          turn.turnId !== null &&
          turn.checkpointTurnCount !== null &&
          turn.checkpointTurnCount <= turnCount,
      )
      .flatMap((turn) => (turn.turnId === null ? [] : [turn.turnId])),
  );
  return proposedPlans.filter(
    (proposedPlan) =>
      proposedPlan.turnId === null ||
      isForkBaseItemId(threadId, proposedPlan.planId) ||
      retainedTurnIds.has(proposedPlan.turnId),
  );
}

function collectThreadAttachmentRelativePaths(
  threadId: string,
  messages: ReadonlyArray<Pick<ProjectionThreadMessage, "attachments">>,
): Set<string> {
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  if (!threadSegment) {
    return new Set();
  }
  const relativePaths = new Set<string>();
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      if (attachment.id === undefined) {
        continue;
      }
      const attachmentThreadSegment = parseThreadSegmentFromAttachmentId(attachment.id);
      if (!attachmentThreadSegment || attachmentThreadSegment !== threadSegment) {
        continue;
      }
      const relativePath = attachmentRelativePath(attachment);
      if (relativePath !== null) {
        relativePaths.add(relativePath);
      }
    }
  }
  return relativePaths;
}

const runAttachmentSideEffects = Effect.fn("runAttachmentSideEffects")(function* (
  sideEffects: ProjectionEventContext,
) {
  const serverConfig = yield* Effect.service(ServerConfig);
  const fileSystem = yield* Effect.service(FileSystem.FileSystem);
  const path = yield* Effect.service(Path.Path);

  const attachmentsRootDir = serverConfig.attachmentsDir;
  const readAttachmentRootEntries = fileSystem
    .readDirectory(attachmentsRootDir, { recursive: false })
    .pipe(Effect.catch(() => Effect.succeed([] as Array<string>)));

  const removeDeletedThreadAttachmentEntry = Effect.fn("removeDeletedThreadAttachmentEntry")(
    function* (threadSegment: string, entry: string) {
      const normalizedEntry = entry.replace(/^[/\\]+/, "").replace(/\\/g, "/");
      if (normalizedEntry.length === 0 || normalizedEntry.includes("/")) {
        return;
      }
      const attachmentId = parseAttachmentIdFromRelativePath(normalizedEntry);
      if (!attachmentId) {
        return;
      }
      const attachmentThreadSegment = parseThreadSegmentFromAttachmentId(attachmentId);
      if (!attachmentThreadSegment || attachmentThreadSegment !== threadSegment) {
        return;
      }
      yield* fileSystem.remove(path.join(attachmentsRootDir, normalizedEntry), {
        force: true,
      });
    },
  );
  // Best effort: a preview left behind is never served without its attachment.
  const removePreviews = (
    remove: (previews: typeof import("../../attachmentPreview.ts")) => Promise<void>,
  ) =>
    Effect.promise(() => import("../../attachmentPreview.ts").then(remove).catch(() => undefined));

  const deleteThreadAttachments = Effect.fn("deleteThreadAttachments")(function* (
    threadId: string,
  ) {
    const threadSegment = toSafeThreadAttachmentSegment(threadId);
    if (!threadSegment) {
      yield* Effect.logWarning("skipping attachment cleanup for unsafe thread id", {
        threadId,
      });
      return;
    }

    const entries = yield* readAttachmentRootEntries;
    yield* Effect.forEach(
      entries,
      (entry) => removeDeletedThreadAttachmentEntry(threadSegment, entry),
      {
        concurrency: 1,
      },
    );
    yield* removePreviews(({ removeThreadAttachmentPreviews }) =>
      removeThreadAttachmentPreviews(
        attachmentsRootDir,
        (attachmentId) => parseThreadSegmentFromAttachmentId(attachmentId) === threadSegment,
      ),
    );
  });

  const pruneThreadAttachmentEntry = Effect.fn("pruneThreadAttachmentEntry")(function* (
    threadSegment: string,
    keptThreadRelativePaths: Set<string>,
    entry: string,
  ) {
    const relativePath = entry.replace(/^[/\\]+/, "").replace(/\\/g, "/");
    if (relativePath.length === 0 || relativePath.includes("/")) {
      return;
    }
    const attachmentId = parseAttachmentIdFromRelativePath(relativePath);
    if (!attachmentId) {
      return;
    }
    const attachmentThreadSegment = parseThreadSegmentFromAttachmentId(attachmentId);
    if (!attachmentThreadSegment || attachmentThreadSegment !== threadSegment) {
      return;
    }

    const absolutePath = path.join(attachmentsRootDir, relativePath);
    const fileInfo = yield* fileSystem
      .stat(absolutePath)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    if (!fileInfo || fileInfo.type !== "File") {
      return;
    }

    if (!keptThreadRelativePaths.has(relativePath)) {
      yield* fileSystem.remove(absolutePath, { force: true });
      yield* removePreviews(({ removeAttachmentPreviews }) =>
        removeAttachmentPreviews(attachmentsRootDir, attachmentId),
      );
    }
  });

  const pruneThreadAttachments = Effect.fn("pruneThreadAttachments")(function* (
    threadId: string,
    keptThreadRelativePaths: Set<string>,
  ) {
    if (sideEffects.deletedThreadIds.has(threadId)) {
      return;
    }

    const threadSegment = toSafeThreadAttachmentSegment(threadId);
    if (!threadSegment) {
      yield* Effect.logWarning("skipping attachment prune for unsafe thread id", { threadId });
      return;
    }

    const entries = yield* readAttachmentRootEntries;
    yield* Effect.forEach(
      entries,
      (entry) => pruneThreadAttachmentEntry(threadSegment, keptThreadRelativePaths, entry),
      { concurrency: 1 },
    );
  });

  yield* Effect.forEach(sideEffects.deletedThreadIds, deleteThreadAttachments, {
    concurrency: 1,
  });

  yield* Effect.forEach(
    sideEffects.prunedThreadRelativePaths.entries(),
    ([threadId, keptThreadRelativePaths]) =>
      pruneThreadAttachments(threadId, keptThreadRelativePaths),
    { concurrency: 1 },
  );
});

/**
 * Exported for the narrow-write differential test (ProjectionPipeline.narrowWrites.test.ts);
 * production uses `OrchestrationProjectionPipelineLive`.
 */
export const makeOrchestrationProjectionPipeline = Effect.fn("makeOrchestrationProjectionPipeline")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const eventStore = yield* OrchestrationEventStore;
    const projectionStateRepository = yield* ProjectionStateRepository;
    const projectionProjectRepository = yield* ProjectionProjectRepository;
    const projectionThreadRepository = yield* ProjectionThreadRepository;
    const projectionThreadMessageRepository = yield* ProjectionThreadMessageRepository;
    const projectionThreadProposedPlanRepository = yield* ProjectionThreadProposedPlanRepository;
    const projectionThreadActivityRepository = yield* ProjectionThreadActivityRepository;
    const projectionThreadSessionRepository = yield* ProjectionThreadSessionRepository;
    const projectionThreadUserInputRequestRepository =
      yield* ProjectionThreadUserInputRequestRepository;
    const projectionTurnRepository = yield* ProjectionTurnRepository;
    const projectionPendingApprovalRepository = yield* ProjectionPendingApprovalRepository;
    const projectionWorktreeRepository = yield* ProjectionWorktreeRepository;
    const projectionThreadPullRequestWatchRepository =
      yield* ProjectionThreadPullRequestWatchRepository;

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const serverConfig = yield* ServerConfig;
    const projectAvatarStore = yield* ProjectAvatarStore;

    const applyProjectsProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyProjectsProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "project.created":
          yield* projectionProjectRepository.upsert({
            projectId: event.payload.projectId,
            kind: projectKindOf(event.payload),
            title: event.payload.title,
            workspaceRoot: event.payload.workspaceRoot,
            projectMetadataDir: event.payload.projectMetadataDir ?? DEFAULT_PROJECT_METADATA_DIR,
            defaultModelSelection: event.payload.defaultModelSelection,
            customSystemPrompt: event.payload.customSystemPrompt ?? null,
            customAvatarContentHash: null,
            preferredRemoteName: null,
            scripts: event.payload.scripts,
            createdAt: event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
            deletedAt: null,
          });
          return;

        case "project.meta-updated": {
          const existingRow = yield* projectionProjectRepository.getById({
            projectId: event.payload.projectId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionProjectRepository.upsert({
            ...existingRow.value,
            ...(event.payload.kind !== undefined ? { kind: event.payload.kind } : {}),
            ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
            ...(event.payload.workspaceRoot !== undefined
              ? { workspaceRoot: event.payload.workspaceRoot }
              : {}),
            ...(event.payload.projectMetadataDir !== undefined
              ? { projectMetadataDir: event.payload.projectMetadataDir }
              : {}),
            ...(event.payload.defaultModelSelection !== undefined
              ? { defaultModelSelection: event.payload.defaultModelSelection }
              : {}),
            ...(event.payload.customSystemPrompt !== undefined
              ? { customSystemPrompt: event.payload.customSystemPrompt }
              : {}),
            ...(event.payload.scripts !== undefined ? { scripts: event.payload.scripts } : {}),
            ...(event.payload.preferredRemoteName !== undefined
              ? { preferredRemoteName: event.payload.preferredRemoteName }
              : {}),
            ...(event.payload.pinnedAt !== undefined ? { pinnedAt: event.payload.pinnedAt } : {}),
            ...(event.payload.archivedAt !== undefined
              ? { archivedAt: event.payload.archivedAt }
              : {}),
            ...(event.payload.bot !== undefined ? { bot: event.payload.bot } : {}),
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "project.avatar-set": {
          const existingAvatarRow = yield* projectionProjectRepository.getById({
            projectId: event.payload.projectId,
          });
          if (Option.isNone(existingAvatarRow)) {
            return;
          }
          yield* projectionProjectRepository.upsert({
            ...existingAvatarRow.value,
            customAvatarContentHash: event.payload.contentHash,
            updatedAt: event.payload.updatedAt,
          });
          if (event.payload.contentHash === null) {
            _attachmentSideEffects.postCommitEffects.push(
              projectAvatarStore.remove(event.payload.projectId),
            );
          }
          return;
        }

        case "project.deleted": {
          const existingRow = yield* projectionProjectRepository.getById({
            projectId: event.payload.projectId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionProjectRepository.upsert({
            ...existingRow.value,
            deletedAt: event.payload.deletedAt,
            updatedAt: event.payload.deletedAt,
          });
          _attachmentSideEffects.postCommitEffects.push(
            projectAvatarStore.remove(event.payload.projectId),
          );
          return;
        }

        default:
          return;
      }
    });

    // `nowMs` is the event's time: a secret request past its expiry no longer counts as pending
    // input from then on, also when its expiry was never recorded.
    const recomputeThreadShellSummary = Effect.fn("recomputeThreadShellSummary")(function* (
      threadId: ThreadId,
      nowMs?: number,
    ) {
      const perfEnabled = isServerPerfProfileEnabled();
      const startedAtMs = perfEnabled ? Date.now() : 0;
      const existingRow = yield* projectionThreadRepository.getById({
        threadId,
      });
      if (Option.isNone(existingRow)) {
        return;
      }

      const [messages, proposedPlans, activities, pendingApprovals] = yield* Effect.all([
        projectionThreadMessageRepository.listByThreadId({ threadId }),
        projectionThreadProposedPlanRepository.listByThreadId({ threadId }),
        projectionThreadActivityRepository.listByThreadId({ threadId }),
        projectionPendingApprovalRepository.listByThreadId({ threadId }),
      ]);

      const latestUserMessageAt =
        messages
          .filter((message) =>
            countsTowardUserRecency(threadId, { role: message.role, id: message.messageId }),
          )
          .map((message) => message.createdAt)
          .toSorted()
          .at(-1) ?? null;

      const pendingApprovalCount = pendingApprovals.filter(
        (approval) => approval.status === "pending",
      ).length;
      const pendingUserInputCount = derivePendingThreadRequestState(
        activities,
        nowMs,
      ).pendingUserInputCount;
      const hasActionableProposedPlan = deriveHasActionableProposedPlan({
        latestTurnId: existingRow.value.latestTurnId,
        proposedPlans,
      });

      yield* projectionThreadRepository.upsert({
        ...existingRow.value,
        latestUserMessageAt,
        pendingApprovalCount,
        pendingUserInputCount,
        hasActionableProposedPlan: hasActionableProposedPlan ? 1 : 0,
      });
      if (perfEnabled) {
        const totalRows =
          messages.length + proposedPlans.length + activities.length + pendingApprovals.length;
        yield* Effect.sync(() =>
          recordServerPerf(
            `server.orchestration.projection.threadShellSummary.rows.${bucketCount(totalRows)}.messages.${bucketCount(messages.length)}`,
            {
              count: 1,
              durationMs: Math.max(0, Date.now() - startedAtMs),
            },
          ),
        );
      }
    });

    const applyThreadsProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadsProjection",
    )(function* (event, attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionThreadRepository.upsert({
            threadId: event.payload.threadId,
            projectId: event.payload.projectId,
            title: event.payload.title,
            modelSelection: event.payload.modelSelection,
            runtimeMode: event.payload.runtimeMode,
            interactionMode: event.payload.interactionMode,
            tokenMode: event.payload.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
            branch: event.payload.branch,
            worktreePath: event.payload.worktreePath,
            worktreeId: null,
            manualStatusBucket: null,
            manualPosition: 0,
            latestTurnId: null,
            goal: null,
            createdAt: event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            latestUserMessageAt: null,
            pendingApprovalCount: 0,
            pendingUserInputCount: 0,
            hasActionableProposedPlan: 0,
            usageLimit: null,
            toolOverrides: event.payload.toolOverrides ?? null,
            deletedAt: null,
            trashedAt: null,
            // Always written so re-creating a soft-deleted id resets lineage.
            ...projectionLineageColumns(event.payload.lineage),
          });
          // Recreating a soft-deleted id starts a new record; ordinary upserts preserve its group.
          yield* projectionThreadRepository.setWorkGroup({
            threadId: event.payload.threadId,
            workGroup: null,
          });
          yield* projectionThreadRepository.setTemporary({
            threadId: event.payload.threadId,
            temporary: null,
          });
          yield* projectionThreadRepository.setBotMembership({
            threadId: event.payload.threadId,
            withBot: null,
          });
          return;

        case "thread.usage-limit-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            usageLimit: event.payload.usageLimit,
            updatedAt: event.payload.usageLimit.updatedAt,
          });
          return;
        }

        case "thread.usage-limit-cleared": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          // A clear for an older limit must not drop a newer one.
          if (
            Option.isNone(existingRow) ||
            existingRow.value.usageLimit?.limitId !== event.payload.limitId
          ) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            usageLimit: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.archived": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            archivedAt: event.payload.archivedAt,
            settleWhenIdleAt: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.unarchived": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            archivedAt: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.snoozed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            settledOverride: "active",
            settledAt: null,
            settleWhenIdleAt: null,
            snoozedUntil: event.payload.snoozedUntil,
            snoozedAt: event.payload.snoozedAt,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.unsnoozed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            settledOverride: "active",
            settledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
            updatedAt: event.payload.updatedAt,
            ...event.payload.restoredSidebarState,
          });
          return;
        }

        case "thread.settled": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            settledOverride: "settled",
            snoozedUntil: null,
            snoozedAt: null,
            settleWhenIdleAt: null,
            settledAt: event.payload.settledAt,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.settle-deferred": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            settleWhenIdleAt: event.payload.settleWhenIdleAt,
            snoozedUntil: null,
            snoozedAt: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.hidden":
        case "thread.unhidden": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            hiddenAt: event.type === "thread.hidden" ? event.payload.hiddenAt : null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.tags-updated": {
          yield* projectionThreadRepository.setTags({
            threadId: event.payload.threadId,
            tags: event.payload.tags,
          });
          return;
        }

        case "thread.work-group-updated": {
          yield* projectionThreadRepository.setWorkGroup({
            threadId: event.payload.threadId,
            workGroup: event.payload.workGroup,
          });
          return;
        }

        case "thread.temporary-updated": {
          yield* projectionThreadRepository.setTemporary({
            threadId: event.payload.threadId,
            temporary: event.payload.temporary,
          });
          return;
        }

        case "thread.bot-membership-updated": {
          yield* projectionThreadRepository.setBotMembership({
            threadId: event.payload.threadId,
            withBot: event.payload.withBot,
          });
          return;
        }

        case "thread.unsettled": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            settledOverride: event.payload.reason === "user" ? "active" : null,
            settledAt: null,
            settleWhenIdleAt: null,
            updatedAt: event.payload.updatedAt,
            ...event.payload.restoredSidebarState,
          });
          return;
        }

        case "thread.meta-updated": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
            ...(event.payload.modelSelection !== undefined
              ? { modelSelection: event.payload.modelSelection }
              : {}),
            ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
            ...(event.payload.worktreePath !== undefined
              ? { worktreePath: event.payload.worktreePath }
              : {}),
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.project-moved": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            projectId: event.payload.projectId,
            worktreePath: null,
            worktreeId: null,
            branch: null,
            updatedAt: event.payload.movedAt,
          });
          return;
        }

        case "thread.runtime-mode-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            runtimeMode: event.payload.runtimeMode,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.interaction-mode-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            interactionMode: event.payload.interactionMode,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.token-mode-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            tokenMode: event.payload.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.tool-overrides-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const switches = event.payload.toolOverrides;
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            toolOverrides:
              Object.keys(switches.mcpServers ?? {}).length +
                Object.keys(switches.skills ?? {}).length ===
              0
                ? null
                : switches,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.goal-updated": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            goal: event.payload.goal,
            updatedAt: event.payload.goal.updatedAt,
          });
          return;
        }

        case "thread.goal-cleared": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            goal: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.deleted": {
          // During replay the files on disk may already belong to a later
          // incarnation of this client-generated id. Only an unsuperseded
          // deletion is allowed to remove them.
          const recreatedLater = yield* eventStore.hasEventAfter({
            aggregateKind: "thread",
            aggregateId: event.payload.threadId,
            type: "thread.created",
            sequenceExclusive: event.sequence,
          });
          if (!recreatedLater) {
            attachmentSideEffects.deletedThreadIds.add(event.payload.threadId);
          }
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            deletedAt: event.payload.deletedAt,
            trashedAt: null,
            updatedAt: event.payload.deletedAt,
          });
          return;
        }

        // Trash hides the thread exactly like a deletion (`deleted_at`), so every live
        // view, recovery sweep and statistic keeps excluding it, but nothing is removed:
        // attachments, terminal history and messages stay until permanent deletion.
        case "thread.trashed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            deletedAt: event.payload.trashedAt,
            trashedAt: event.payload.trashedAt,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.untrashed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            deletedAt: null,
            trashedAt: null,
            updatedAt: event.payload.updatedAt,
          });
          return;
        }

        case "thread.message-sent": {
          // Replies (streamed deltas included), system messages and a fork's inherited prompts
          // change only updated_at. Only the thread's own prompts move latest_user_message_at.
          if (
            !countsTowardUserRecency(event.payload.threadId, {
              role: event.payload.role,
              id: event.payload.messageId,
            })
          ) {
            yield* projectionThreadRepository.touch({
              threadId: event.payload.threadId,
              updatedAt: event.occurredAt,
              pendingApprovalDelta: 0,
              pendingUserInputDelta: 0,
            });
            return;
          }
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...applyThreadShellSummaryTransition(existingRow.value, {
              latestUserMessageAt: event.payload.createdAt,
            }),
            updatedAt: event.occurredAt,
          });
          return;
        }

        case "thread.proposed-plan-upserted": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const hasActionableProposedPlan =
            yield* projectionThreadProposedPlanRepository.hasActionableForThread({
              threadId: event.payload.threadId,
              latestTurnId: existingRow.value.latestTurnId,
            });
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...applyThreadShellSummaryTransition(existingRow.value, {
              hasActionableProposedPlan,
            }),
            updatedAt: event.occurredAt,
          });
          return;
        }

        // The most frequent thread events. They change only updated_at and the pending counters
        // (the deltas the pending-approval and activity projectors computed for this event), so
        // they write those columns alone, and nothing when the row already holds them.
        case "thread.activity-appended":
        case "thread.approval-response-requested": {
          yield* projectionThreadRepository.touch({
            threadId: event.payload.threadId,
            updatedAt: event.occurredAt,
            pendingApprovalDelta: attachmentSideEffects.pendingApprovalDelta,
            pendingUserInputDelta: attachmentSideEffects.pendingUserInputDelta,
          });
          // A secret or user action request opens or closes: rare, so the pending count is
          // recounted from the thread's activities (`derivePendingThreadRequestState` counts it
          // as user input).
          if (
            event.type === "thread.activity-appended" &&
            (event.payload.activity.kind === SECRET_REQUESTED_ACTIVITY_KIND ||
              event.payload.activity.kind === SECRET_RESOLVED_ACTIVITY_KIND ||
              event.payload.activity.kind === USER_ACTION_REQUESTED_ACTIVITY_KIND ||
              event.payload.activity.kind === USER_ACTION_RESOLVED_ACTIVITY_KIND)
          ) {
            yield* recomputeThreadShellSummary(
              event.payload.threadId,
              Date.parse(event.occurredAt),
            );
          }
          return;
        }

        case "thread.user-input-response-requested": {
          yield* projectionThreadRepository.touch({
            threadId: event.payload.threadId,
            updatedAt: event.occurredAt,
            pendingApprovalDelta: 0,
            pendingUserInputDelta: 0,
          });
          return;
        }

        case "thread.session-set": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const latestTurnId = event.payload.session.activeTurnId ?? existingRow.value.latestTurnId;
          const hasActionableProposedPlan =
            yield* projectionThreadProposedPlanRepository.hasActionableForThread({
              threadId: event.payload.threadId,
              latestTurnId,
            });
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...applyThreadShellSummaryTransition(existingRow.value, {
              hasActionableProposedPlan,
            }),
            latestTurnId,
            updatedAt: event.occurredAt,
          });
          return;
        }

        case "thread.turn-interrupt-requested": {
          if (event.payload.turnId === undefined) {
            return;
          }
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          // Keep the interrupted turn as the durable latest turn so reconnecting
          // clients can settle transcript-only subagents instead of resurrecting
          // them as live.
          const hasActionableProposedPlan =
            yield* projectionThreadProposedPlanRepository.hasActionableForThread({
              threadId: event.payload.threadId,
              latestTurnId: event.payload.turnId,
            });
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...applyThreadShellSummaryTransition(existingRow.value, {
              hasActionableProposedPlan,
            }),
            latestTurnId: event.payload.turnId,
            updatedAt: event.occurredAt,
          });
          return;
        }

        case "thread.turn-diff-completed": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }
          const hasActionableProposedPlan =
            yield* projectionThreadProposedPlanRepository.hasActionableForThread({
              threadId: event.payload.threadId,
              latestTurnId: event.payload.turnId,
            });
          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            ...applyThreadShellSummaryTransition(existingRow.value, {
              hasActionableProposedPlan,
            }),
            latestTurnId: event.payload.turnId,
            updatedAt: event.occurredAt,
          });
          return;
        }

        case "thread.reverted": {
          const existingRow = yield* projectionThreadRepository.getById({
            threadId: event.payload.threadId,
          });
          if (Option.isNone(existingRow)) {
            return;
          }

          const retainedTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          let latestTurnId: ProjectionTurn["turnId"] = null;
          let latestCheckpointTurnCount = -1;
          for (let index = 0; index < retainedTurns.length; index += 1) {
            const turn = retainedTurns[index];
            if (
              !turn ||
              turn.turnId === null ||
              turn.checkpointTurnCount === null ||
              turn.checkpointTurnCount > event.payload.turnCount
            ) {
              continue;
            }
            if (turn.checkpointTurnCount > latestCheckpointTurnCount) {
              latestCheckpointTurnCount = turn.checkpointTurnCount;
              latestTurnId = turn.turnId;
            }
          }

          yield* projectionThreadRepository.upsert({
            ...existingRow.value,
            latestTurnId,
            updatedAt: event.occurredAt,
          });
          yield* recomputeThreadShellSummary(event.payload.threadId, Date.parse(event.occurredAt));
          return;
        }

        default:
          return;
      }
    });

    const applyWorktreesProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyWorktreesProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "worktree.created":
          yield* projectionWorktreeRepository.upsert({
            worktreeId: event.payload.worktreeId,
            projectId: event.payload.projectId,
            title: null,
            branch: event.payload.branch,
            worktreePath: event.payload.worktreePath,
            origin: event.payload.origin,
            prNumber: event.payload.prNumber,
            issueNumber: event.payload.issueNumber,
            prTitle: event.payload.prTitle,
            issueTitle: event.payload.issueTitle,
            prState: null,
            prIsDraft: null,
            prTerminalAt: null,
            pullRequests: projectCreatedWorktreePullRequests(event.payload),
            issueState: null,
            workItemProvider: event.payload.workItemProvider ?? null,
            workItemKey: event.payload.workItemKey ?? null,
            workItemTitle: event.payload.workItemTitle ?? null,
            workItemState: event.payload.workItemState ?? null,
            workItemStateName: event.payload.workItemStateName ?? null,
            workItemUrl: event.payload.workItemUrl ?? null,
            createdAt: event.payload.createdAt,
            updatedAt: event.payload.updatedAt,
            archivedAt: null,
            manualPosition: 0,
          });
          return;

        case "worktree.archived":
          yield* projectionWorktreeRepository.markArchived({
            worktreeId: event.payload.worktreeId,
            archivedAt: event.payload.archivedAt,
          });
          return;

        case "worktree.metaUpdated": {
          const existing = yield* projectionWorktreeRepository.getById({
            worktreeId: event.payload.worktreeId,
          });
          if (Option.isSome(existing)) {
            yield* projectionWorktreeRepository.upsert({
              ...existing.value,
              ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
              ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
              updatedAt: event.payload.changedAt,
            });
          }
          return;
        }

        case "worktree.sourceControlStateUpdated": {
          const existing = yield* projectionWorktreeRepository.getById({
            worktreeId: event.payload.worktreeId,
          });
          if (Option.isSome(existing)) {
            yield* projectionWorktreeRepository.upsert({
              ...existing.value,
              ...projectWorktreeSourceControlState(existing.value, event.payload),
            });
          }
          return;
        }

        case "worktree.restored":
          yield* projectionWorktreeRepository.markRestored({
            worktreeId: event.payload.worktreeId,
            restoredAt: event.payload.restoredAt,
          });
          if (event.payload.worktreePath !== undefined) {
            const existing = yield* projectionWorktreeRepository.getById({
              worktreeId: event.payload.worktreeId,
            });
            if (Option.isSome(existing)) {
              yield* projectionWorktreeRepository.upsert({
                ...existing.value,
                worktreePath: event.payload.worktreePath,
                archivedAt: null,
                updatedAt: event.payload.restoredAt,
              });
            }
          }
          return;

        case "worktree.checkoutRemoved": {
          const existing = yield* projectionWorktreeRepository.getById({
            worktreeId: event.payload.worktreeId,
          });
          if (Option.isSome(existing)) {
            yield* projectionWorktreeRepository.upsert({
              ...existing.value,
              checkoutRemovedAt: event.payload.removedAt,
              checkoutRemovalReason: event.payload.reason,
              updatedAt: event.payload.removedAt,
            });
          }
          return;
        }

        case "worktree.relocated": {
          const payload = event.payload;
          const existing = yield* projectionWorktreeRepository.getById({
            worktreeId: payload.worktreeId,
          });
          if (Option.isSome(existing))
            yield* projectionWorktreeRepository.upsert({
              ...existing.value,
              worktreePath: payload.destinationPath,
              updatedAt: payload.relocatedAt,
            });
          // All current references, including archived conversations and recoverable Trash.
          // Historical messages/events/checkpoints deliberately retain their original paths.
          yield* sql`UPDATE projection_threads SET worktree_path = ${payload.destinationPath}
            WHERE project_id = ${payload.projectId} AND (worktree_id = ${payload.worktreeId} OR worktree_path = ${payload.sourcePath})`.pipe(
            Effect.mapError(toPersistenceSqlError("relocateThreadCheckouts")),
          );
          yield* sql`UPDATE storage_owned_entries SET path = ${payload.destinationPath},
            identity_json = COALESCE((SELECT destination_identity_json FROM managed_worktree_relocations WHERE worktree_id = ${payload.worktreeId}), identity_json)
            WHERE path = ${payload.sourcePath} AND state = 'owned'`.pipe(
            Effect.mapError(toPersistenceSqlError("relocateCheckoutOwnership")),
          );
          yield* sql`UPDATE managed_worktree_relocations SET state = 'complete', last_error = NULL
            WHERE worktree_id = ${payload.worktreeId} AND source_path = ${payload.sourcePath}
              AND destination_path = ${payload.destinationPath} AND state = 'moved'`.pipe(
            Effect.mapError(toPersistenceSqlError("completeCheckoutRelocation")),
          );
          return;
        }

        case "worktree.checkoutRestored": {
          const existing = yield* projectionWorktreeRepository.getById({
            worktreeId: event.payload.worktreeId,
          });
          if (Option.isSome(existing)) {
            yield* projectionWorktreeRepository.upsert({
              ...existing.value,
              worktreePath: event.payload.worktreePath,
              checkoutRemovedAt: null,
              checkoutRemovalReason: null,
              updatedAt: event.payload.restoredAt,
            });
          }
          return;
        }

        case "worktree.deleted":
          yield* projectionWorktreeRepository.deleteById({
            worktreeId: event.payload.worktreeId,
          });
          return;

        case "thread.attachedToWorktree":
          yield* projectionThreadRepository.attachToWorktree({
            threadId: event.payload.threadId,
            worktreeId: event.payload.worktreeId,
          });
          return;

        case "thread.statusBucketOverridden":
          yield* projectionThreadRepository.setManualBucket({
            threadId: event.payload.threadId,
            bucket: event.payload.bucket,
          });
          return;

        case "thread.manualPositionSet":
          yield* projectionThreadRepository.setManualPosition({
            threadId: event.payload.threadId,
            position: event.payload.position,
          });
          return;

        case "worktree.manualPositionSet":
          yield* projectionWorktreeRepository.setManualPosition({
            worktreeId: event.payload.worktreeId,
            position: event.payload.position,
          });
          return;

        default:
          return;
      }
    });

    /** A thread's queued follow-ups (a revert keeps their attachments); none without a queue. */
    const readQueuedEntries = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const any = yield* sql`SELECT 1 FROM projection_thread_queue_entries
          WHERE thread_id = ${threadId} LIMIT 1`;
        if (any.length === 0) return [];
        const projection = yield* loadFollowUpQueueProjection;
        const queues = yield* projection.readFollowUpQueues(sql, threadId);
        return queues.get(threadId)?.entries ?? [];
      }).pipe(Effect.mapError(toPersistenceSqlError("ProjectionPipeline.readQueuedEntries:query")));

    const applyThreadMessagesProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadMessagesProjection",
    )(function* (event, attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionThreadMessageRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;

        case "thread.message-sent": {
          const attachments =
            event.payload.attachments !== undefined
              ? yield* materializeAttachmentsForProjection({
                  attachments: event.payload.attachments,
                })
              : undefined;
          yield* projectionThreadMessageRepository.applyEvent(
            {
              messageId: event.payload.messageId,
              threadId: event.payload.threadId,
              turnId: event.payload.turnId,
              role: event.payload.role,
              text: event.payload.text,
              ...(attachments !== undefined ? { attachments: [...attachments] } : {}),
              ...(event.payload.dispatchMode !== undefined
                ? { dispatchMode: event.payload.dispatchMode }
                : {}),
              ...(event.payload.modelSelection !== undefined
                ? { modelSelection: event.payload.modelSelection }
                : {}),
              isStreaming: event.payload.streaming,
              createdAt: event.payload.createdAt,
              updatedAt: event.payload.updatedAt,
            },
            event.sequence,
          );
          return;
        }

        case "thread.reverted": {
          const existingRows = yield* projectionThreadMessageRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }

          const existingTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          const keptRows = retainProjectionMessagesAfterRevert(
            event.payload.threadId,
            existingRows,
            existingTurns,
            event.payload.turnCount,
          );
          if (keptRows.length === existingRows.length) {
            return;
          }

          yield* projectionThreadMessageRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          // Retained bodies are compacted with a fence against pre-revert deltas.
          yield* Effect.forEach(
            keptRows,
            (row) =>
              projectionThreadMessageRepository.upsert(row, { eventSequence: event.sequence }),
            {
              concurrency: 1,
            },
          ).pipe(Effect.asVoid);
          // Queued follow-ups keep their attachments too: they are sent after the revert.
          const queued = yield* readQueuedEntries(event.payload.threadId);
          attachmentSideEffects.prunedThreadRelativePaths.set(
            event.payload.threadId,
            collectThreadAttachmentRelativePaths(event.payload.threadId, [...keptRows, ...queued]),
          );
          return;
        }

        default:
          return;
      }
    });

    const applyThreadProposedPlansProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadProposedPlansProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionThreadProposedPlanRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;

        case "thread.proposed-plan-upserted":
          yield* projectionThreadProposedPlanRepository.upsert({
            planId: event.payload.proposedPlan.id,
            threadId: event.payload.threadId,
            turnId: event.payload.proposedPlan.turnId,
            planMarkdown: event.payload.proposedPlan.planMarkdown,
            implementedAt: event.payload.proposedPlan.implementedAt,
            implementationThreadId: event.payload.proposedPlan.implementationThreadId,
            createdAt: event.payload.proposedPlan.createdAt,
            updatedAt: event.payload.proposedPlan.updatedAt,
          });
          return;

        case "thread.reverted": {
          const existingRows = yield* projectionThreadProposedPlanRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }

          const existingTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          const keptRows = retainProjectionProposedPlansAfterRevert(
            event.payload.threadId,
            existingRows,
            existingTurns,
            event.payload.turnCount,
          );
          if (keptRows.length === existingRows.length) {
            return;
          }

          yield* projectionThreadProposedPlanRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(keptRows, projectionThreadProposedPlanRepository.upsert, {
            concurrency: 1,
          }).pipe(Effect.asVoid);
          return;
        }

        default:
          return;
      }
    });

    const applyThreadActivitiesProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadActivitiesProjection",
    )(function* (event, attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionThreadActivityRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* projectionThreadUserInputRequestRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;

        case "thread.user-input-response-requested": {
          const row = yield* projectionThreadUserInputRequestRepository.getByRequestId({
            threadId: event.payload.threadId,
            requestId: event.payload.requestId,
          });
          if (
            Option.isSome(row) &&
            row.value.isPending &&
            sameApprovalIdentity(row.value.userInputIdentity, event.payload.userInputIdentity)
          ) {
            yield* projectionThreadUserInputRequestRepository.upsert({
              ...row.value,
              responseState: "submitting",
              ...(event.commandId ? { responseAttemptId: event.commandId } : {}),
              updatedAt: event.occurredAt,
            });
          }
          return;
        }

        case "thread.activity-appended": {
          const activityPayload = readUserInputActivityPayload(event.payload.activity);
          const requestId = activityRequestId(activityPayload);
          const kind = event.payload.activity.kind;
          if (requestId !== null && activityPayload !== undefined) {
            const existing = yield* projectionThreadUserInputRequestRepository.getByRequestId({
              threadId: event.payload.threadId,
              requestId,
            });
            const row = Option.getOrUndefined(existing);
            const identity = Schema.is(ApprovalResponseIdentity)(activityPayload?.userInputIdentity)
              ? activityPayload.userInputIdentity
              : undefined;
            const responseState = Schema.is(ApprovalResponseState)(activityPayload?.responseState)
              ? activityPayload.responseState
              : undefined;
            const wasPending = row?.isPending ?? false;
            if (kind === "user-input.requested") {
              if (row && sameApprovalIdentity(row.userInputIdentity, identity)) return;
              const reused =
                row?.userInputIdentity?.runtimeSessionId === identity?.runtimeSessionId &&
                row !== undefined;
              if (wasPending && reused) return;
              yield* projectionThreadUserInputRequestRepository.upsert({
                requestId,
                threadId: event.payload.threadId,
                isPending: true,
                nonBlocking: activityPayload?.nonBlocking === true,
                updatedAt: event.payload.activity.createdAt,
                ...(identity ? { userInputIdentity: identity } : {}),
                settlementRequiresIdentity: reused,
              });
              attachmentSideEffects.pendingUserInputDelta += pendingStateDelta(
                wasPending && !row?.nonBlocking,
                activityPayload?.nonBlocking !== true,
              );
            } else if (kind !== "user-input.response.submitted" && row) {
              if (!wasPending) return;
              if (identity && !sameApprovalIdentity(row.userInputIdentity, identity)) return;
              if (
                activityPayload.responseAttemptId !== undefined &&
                row.responseAttemptId !== activityPayload.responseAttemptId
              )
                return;
              if (
                kind === "user-input.resolved" &&
                (row.userInputIdentity?.runtimeSessionId !== activityPayload.runtimeSessionId ||
                  (row.settlementRequiresIdentity && !identity))
              )
                return;
              if (
                kind === "provider.user-input.respond.failed" &&
                row.userInputIdentity &&
                (!sameApprovalIdentity(row.userInputIdentity, identity) ||
                  row.responseAttemptId !== activityPayload.responseAttemptId)
              )
                return;
              const terminal =
                kind === "user-input.resolved" ||
                responseState === "invalidated" ||
                userInputActivityPendingState({
                  kind,
                  detail: activityPayload.detail ?? null,
                }) === false;
              yield* projectionThreadUserInputRequestRepository.upsert({
                ...row,
                isPending: !terminal,
                ...(kind === "user-input.resolved"
                  ? { responseState: "settled" as const }
                  : responseState
                    ? { responseState }
                    : {}),
                updatedAt: event.payload.activity.createdAt,
              });
              attachmentSideEffects.pendingUserInputDelta += pendingStateDelta(
                wasPending && !row.nonBlocking,
                !terminal && !row.nonBlocking,
              );
            }
          }
          yield* projectionThreadActivityRepository.upsert({
            activityId: event.payload.activity.id,
            threadId: event.payload.threadId,
            turnId: event.payload.activity.turnId,
            tone: event.payload.activity.tone,
            kind: event.payload.activity.kind,
            summary: event.payload.activity.summary,
            payload: event.payload.activity.payload,
            ...(pendingRequestActivityInOrchestrationOrder(event.payload.activity, event.sequence)
              .sequence !== undefined
              ? {
                  sequence: pendingRequestActivityInOrchestrationOrder(
                    event.payload.activity,
                    event.sequence,
                  ).sequence,
                }
              : {}),
            createdAt: event.payload.activity.createdAt,
          });
          return;
        }

        case "thread.reverted": {
          const existingRows = yield* projectionThreadActivityRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          if (existingRows.length === 0) {
            return;
          }
          const existingTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          const keptRows = retainProjectionActivitiesAfterRevert(
            event.payload.threadId,
            existingRows,
            existingTurns,
            event.payload.turnCount,
          );
          if (keptRows.length === existingRows.length) {
            return;
          }
          yield* projectionThreadActivityRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(keptRows, projectionThreadActivityRepository.upsert, {
            concurrency: 1,
          }).pipe(Effect.asVoid);
          const userInputStates = derivePendingUserInputStatesFromActivities(keptRows);
          yield* projectionThreadUserInputRequestRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          yield* Effect.forEach(
            userInputStates,
            ([requestId, state]) =>
              projectionThreadUserInputRequestRepository.upsert({
                requestId,
                threadId: event.payload.threadId,
                isPending: state.isPending,
                nonBlocking: state.nonBlocking ?? false,
                updatedAt: state.updatedAt,
              }),
            { concurrency: 1, discard: true },
          );
          return;
        }

        default:
          return;
      }
    });

    const applyThreadSessionsProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadSessionsProjection",
    )(function* (event, _attachmentSideEffects) {
      if (event.type === "thread.created") {
        yield* projectionThreadSessionRepository.deleteByThreadId({
          threadId: event.payload.threadId,
        });
        return;
      }
      if (event.type !== "thread.session-set") {
        return;
      }
      yield* projectionThreadSessionRepository.upsert({
        threadId: event.payload.threadId,
        status: event.payload.session.status,
        providerName: event.payload.session.providerName,
        providerInstanceId: event.payload.session.providerInstanceId ?? null,
        runtimeSessionId: event.payload.session.runtimeSessionId ?? null,
        runtimeMode: event.payload.session.runtimeMode,
        tokenMode: event.payload.session.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
        activeTurnId: event.payload.session.activeTurnId,
        lastError: event.payload.session.lastError,
        updatedAt: event.payload.session.updatedAt,
      });
    });

    /**
     * The message a turn is keyed on once `message` is sent in it: the newest
     * message, except that an attachment-only carrier never displaces a reply
     * the turn already has (see `turnReplyMessage`).
     */
    const turnAssistantMessageAfter = (
      turn: ProjectionTurn,
      message: {
        readonly messageId: MessageId;
        readonly text: string;
        readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
        readonly streaming: boolean;
      },
    ) =>
      Effect.gen(function* () {
        const current = turn.assistantMessageId;
        if (current === null || current === message.messageId || !isAttachmentOnlyMessage(message))
          return message.messageId;
        const reply = yield* projectionThreadMessageRepository.getByMessageId({
          messageId: current,
        });
        return Option.isSome(reply) &&
          reply.value.threadId === turn.threadId &&
          reply.value.turnId === turn.turnId &&
          !isAttachmentOnlyMessage({ ...reply.value, streaming: reply.value.isStreaming })
          ? current
          : message.messageId;
      });

    const applyThreadTurnsProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadTurnsProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionTurnRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;

        case "thread.activity-appended": {
          // A start that ended without a turn (failed, or cancelled by a Stop) never
          // binds its pending row. Keyed by message, so an older outcome never removes
          // a newer pending start, and bound rows are untouched.
          const messageId = turnStartEndedMessageId(event.payload.activity);
          if (messageId !== null) {
            yield* projectionTurnRepository.deletePendingTurnStartByMessage({
              threadId: event.payload.threadId,
              messageId,
            });
          }
          // A fork's provenance: inherited turns that were interrupted or failed in the source
          // keep that outcome. Their rows came from inherited replies (so they read as
          // completed) and only inherited rows are touched, never the fork's own turns.
          for (const outcome of inheritedTurnOutcomes(
            event.payload.threadId,
            event.payload.activity,
          )) {
            const inherited = yield* projectionTurnRepository.getByTurnId({
              threadId: event.payload.threadId,
              turnId: outcome.turnId,
            });
            if (
              Option.isSome(inherited) &&
              isInheritedTurnRow(event.payload.threadId, inherited.value) &&
              inherited.value.state !== outcome.state
            ) {
              yield* projectionTurnRepository.upsertByTurnId({
                ...inherited.value,
                state: outcome.state,
              });
            }
          }
          return;
        }

        case "thread.turn-start-requested": {
          yield* projectionTurnRepository.replacePendingTurnStart({
            threadId: event.payload.threadId,
            messageId: event.payload.messageId,
            sourceProposedPlanThreadId: event.payload.sourceProposedPlan?.threadId ?? null,
            sourceProposedPlanId: event.payload.sourceProposedPlan?.planId ?? null,
            requestedAt: event.payload.createdAt,
          });
          return;
        }

        case "thread.session-set": {
          // The decider decided which turn this release ends and how. Apply it to that
          // row only; an unknown turn creates no row.
          const released = event.payload.releasedTurn;
          if (released !== undefined) {
            const releasedRow = yield* projectionTurnRepository.getByTurnId({
              threadId: event.payload.threadId,
              turnId: released.turnId,
            });
            if (Option.isSome(releasedRow)) {
              const outcome = mergeReleasedTurn(releasedRow.value, released);
              yield* projectionTurnRepository.replaceByTurnId({
                previous: releasedRow.value,
                next: { ...releasedRow.value, ...outcome },
              });
              // Record the first explicit release in this same projection transaction, even if a
              // progress message already wrote an identical state. Later messages cannot set it.
              yield* sql`UPDATE projection_turns SET release_json = ${JSON.stringify(outcome)}
                WHERE thread_id = ${event.payload.threadId} AND turn_id = ${released.turnId}
                  AND release_json IS NULL`.pipe(
                Effect.mapError(toPersistenceSqlError("recordTurnRelease")),
              );
            }
          }

          const turnId = event.payload.session.activeTurnId;
          if (turnId === null || event.payload.session.status !== "running") {
            return;
          }

          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId,
          });
          const pendingTurnStart = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
            threadId: event.payload.threadId,
          });
          if (Option.isSome(existingTurn)) {
            const nextState =
              existingTurn.value.state === "completed" || existingTurn.value.state === "error"
                ? existingTurn.value.state
                : "running";
            yield* projectionTurnRepository.replaceByTurnId({
              previous: existingTurn.value,
              next: {
                ...existingTurn.value,
                state: nextState,
                pendingMessageId:
                  existingTurn.value.pendingMessageId ??
                  (Option.isSome(pendingTurnStart) ? pendingTurnStart.value.messageId : null),
                sourceProposedPlanThreadId:
                  existingTurn.value.sourceProposedPlanThreadId ??
                  (Option.isSome(pendingTurnStart)
                    ? pendingTurnStart.value.sourceProposedPlanThreadId
                    : null),
                sourceProposedPlanId:
                  existingTurn.value.sourceProposedPlanId ??
                  (Option.isSome(pendingTurnStart)
                    ? pendingTurnStart.value.sourceProposedPlanId
                    : null),
                startedAt:
                  existingTurn.value.startedAt ??
                  (Option.isSome(pendingTurnStart)
                    ? pendingTurnStart.value.requestedAt
                    : event.occurredAt),
                requestedAt:
                  existingTurn.value.requestedAt ??
                  (Option.isSome(pendingTurnStart)
                    ? pendingTurnStart.value.requestedAt
                    : event.occurredAt),
              },
            });
          } else {
            yield* projectionTurnRepository.upsertByTurnId({
              turnId,
              threadId: event.payload.threadId,
              pendingMessageId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.messageId
                : null,
              sourceProposedPlanThreadId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanThreadId
                : null,
              sourceProposedPlanId: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanId
                : null,
              assistantMessageId: null,
              state: "running",
              requestedAt: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.requestedAt
                : event.occurredAt,
              startedAt: Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.requestedAt
                : event.occurredAt,
              completedAt: null,
              checkpointTurnCount: null,
              checkpointRef: null,
              checkpointStatus: null,
              checkpointFiles: [],
            });
          }

          yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
            threadId: event.payload.threadId,
          });
          return;
        }

        case "thread.message-sent": {
          if (event.payload.turnId === null || event.payload.role !== "assistant") {
            return;
          }
          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
          });
          if (Option.isSome(existingTurn)) {
            // Every streamed delta of a reply lands here; after the first binds the reply, the
            // row is unchanged until the reply completes, so those deltas write no turn row.
            yield* projectionTurnRepository.replaceByTurnId({
              previous: existingTurn.value,
              next: {
                ...existingTurn.value,
                assistantMessageId: yield* turnAssistantMessageAfter(
                  existingTurn.value,
                  event.payload,
                ),
                state: event.payload.streaming
                  ? existingTurn.value.state
                  : existingTurn.value.state === "interrupted"
                    ? "interrupted"
                    : existingTurn.value.state === "error"
                      ? "error"
                      : "completed",
                // Progress updates complete before the turn does; the turn ends
                // with its latest completed message, not its first.
                completedAt: event.payload.streaming
                  ? existingTurn.value.completedAt
                  : laterIsoTimestamp(existingTurn.value.completedAt, event.payload.updatedAt),
                startedAt: existingTurn.value.startedAt ?? event.payload.createdAt,
                requestedAt: existingTurn.value.requestedAt ?? event.payload.createdAt,
              },
            });
            return;
          }
          yield* projectionTurnRepository.upsertByTurnId({
            turnId: event.payload.turnId,
            threadId: event.payload.threadId,
            pendingMessageId: null,
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: event.payload.messageId,
            state: event.payload.streaming ? "running" : "completed",
            requestedAt: event.payload.createdAt,
            startedAt: event.payload.createdAt,
            completedAt: event.payload.streaming ? null : event.payload.updatedAt,
            checkpointTurnCount: null,
            checkpointRef: null,
            checkpointStatus: null,
            checkpointFiles: [],
          });
          return;
        }

        case "thread.turn-interrupt-requested": {
          if (event.payload.turnId === undefined) {
            return;
          }
          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
          });
          if (Option.isSome(existingTurn)) {
            yield* projectionTurnRepository.replaceByTurnId({
              previous: existingTurn.value,
              next: {
                ...existingTurn.value,
                state: "interrupted",
                completedAt: existingTurn.value.completedAt ?? event.payload.createdAt,
                startedAt: existingTurn.value.startedAt ?? event.payload.createdAt,
                requestedAt: existingTurn.value.requestedAt ?? event.payload.createdAt,
              },
            });
            return;
          }
          yield* projectionTurnRepository.upsertByTurnId({
            turnId: event.payload.turnId,
            threadId: event.payload.threadId,
            pendingMessageId: null,
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: null,
            state: "interrupted",
            requestedAt: event.payload.createdAt,
            startedAt: event.payload.createdAt,
            completedAt: event.payload.createdAt,
            checkpointTurnCount: null,
            checkpointRef: null,
            checkpointStatus: null,
            checkpointFiles: [],
          });
          return;
        }

        case "thread.turn-diff-completed": {
          const existingTurn = yield* projectionTurnRepository.getByTurnId({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
          });
          yield* projectionTurnRepository.clearCheckpointTurnConflict({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
            checkpointTurnCount: event.payload.checkpointTurnCount,
          });

          // A checkpoint never changes an existing turn's state: it only attaches
          // checkpoint fields, and a finished turn keeps the completedAt its release (or
          // final message) recorded. `completed_at` doubles as the checkpoint summary's
          // non-null timestamp for every checkpoint reader, so a null one is filled from
          // the diff even while the turn runs; the release then takes the later time.
          if (Option.isSome(existingTurn)) {
            // The conflict clear above never touches this turn's own row, so `existingTurn`
            // is still what the row holds.
            yield* projectionTurnRepository.replaceByTurnId({
              previous: existingTurn.value,
              next: {
                ...existingTurn.value,
                assistantMessageId: event.payload.assistantMessageId,
                checkpointTurnCount: event.payload.checkpointTurnCount,
                checkpointRef: event.payload.checkpointRef,
                checkpointStatus: event.payload.status,
                checkpointFiles: event.payload.files,
                startedAt: existingTurn.value.startedAt ?? event.payload.completedAt,
                requestedAt: existingTurn.value.requestedAt ?? event.payload.completedAt,
                completedAt: existingTurn.value.completedAt ?? event.payload.completedAt,
              },
            });
            return;
          }
          yield* projectionTurnRepository.upsertByTurnId({
            turnId: event.payload.turnId,
            threadId: event.payload.threadId,
            pendingMessageId: null,
            sourceProposedPlanThreadId: null,
            sourceProposedPlanId: null,
            assistantMessageId: event.payload.assistantMessageId,
            state: checkpointStatusToTurnState(event.payload.status),
            requestedAt: event.payload.completedAt,
            startedAt: event.payload.completedAt,
            completedAt: event.payload.completedAt,
            checkpointTurnCount: event.payload.checkpointTurnCount,
            checkpointRef: event.payload.checkpointRef,
            checkpointStatus: event.payload.status,
            checkpointFiles: event.payload.files,
          });
          return;
        }

        case "thread.reverted": {
          const existingTurns = yield* projectionTurnRepository.listByThreadId({
            threadId: event.payload.threadId,
          });
          // A fork's inherited turns have no checkpoints and predate all of them.
          const keptTurns = existingTurns.filter(
            (turn) =>
              turn.turnId !== null &&
              ((turn.checkpointTurnCount !== null &&
                turn.checkpointTurnCount <= event.payload.turnCount) ||
                isInheritedTurnRow(event.payload.threadId, turn)),
          );
          // Preserve the retained rows in place, including the release evidence that only
          // session-set writes. The turn list never contains a null id.
          const keptIds = keptTurns.map((turn) => turn.turnId);
          yield* sql`DELETE FROM projection_turns WHERE thread_id = ${event.payload.threadId}
            AND (turn_id IS NULL OR turn_id NOT IN (SELECT value FROM json_each(${JSON.stringify(keptIds)})))`.pipe(
            Effect.mapError(toPersistenceSqlError("revertProjectionTurns")),
          );
          return;
        }

        default:
          return;
      }
    });

    const applyCheckpointsProjection: ProjectorDefinition["apply"] = () => Effect.void;

    const applyPendingApprovalsProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyPendingApprovalsProjection",
    )(function* (event, attachmentSideEffects) {
      switch (event.type) {
        case "thread.created":
          yield* projectionPendingApprovalRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;

        case "thread.activity-appended": {
          // Only approval activities change a pending-approval row; others that happen to
          // carry a requestId (questions, secrets) keep their own accounting.
          if (!isApprovalActivity(event.payload.activity)) {
            return;
          }
          const activityPayload: ActivityPayloadView<ApprovalActivityPayload> =
            readApprovalActivityPayload(event.payload.activity) ?? {};
          const requestId = activityRequestId(activityPayload) ?? event.metadata.requestId ?? null;
          if (requestId === null) {
            return;
          }
          const existingRow = yield* projectionPendingApprovalRepository.getByRequestId({
            threadId: event.payload.threadId,
            requestId,
          });
          const identity = Schema.is(ApprovalResponseIdentity)(activityPayload.approvalIdentity)
            ? activityPayload.approvalIdentity
            : undefined;
          const responseState = Schema.is(ApprovalResponseState)(activityPayload.responseState)
            ? activityPayload.responseState
            : undefined;
          if (
            event.payload.activity.kind === "approval.resolved" &&
            Option.isSome(existingRow) &&
            existingRow.value.approvalIdentity?.runtimeSessionId !==
              activityPayload.runtimeSessionId
          )
            return;
          if (
            event.payload.activity.kind === "provider.approval.respond.failed" &&
            responseState !== undefined
          ) {
            if (
              Option.isNone(existingRow) ||
              !matchesApprovalAttempt(
                existingRow.value,
                identity,
                activityPayload.responseAttemptId,
              )
            )
              return;
            // Settlement wins over any delayed failure from the same attempt.
            if (existingRow.value.status === "resolved") return;
            const invalidated = responseState === "invalidated";
            if (invalidated) attachmentSideEffects.pendingApprovalDelta -= 1;
            yield* projectionPendingApprovalRepository.upsert({
              ...existingRow.value,
              responseState,
              decision: invalidated ? null : existingRow.value.decision,
              status: invalidated ? "resolved" : "pending",
              resolvedAt: invalidated ? event.payload.activity.createdAt : null,
            });
            return;
          }
          if (event.payload.activity.kind === "approval.resolved") {
            if (Option.isSome(existingRow)) {
              if (existingRow.value.status === "resolved") return;
              if (
                identity !== undefined &&
                !sameApprovalIdentity(existingRow.value.approvalIdentity, identity)
              )
                return;
              if (existingRow.value.settlementRequiresIdentity && identity === undefined) return;
              if (
                activityPayload.responseAttemptId !== undefined &&
                existingRow.value.responseAttemptId !== activityPayload.responseAttemptId
              )
                return;
            }
            attachmentSideEffects.pendingApprovalDelta += pendingStateDelta(
              Option.isSome(existingRow) && existingRow.value.status === "pending",
              false,
            );
            const resolvedDecisionRaw = activityPayload.decision;
            const resolvedDecision =
              resolvedDecisionRaw === "accept" ||
              resolvedDecisionRaw === "acceptForSession" ||
              resolvedDecisionRaw === "decline" ||
              resolvedDecisionRaw === "cancel"
                ? resolvedDecisionRaw
                : null;
            yield* projectionPendingApprovalRepository.upsert({
              ...(Option.isSome(existingRow) ? existingRow.value : {}),
              responseState: "settled",
              requestId,
              threadId: Option.isSome(existingRow)
                ? existingRow.value.threadId
                : event.payload.threadId,
              turnId: Option.isSome(existingRow)
                ? existingRow.value.turnId
                : event.payload.activity.turnId,
              status: "resolved",
              decision: resolvedDecision,
              createdAt: Option.isSome(existingRow)
                ? existingRow.value.createdAt
                : event.payload.activity.createdAt,
              resolvedAt: event.payload.activity.createdAt,
            });
            return;
          }
          if (event.payload.activity.kind === "provider.approval.respond.failed") {
            if (Option.isSome(existingRow) && existingRow.value.responseAttemptId) return;
            const detail = activityPayload.detail?.toLowerCase() ?? null;
            if (isStalePendingApprovalFailureDetail(detail)) {
              if (Option.isNone(existingRow)) {
                return;
              }
              if (existingRow.value.status === "resolved") {
                return;
              }
              attachmentSideEffects.pendingApprovalDelta -= 1;
              yield* projectionPendingApprovalRepository.upsert({
                requestId,
                threadId: existingRow.value.threadId,
                turnId: existingRow.value.turnId,
                status: "resolved",
                decision: null,
                createdAt: existingRow.value.createdAt,
                resolvedAt: event.payload.activity.createdAt,
              });
              return;
            }
            return;
          }
          // Only approval-requested activities should create pending-approval
          // rows.  Other activity kinds that happen to carry a requestId
          // (e.g. user-input.requested / user-input.resolved) must not
          // pollute this projection — they have their own accounting via
          // derivePendingThreadRequestState.
          if (event.payload.activity.kind !== "approval.requested") {
            return;
          }
          if (
            Option.isSome(existingRow) &&
            sameApprovalIdentity(existingRow.value.approvalIdentity, identity)
          )
            return;
          // A new callback may reuse a provider-local id, but an unqualified late
          // provider settlement can no longer identify that callback unambiguously.
          const reusedInRuntime =
            Option.isSome(existingRow) &&
            existingRow.value.approvalIdentity?.runtimeSessionId === identity?.runtimeSessionId;
          if (reusedInRuntime && existingRow.value.status === "pending") return;
          attachmentSideEffects.pendingApprovalDelta += pendingStateDelta(
            Option.isSome(existingRow) && existingRow.value.status === "pending",
            true,
          );
          yield* projectionPendingApprovalRepository.upsert({
            ...(identity ? { approvalIdentity: identity } : {}),
            settlementRequiresIdentity: reusedInRuntime,
            requestId,
            threadId: event.payload.threadId,
            turnId: event.payload.activity.turnId,
            status: "pending",
            decision: null,
            createdAt: event.payload.activity.createdAt,
            resolvedAt: null,
          });
          return;
        }

        case "thread.approval-response-requested": {
          const existingRow = yield* projectionPendingApprovalRepository.getByRequestId({
            threadId: event.payload.threadId,
            requestId: event.payload.requestId,
          });
          if (Option.isNone(existingRow)) return;
          yield* projectionPendingApprovalRepository.upsert({
            ...existingRow.value,
            // A durable claim is not provider settlement. Pending counts remain unchanged.
            decision: event.payload.decision,
            ...(event.commandId ? { responseAttemptId: event.commandId } : {}),
            responseState: "submitting",
          });
          return;
        }

        default:
          return;
      }
    });

    const applyThreadPullRequestWatchesProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadPullRequestWatchesProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "thread.pull-request-watch-updated":
          yield* projectionThreadPullRequestWatchRepository.upsert({
            threadId: event.payload.threadId,
            watches: event.payload.watches,
            updatedAt: event.payload.updatedAt,
          });
          return;
        case "thread.deleted":
          yield* projectionThreadPullRequestWatchRepository.deleteByThreadId({
            threadId: event.payload.threadId,
          });
          return;
        default:
          return;
      }
    });

    // The writes load with the first command watch event or permanent delete
    // (`commandWatchProjection.ts`).
    const applyThreadCommandWatchesProjection: ProjectorDefinition["apply"] = (event) =>
      event.type === "thread.command-watch-updated" || event.type === "thread.deleted"
        ? loadCommandWatchProjection.pipe(
            Effect.flatMap((projection) => projection.applyCommandWatchEvent(sql, event)),
            Effect.mapError(toPersistenceSqlError("ProjectionPipeline.commandWatches:write")),
          )
        : Effect.void;

    // Mirrors `projectFollowUpQueueEvent` (the in-memory projector); every write is idempotent.
    // The writes load with the first queue event (`followUpQueueProjection.ts`).
    const applyThreadFollowUpQueuesProjection: ProjectorDefinition["apply"] = Effect.fn(
      "applyThreadFollowUpQueuesProjection",
    )(function* (event, _attachmentSideEffects) {
      switch (event.type) {
        case "thread.queue-entry-added":
        case "thread.queue-entry-edited":
        case "thread.queue-reordered":
        case "thread.queue-entries-removed":
        case "thread.queue-entry-failed":
        case "thread.queue-held":
        case "thread.queue-released": {
          const projection = yield* loadFollowUpQueueProjection;
          yield* projection
            .applyFollowUpQueueEvent(sql, event)
            .pipe(
              Effect.mapError(
                toPersistenceSqlError(
                  "ProjectionPipeline.applyThreadFollowUpQueuesProjection:query",
                ),
              ),
            );
          return;
        }
        case "thread.deleted":
          yield* sql`DELETE FROM projection_thread_queue_entries
            WHERE thread_id = ${event.payload.threadId}`.pipe(
            Effect.andThen(sql`DELETE FROM projection_thread_queue_holds
              WHERE thread_id = ${event.payload.threadId}`),
            Effect.mapError(
              toPersistenceSqlError(
                "ProjectionPipeline.applyThreadFollowUpQueuesProjection:delete",
              ),
            ),
          );
          return;
        default:
          return;
      }
    });

    const projectors: ReadonlyArray<ProjectorDefinition> = [
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.projects,
        apply: applyProjectsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadMessages,
        apply: applyThreadMessagesProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadProposedPlans,
        apply: applyThreadProposedPlansProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadActivities,
        apply: applyThreadActivitiesProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadSessions,
        apply: applyThreadSessionsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadTurns,
        apply: applyThreadTurnsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.checkpoints,
        apply: applyCheckpointsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.pendingApprovals,
        apply: applyPendingApprovalsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threads,
        apply: applyThreadsProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.worktrees,
        apply: applyWorktreesProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadPullRequestWatches,
        apply: applyThreadPullRequestWatchesProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadCommandWatches,
        apply: applyThreadCommandWatchesProjection,
      },
      {
        name: ORCHESTRATION_PROJECTOR_NAMES.threadFollowUpQueues,
        apply: applyThreadFollowUpQueuesProjection,
      },
    ];

    const applyProjectorsForEvent = Effect.fn("applyProjectorsForEvent")(function* (
      event: OrchestrationEvent,
      projectorsToAdvance: ReadonlyArray<ProjectorDefinition>,
      options?: {
        /** Boot replay writes cursors once per batch instead of once per event. */
        readonly advanceCursors?: boolean;
      },
    ) {
      const perfEnabled = isServerPerfProfileEnabled();
      const startedAtMs = perfEnabled ? Date.now() : 0;
      const attachmentSideEffects: ProjectionEventContext = {
        deletedThreadIds: new Set<string>(),
        prunedThreadRelativePaths: new Map<string, Set<string>>(),
        postCommitEffects: [],
        pendingApprovalDelta: 0,
        pendingUserInputDelta: 0,
      };

      const routedProjectorNames = new Set<ProjectorName>(
        ORCHESTRATION_EVENT_PROJECTORS[event.type],
      );
      const relevantProjectors = projectorsToAdvance.filter((projector) =>
        routedProjectorNames.has(projector.name),
      );

      for (const projector of relevantProjectors) {
        const projectorStartedAtMs = perfEnabled ? Date.now() : 0;
        yield* projector.apply(event, attachmentSideEffects);
        if (perfEnabled) {
          yield* Effect.sync(() =>
            recordServerPerf(
              `server.orchestration.projection.projector.${event.type}.${projector.name}`,
              {
                count: 1,
                durationMs: Math.max(0, Date.now() - projectorStartedAtMs),
              },
            ),
          );
        }
      }

      if (options?.advanceCursors !== false) {
        yield* projectionStateRepository.upsertMany(
          projectorsToAdvance.map((projector) => ({
            projector: projector.name,
            lastAppliedSequence: event.sequence,
            updatedAt: event.occurredAt,
          })),
        );
      }

      if (perfEnabled) {
        yield* Effect.sync(() => {
          recordServerPerf(
            `server.orchestration.projection.routing.${event.type}.relevant.${relevantProjectors.length}.skipped.${projectorsToAdvance.length - relevantProjectors.length}`,
            {
              count: 1,
              durationMs: Math.max(0, Date.now() - startedAtMs),
            },
          );
          recordServerPerf(`server.orchestration.projection.cursor-batch.${event.type}`, {
            count: 1,
          });
        });
      }

      const postCommit: Effect.Effect<void> = Effect.all(
        [
          runAttachmentSideEffects(attachmentSideEffects).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ServerConfig, serverConfig),
          ),
          ...attachmentSideEffects.postCommitEffects,
        ],
        { concurrency: 1, discard: true },
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to apply projection post-commit side-effects", {
            sequence: event.sequence,
            eventType: event.type,
            cause,
          }),
        ),
      );
      return postCommit;
    });

    /**
     * Catch lagging projectors up with the event log before the engine hydrates.
     *
     * Only the event types a lagging projector consumes are read (and decoded), events are
     * applied in batches of {@link BOOTSTRAP_REPLAY_BATCH_SIZE} per transaction, and each
     * lagging projector's cursor is written once per batch. A projector added by an upgrade
     * starts at sequence 0, so this used to replay (and decode, and commit) the whole log one
     * event at a time.
     */
    const bootstrapProjectors = Effect.gen(function* () {
      const stateRows = yield* projectionStateRepository.listAll();
      const lastAppliedByProjector = new Map<ProjectorName, number>(
        projectors.map((projector) => [projector.name, 0] as const),
      );
      for (const row of stateRows) {
        if (lastAppliedByProjector.has(row.projector as ProjectorName)) {
          lastAppliedByProjector.set(row.projector as ProjectorName, row.lastAppliedSequence);
        }
      }

      const replayFromSequence = Math.min(...lastAppliedByProjector.values());
      const replayThroughSequence = yield* eventStore.latestSequence;
      if (replayThroughSequence <= replayFromSequence) {
        return;
      }
      const laggingProjectors = projectors.filter(
        (projector) => (lastAppliedByProjector.get(projector.name) ?? 0) < replayThroughSequence,
      );
      const eventTypes = projectorEventTypes(laggingProjectors.map((projector) => projector.name));
      const startedAtMs = Date.now();
      yield* Effect.logInfo("replaying orchestration events into lagging projectors", {
        projectors: laggingProjectors.map((projector) => projector.name),
        fromSequence: replayFromSequence,
        throughSequence: replayThroughSequence,
        eventTypes: eventTypes.length,
      });

      /** Advance every lagging projector's cursor through `sequence`, in the open transaction. */
      const advanceCursors = (sequence: number, occurredAt: string) =>
        Effect.gen(function* () {
          const advanced = laggingProjectors.filter(
            (projector) => (lastAppliedByProjector.get(projector.name) ?? 0) < sequence,
          );
          if (advanced.length === 0) return advanced;
          yield* projectionStateRepository.upsertMany(
            advanced.map((projector) => ({
              projector: projector.name,
              lastAppliedSequence: sequence,
              updatedAt: occurredAt,
            })),
          );
          return advanced;
        });

      let applied = 0;
      let lastProgressLogAtMs = startedAtMs;
      yield* eventStore
        .readThroughSequence(replayFromSequence, replayThroughSequence, { eventTypes })
        .pipe(
          Stream.grouped(BOOTSTRAP_REPLAY_BATCH_SIZE),
          Stream.runForEach((batch) =>
            Effect.gen(function* () {
              const last = batch[batch.length - 1];
              if (last === undefined) return;
              const { postCommits, advanced } = yield* sql.withTransaction(
                Effect.gen(function* () {
                  const postCommits: Array<Effect.Effect<void>> = [];
                  for (const event of batch) {
                    const projectorsToAdvance = laggingProjectors.filter(
                      (projector) =>
                        event.sequence > (lastAppliedByProjector.get(projector.name) ?? 0),
                    );
                    if (projectorsToAdvance.length === 0) continue;
                    postCommits.push(
                      yield* applyProjectorsForEvent(event, projectorsToAdvance, {
                        advanceCursors: false,
                      }),
                    );
                  }
                  const advanced = yield* advanceCursors(last.sequence, last.occurredAt);
                  return { postCommits, advanced } as const;
                }),
              );
              for (const projector of advanced) {
                lastAppliedByProjector.set(projector.name, last.sequence);
              }
              for (const postCommit of postCommits) {
                yield* postCommit;
              }
              applied += batch.length;
              if (Date.now() - lastProgressLogAtMs >= BOOTSTRAP_REPLAY_PROGRESS_LOG_INTERVAL_MS) {
                lastProgressLogAtMs = Date.now();
                yield* Effect.logInfo("orchestration projector replay progress", {
                  throughSequence: last.sequence,
                  targetSequence: replayThroughSequence,
                  appliedEvents: applied,
                });
              }
            }),
          ),
        );

      // Events no lagging projector consumes were never read; the cursors still pass them,
      // stamped like a per-event replay would have been: with the head event's time.
      if (
        laggingProjectors.some(
          (projector) => (lastAppliedByProjector.get(projector.name) ?? 0) < replayThroughSequence,
        )
      ) {
        const head = yield* eventStore.readPage(replayThroughSequence - 1, 1);
        const occurredAt = head.events[0]?.occurredAt ?? new Date().toISOString();
        const advanced = yield* sql.withTransaction(
          advanceCursors(replayThroughSequence, occurredAt),
        );
        for (const projector of advanced) {
          lastAppliedByProjector.set(projector.name, replayThroughSequence);
        }
      }
      yield* Effect.logInfo("orchestration projector replay complete", {
        appliedEvents: applied,
        throughSequence: replayThroughSequence,
        durationMs: Date.now() - startedAtMs,
      });
    });

    const projectEventInTransaction: OrchestrationProjectionPipelineShape["projectEventInTransaction"] =
      (event) =>
        applyProjectorsForEvent(event, projectors).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ServerConfig, serverConfig),
        );

    const projectEvent: OrchestrationProjectionPipelineShape["projectEvent"] = (event) =>
      sql.withTransaction(projectEventInTransaction(event)).pipe(
        Effect.flatMap((postCommit) => postCommit),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ServerConfig, serverConfig),
        Effect.asVoid,
        Effect.catchTag("SqlError", (sqlError) =>
          Effect.fail(toPersistenceSqlError("ProjectionPipeline.projectEvent:query")(sqlError)),
        ),
      );

    const bootstrap: OrchestrationProjectionPipelineShape["bootstrap"] = bootstrapProjectors.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ServerConfig, serverConfig),
      Effect.asVoid,
      Effect.tap(() =>
        Effect.logDebug("orchestration projection pipeline bootstrapped").pipe(
          Effect.annotateLogs({ projectors: projectors.length }),
        ),
      ),
      Effect.catchTag("SqlError", (sqlError) =>
        Effect.fail(toPersistenceSqlError("ProjectionPipeline.bootstrap:query")(sqlError)),
      ),
    );

    return {
      bootstrap,
      projectEvent,
      projectEventInTransaction,
    } satisfies OrchestrationProjectionPipelineShape;
  },
);

export const OrchestrationProjectionPipelineLive = Layer.effect(
  OrchestrationProjectionPipeline,
  makeOrchestrationProjectionPipeline(),
).pipe(
  Layer.provideMerge(ProjectionProjectRepositoryLive),
  Layer.provideMerge(ProjectionThreadRepositoryLive),
  Layer.provideMerge(ProjectionThreadMessageRepositoryLive),
  Layer.provideMerge(ProjectionThreadProposedPlanRepositoryLive),
  Layer.provideMerge(ProjectionThreadActivityRepositoryLive),
  Layer.provideMerge(ProjectionThreadSessionRepositoryLive),
  Layer.provideMerge(ProjectionThreadUserInputRequestRepositoryLive),
  Layer.provideMerge(ProjectionTurnRepositoryLive),
  Layer.provideMerge(ProjectionPendingApprovalRepositoryLive),
  Layer.provideMerge(ProjectionWorktreeRepositoryLive),
  Layer.provideMerge(ProjectionThreadPullRequestWatchRepositoryLive),
  Layer.provideMerge(ProjectionStateRepositoryLive),
);
