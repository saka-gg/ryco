import {
  hasRetiredProjectMemory,
  REMOVED_PROJECT_MEMORY_MESSAGE,
} from "@ryco/shared/retiredFeatures";
import { activityPayloadRecord } from "@ryco/shared/threadActivityPayloads";
import { canSnoozeThread } from "@ryco/shared/threadSnooze";
import { isChatProject, isChatsAutomationScope, projectKindOf } from "@ryco/shared/projectKind";
import {
  CARRIED_FORK_SOURCE_ID_SUFFIX,
  forkContextHandoffPending,
  isCarriedForkSourceThreadId,
  threadFilesActivityId,
  threadFilesArriving,
} from "@ryco/shared/threadFork";
import { applicableUsageLimit } from "@ryco/shared/usageLimit";
import { threadProjectMoveBlocker, threadProjectMoveBlockerMessage } from "@ryco/shared/threadMove";
import { setThreadTag } from "@ryco/shared/threadTags";
import type {
  AgentTokenMode,
  CommandId,
  OrchestrationThread,
  DelegationReturnGuard,
  MessageId,
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationMessage,
  OrchestrationProject,
  OrchestrationReadModel,
  PullRequestWatchEndReason,
  ServerWakeSource,
  ThreadCommandWatchUpdatedPayload,
  ThreadForkCarriedPublicationState,
  ThreadForkCreateCommand,
  ThreadLineage,
  ThreadUsageLimit,
  ThreadId,
  TurnId,
  TurnSteerRejectionReason,
  ThreadTemporary,
} from "@ryco/contracts";
import {
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  ContextHandoffId,
  DEFAULT_AGENT_TOKEN_MODE,
  DEFAULT_PROJECT_KIND,
  EventId,
  NonNegativeInt,
  THREAD_FORKED_ACTIVITY_KIND,
  THREAD_FILES_ARRIVED_ACTIVITY_KIND,
  THREAD_FILES_ARRIVING_ACTIVITY_KIND,
  THREAD_CONTINUED_ELSEWHERE_ACTIVITY_KIND,
  THREAD_MOVED_ACTIVITY_KIND,
  THREAD_TAGS_MAX_PER_THREAD,
  type ThreadMovedActivityPayload,
} from "@ryco/contracts";
import { modelSelectionRequiresContextHandoff } from "@ryco/shared/model";
import { threadSettlementInput } from "./threadSettlementInput.ts";
import {
  applyPullRequestLinkChanges,
  applySourceControlStateToPullRequestLinks,
  currentPullRequestFields,
  initialPullRequestLinks,
  readWorktreePullRequestLinks,
} from "@ryco/shared/worktreePullRequests";
import {
  canFileThreadForSettlement,
  canSettleThread,
  type ThreadSettlementBlocker,
} from "@ryco/shared/threadSettlement";
import { endPullRequestWatches } from "@ryco/shared/pullRequestWatchSummary";
import {
  TURN_STEER_FAILED_ACTIVITY_KIND,
  turnSteerRejectionActivityId,
} from "@ryco/shared/turnSteer";
import { Effect } from "effect";

import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import {
  findProjectById,
  findThreadById,
  isThreadLive,
  isThreadPristine,
  isThreadTrashed,
  listThreadsByProjectId,
  listThreadsByWorktree,
  requireActiveProject,
  requireBranchPrecondition,
  requireTitlePrecondition,
  requireProject,
  requireProjectAbsent,
  requireThread,
  requireThreadHasUserMessage,
  requireThreadArchived,
  requireThreadAbsent,
  requireThreadNotArchived,
  requireThreadIdleForContextHandoff,
  findWorktreeById,
  requireWorktree,
  requireWorktreeNotDeleted,
  threadLifecycleTurnBlocker,
} from "./commandInvariants.ts";
import {
  makeCheckpointRevertActivity,
  requireNoPendingCheckpointRevert,
  requireThreadReadyForCheckpointRevert,
} from "./checkpointRevertPolicy.ts";
import { isUserOriginatedCommandId } from "./commandOrigin.ts";
import { normalizeAgentToolOverrides } from "@ryco/shared/agentTools";
import { loadCommandWatchRules } from "./commandWatchLoader.ts";
import type { FollowUpQueueDraft, FollowUpQueueRules } from "./followUpQueue.ts";
import {
  followUpQueueConcernedBy,
  followUpQueueDraftOccurredAt,
  loadFollowUpQueueRules,
} from "./followUpQueueLoader.ts";
import type { ProjectBotDecision, ProjectBotDraft } from "./projectBot.ts";
import { loadProjectBotRules, projectBotConcernedBy } from "./projectBotLoader.ts";
import { projectEvent } from "./projector.ts";
import {
  pullRequestWatchesAfterUpdate,
  pullRequestWatchesOf,
  pullRequestWatchUpdateBlocker,
} from "./pullRequestWatchUpdates.ts";
import {
  followUpQueueHoldsWake,
  followUpQueueWakeView,
  SERVER_WAKE_QUEUE_FIRST,
  serverWakeCopy,
  serverWakeSource,
} from "./serverWake.ts";
import { threadReferencesPayload } from "./threadReferences.ts";
import {
  DELEGATION_LIMIT_DECIDER_DETAIL,
  delegationPosition,
  delegationTreeTaskCount,
  exceedsDelegationLimits,
} from "./delegationLimits.ts";
import { restartContinuationTargetBlocker } from "./restartContinuationPolicy.ts";
import {
  SUPERSEDED_RUNTIME_SESSION_SET_DETAIL,
  runtimeSessionMismatch,
} from "./runtimeSessionFence.ts";
import {
  isInheritedItemId,
  isUninheritableActivityKind,
  reservedForkItemIdBlocker,
  threadForkedActivityId,
} from "./forkInheritance.ts";
import {
  DELEGATED_THREAD_RELATIONSHIP,
  FORKED_THREAD_RELATIONSHIP,
  resolveChildThreadLineage,
} from "./threadLineage.ts";
import { TURN_FINALIZATION_REASON, resolveReleasedTurn } from "./turnFinalization.ts";
import { latestUserMessage } from "./userMessageOrder.ts";
import { latestCheckpointTurnCount, threadMoveIdleInput } from "./threadProjectMove.ts";
import {
  delegatedTemporary,
  forkedTemporary,
  startedTemporary,
  temporaryDescendants,
} from "./threadTemporary.ts";
import { recordWorkGroup, renameWorkGroup } from "./threadWorkGroup.ts";

const nowIso = () => new Date().toISOString();
const defaultMetadata: Omit<OrchestrationEvent, "sequence" | "type" | "payload"> = {
  eventId: crypto.randomUUID() as OrchestrationEvent["eventId"],
  aggregateKind: "thread",
  aggregateId: "" as OrchestrationEvent["aggregateId"],
  occurredAt: nowIso(),
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
};

function withEventBase(
  input: Pick<OrchestrationCommand, "commandId"> & {
    readonly aggregateKind: OrchestrationEvent["aggregateKind"];
    readonly aggregateId: OrchestrationEvent["aggregateId"];
    readonly occurredAt: string;
    readonly metadata?: OrchestrationEvent["metadata"];
  },
): Omit<OrchestrationEvent, "sequence" | "type" | "payload"> {
  return {
    ...defaultMetadata,
    eventId: crypto.randomUUID() as OrchestrationEvent["eventId"],
    aggregateKind: input.aggregateKind,
    aggregateId: input.aggregateId,
    occurredAt: input.occurredAt,
    commandId: input.commandId,
    correlationId: input.commandId,
    metadata: input.metadata ?? {},
  };
}

type PlannedOrchestrationEvent = Omit<OrchestrationEvent, "sequence">;

const normalizeTokenMode = (mode: AgentTokenMode | undefined): AgentTokenMode =>
  mode ?? DEFAULT_AGENT_TOKEN_MODE;

type ThreadCreateFields = Omit<
  Extract<OrchestrationCommand, { type: "thread.create" }>,
  "type" | "temporary"
>;

/**
 * Shared body of `thread.create` and `thread.delegated.create`. `command` is the
 * original command (used for invariant-error `commandType`); `lineage` is only
 * ever computed by the decider, never taken from input.
 */
/** `fields` with `from`'s tool switches when the command names none of its own. */
function withInheritedToolOverrides<Fields extends ThreadCreateFields>(
  fields: Fields,
  from: Pick<OrchestrationThread, "toolOverrides">,
): Fields {
  return fields.toolOverrides !== undefined || from.toolOverrides === undefined
    ? fields
    : { ...fields, toolOverrides: from.toolOverrides };
}

const decideThreadCreated = Effect.fn("decideThreadCreated")(function* ({
  readModel,
  command,
  fields,
  lineage,
}: {
  readonly readModel: OrchestrationReadModel;
  readonly command: OrchestrationCommand;
  readonly fields: ThreadCreateFields;
  readonly lineage: ThreadLineage | null;
}) {
  yield* requireActiveProject({
    readModel,
    command,
    projectId: fields.projectId,
  });
  yield* requireThreadAbsent({
    readModel,
    command,
    threadId: fields.threadId,
  });
  // Reserved for carried forks' placeholder sources, which must never name a thread here.
  if (isCarriedForkSourceThreadId(fields.threadId)) {
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: `Thread ids ending in '${CARRIED_FORK_SOURCE_ID_SUFFIX}' are reserved for forks carried from another machine.`,
    });
  }
  const tokenMode = normalizeTokenMode(fields.tokenMode);
  const toolOverrides = normalizeAgentToolOverrides(fields.toolOverrides);
  const event: PlannedOrchestrationEvent = {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: fields.threadId,
      occurredAt: fields.createdAt,
      commandId: fields.commandId,
    }),
    type: "thread.created",
    payload: {
      threadId: fields.threadId,
      projectId: fields.projectId,
      title: fields.title,
      modelSelection: fields.modelSelection,
      runtimeMode: fields.runtimeMode,
      interactionMode: fields.interactionMode,
      tokenMode,
      ...(toolOverrides === undefined ? {} : { toolOverrides }),
      branch: fields.branch,
      worktreePath: fields.worktreePath,
      createdAt: fields.createdAt,
      updatedAt: fields.createdAt,
      ...(lineage === null ? {} : { lineage }),
    },
  };
  return event;
});

/** The change of a thread's temporary state; null for an ordinary thread. */
const temporaryUpdatedEvent = (
  command: OrchestrationCommand,
  threadId: ThreadId,
  temporary: ThreadTemporary | null,
  occurredAt: string,
): PlannedOrchestrationEvent => ({
  ...withEventBase({
    aggregateKind: "thread",
    aggregateId: threadId,
    occurredAt,
    commandId: command.commandId,
  }),
  type: "thread.temporary-updated",
  payload: { threadId, temporary },
});

/** The planned events of a bot rule's changes (`projectBot.ts`). */
const projectBotEvents = (
  command: OrchestrationCommand,
  drafts: ReadonlyArray<ProjectBotDraft>,
  occurredAt: string,
): ReadonlyArray<PlannedOrchestrationEvent> =>
  drafts.map((draft) => ({
    ...withEventBase({
      ...(draft.type === "project.meta-updated"
        ? { aggregateKind: "project", aggregateId: draft.payload.projectId }
        : { aggregateKind: "thread", aggregateId: draft.payload.threadId }),
      occurredAt,
      commandId: command.commandId,
    }),
    ...draft,
  }));

/** `created`, marked temporary in the same commit: nothing sees the thread without it. */
const createdTemporary = (
  command: Extract<OrchestrationCommand, { type: "thread.create" | "thread.delegated.create" }>,
  created: PlannedOrchestrationEvent,
  temporary: ThreadTemporary | undefined,
) =>
  temporary === undefined
    ? created
    : [created, temporaryUpdatedEvent(command, command.threadId, temporary, command.createdAt)];

/**
 * A settled message published as history (imported or inherited by a fork), never a live
 * send: no turn starts, and the original ids, turn and timestamps are kept.
 */
function historyMessageSentEvent(
  base: Omit<OrchestrationEvent, "sequence" | "type" | "payload">,
  threadId: ThreadId,
  message: OrchestrationMessage,
): PlannedOrchestrationEvent {
  return {
    ...base,
    type: "thread.message-sent",
    payload: {
      threadId,
      messageId: message.id,
      role: message.role,
      text: message.text,
      ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
      ...(message.dispatchMode !== undefined ? { dispatchMode: message.dispatchMode } : {}),
      ...(message.modelSelection !== undefined ? { modelSelection: message.modelSelection } : {}),
      turnId: message.turnId,
      streaming: false,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    },
  };
}

/**
 * A moved thread's carried state, as the events a person's own changes would have recorded, in
 * the publication's commit: nothing shows the thread without it. The queue arrives held.
 */
function carriedStateEvents(
  base: () => Omit<OrchestrationEvent, "sequence" | "type" | "payload">,
  threadId: ThreadId,
  carried: ThreadForkCarriedPublicationState,
): ReadonlyArray<PlannedOrchestrationEvent> {
  const events: PlannedOrchestrationEvent[] = [];
  const at = base().occurredAt;
  if (carried.goal !== undefined) {
    events.push({
      ...base(),
      type: "thread.goal-updated",
      payload: { threadId, goal: carried.goal, origin: "client" },
    });
  }
  if (carried.manualStatusBucket !== undefined) {
    events.push({
      ...base(),
      type: "thread.statusBucketOverridden",
      payload: { threadId, bucket: carried.manualStatusBucket, changedAt: at },
    });
  }
  if (carried.manualPosition !== undefined) {
    events.push({
      ...base(),
      type: "thread.manualPositionSet",
      payload: { threadId, position: carried.manualPosition, changedAt: at },
    });
  }
  if (carried.settlement?.override === "settled" && carried.settlement.settledAt !== null) {
    events.push({
      ...base(),
      type: "thread.settled",
      payload: { threadId, settledAt: carried.settlement.settledAt, updatedAt: at },
    });
  } else if (carried.settlement?.override === "active") {
    events.push({
      ...base(),
      type: "thread.unsettled",
      payload: { threadId, reason: "user", updatedAt: at },
    });
  }
  if (carried.snooze !== undefined) {
    events.push({
      ...base(),
      type: "thread.snoozed",
      payload: {
        threadId,
        snoozedUntil: carried.snooze.snoozedUntil,
        snoozedAt: carried.snooze.snoozedAt,
        updatedAt: at,
      },
    });
  }
  if (carried.hiddenAt !== undefined) {
    events.push({
      ...base(),
      type: "thread.hidden",
      payload: { threadId, hiddenAt: carried.hiddenAt, updatedAt: at },
    });
  }
  if (carried.filesArriving !== undefined) {
    events.push({
      ...base(),
      type: "thread.activity-appended",
      payload: {
        threadId,
        activity: {
          id: EventId.make(threadFilesActivityId(threadId, "arriving")),
          tone: "info",
          kind: THREAD_FILES_ARRIVING_ACTIVITY_KIND,
          summary: `Files arriving from ${carried.filesArriving.machineLabel}`,
          payload: { machineLabel: carried.filesArriving.machineLabel },
          turnId: null,
          createdAt: at,
        },
      },
    });
  }
  const queue = carried.followUpQueue;
  if (queue !== undefined && queue.entries.length > 0) {
    for (const entry of queue.entries) {
      events.push({
        ...base(),
        type: "thread.queue-entry-added",
        payload: { threadId, entry, beforeMessageId: null },
      });
    }
    if (queue.hold !== null) {
      events.push({
        ...base(),
        type: "thread.queue-held",
        payload: { threadId, hold: queue.hold, updatedAt: at },
      });
    }
  }
  return events;
}

/** Why a moved thread's carried state cannot be published, or null (see `carriedStateEvents`). */
function carriedStateBlocker(command: ThreadForkCreateCommand): string | null {
  const carried = command.carried;
  if (carried === undefined) return null;
  if (
    carried.filesArriving !== undefined &&
    (command.worktreeId !== null || command.newWorktree !== null || command.worktreePath !== null)
  ) {
    return "A moved thread whose files are still arriving works in no checkout yet.";
  }
  const queue = carried.followUpQueue;
  if (queue === undefined) return null;
  if (queue.entries.length > 0 && queue.hold === null) {
    return "A moved thread's follow-up queue must arrive held.";
  }
  const attachmentSegment = toSafeThreadAttachmentSegment(command.threadId);
  const ids = new Set<string>();
  for (const entry of queue.entries) {
    if (!isInheritedItemId(command.threadId, entry.messageId) || ids.has(entry.messageId)) {
      return `Queued follow-up '${entry.messageId}' does not carry a new id of the thread.`;
    }
    ids.add(entry.messageId);
    for (const attachment of entry.attachments) {
      if (
        attachment.id !== undefined &&
        parseThreadSegmentFromAttachmentId(attachment.id) !== attachmentSegment
      ) {
        return `Queued attachment '${attachment.id}' is not a copy of the thread's own.`;
      }
    }
  }
  return null;
}

/**
 * Why a fork's inherited history cannot be published, or null. Inherited items carry fresh
 * ids under the fork (ids are global keys), messages are settled, attachments are the fork's
 * own copies, and no activity that drives server state is inherited.
 */
function forkInheritedHistoryBlocker(command: ThreadForkCreateCommand): string | null {
  const forkThreadId = command.threadId;
  const attachmentSegment = toSafeThreadAttachmentSegment(forkThreadId);
  for (const message of command.messages) {
    if (!isInheritedItemId(forkThreadId, message.id)) {
      return `Inherited message '${message.id}' does not carry an id of fork '${forkThreadId}'.`;
    }
    if (message.streaming) {
      return `Inherited message '${message.id}' is still streaming.`;
    }
    for (const attachment of message.attachments ?? []) {
      if (
        (attachment.type === "image" || attachment.type === "file") &&
        attachment.id !== undefined &&
        (attachmentSegment === null ||
          parseThreadSegmentFromAttachmentId(attachment.id) !== attachmentSegment)
      ) {
        return `Inherited attachment '${attachment.id}' is not a copy owned by fork '${forkThreadId}'.`;
      }
    }
  }
  for (const plan of command.proposedPlans) {
    if (!isInheritedItemId(forkThreadId, plan.id)) {
      return `Inherited plan '${plan.id}' does not carry an id of fork '${forkThreadId}'.`;
    }
  }
  for (const activity of command.activities) {
    if (!isInheritedItemId(forkThreadId, activity.id)) {
      return `Inherited activity '${activity.id}' does not carry an id of fork '${forkThreadId}'.`;
    }
    if (isUninheritableActivityKind(activity.kind)) {
      return `A fork cannot inherit '${activity.kind}' activity '${activity.id}'.`;
    }
  }
  return null;
}

/**
 * Why a fork carried from another node (`forked.origin`) cannot be published, or null. Its
 * source lives on that node: here the source id is a placeholder that must name no thread, and
 * the carried text arrives only as inherited user and assistant messages (and plans), for a
 * fresh session to receive by context handoff. No activity and no shared checkout. (Attachments
 * of inherited messages must be the fork's own copies, `forkInheritedHistoryBlocker`; a carried
 * fork has none.)
 */
function carriedForkBlocker(
  readModel: OrchestrationReadModel,
  command: ThreadForkCreateCommand,
): string | null {
  return findThreadById(readModel, command.sourceThreadId) !== undefined ||
    command.forked.providerContext !== "handoff" ||
    command.activities.length > 0 ||
    (command.worktreeId !== null && command.newWorktree === null) ||
    command.messages.some((message) => message.role !== "user" && message.role !== "assistant")
    ? "A carried fork has no local source, inherits only user and assistant text, has a checkout of its own and continues by handoff."
    : null;
}

const STEER_TURN_ENDED_ERROR =
  "The turn finished before this message could be steered. It stays queued and is sent next.";

/**
 * A steer that did not reach the turn. `deferred` rows are quiet (info tone): the message stays
 * queued and the client sends it as the next turn. `failed` rows are real provider errors.
 */
function planTurnSteerRejection(input: {
  readonly commandId: CommandId;
  readonly requestCommandId: CommandId;
  readonly threadId: ThreadId;
  readonly expectedTurnId: TurnId;
  readonly messageId: MessageId;
  readonly error: string;
  readonly reason: TurnSteerRejectionReason;
  /** The provider may have received it: clients hold the message for an explicit retry. */
  readonly deliveryUncertain?: boolean | undefined;
  /** The provider stopped the turn to take it: the queue sends it next. */
  readonly restartedTurn?: boolean | undefined;
  readonly occurredAt: string;
}): ReadonlyArray<PlannedOrchestrationEvent> {
  const deliveryUncertain = input.deliveryUncertain === true ? { deliveryUncertain: true } : {};
  const restartedTurn =
    input.reason === "deferred" && input.restartedTurn === true ? { restartedTurn: true } : {};
  const rejectedEvent: PlannedOrchestrationEvent = {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.threadId,
      occurredAt: input.occurredAt,
      commandId: input.commandId,
    }),
    type: "thread.turn-steer-rejected",
    payload: {
      threadId: input.threadId,
      messageId: input.messageId,
      expectedTurnId: input.expectedTurnId,
      error: input.error,
      reason: input.reason,
      ...deliveryUncertain,
      ...restartedTurn,
      resolvedAt: input.occurredAt,
    },
  };
  const deferred = input.reason === "deferred";
  const activityEvent: PlannedOrchestrationEvent = {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.threadId,
      occurredAt: input.occurredAt,
      commandId: input.commandId,
    }),
    causationEventId: rejectedEvent.eventId,
    type: "thread.activity-appended",
    payload: {
      threadId: input.threadId,
      activity: {
        id: EventId.make(turnSteerRejectionActivityId(input.requestCommandId)),
        tone: deferred ? "info" : "error",
        kind: TURN_STEER_FAILED_ACTIVITY_KIND,
        summary: deferred ? "Steer deferred" : "Steer failed",
        payload: {
          messageId: input.messageId,
          expectedTurnId: input.expectedTurnId,
          error: input.error,
          reason: input.reason,
          ...deliveryUncertain,
        },
        turnId: input.expectedTurnId,
        createdAt: input.occurredAt,
      },
    },
  };
  return [rejectedEvent, activityEvent];
}

function settlementBlockerDetail(blocker: ThreadSettlementBlocker): string {
  switch (blocker) {
    case "thread-archived":
      return "the thread is archived";
    case "thread-deleted":
      return "the thread is deleted";
    case "worktree-archived":
      return "its worktree is archived";
    case "pending-approval":
      return "an approval is pending";
    case "pending-user-input":
      return "user input is pending";
    case "session-starting":
      return "its provider session is starting";
    case "session-running":
      return "its provider session is running";
    case "queued-turn":
      return "a turn may still be queued";
    case "local-queue":
      return "a follow-up message is queued";
    case "delivery-unknown":
      return "message delivery is unresolved";
    case "unsupported":
      return "thread settlement is unsupported";
  }
}

function activityUnsnoozedEvent(input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly occurredAt: string;
}): PlannedOrchestrationEvent | null {
  if (
    input.thread.snoozedUntil == null ||
    input.thread.snoozedAt == null ||
    Date.parse(input.occurredAt) < Date.parse(input.thread.snoozedAt)
  )
    return null;
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.command.commandId,
    }),
    type: "thread.unsnoozed",
    payload: { threadId: input.thread.id, updatedAt: input.occurredAt },
  };
}

function activityUnsettledEvent(input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly occurredAt: string;
}): PlannedOrchestrationEvent | null {
  if (input.thread.snoozedUntil != null) {
    // Session progress does not undo an explicit deferral. New user turns and
    // requests wake it permanently, so resolving a request cannot hide it again.
    return input.command.type === "thread.session.set" ? null : activityUnsnoozedEvent(input);
  }
  if (input.thread.settledOverride === null) {
    return null;
  }
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.command.commandId,
    }),
    type: "thread.unsettled",
    payload: {
      threadId: input.thread.id,
      reason: "activity",
      updatedAt: input.occurredAt,
    },
  };
}

/**
 * A person's message to a thread they settled while it was working takes the settle back: the
 * thread stays active (T3 Code #18606). Server wakes (delegated results, pull request news, goal
 * turns) and Agent Control messages continue the filed work, so they keep it.
 */
function settleIntentClearedEvent(input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly occurredAt: string;
}): PlannedOrchestrationEvent | null {
  if (input.thread.settleWhenIdleAt == null) return null;
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.command.commandId,
    }),
    type: "thread.unsettled",
    payload: { threadId: input.thread.id, reason: "activity", updatedAt: input.occurredAt },
  };
}

function usageLimitClearedEvent(input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly reason: "turn-started" | "archived" | "reverted";
  readonly occurredAt: string;
}): PlannedOrchestrationEvent | null {
  const limit = input.thread.usageLimit ?? null;
  if (limit === null) return null;
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.command.commandId,
    }),
    type: "thread.usage-limit-cleared",
    payload: {
      threadId: input.thread.id,
      limitId: limit.limitId,
      reason: input.reason,
      updatedAt: input.occurredAt,
    },
  };
}

function usageLimitSetEvent(input: {
  readonly command: OrchestrationCommand;
  readonly threadId: OrchestrationReadModel["threads"][number]["id"];
  readonly usageLimit: ThreadUsageLimit;
}): PlannedOrchestrationEvent {
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.threadId,
      occurredAt: input.usageLimit.updatedAt,
      commandId: input.command.commandId,
    }),
    type: "thread.usage-limit-set",
    payload: { threadId: input.threadId, usageLimit: input.usageLimit },
  };
}

type DecideOrchestrationCommandResult =
  | PlannedOrchestrationEvent
  | ReadonlyArray<PlannedOrchestrationEvent>;

const plannedEventList = (
  decided: DecideOrchestrationCommandResult,
): ReadonlyArray<PlannedOrchestrationEvent> => ("type" in decided ? [decided] : decided);

/**
 * Ends the thread's active pull request watches (only `watchIds` when given) inside the
 * command that ends them, so a settle, archive, Trash, Stop or checkout removal and the end of
 * its watches commit together. Null when none is active: commands of unwatched threads keep
 * exactly their own events.
 */
function pullRequestWatchesEndedEvent(input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly reason: PullRequestWatchEndReason;
  readonly occurredAt: string;
  readonly watchIds?: ReadonlySet<string>;
}): PlannedOrchestrationEvent | null {
  const watches = pullRequestWatchesOf(input.thread);
  const ending = watches.active.filter(
    (watch) => input.watchIds === undefined || input.watchIds.has(watch.watchId),
  );
  if (ending.length === 0) return null;
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: input.thread.id,
      occurredAt: input.occurredAt,
      commandId: input.command.commandId,
    }),
    type: "thread.pull-request-watch-updated",
    payload: {
      threadId: input.thread.id,
      watches: endPullRequestWatches(watches, {
        ...(input.watchIds === undefined ? {} : { watchIds: input.watchIds }),
        reason: input.reason,
        endedAt: input.occurredAt,
      }),
      changed: ending.map((watch) => ({ watchId: watch.watchId, ended: input.reason })),
      updatedAt: input.occurredAt,
    },
  };
}

/**
 * Ends the thread's active command watches (`watchId` only, when given) inside the command that
 * ends them, like `pullRequestWatchesEndedEvent`. Their rules load only for a thread with one.
 */
const commandWatchesEndedEvent = Effect.fnUntraced(function* (
  command: OrchestrationCommand,
  thread: OrchestrationReadModel["threads"][number],
  reason: "settled" | "archived" | "trashed" | "stopped" | "scope-changed",
  occurredAt: string,
) {
  if ((thread.commandWatchState?.active.length ?? 0) === 0) return null;
  return commandWatchEvent(
    command,
    occurredAt,
    (yield* loadCommandWatchRules).endedPayload(thread, reason, occurredAt),
  );
});

const commandWatchEvent = (
  command: OrchestrationCommand,
  occurredAt: string,
  payload: ThreadCommandWatchUpdatedPayload | null,
) =>
  payload === null
    ? null
    : ({
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: payload.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.command-watch-updated",
        payload,
      } satisfies PlannedOrchestrationEvent);

/** A lifecycle command's end of the thread's pull request and command watches. */
const watchesEnded = Effect.fnUntraced(function* (
  command: OrchestrationCommand,
  thread: OrchestrationReadModel["threads"][number],
  reason: "settled" | "archived" | "trashed" | "stopped" | "scope-changed",
  occurredAt: string,
) {
  return [
    pullRequestWatchesEndedEvent({ command, thread, reason, occurredAt }),
    yield* commandWatchesEndedEvent(command, thread, reason, occurredAt),
  ];
});

/** `decided` followed by the `ended` events there are. */
const withWatchesEnded = (
  decided: DecideOrchestrationCommandResult,
  ended: ReadonlyArray<PlannedOrchestrationEvent | null>,
): DecideOrchestrationCommandResult => {
  const events = ended.filter((event) => event !== null);
  return events.length === 0 ? decided : [...plannedEventList(decided), ...events];
};

/**
 * A settle: hands the work back, so it also ends the thread's pull request and command watches
 * (a watched chat never settles on its own; T3 Code 51f7f77f87).
 */
const threadSettledEvents = Effect.fnUntraced(function* (input: {
  readonly command: OrchestrationCommand;
  readonly thread: OrchestrationReadModel["threads"][number];
  readonly settledAt: string;
  readonly updatedAt: string;
  readonly occurredAt: string;
}) {
  const { command, thread, occurredAt } = input;
  return withWatchesEnded(
    {
      ...withEventBase({
        aggregateKind: "thread",
        aggregateId: thread.id,
        occurredAt,
        commandId: command.commandId,
      }),
      type: "thread.settled",
      payload: { threadId: thread.id, settledAt: input.settledAt, updatedAt: input.updatedAt },
    },
    yield* watchesEnded(command, thread, "settled", occurredAt),
  );
});

/**
 * A planned event as the projector sees it once committed. `Omit` over the event union loses
 * the type/payload correlation, which the spread cannot restore for the compiler.
 */
const withPlannedSequence = (
  event: PlannedOrchestrationEvent,
  sequence: number,
): OrchestrationEvent => ({ ...event, sequence }) as OrchestrationEvent;

/**
 * A message sent into a thread may not take an id the server mints for a fork's inherited
 * history or provenance: revert retention, recency and provider history repair key on those ids
 * alone, so a client-chosen one would act as server-written provenance in any thread.
 */
function requireUnreservedMessageId(command: {
  readonly type: "thread.turn.start" | "thread.turn.steer";
  readonly threadId: ThreadId;
  readonly message: { readonly messageId: MessageId };
}): Effect.Effect<void, OrchestrationCommandInvariantError> {
  const blocker = reservedForkItemIdBlocker(command.threadId, command.message.messageId);
  return blocker === null
    ? Effect.void
    : Effect.fail(
        new OrchestrationCommandInvariantError({ commandType: command.type, detail: blocker }),
      );
}

/** One queue draft as a planned event of `command`. */
function followUpQueueEvent(
  command: OrchestrationCommand,
  draft: FollowUpQueueDraft,
): PlannedOrchestrationEvent {
  return {
    ...withEventBase({
      aggregateKind: "thread",
      aggregateId: draft.payload.threadId,
      occurredAt: followUpQueueDraftOccurredAt(draft),
      commandId: command.commandId,
    }),
    ...draft,
  } as PlannedOrchestrationEvent;
}

const decideCommandSequence = Effect.fn("decideCommandSequence")(function* ({
  commands,
  readModel,
}: {
  readonly commands: ReadonlyArray<OrchestrationCommand>;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<ReadonlyArray<PlannedOrchestrationEvent>, OrchestrationCommandInvariantError> {
  let nextReadModel = readModel;
  let nextSequence = readModel.snapshotSequence;
  const plannedEvents: PlannedOrchestrationEvent[] = [];

  for (const nextCommand of commands) {
    const decided = yield* decideCommand({
      command: nextCommand,
      readModel: nextReadModel,
    });
    for (const nextEvent of plannedEventList(decided)) {
      plannedEvents.push(nextEvent);
      nextSequence += 1;
      nextReadModel = yield* projectEvent(
        nextReadModel,
        withPlannedSequence(nextEvent, nextSequence),
      ).pipe(Effect.orDie);
    }
  }

  return plannedEvents;
});

/**
 * A watch update's events: the watch event, then (with a wake) the wake's turn start. The wake
 * is a queued turn start like a delegated result's: the same decision (active turn, usage
 * limit, wake guard, pending revert, lifecycle) under the same command id. The watch event goes
 * first, so the turn's events already see the recorded progress. Any refusal rejects the whole
 * command: no progress without its wake.
 */
const withWatchWake = Effect.fnUntraced(function* (
  readModel: OrchestrationReadModel,
  thread: OrchestrationReadModel["threads"][number],
  command: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly createdAt: string;
    readonly wake?:
      | {
          readonly messageId: MessageId;
          readonly text: string;
          readonly guard: DelegationReturnGuard;
        }
      | undefined;
  },
  source: ServerWakeSource,
  watchEvent: PlannedOrchestrationEvent,
) {
  const wake = command.wake;
  if (wake === undefined) return watchEvent;
  const turnEvents = yield* decideCommand({
    readModel,
    command: {
      type: "thread.turn.start",
      commandId: command.commandId,
      threadId: command.threadId,
      message: {
        messageId: wake.messageId,
        role: "user",
        text: wake.text,
        attachments: [],
      },
      // No model: the chat's stored pick applies where the session can take it
      // (`threadContinuation.ts`).
      runtimeMode: thread.runtimeMode,
      interactionMode: thread.interactionMode,
      ...(thread.tokenMode === undefined ? {} : { tokenMode: thread.tokenMode }),
      delegationReturnGuard: { ...wake.guard, source },
      createdAt: command.createdAt,
    },
  });
  return [watchEvent, ...plannedEventList(turnEvents)];
});

/**
 * One command's own events. Nested decisions (a wake's turn start, a turn's goal, a forced
 * project removal's Trash) call this, so the queue follow-ons are added once, by
 * `decideOrchestrationCommand`, over the whole batch.
 */
const decideCommand = Effect.fn("decideOrchestrationCommand.command")(function* ({
  command,
  readModel,
}: {
  readonly command: OrchestrationCommand;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<DecideOrchestrationCommandResult, OrchestrationCommandInvariantError> {
  if (
    (command.type === "worktree.archive" ||
      command.type === "worktree.restore" ||
      command.type === "worktree.delete" ||
      command.type === "worktree.checkout.remove") &&
    command.lifecycleGuard
  ) {
    const expected = command.lifecycleGuard;
    const worktree = yield* requireWorktree({ readModel, command, worktreeId: command.worktreeId });
    const project = yield* requireProject({ readModel, command, projectId: expected.projectId });
    const sessions = listThreadsByWorktree(readModel, worktree).filter((t) => t.deletedAt === null);
    const actual = sessions
      .map((t) => ({ threadId: t.id, updatedAt: t.updatedAt }))
      .toSorted((a, b) => a.threadId.localeCompare(b.threadId));
    if (
      (command.type === "worktree.delete" &&
        command.sessions === "preserve" &&
        sessions.length > 0 &&
        !(readModel.worktrees ?? []).some(
          (w) =>
            w.worktreeId === expected.mainWorkspaceId &&
            w.projectId === expected.projectId &&
            w.origin === "main" &&
            w.archivedAt === null &&
            (w.worktreePath === null || w.worktreePath === project.workspaceRoot),
        )) ||
      worktree.projectId !== expected.projectId ||
      worktree.origin === "main" ||
      worktree.worktreePath === null ||
      worktree.worktreePath === project.workspaceRoot ||
      worktree.updatedAt !== expected.updatedAt ||
      worktree.worktreePath !== expected.worktreePath ||
      worktree.branch !== expected.branch ||
      project.updatedAt !== expected.projectUpdatedAt ||
      project.workspaceRoot !== expected.workspaceRoot ||
      JSON.stringify(actual) !== JSON.stringify(expected.sessions) ||
      sessions.some(
        (t) =>
          t.session?.activeTurnId != null ||
          t.session?.status === "running" ||
          t.session?.status === "starting" ||
          t.latestTurn?.state === "running",
      )
    ) {
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "Workspace lifecycle state or associated sessions changed after approval.",
      });
    }
  }
  switch (command.type) {
    case "project.create": {
      // Automations without a project use this id as their scope; no project may take it.
      if (isChatsAutomationScope(command.projectId)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project id '${command.projectId}' is reserved.`,
        });
      }
      yield* requireProjectAbsent({
        readModel,
        command,
        projectId: command.projectId,
      });
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "project.created",
        payload: {
          projectId: command.projectId,
          kind: command.kind ?? DEFAULT_PROJECT_KIND,
          title: command.title,
          workspaceRoot: command.workspaceRoot,
          projectMetadataDir: command.projectMetadataDir,
          defaultModelSelection: null,
          customSystemPrompt: command.customSystemPrompt ?? null,
          scripts: [],
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "project.meta.update": {
      const project = yield* requireActiveProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      if (
        command.expectedUpdatedAt !== undefined &&
        project.updatedAt !== command.expectedUpdatedAt
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' changed after the command was authorized.`,
        });
      }
      // Promotion is one way: a chat may become a project, a project never becomes a chat.
      const currentKind = projectKindOf(project);
      const kindChange =
        command.kind === undefined || command.kind === currentKind ? undefined : command.kind;
      if (kindChange !== undefined && !(currentKind === "chat" && kindChange === "project")) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' cannot change kind from '${currentKind}' to '${kindChange}'.`,
        });
      }
      const occurredAt = nowIso();
      const changes = {
        ...(kindChange !== undefined ? { kind: kindChange } : {}),
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.workspaceRoot !== undefined ? { workspaceRoot: command.workspaceRoot } : {}),
        ...(command.projectMetadataDir !== undefined
          ? { projectMetadataDir: command.projectMetadataDir }
          : {}),
        ...(command.customSystemPrompt !== undefined
          ? { customSystemPrompt: command.customSystemPrompt }
          : {}),
        ...(command.scripts !== undefined ? { scripts: command.scripts } : {}),
        ...(command.preferredRemoteName !== undefined
          ? { preferredRemoteName: command.preferredRemoteName }
          : {}),
        ...projectOrganizationChanges(project, command, occurredAt),
      };
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "project.meta-updated",
        payload: {
          projectId: command.projectId,
          ...changes,
          // An update that changes nothing (the repository identity sync re-sending a project to
          // clients) keeps updatedAt: recency order and clients' expectedUpdatedAt stay valid.
          updatedAt: Object.keys(changes).length === 0 ? project.updatedAt : occurredAt,
        },
      };
    }

    case "project.avatar.set": {
      yield* requireActiveProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "project.avatar-set",
        payload: {
          projectId: command.projectId,
          contentHash: command.contentHash,
          updatedAt: occurredAt,
        },
      };
    }

    case "project.bot.set":
    case "project.bot.remove":
    case "thread.bot-membership.set": {
      const thread =
        command.type === "project.bot.remove"
          ? null
          : yield* requireThread({ readModel, command, threadId: command.threadId });
      const project = yield* requireActiveProject({
        readModel,
        command,
        projectId: "projectId" in command ? command.projectId : thread!.projectId,
      });
      const occurredAt = nowIso();
      const rules = yield* loadProjectBotRules;
      const decided: ProjectBotDecision =
        command.type === "project.bot.remove"
          ? rules.remove(readModel, project)
          : command.type === "project.bot.set"
            ? rules.set(project, thread!, command, occurredAt)
            : rules.setMember(project, thread!, command.member, occurredAt);
      if (typeof decided === "string") {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: decided,
        });
      }
      return projectBotEvents(command, decided, occurredAt);
    }

    case "project.delete": {
      const project = yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      if (
        command.expectedUpdatedAt !== undefined &&
        project.updatedAt !== command.expectedUpdatedAt
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' changed after the command was authorized.`,
        });
      }
      const activeThreads = listThreadsByProjectId(readModel, command.projectId).filter(
        (thread) => thread.deletedAt === null,
      );
      if (command.expectedThreadIds !== undefined) {
        const expectedThreadIds = command.expectedThreadIds.toSorted();
        const actualThreadIds = activeThreads.map((thread) => thread.id).toSorted();
        if (
          expectedThreadIds.length !== actualThreadIds.length ||
          !expectedThreadIds.every((threadId, index) => threadId === actualThreadIds[index])
        ) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `Project '${command.projectId}' thread set changed after the command was authorized.`,
          });
        }
      }
      if (activeThreads.length > 0 && command.force !== true) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' is not empty and cannot be deleted without force=true.`,
        });
      }
      // A forced project removal deletes its conversations: they move to Trash, the
      // delete grace period, and ThreadPurgeReactor deletes them permanently afterwards.
      if (activeThreads.length > 0) {
        return yield* decideCommandSequence({
          readModel,
          commands: [
            ...activeThreads.map(
              (thread): Extract<OrchestrationCommand, { type: "thread.trash" }> => ({
                type: "thread.trash",
                commandId: command.commandId,
                threadId: thread.id,
              }),
            ),
            {
              type: "project.delete",
              commandId: command.commandId,
              projectId: command.projectId,
            },
          ],
        });
      }

      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "project.deleted" as const,
        payload: {
          projectId: command.projectId,
          deletedAt: occurredAt,
        },
      };
    }

    case "thread.history.import": {
      const created = yield* decideCommand({
        readModel,
        command: { ...command, type: "thread.create" },
      });
      const events: PlannedOrchestrationEvent[] = Array.isArray(created) ? [...created] : [created];
      const base = () =>
        withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        });
      for (const message of command.messages) {
        events.push(historyMessageSentEvent(base(), command.threadId, message));
      }
      events.push({
        ...base(),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: {
            id: EventId.make(`import:${command.threadId}`),
            kind: "history.imported",
            tone: "info",
            summary: `Imported ${command.source === "codex" ? "Codex" : command.source === "pi" ? "Pi" : "Claude"} history. New turns continue in a separate native session.`,
            payload: {},
            turnId: null,
            createdAt: command.createdAt,
          },
        },
      });
      if (command.archived)
        events.push({
          ...base(),
          type: "thread.archived",
          payload: {
            threadId: command.threadId,
            archivedAt: command.createdAt,
            updatedAt: command.createdAt,
          },
        });
      return events;
    }

    case "thread.create": {
      const { type: _type, temporary, ...fields } = command;
      return createdTemporary(
        command,
        yield* decideThreadCreated({ readModel, command, fields, lineage: null }),
        temporary && startedTemporary(temporary, command.createdAt),
      );
    }

    case "thread.delegated.create": {
      const { type: _type, parentThreadId, delegationLimits, temporary: _, ...fields } = command;
      if (parentThreadId === fields.threadId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${fields.threadId}' cannot be delegated from itself.`,
        });
      }
      const parent = yield* requireThread({
        readModel,
        command,
        threadId: parentThreadId,
      });
      if (parent.deletedAt !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Parent thread '${parentThreadId}' was deleted.`,
        });
      }
      if (parent.projectId !== fields.projectId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Parent thread '${parentThreadId}' belongs to a different project than '${fields.projectId}'.`,
        });
      }
      const resolved = resolveChildThreadLineage({
        readModel,
        parent,
        childThreadId: fields.threadId,
        link: { relationship: DELEGATED_THREAD_RELATIONSHIP },
      });
      if (!resolved.ok) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: resolved.detail,
        });
      }
      if (
        delegationLimits !== undefined &&
        exceedsDelegationLimits({
          limits: delegationLimits,
          callerDepth: delegationPosition(parent, (threadId) => findThreadById(readModel, threadId))
            .depth,
          treeTasks: delegationTreeTaskCount(readModel.threads, resolved.lineage.rootThreadId),
          newTasks: 1,
        })
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: DELEGATION_LIMIT_DECIDER_DETAIL,
        });
      }
      return createdTemporary(
        command,
        yield* decideThreadCreated({
          readModel,
          command,
          // A delegated child starts with a copy of its parent's tool switches; later changes on
          // the parent don't follow.
          fields: withInheritedToolOverrides(fields, parent),
          lineage: resolved.lineage,
        }),
        delegatedTemporary(parent, command.createdAt),
      );
    }

    case "thread.fork.create": {
      const {
        type: _type,
        sourceThreadId,
        sourceMessageId,
        sourceTurnId,
        worktreeId,
        newWorktree,
        messages,
        proposedPlans,
        activities,
        forked,
        carried,
        ...fields
      } = command;
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (carried !== undefined && forked.origin === undefined) {
        return yield* reject("Only a thread moved from another machine carries its state.");
      }
      // A carried fork's source is on another node: nothing of it is looked up here.
      const carriedBlocker =
        forked.origin === undefined ? null : carriedForkBlocker(readModel, command);
      if (carriedBlocker !== null) return yield* reject(carriedBlocker);
      const source =
        forked.origin === undefined
          ? yield* requireThread({ readModel, command, threadId: sourceThreadId })
          : null;
      // The boundary was pinned when the fork was accepted: the source may have moved to
      // Trash or been archived since, but its history must still exist.
      if (source !== null && !isThreadLive(source) && !isThreadTrashed(source)) {
        return yield* reject(`Source thread '${sourceThreadId}' was deleted permanently.`);
      }
      // A fork stays in its source's project. Only a chat forks into a new chat.
      if (
        source !== null &&
        source.projectId !== fields.projectId &&
        !(
          isChatProject(findProjectById(readModel, source.projectId)) &&
          isChatProject(findProjectById(readModel, fields.projectId))
        )
      ) {
        return yield* reject(
          `Source thread '${sourceThreadId}' belongs to a different project than '${fields.projectId}'.`,
        );
      }
      if (
        forked.sourceThreadId !== sourceThreadId ||
        forked.sourceMessageId !== sourceMessageId ||
        forked.sourceTurnId !== sourceTurnId
      ) {
        return yield* reject("Fork provenance does not match the fork's source.");
      }
      const historyBlocker = forkInheritedHistoryBlocker(command) ?? carriedStateBlocker(command);
      if (historyBlocker !== null) {
        return yield* reject(historyBlocker);
      }
      if (newWorktree !== null) {
        if (
          worktreeId !== newWorktree.worktreeId ||
          fields.worktreePath !== newWorktree.worktreePath ||
          fields.branch !== newWorktree.branch
        ) {
          return yield* reject("A fork must attach to, and run in, the worktree it creates.");
        }
        if (findWorktreeById(readModel, newWorktree.worktreeId) !== undefined) {
          return yield* reject(`Worktree '${newWorktree.worktreeId}' already exists.`);
        }
      } else if (worktreeId !== null) {
        const worktree = yield* requireWorktree({ readModel, command, worktreeId });
        if (worktree.projectId !== fields.projectId) {
          return yield* reject(
            `Worktree '${worktreeId}' belongs to a different project than '${fields.projectId}'.`,
          );
        }
      }
      const resolved = resolveChildThreadLineage({
        readModel,
        // A carried fork's source is a placeholder: no thread here, so no lineage of its own.
        parent: source ?? { id: sourceThreadId, lineage: null },
        childThreadId: fields.threadId,
        link: { relationship: FORKED_THREAD_RELATIONSHIP, sourceMessageId, sourceTurnId },
      });
      if (!resolved.ok) {
        return yield* reject(resolved.detail);
      }

      const worktreeEvents =
        newWorktree === null
          ? []
          : plannedEventList(
              yield* decideCommand({
                readModel,
                command: {
                  type: "worktree.create",
                  commandId: command.commandId,
                  worktreeId: newWorktree.worktreeId,
                  projectId: fields.projectId,
                  branch: newWorktree.branch,
                  worktreePath: newWorktree.worktreePath,
                  origin: "branch",
                  prNumber: null,
                  issueNumber: null,
                  prTitle: null,
                  issueTitle: null,
                  createdAt: command.createdAt,
                },
              }),
            );
      const createdEvent = yield* decideThreadCreated({
        readModel,
        command,
        // A fork keeps its source's tool switches, as it keeps its model and modes.
        fields: source === null ? fields : withInheritedToolOverrides(fields, source),
        lineage: resolved.lineage,
      });
      const base = () =>
        withEventBase({
          aggregateKind: "thread",
          aggregateId: fields.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        });
      // Plans, activities and the attachment only require the thread to exist, so they are
      // decided against the model with the created thread, without projecting the history.
      const withThread = yield* projectEvent(
        readModel,
        withPlannedSequence(createdEvent, readModel.snapshotSequence + 1),
      ).pipe(Effect.orDie);
      const followUps: ReadonlyArray<OrchestrationCommand> = [
        ...proposedPlans.map((proposedPlan): OrchestrationCommand => ({
          type: "thread.proposed-plan.upsert",
          commandId: command.commandId,
          threadId: fields.threadId,
          proposedPlan,
          createdAt: command.createdAt,
        })),
        ...[
          // Source sequence numbers mean nothing here: the fork orders by its own events.
          ...activities.map(({ sequence: _sequence, ...activity }) => activity),
          {
            id: EventId.make(threadForkedActivityId(fields.threadId)),
            tone: "info" as const,
            kind: THREAD_FORKED_ACTIVITY_KIND,
            summary: `Forked from ${forked.sourceTitle}`,
            payload: forked,
            turnId: null,
            createdAt: command.createdAt,
          },
        ].map((activity): OrchestrationCommand => ({
          type: "thread.activity.append",
          commandId: command.commandId,
          threadId: fields.threadId,
          activity,
          createdAt: command.createdAt,
        })),
        ...(worktreeId === null
          ? []
          : [
              {
                type: "thread.attach-to-worktree" as const,
                commandId: command.commandId,
                threadId: fields.threadId,
                worktreeId,
                attachedAt: command.createdAt,
              },
            ]),
      ];
      const followUpEvents: PlannedOrchestrationEvent[] = [];
      for (const followUp of followUps) {
        followUpEvents.push(
          ...plannedEventList(yield* decideCommand({ readModel: withThread, command: followUp })),
        );
      }
      // A fork keeps its source's tags; a moved thread brings them (a carried fork's source is on
      // another node and brings none).
      const sourceTags = source?.tags ?? carried?.tags ?? [];
      const temporary = forkedTemporary(source, command.createdAt);
      return [
        ...worktreeEvents,
        createdEvent,
        ...(temporary === undefined
          ? []
          : [temporaryUpdatedEvent(command, fields.threadId, temporary, command.createdAt)]),
        ...(sourceTags.length === 0
          ? []
          : [
              {
                ...base(),
                type: "thread.tags-updated" as const,
                payload: { threadId: fields.threadId, tags: sourceTags },
              },
            ]),
        ...messages.map((message) => historyMessageSentEvent(base(), fields.threadId, message)),
        ...followUpEvents,
        ...(carried === undefined ? [] : carriedStateEvents(base, fields.threadId, carried)),
      ];
    }

    case "thread.carried-files.arrive": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (isThreadTrashed(thread) || !isThreadLive(thread)) {
        return yield* reject("The moved thread is in Trash or was deleted.");
      }
      if (threadFilesArriving(thread.activities) === null) {
        return yield* reject("This thread's files are not arriving.");
      }
      // Published at the project's root with no checkout: nothing else may have moved it since.
      if (thread.worktreeId != null || thread.worktreePath !== null) {
        return yield* reject("The moved thread already works in a checkout.");
      }
      if (findWorktreeById(readModel, command.worktreeId) !== undefined) {
        return yield* reject(`Worktree '${command.worktreeId}' already exists.`);
      }
      const worktreeEvents = plannedEventList(
        yield* decideCommand({
          readModel,
          command: {
            type: "worktree.create",
            commandId: command.commandId,
            worktreeId: command.worktreeId,
            projectId: thread.projectId,
            branch: command.branch,
            worktreePath: command.worktreePath,
            origin: "branch",
            prNumber: null,
            issueNumber: null,
            prTitle: null,
            issueTitle: null,
            createdAt: command.createdAt,
          },
        }),
      );
      const base = () =>
        withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        });
      return [
        ...worktreeEvents,
        {
          ...base(),
          type: "thread.meta-updated",
          payload: {
            threadId: command.threadId,
            branch: command.branch,
            worktreePath: command.worktreePath,
            updatedAt: command.createdAt,
          },
        },
        {
          ...base(),
          type: "thread.attachedToWorktree",
          payload: {
            threadId: command.threadId,
            worktreeId: command.worktreeId,
            attachedAt: command.createdAt,
          },
        },
        {
          ...base(),
          type: "thread.activity-appended",
          payload: {
            threadId: command.threadId,
            activity: {
              id: EventId.make(threadFilesActivityId(command.threadId, "arrived")),
              tone: "info",
              kind: THREAD_FILES_ARRIVED_ACTIVITY_KIND,
              summary: "Files arrived",
              payload: {},
              turnId: null,
              createdAt: command.createdAt,
            },
          },
        },
      ] satisfies ReadonlyArray<PlannedOrchestrationEvent>;
    }

    case "thread.delete": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (!isThreadLive(thread) && !isThreadTrashed(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' was already deleted permanently.`,
        });
      }
      // Permanent deletion is a separate, explicit step after Trash. Only a never-used
      // thread (a failed creation being rolled back) may skip Trash.
      if (!isThreadTrashed(thread) && !isThreadPristine(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' must be moved to Trash before it can be deleted permanently.`,
        });
      }
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.deleted",
        payload: {
          threadId: command.threadId,
          deletedAt: occurredAt,
        },
      };
    }

    case "thread.trash": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (!isThreadLive(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: isThreadTrashed(thread)
            ? `Thread '${command.threadId}' is already in Trash.`
            : `Thread '${command.threadId}' was deleted permanently.`,
        });
      }
      const occurredAt = nowIso();
      const trashedEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.trashed",
        payload: { threadId: command.threadId, trashedAt: occurredAt, updatedAt: occurredAt },
      };
      // Never "continue" a conversation out of Trash on a usage-limit reset.
      const limitCleared = usageLimitClearedEvent({
        command,
        thread,
        reason: "archived",
        occurredAt,
      });
      // A chat in Trash takes no turns, so its watches could never deliver anything.
      return withWatchesEnded(
        limitCleared === null ? trashedEvent : [trashedEvent, limitCleared],
        yield* watchesEnded(command, thread, "trashed", occurredAt),
      );
    }

    case "thread.untrash": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (!isThreadTrashed(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is not in Trash.`,
        });
      }
      const project = yield* requireProject({ readModel, command, projectId: thread.projectId });
      if (project.deletedAt !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail:
            "Its project was removed. Add the project again before restoring this conversation.",
        });
      }
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.untrashed",
        payload: { threadId: command.threadId, updatedAt: occurredAt },
      };
    }

    case "thread.sidebar.undo":
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "Undo requires a current server-owned sidebar receipt.",
      });
    case "thread.archive": {
      const target = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (!isThreadLive(target)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is in Trash or deleted; restore it first.`,
        });
      }
      yield* requireThreadHasUserMessage({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      const archivedEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.archived",
        payload: {
          threadId: command.threadId,
          archivedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
      const limitCleared = usageLimitClearedEvent({
        command,
        thread: target,
        reason: "archived",
        occurredAt,
      });
      return withWatchesEnded(
        limitCleared === null ? archivedEvent : [archivedEvent, limitCleared],
        yield* watchesEnded(command, target, "archived", occurredAt),
      );
    }

    case "thread.unarchive": {
      const target = yield* requireThreadArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (!isThreadLive(target)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is in Trash or deleted; restore it first.`,
        });
      }
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.unarchived",
        payload: {
          threadId: command.threadId,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.snooze": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const occurredAt = nowIso();
      const eligibility = canSnoozeThread(threadSettlementInput(readModel, thread, occurredAt));
      if (
        !eligibility.canSnooze ||
        !Number.isFinite(Date.parse(command.snoozedUntil)) ||
        Date.parse(command.snoozedUntil) <= Date.parse(occurredAt)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail:
            "Snooze requires a future wake time and a thread without pending requests or undelivered work.",
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.snoozed",
        payload: {
          threadId: command.threadId,
          snoozedUntil: command.snoozedUntil,
          snoozedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }
    case "thread.unsnooze": {
      yield* requireThread({ readModel, command, threadId: command.threadId });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.unsnoozed",
        payload: { threadId: command.threadId, updatedAt: occurredAt },
      };
    }
    case "thread.hide":
    case "thread.unhide": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (
        command.type === "thread.hide" &&
        (thread.archivedAt !== null || thread.deletedAt !== null)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is archived or deleted.`,
        });
      }
      // Not thread activity, so its recency stays. Hiding again restarts the shelf time, so a
      // failure seen before it stays hidden.
      const occurredAt = nowIso();
      const base = withEventBase({
        aggregateKind: "thread",
        aggregateId: command.threadId,
        occurredAt,
        commandId: command.commandId,
      });
      const payload = { threadId: command.threadId, updatedAt: thread.updatedAt };
      return command.type === "thread.hide"
        ? { ...base, type: "thread.hidden", payload: { ...payload, hiddenAt: occurredAt } }
        : { ...base, type: "thread.unhidden", payload };
    }
    case "thread.tag.set": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (!isThreadLive(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' was deleted.`,
        });
      }
      const change = setThreadTag(thread.tags, command.tag, command.tagged);
      if (!change.ok) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `A thread carries at most ${THREAD_TAGS_MAX_PER_THREAD} tags.`,
        });
      }
      // A retry, or a tag the thread already has in another case: nothing to record.
      if (!change.changed) return [];
      // Tags are not thread activity: no `updatedAt`, so the thread keeps its place in lists.
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: nowIso(),
          commandId: command.commandId,
        }),
        type: "thread.tags-updated",
        payload: { threadId: command.threadId, tags: change.tags },
      };
    }
    case "thread.work-group.rename":
    case "thread.work-group.record": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (!isThreadLive(thread)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' was deleted.`,
        });
      }
      const workGroup =
        command.type === "thread.work-group.rename"
          ? renameWorkGroup(thread.workGroup, command.title)
          : recordWorkGroup(thread.workGroup, command);
      if (workGroup === null) return [];
      // Not thread activity, like tags: no `updatedAt`.
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: nowIso(),
          commandId: command.commandId,
        }),
        type: "thread.work-group-updated",
        payload: { threadId: command.threadId, workGroup },
      };
    }
    case "thread.temporary.set": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const { temporary } = thread;
      // A thread made ahead of its first message can still become temporary; a used one cannot,
      // nor can a bot or a thread that is with one: the bot's work must not delete itself.
      const startsTemporary =
        temporary === undefined &&
        command.rule !== null &&
        isThreadPristine(thread) &&
        thread.withBot === undefined &&
        !readModel.projects.some((project) => project.bot?.threadId === thread.id);
      if (!isThreadLive(thread) || (temporary === undefined && !startsTemporary)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: isThreadLive(thread)
            ? "This chat is not temporary."
            : "This chat was already deleted.",
        });
      }
      const occurredAt = nowIso();
      if (temporary === undefined) {
        return command.rule === null
          ? []
          : temporaryUpdatedEvent(
              command,
              thread.id,
              startedTemporary(command.rule, occurredAt),
              occurredAt,
            );
      }
      if (command.rule === null) {
        // What its agent started was only temporary because of this chat.
        return [thread, ...temporaryDescendants(readModel, thread.id)].map(({ id }) =>
          temporaryUpdatedEvent(command, id, null, occurredAt),
        );
      }
      const { closesAt: _closesAt, ...rest } = temporary;
      return temporaryUpdatedEvent(
        command,
        thread.id,
        { ...rest, rule: command.rule, since: occurredAt },
        occurredAt,
      );
    }
    case "thread.temporary.close": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const { temporary } = thread;
      // The rule changed, or the chat went, since the runtime looked: nothing to record.
      if (!isThreadLive(thread) || temporary === undefined) return [];
      const closesAt = temporary.rule.onClose ? command.closesAt : null;
      if ((temporary.closesAt ?? null) === closesAt) return [];
      const { closesAt: _closesAt, ...rest } = temporary;
      return temporaryUpdatedEvent(
        command,
        thread.id,
        closesAt === null ? rest : { ...rest, closesAt },
        nowIso(),
      );
    }
    case "thread.temporary.delete": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (!isThreadLive(thread)) return yield* reject("This chat was already deleted.");
      if (thread.temporary === undefined) return yield* reject("This chat is kept.");
      const { blocker } = canSettleThread(
        threadSettlementInput(readModel, thread, command.createdAt),
      );
      switch (blocker) {
        case "session-starting":
        case "session-running":
        case "queued-turn":
        case "local-queue":
          return yield* reject("This chat is working.");
        // Only a chat that was closed goes with a question open.
        case "pending-approval":
        case "pending-user-input":
          if (command.reason !== "closed" && command.reason !== "parent") {
            return yield* reject("This chat waits for an answer.");
          }
      }
      const deleted: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: thread.id,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.deleted",
        payload: { threadId: thread.id, deletedAt: command.createdAt },
      };
      // The deletion last: it is the thread's last word, which its erasure looks for.
      const ended = yield* watchesEnded(command, thread, "trashed", command.createdAt);
      return [...ended.filter((event) => event !== null), deleted];
    }
    case "thread.usage-limit.record": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (thread.archivedAt !== null || thread.deletedAt !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Thread is archived or deleted.",
        });
      }
      if (
        thread.session?.status === "running" &&
        thread.session.activeTurnId !== null &&
        thread.session.activeTurnId !== command.turnId
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "A newer turn is running; stale usage limit.",
        });
      }
      // Only the thread's latest turn can be limited: a late record or reset fill after
      // a newer turn (or a revert) must never resurrect a cleared limit.
      if (thread.latestTurn?.turnId !== command.turnId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The usage limit belongs to an earlier turn.",
        });
      }
      const existing = thread.usageLimit ?? null;
      if (existing?.limitId === command.limitId) {
        // The only update to a recorded limit: filling a reset that was unknown.
        if (existing.resetAt === null && command.resetAt !== null) {
          return usageLimitSetEvent({
            command,
            threadId: thread.id,
            usageLimit: { ...existing, resetAt: command.resetAt, updatedAt: command.createdAt },
          });
        }
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "This usage limit is already recorded.",
        });
      }
      return usageLimitSetEvent({
        command,
        threadId: thread.id,
        usageLimit: {
          limitId: command.limitId,
          provider: command.provider,
          providerInstanceId: command.providerInstanceId,
          turnId: command.turnId,
          message: command.message,
          limitedAt: command.createdAt,
          resetAt: command.resetAt,
          autoResume: null,
          updatedAt: command.createdAt,
        },
      });
    }

    case "thread.usage-limit.configure": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const existing = thread.usageLimit ?? null;
      if (existing === null || existing.limitId !== command.limitId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The usage limit changed. Refresh and try again.",
        });
      }
      return usageLimitSetEvent({
        command,
        threadId: thread.id,
        usageLimit: { ...existing, autoResume: command.autoResume, updatedAt: nowIso() },
      });
    }

    case "thread.settle": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      if (thread.settledOverride === "settled" && thread.settledAt !== null) {
        return yield* threadSettledEvents({
          command,
          thread,
          settledAt: thread.settledAt,
          updatedAt: thread.updatedAt,
          occurredAt,
        });
      }

      const settlement = threadSettlementInput(readModel, thread, occurredAt);
      const eligibility = canSettleThread(settlement);
      if (!eligibility.canSettle && canFileThreadForSettlement(settlement)) {
        // Still working: file it, and the node settles it when the work ends.
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          }),
          type: "thread.settle-deferred",
          payload: {
            threadId: command.threadId,
            settleWhenIdleAt: thread.settleWhenIdleAt ?? occurredAt,
            updatedAt: thread.updatedAt,
          },
        };
      }
      if (!eligibility.canSettle) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' cannot be settled because ${
            eligibility.blocker === null
              ? "its current state is ineligible"
              : settlementBlockerDetail(eligibility.blocker)
          }.`,
        });
      }
      // A filed thread keeps its place on the shelf when it settles.
      return yield* threadSettledEvents({
        command,
        thread,
        settledAt: thread.settleWhenIdleAt ?? occurredAt,
        updatedAt: occurredAt,
        occurredAt,
      });
    }

    case "thread.settle-when-idle": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const filedAt = thread.settleWhenIdleAt;
      if (filedAt == null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' is not waiting to settle.`,
        });
      }
      // A failed or stopped turn needs the person: the thread stays active, unfiled.
      const sessionStatus = thread.session?.status ?? null;
      const turnState = thread.latestTurn?.state;
      if (
        sessionStatus !== "running" &&
        sessionStatus !== "starting" &&
        turnState !== "running" &&
        (turnState === "error" || turnState === "interrupted" || sessionStatus === "error")
      ) {
        return settleIntentClearedEvent({ command, thread, occurredAt: command.createdAt })!;
      }
      const eligibility = canSettleThread(
        threadSettlementInput(readModel, thread, command.createdAt),
      );
      if (!eligibility.canSettle) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' cannot settle yet because ${
            eligibility.blocker === null
              ? "its current state is ineligible"
              : settlementBlockerDetail(eligibility.blocker)
          }.`,
        });
      }
      return yield* threadSettledEvents({
        command,
        thread,
        settledAt: filedAt,
        updatedAt: command.createdAt,
        occurredAt: command.createdAt,
      });
    }

    case "thread.unsettle": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      const alreadyExplicitlyActive = thread.settledOverride === "active";
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.unsettled",
        payload: {
          threadId: command.threadId,
          reason: command.reason,
          updatedAt: alreadyExplicitlyActive ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.meta.update": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireBranchPrecondition({
        command,
        subject: `Thread '${command.threadId}'`,
        current: thread.branch,
      });
      yield* requireTitlePrecondition({
        command,
        subject: `Thread '${command.threadId}'`,
        current: thread.title,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(command.branch !== undefined ? { branch: command.branch } : {}),
          ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.project.move": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const refuse = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      // A stale or replayed client sees another project than the thread is in now: never move
      // it a second time, or back.
      if (thread.projectId !== command.expectedProjectId) {
        return yield* refuse(
          "This thread was moved to another project meanwhile. Check where it is now, then try again.",
        );
      }
      if (command.projectId === thread.projectId) {
        return yield* refuse("The thread is already in this project.");
      }
      const occurredAt = nowIso();
      const blocker = threadProjectMoveBlocker({
        archived: thread.archivedAt !== null,
        deleted: !isThreadLive(thread),
        ...threadMoveIdleInput(readModel, thread, occurredAt),
        // Liveness is not in the read model; clients refuse while background work runs.
        backgroundWorking: false,
      });
      if (blocker !== null) {
        return yield* refuse(`${threadProjectMoveBlockerMessage(blocker)}, then move the thread.`);
      }
      const source = yield* requireProject({ readModel, command, projectId: thread.projectId });
      const target = yield* requireActiveProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      // A chat holds one conversation in its own folder: a move into "No project" goes to a new,
      // empty chat the server created for it (`createChatProject`).
      if (
        isChatProject(target) &&
        listThreadsByProjectId(readModel, target.id).some((other) => other.id !== thread.id)
      ) {
        return yield* refuse(
          "A chat without a project holds one conversation. Move it to a new chat.",
        );
      }
      const movedEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.project-moved",
        payload: {
          threadId: command.threadId,
          projectId: target.id,
          previousProjectId: source.id,
          previousWorktreePath: thread.worktreePath,
          previousWorktreeId: thread.worktreeId ?? null,
          previousBranch: thread.branch,
          movedAt: occurredAt,
        },
      };
      const activityEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        causationEventId: movedEvent.eventId,
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: {
            id: EventId.make(`thread-moved:${command.commandId}`),
            tone: "info",
            kind: THREAD_MOVED_ACTIVITY_KIND,
            summary: `Moved to ${target.title}`,
            payload: {
              schemaVersion: 1,
              fromProjectId: source.id,
              fromProjectTitle: source.title,
              toProjectId: target.id,
              toProjectTitle: target.title,
              fromWorktreePath: thread.worktreePath,
              checkpointTurnCount: latestCheckpointTurnCount(thread),
            } satisfies ThreadMovedActivityPayload,
            turnId: null,
            createdAt: occurredAt,
          },
        },
      };
      // The idle session ran in the old directory; the next turn starts one in the new one.
      const sessionStopEvent: PlannedOrchestrationEvent | null =
        thread.session !== null && thread.session.status !== "stopped"
          ? {
              ...withEventBase({
                aggregateKind: "thread",
                aggregateId: command.threadId,
                occurredAt,
                commandId: command.commandId,
              }),
              type: "thread.session-stop-requested",
              payload: { threadId: command.threadId, createdAt: occurredAt },
            }
          : null;
      // Watches read the old project's pull request and run in its checkout.
      return withWatchesEnded(
        sessionStopEvent === null
          ? [movedEvent, activityEvent]
          : [movedEvent, activityEvent, sessionStopEvent],
        yield* watchesEnded(command, thread, "scope-changed", occurredAt),
      );
    }

    case "thread.continuation.record": {
      // The move was verified on the other machine before the client sent this: the original
      // leaves the thread lists (archived, so it stays restorable) and names where it went.
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const activityId = EventId.make(`thread-continued:${command.commandId}`);
      const occurredAt = nowIso();
      const blocker = threadProjectMoveBlocker({
        archived: false,
        deleted: !isThreadLive(thread),
        ...threadMoveIdleInput(readModel, thread, occurredAt),
        // Liveness is not in the read model; clients refuse while background work runs.
        backgroundWorking: false,
      });
      if (blocker !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `${threadProjectMoveBlockerMessage(blocker)}, then move the thread again.`,
        });
      }
      const { continuation } = command;
      const activityEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: {
            id: activityId,
            tone: "info",
            kind: THREAD_CONTINUED_ELSEWHERE_ACTIVITY_KIND,
            summary: `Moved to ${continuation.machineLabel}`,
            payload: continuation,
            turnId: null,
            createdAt: occurredAt,
          },
        },
      };
      if (thread.archivedAt !== null) return activityEvent;
      const archivedEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        causationEventId: activityEvent.eventId,
        type: "thread.archived",
        payload: { threadId: command.threadId, archivedAt: occurredAt, updatedAt: occurredAt },
      };
      const limitCleared = usageLimitClearedEvent({
        command,
        thread,
        reason: "archived",
        occurredAt,
      });
      // The continuation watches its pull requests on the other machine from now on.
      return withWatchesEnded(
        limitCleared === null
          ? [activityEvent, archivedEvent]
          : [activityEvent, archivedEvent, limitCleared],
        yield* watchesEnded(command, thread, "archived", occurredAt),
      );
    }

    case "thread.runtime-mode.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      // Command watches run unattended only in Full access: leaving it ends them (T3 Code).
      return withWatchesEnded(
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          }),
          type: "thread.runtime-mode-set",
          payload: {
            threadId: command.threadId,
            runtimeMode: command.runtimeMode,
            updatedAt: occurredAt,
          },
        },
        command.runtimeMode === "full-access"
          ? []
          : [yield* commandWatchesEndedEvent(command, thread, "scope-changed", occurredAt)],
      );
    }

    case "thread.interaction-mode.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      // And in default mode only.
      return withWatchesEnded(
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          }),
          type: "thread.interaction-mode-set",
          payload: {
            threadId: command.threadId,
            interactionMode: command.interactionMode,
            updatedAt: occurredAt,
          },
        },
        command.interactionMode === "default"
          ? []
          : [yield* commandWatchesEndedEvent(command, thread, "scope-changed", occurredAt)],
      );
    }

    case "thread.token-mode.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.token-mode-set",
        payload: {
          threadId: command.threadId,
          tokenMode: command.tokenMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.tool-overrides.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Tools are fixed when a session starts: the idle session restarts with the new ones, and
      // a running turn would lose its work to that restart.
      if (
        (thread.session?.activeTurnId ?? null) !== null ||
        thread.latestTurn?.state === "running"
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Change this chat's tools once its turn has finished.",
        });
      }
      const occurredAt = nowIso();
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        }),
        type: "thread.tool-overrides-set",
        payload: {
          threadId: command.threadId,
          toolOverrides: normalizeAgentToolOverrides(command.toolOverrides) ?? {},
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.goal.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const previousGoal = thread.goal ?? null;
      if (previousGoal === null && command.objective === undefined) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' does not have a goal to update.`,
        });
      }

      const objective = command.objective ?? previousGoal!.objective;
      const objectiveChanged =
        previousGoal === null ||
        objective !== previousGoal.objective ||
        (command.objective !== undefined && previousGoal.status === "complete");
      const tokenBudget =
        command.tokenBudget !== undefined
          ? command.tokenBudget
          : objectiveChanged
            ? null
            : (previousGoal?.tokenBudget ?? null);
      if (
        command.status === "active" &&
        !objectiveChanged &&
        tokenBudget !== null &&
        previousGoal!.tokensUsed >= tokenBudget
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Increase or remove the token budget before resuming this goal.",
        });
      }
      const goal = {
        objective,
        status: command.status ?? (objectiveChanged ? ("active" as const) : previousGoal!.status),
        tokenBudget,
        tokensUsed: objectiveChanged ? NonNegativeInt.make(0) : previousGoal!.tokensUsed,
        timeUsedSeconds: objectiveChanged
          ? NonNegativeInt.make(0)
          : NonNegativeInt.make(previousGoal!.timeUsedSeconds),
        createdAt: objectiveChanged ? command.createdAt : previousGoal!.createdAt,
        updatedAt: command.createdAt,
        synchronization: {
          requestId: command.commandId,
          state: "pending" as const,
          action: "set" as const,
          fields: (["objective", "status", "tokenBudget"] as const).filter(
            (field) =>
              command[field] !== undefined ||
              (!objectiveChanged &&
                previousGoal?.synchronization?.action === "set" &&
                (previousGoal.synchronization.fields?.includes(field) ?? true)),
          ),
          ...(command.startTurn ? { startTurn: true } : {}),
        },
      };

      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.goal-updated",
        payload: {
          threadId: command.threadId,
          goal,
          origin: "client",
        },
      };
    }

    case "thread.goal.sync": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const synchronization = thread.goal?.synchronization;
      if (
        command.expectedRequestId !== undefined
          ? synchronization?.requestId !== command.expectedRequestId
          : (synchronization !== undefined && synchronization.state !== "unsupported") ||
            (thread.goal != null &&
              Date.parse(command.goal.updatedAt) < Date.parse(thread.goal.updatedAt))
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Superseded goal update.",
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.goal-updated",
        payload: {
          threadId: command.threadId,
          goal: command.goal,
          origin: "provider",
        },
      };
    }

    case "thread.goal.clear":
    case "thread.goal.provider-clear": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (thread.goal == null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' does not have a goal to clear.`,
        });
      }
      if (command.type === "thread.goal.clear") {
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.goal-updated",
          payload: {
            threadId: command.threadId,
            origin: "client",
            goal: {
              ...thread.goal,
              synchronization: { requestId: command.commandId, state: "pending", action: "clear" },
            },
          },
        };
      }
      if (
        command.expectedRequestId !== undefined
          ? thread.goal.synchronization?.requestId !== command.expectedRequestId
          : thread.goal.synchronization !== undefined &&
            thread.goal.synchronization.state !== "unsupported"
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Superseded goal clear.",
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.goal-cleared",
        payload: {
          threadId: command.threadId,
          origin: "provider",
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.pull-request-watch.update": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const blocker = pullRequestWatchUpdateBlocker(readModel, thread, command);
      if (blocker !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: blocker,
        });
      }
      return yield* withWatchWake(readModel, thread, command, "pull-request-watch", {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.pull-request-watch-updated",
        payload: {
          threadId: command.threadId,
          watches: pullRequestWatchesAfterUpdate(thread, command),
          changed: [
            {
              watchId: command.watchId,
              ended: command.next === null ? (command.endReason ?? null) : null,
            },
          ],
          updatedAt: command.createdAt,
        },
      });
    }

    // The user's stop, and the command watch service's revision-fenced change (with its wake).
    // Agents start watches through Agent Control; no client command can.
    case "thread.command-watch.stop":
    case "thread.command-watch.update": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const decision = (yield* loadCommandWatchRules).decide(readModel, thread, command);
      if ("refused" in decision) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: decision.refused,
        });
      }
      const event = commandWatchEvent(command, command.createdAt, decision.payload);
      if (event === null) return [];
      return command.type === "thread.command-watch.stop"
        ? event
        : yield* withWatchWake(readModel, thread, command, "command-watch", event);
    }

    case "thread.queue.add":
    case "thread.queue.edit":
    case "thread.queue.move":
    case "thread.queue.remove":
    case "thread.queue.steer":
    case "thread.queue.hold":
    case "thread.queue.resume":
    case "thread.queue.retry":
    case "thread.queue.hold.record": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const rules = yield* loadFollowUpQueueRules;
      const decision = rules.decideCommand(readModel, thread, command);
      if ("refused" in decision) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: decision.refused,
        });
      }
      // An empty list is an accepted no-op (an add that was already queued or sent, say).
      return decision.drafts.map((draft) => followUpQueueEvent(command, draft));
    }

    case "thread.turn.start": {
      if (hasRetiredProjectMemory(command)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: REMOVED_PROJECT_MEMORY_MESSAGE,
        });
      }
      const targetThread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireUnreservedMessageId(command);
      const lifecycleBlocker = threadLifecycleTurnBlocker(readModel, targetThread);
      if (lifecycleBlocker !== null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: lifecycleBlocker,
        });
      }
      yield* requireNoPendingCheckpointRevert({
        thread: targetThread,
        command,
        nowMs: Date.now(),
      });
      // A queued follow-up's dispatch: the head must still be that entry, at that revision. It
      // runs with the modes it was queued with (`*-mode-set` first, as a client's send).
      let queueDispatch: ReturnType<FollowUpQueueRules["dispatchModes"]> | null = null;
      if (command.queueDispatch !== undefined) {
        const queueRules = yield* loadFollowUpQueueRules;
        const queueDispatchBlocker = queueRules.dispatchBlocker(targetThread, command);
        if (queueDispatchBlocker !== null) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: queueDispatchBlocker,
          });
        }
        queueDispatch = queueRules.dispatchModes(targetThread, command);
      }
      // A null runtime is a review of a stopped session: it holds while no runtime is bound.
      const resumeGuard = command.claudeResumeGuard;
      if (
        resumeGuard &&
        (targetThread.session?.providerName !== "claudeAgent" ||
          (resumeGuard.requireReady && targetThread.session.status !== "ready") ||
          targetThread.session.activeTurnId !== null ||
          (targetThread.session.runtimeSessionId ?? null) !== resumeGuard.runtimeSessionId ||
          (targetThread.latestTurn?.turnId ?? null) !== resumeGuard.latestTurnId ||
          JSON.stringify(targetThread.modelSelection) !==
            JSON.stringify(resumeGuard.modelSelection))
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail:
            "Claude resume review is stale. The session, model, context settings, or latest turn changed. Review and send again.",
        });
      }
      // Server-only fence of an automatic restart continuation: the decider runs serially
      // on the engine's model, so this is atomic against anything accepted after capture.
      const restartGuard = command.restartContinuationGuard;
      if (restartGuard) {
        const blocker = restartContinuationTargetBlocker(targetThread, restartGuard);
        if (blocker !== null) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `Restart continuation target changed (${blocker}).`,
          });
        }
      }
      if (
        targetThread.session?.status === "running" &&
        targetThread.session.activeTurnId !== null
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Thread '${command.threadId}' already has active turn '${targetThread.session.activeTurnId}' and cannot start another turn until it finishes.`,
        });
      }
      // At most one guarded resume per limit: every accepted turn start clears the
      // limit in this same decision, so a second resume finds it gone. A plain resume runs on
      // the limited instance; an account handoff (`handoffInstanceId`) runs on exactly the
      // instance it names, which must be another one. Both builders only name an instance of
      // the limited driver (`findUsageFallbackAccount`).
      const usageLimitGuard = command.usageLimitResumeGuard;
      const currentUsageLimit = targetThread.usageLimit ?? null;
      const usageLimitResumeInstanceId = (command.modelSelection ?? targetThread.modelSelection)
        .instanceId;
      if (
        usageLimitGuard &&
        (currentUsageLimit === null ||
          currentUsageLimit.limitId !== usageLimitGuard.limitId ||
          targetThread.archivedAt !== null ||
          targetThread.session?.status === "running" ||
          targetThread.session?.status === "starting" ||
          targetThread.latestTurn?.state === "running" ||
          (usageLimitGuard.handoffInstanceId === undefined
            ? usageLimitResumeInstanceId !== currentUsageLimit.providerInstanceId
            : // A handoff leaves the limited instance: the thread must still be on it.
              targetThread.modelSelection.instanceId !== currentUsageLimit.providerInstanceId ||
              usageLimitGuard.handoffInstanceId === currentUsageLimit.providerInstanceId ||
              usageLimitResumeInstanceId !== usageLimitGuard.handoffInstanceId))
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "This usage-limit resume is stale: the thread was resumed, changed, or is busy.",
        });
      }

      // Server wake fence (delegation-returns §3.5): delegated results, pull request watch
      // updates, goal continuations and queued follow-ups. A wake is a normal queued turn start that (re)creates or
      // resumes the session, so the thread's turn, runtime and provider instance are not fenced
      // and legacy guard fields are ignored. Pending starts are invisible here; ServerWakeFence's
      // idle rule owns them. A queued follow-up is the user's own message and keeps the model
      // it was queued with; every other wake runs on the thread's model.
      const guard = command.delegationReturnGuard;
      if (
        guard &&
        (targetThread.archivedAt !== null ||
          targetThread.session?.status === "running" ||
          targetThread.session?.status === "starting" ||
          targetThread.latestTurn?.state === "running" ||
          (latestUserMessage(targetThread.messages)?.id ?? null) !== guard.latestUserMessageId ||
          (serverWakeSource(guard) !== "follow-up-queue" &&
            JSON.stringify(command.modelSelection ?? targetThread.modelSelection) !==
              JSON.stringify(targetThread.modelSelection)) ||
          targetThread.projectId !== guard.projectId ||
          targetThread.runtimeMode !== guard.runtimeMode ||
          targetThread.worktreePath !== guard.worktreePath)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: serverWakeCopy(guard).originChanged,
        });
      }
      // The wake's source asked ServerWakeFence before it sent, from the shell it read then: a
      // follow-up queued since still goes first. The source tries again later.
      if (
        guard &&
        followUpQueueHoldsWake(
          followUpQueueWakeView(targetThread.followUpQueue),
          guard.source ?? "delegation-return",
        )
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: SERVER_WAKE_QUEUE_FIRST,
        });
      }
      // usage-limits §5.2: an accepted turn start clears the limit below, and only the user's
      // or the auto-resume's turn may do that. ServerWakeFence holds the wake while the limit
      // applies, so this only fires on a race with a new limit.
      if (
        guard &&
        applicableUsageLimit({
          usageLimit: targetThread.usageLimit,
          modelSelection: command.modelSelection ?? targetThread.modelSelection,
        }) !== null
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: serverWakeCopy(guard).usageLimited,
        });
      }
      const requestedSelection = command.modelSelection ?? targetThread.modelSelection;
      const isStartedThread = targetThread.messages.some((message) => message.role === "user");
      // A fork without a provider-native copy delivers its inherited conversation on its
      // first turn, from its own copied history, which already ends at the fork boundary.
      // Its provenance alone proves that history exists: it may hold no user prompt (an
      // imported turn whose prompt had no text), so no user-message gate applies here.
      const forkHandoffPending = forkContextHandoffPending(targetThread.activities);
      const isContextHandoff =
        forkHandoffPending ||
        (isStartedThread &&
          modelSelectionRequiresContextHandoff({
            canonicalSelection: targetThread.modelSelection,
            targetSelection: requestedSelection,
          }));
      if (isContextHandoff) {
        yield* requireThreadIdleForContextHandoff({ thread: targetThread, command });
      }
      const sourceProposedPlan = command.sourceProposedPlan;
      const sourceThread = sourceProposedPlan
        ? yield* requireThread({
            readModel,
            command,
            threadId: sourceProposedPlan.threadId,
          })
        : null;
      const sourcePlan =
        sourceProposedPlan && sourceThread
          ? sourceThread.proposedPlans.find((entry) => entry.id === sourceProposedPlan.planId)
          : null;
      if (sourceProposedPlan && !sourcePlan) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Proposed plan '${sourceProposedPlan.planId}' does not exist on thread '${sourceProposedPlan.threadId}'.`,
        });
      }
      if (sourceThread && sourceThread.projectId !== targetThread.projectId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Proposed plan '${sourceProposedPlan?.planId}' belongs to thread '${sourceThread.id}' in a different project.`,
        });
      }
      const turnModes = queueDispatch?.modes ?? {
        runtimeMode: targetThread.runtimeMode,
        interactionMode: targetThread.interactionMode,
        tokenMode: normalizeTokenMode(targetThread.tokenMode),
      };
      const modeEvents = (queueDispatch?.drafts ?? []).map(
        (draft) =>
          ({
            ...withEventBase({
              aggregateKind: "thread",
              aggregateId: command.threadId,
              occurredAt: command.createdAt,
              commandId: command.commandId,
            }),
            ...draft,
          }) as PlannedOrchestrationEvent,
      );
      const userMessageEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.message.messageId,
          role: "user",
          text: command.message.text,
          attachments: command.message.attachments,
          // Only a selection the start names: one that names none may keep the session's own
          // (`implicitTurnModelSelection`), so the thread's stored one could misreport it.
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          turnId: null,
          streaming: false,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
      const handoffId = ContextHandoffId.make(`context-handoff:${command.commandId}`);
      const handoffActivityId = EventId.make(`context-handoff-activity:${command.commandId}`);
      const contextHandoffRequestedEvent: Omit<OrchestrationEvent, "sequence"> | null =
        isContextHandoff
          ? {
              ...withEventBase({
                aggregateKind: "thread",
                aggregateId: command.threadId,
                occurredAt: command.createdAt,
                commandId: command.commandId,
              }),
              type: "thread.context-handoff-requested",
              payload: {
                threadId: command.threadId,
                handoffId,
                activityId: handoffActivityId,
                mode: "full-context-fresh-session",
                targetMessageId: command.message.messageId,
                sourceSelection: targetThread.modelSelection,
                targetSelection: requestedSelection,
                ...(targetThread.session?.runtimeSessionId !== undefined
                  ? { sourceRuntimeSessionId: targetThread.session.runtimeSessionId }
                  : {}),
                createdAt: command.createdAt,
              },
            }
          : null;
      const handoffActivityEvent: Omit<OrchestrationEvent, "sequence"> | null = isContextHandoff
        ? {
            ...withEventBase({
              aggregateKind: "thread",
              aggregateId: command.threadId,
              occurredAt: command.createdAt,
              commandId: command.commandId,
            }),
            ...(contextHandoffRequestedEvent !== null
              ? { causationEventId: contextHandoffRequestedEvent.eventId }
              : {}),
            type: "thread.activity-appended",
            payload: {
              threadId: command.threadId,
              activity: {
                id: handoffActivityId,
                tone: "info",
                kind: CONTEXT_HANDOFF_ACTIVITY_KIND,
                summary: "Context handoff requested",
                payload: {
                  schemaVersion: 1,
                  handoffId,
                  mode: "full-context-fresh-session",
                  reason: forkHandoffPending
                    ? "fork"
                    : usageLimitGuard?.handoffInstanceId !== undefined
                      ? "usage-limit"
                      : "model-change",
                  status: "requested",
                  targetMessageId: command.message.messageId,
                  sourceSelection: targetThread.modelSelection,
                  targetSelection: requestedSelection,
                  ...(targetThread.session?.runtimeSessionId !== undefined
                    ? { sourceRuntimeSessionId: targetThread.session.runtimeSessionId }
                    : {}),
                },
                turnId: null,
                createdAt: command.createdAt,
              },
            },
          }
        : null;
      const turnStartRequestedEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        causationEventId: userMessageEvent.eventId,
        type: "thread.turn-start-requested",
        payload: {
          threadId: command.threadId,
          messageId: command.message.messageId,
          ...(command.delegationReturnGuard
            ? { delegationReturnGuard: command.delegationReturnGuard }
            : {}),
          ...(queueDispatch?.queuedOverModelSelection !== undefined
            ? { queuedOverModelSelection: queueDispatch.queuedOverModelSelection }
            : {}),
          ...(command.computerUse ? { computerUse: command.computerUse } : {}),
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(command.titleSeed !== undefined ? { titleSeed: command.titleSeed } : {}),
          runtimeMode: turnModes.runtimeMode,
          interactionMode: turnModes.interactionMode,
          tokenMode: turnModes.tokenMode,
          ...(sourceProposedPlan !== undefined ? { sourceProposedPlan } : {}),
          ...(command.origin !== undefined ? { origin: command.origin } : {}),
          ...(isContextHandoff
            ? {
                contextHandoff: {
                  handoffId,
                  activityId: handoffActivityId,
                  targetMessageId: command.message.messageId,
                },
              }
            : {}),
          ...threadReferencesPayload(command.threadReferences, command.threadId),
          createdAt: command.createdAt,
        },
      };
      const turnEvents: ReadonlyArray<PlannedOrchestrationEvent> =
        isContextHandoff && contextHandoffRequestedEvent && handoffActivityEvent
          ? [
              contextHandoffRequestedEvent,
              handoffActivityEvent,
              userMessageEvent,
              turnStartRequestedEvent,
            ]
          : [userMessageEvent, turnStartRequestedEvent];
      const startGuard = command.delegationReturnGuard;
      const unsettledEvent =
        activityUnsettledEvent({
          command,
          thread: targetThread,
          occurredAt: command.createdAt,
        }) ??
        (isUserOriginatedCommandId(command.commandId) &&
        (startGuard === undefined || serverWakeSource(startGuard) === "follow-up-queue")
          ? settleIntentClearedEvent({
              command,
              thread: targetThread,
              occurredAt: command.createdAt,
            })
          : null);
      const goalEvents =
        command.goal === undefined
          ? []
          : yield* decideCommand({
              readModel,
              command: {
                type: "thread.goal.set",
                commandId: command.commandId,
                threadId: command.threadId,
                ...command.goal,
                createdAt: command.createdAt,
              },
            });
      const limitCleared = usageLimitClearedEvent({
        command,
        thread: targetThread,
        reason: "turn-started",
        occurredAt: command.createdAt,
      });
      // An account handoff explains itself with its `usage-limit` context handoff divider.
      const autoResumedActivity: PlannedOrchestrationEvent | null =
        usageLimitGuard?.origin === "auto" &&
        usageLimitGuard.handoffInstanceId === undefined &&
        currentUsageLimit !== null
          ? {
              ...withEventBase({
                aggregateKind: "thread",
                aggregateId: command.threadId,
                occurredAt: command.createdAt,
                commandId: command.commandId,
              }),
              type: "thread.activity-appended",
              payload: {
                threadId: command.threadId,
                activity: {
                  id: EventId.make(`usage-limit-resumed:${command.commandId}`),
                  tone: "info",
                  kind: "usage-limit.resumed",
                  summary: "Resumed automatically after the usage limit reset",
                  payload: {
                    limitId: currentUsageLimit.limitId,
                    resetAt: currentUsageLimit.resetAt,
                  },
                  turnId: null,
                  createdAt: command.createdAt,
                },
              },
            }
          : null;
      return [
        ...(limitCleared === null ? [] : [limitCleared]),
        ...(Array.isArray(goalEvents) ? goalEvents : [goalEvents]).map((event) =>
          event.type === "thread.goal-updated"
            ? {
                ...event,
                payload: {
                  ...event.payload,
                  goal: {
                    ...event.payload.goal,
                    synchronization: {
                      ...event.payload.goal.synchronization!,
                      deferUntilTurn: true,
                    },
                  },
                },
              }
            : event,
        ),
        ...modeEvents,
        ...(unsettledEvent === null ? turnEvents : [unsettledEvent, ...turnEvents]),
        ...(autoResumedActivity === null ? [] : [autoResumedActivity]),
        // An answer to an optional question whose turn ended: the engine claims the question in
        // this commit's transaction, and this settles it with the message that carries it.
        ...(command.optionalAnswer === undefined
          ? []
          : [
              (yield* Effect.promise(
                () => import("./optionalQuestionAnswers.ts"),
              )).optionalAnswerResolvedEvent(
                withEventBase({
                  aggregateKind: "thread",
                  aggregateId: command.threadId,
                  occurredAt: command.createdAt,
                  commandId: command.commandId,
                }),
                { ...command, optionalAnswer: command.optionalAnswer },
              ),
            ]),
      ];
    }

    case "thread.turn.steer": {
      const targetThread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireUnreservedMessageId(command);
      const activeTurnId = targetThread.session?.activeTurnId ?? null;
      // A steer arriving after its turn ended is not an error: the message stays queued and is
      // sent as the next turn.
      if (
        targetThread.session?.status !== "running" ||
        activeTurnId === null ||
        activeTurnId !== command.expectedTurnId
      ) {
        return planTurnSteerRejection({
          commandId: command.commandId,
          requestCommandId: command.commandId,
          threadId: command.threadId,
          expectedTurnId: command.expectedTurnId,
          messageId: command.message.messageId,
          error: STEER_TURN_ENDED_ERROR,
          reason: "deferred",
          occurredAt: command.requestedAt,
        });
      }
      const steerIntentCleared = isUserOriginatedCommandId(command.commandId)
        ? settleIntentClearedEvent({
            command,
            thread: targetThread,
            occurredAt: command.requestedAt,
          })
        : null;
      const steerRequested: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.requestedAt,
          commandId: command.commandId,
        }),
        type: "thread.turn-steer-requested",
        payload: {
          threadId: command.threadId,
          expectedTurnId: command.expectedTurnId,
          message: command.message,
          ...threadReferencesPayload(command.threadReferences, command.threadId),
          ...(command.origin !== undefined ? { origin: command.origin } : {}),
          createdAt: command.createdAt,
          requestedAt: command.requestedAt,
        },
      };
      return steerIntentCleared === null ? steerRequested : [steerIntentCleared, steerRequested];
    }

    case "thread.turn.interrupt": {
      const targetThread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const resolvedTurnId = command.turnId ?? targetThread.session?.activeTurnId ?? undefined;
      // The user's Stop also stops watching (T3 Code): the agent is no longer to act on
      // pull request news. Agent Control and the node's own interrupts leave watches alone.
      return withWatchesEnded(
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.turn-interrupt-requested",
          payload: {
            threadId: command.threadId,
            ...(resolvedTurnId !== undefined && resolvedTurnId !== null
              ? { turnId: resolvedTurnId }
              : {}),
            createdAt: command.createdAt,
          },
        },
        isUserOriginatedCommandId(command.commandId)
          ? yield* watchesEnded(command, targetThread, "stopped", command.createdAt)
          : [],
      );
    }

    case "thread.approval.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const response: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        }),
        type: "thread.approval-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          decision: command.decision,
          ...(command.approvalIdentity ? { approvalIdentity: command.approvalIdentity } : {}),
          createdAt: command.createdAt,
        },
      };
      return [
        response,
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.activity-appended",
          payload: {
            threadId: command.threadId,
            activity: {
              id: EventId.make(`approval-response:${command.commandId}`),
              kind: "approval.response.submitted",
              tone: "info",
              summary: "Approval response submitted",
              payload: {
                requestId: command.requestId,
                approvalIdentity: command.approvalIdentity,
                responseAttemptId: command.commandId,
                responseState: "submitting",
                decision: command.decision,
              },
              turnId: null,
              createdAt: command.createdAt,
            },
          },
        },
      ];
    }

    case "thread.user-input.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const response: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        }),
        type: "thread.user-input-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          answers: command.answers,
          ...(command.userInputIdentity ? { userInputIdentity: command.userInputIdentity } : {}),
          createdAt: command.createdAt,
        },
      };
      return [
        response,
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.activity-appended",
          payload: {
            threadId: command.threadId,
            activity: {
              id: EventId.make(`question-response:${command.commandId}`),
              kind: "user-input.response.submitted",
              tone: "info",
              summary: "Question response submitted",
              payload: {
                requestId: command.requestId,
                userInputIdentity: command.userInputIdentity,
                responseAttemptId: command.commandId,
                responseState: "submitting",
              },
              turnId: null,
              createdAt: command.createdAt,
            },
          },
        },
      ];
    }

    case "thread.checkpoint.revert":
    case "thread.conversation.revert":
    case "thread.files.revert": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      yield* requireThreadReadyForCheckpointRevert({
        readModel,
        thread,
        command,
        nowMs: Date.now(),
      });
      // Journaled from the first phase on, so recovery keeps the files (or the
      // conversation) too.
      const scope =
        command.type === "thread.conversation.revert"
          ? { restoreFiles: false as const }
          : command.type === "thread.files.revert"
            ? { rollbackConversation: false as const }
            : {};
      const eventBase = () =>
        withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        });
      const revertEvents: Array<PlannedOrchestrationEvent> = [
        {
          ...eventBase(),
          type: "thread.activity-appended",
          payload: {
            threadId: command.threadId,
            activity: makeCheckpointRevertActivity({
              revertRequestId: command.commandId,
              turnCount: command.turnCount,
              status: "requested",
              ...scope,
              // Server time, like every later phase: the journal orders reverts by
              // createdAt, so it must not mix the client's clock with the server's.
              createdAt: nowIso(),
            }),
          },
        },
        {
          ...eventBase(),
          type: "thread.checkpoint-revert-requested",
          payload: {
            threadId: command.threadId,
            turnCount: command.turnCount,
            ...scope,
            createdAt: command.createdAt,
          },
        },
      ];
      // Never "continue" into a reverted conversation.
      const limitCleared = usageLimitClearedEvent({
        command,
        thread,
        reason: "reverted",
        occurredAt: command.createdAt,
      });
      return limitCleared === null ? revertEvents : [...revertEvents, limitCleared];
    }

    case "thread.session.stop": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Only the explicit "Stop session" action ends watches: a workspace switch and the
      // node's own stops (archive, checkout removal, chat promotion) also stop sessions.
      return withWatchesEnded(
        {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.session-stop-requested",
          payload: {
            threadId: command.threadId,
            createdAt: command.createdAt,
          },
        },
        command.userStop === true && isUserOriginatedCommandId(command.commandId)
          ? yield* watchesEnded(command, thread, "stopped", command.createdAt)
          : [],
      );
    }

    case "worktree.create": {
      yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "worktree.created",
        payload: {
          worktreeId: command.worktreeId,
          projectId: command.projectId,
          branch: command.branch,
          worktreePath: command.worktreePath,
          origin: command.origin,
          prNumber: command.prNumber,
          issueNumber: command.issueNumber,
          prTitle: command.prTitle,
          issueTitle: command.issueTitle,
          workItemProvider: command.workItemProvider ?? null,
          workItemKey: command.workItemKey ?? null,
          workItemTitle: command.workItemTitle ?? null,
          workItemState: command.workItemState ?? null,
          workItemStateName: command.workItemStateName ?? null,
          workItemUrl: command.workItemUrl ?? null,
          pullRequests: initialPullRequestLinks({
            origin: command.origin,
            prNumber: command.prNumber,
            prTitle: command.prTitle,
            createdAt: command.createdAt,
          }),
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "worktree.archive": {
      // Archiving hides a record; it never touches the checkout or the branch.
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      if (worktree.origin === "main") {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The main workspace cannot be archived.",
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.archivedAt,
          commandId: command.commandId,
        }),
        type: "worktree.archived",
        payload: {
          worktreeId: command.worktreeId,
          archivedAt: command.archivedAt,
          deletedBranch: command.deletedBranch,
        },
      };
    }

    case "worktree.meta.update": {
      if (command.expectedBranch !== undefined) {
        const worktree = yield* requireWorktree({
          readModel,
          command,
          worktreeId: command.worktreeId,
        });
        yield* requireBranchPrecondition({
          command,
          subject: `Workspace '${command.worktreeId}'`,
          current: worktree.branch,
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.changedAt,
          commandId: command.commandId,
        }),
        type: "worktree.metaUpdated",
        payload: {
          worktreeId: command.worktreeId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.branch !== undefined ? { branch: command.branch } : {}),
          changedAt: command.changedAt,
        },
      };
    }

    case "worktree.source-control-state.update": {
      const worktree = findWorktreeById(readModel, command.worktreeId);
      const base = withEventBase({
        aggregateKind: "worktree",
        aggregateId: command.worktreeId,
        occurredAt: command.updatedAt,
        commandId: command.commandId,
      });
      if (!worktree) {
        // Unknown to the read model (projection lag): keep the plain update.
        return {
          ...base,
          type: "worktree.sourceControlStateUpdated",
          payload: {
            worktreeId: command.worktreeId,
            ...(command.prNumber !== undefined ? { prNumber: command.prNumber } : {}),
            ...(command.prTitle !== undefined ? { prTitle: command.prTitle } : {}),
            prState: command.prState,
            prIsDraft: command.prIsDraft,
            ...(command.prTerminalAt !== undefined ? { prTerminalAt: command.prTerminalAt } : {}),
            issueState: command.issueState,
            updatedAt: command.updatedAt,
          },
        };
      }
      // A pull request number links (or refreshes) that pull request; without
      // one, the update refreshes the current one. The workspace keeps the rest.
      const pullRequests = applySourceControlStateToPullRequestLinks(
        readWorktreePullRequestLinks(worktree),
        command,
        worktree.prNumber,
      );
      return {
        ...base,
        type: "worktree.sourceControlStateUpdated",
        payload: {
          worktreeId: command.worktreeId,
          ...currentPullRequestFields(pullRequests),
          issueState: command.issueState,
          pullRequests,
          updatedAt: command.updatedAt,
        },
      };
    }

    case "worktree.pull-requests.update": {
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      const pullRequests = applyPullRequestLinkChanges(
        readWorktreePullRequestLinks(worktree),
        { upserts: command.upserts, dismissals: command.dismissals },
        command.updatedAt,
      );
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.updatedAt,
          commandId: command.commandId,
        }),
        type: "worktree.sourceControlStateUpdated",
        payload: {
          worktreeId: command.worktreeId,
          ...currentPullRequestFields(pullRequests),
          issueState:
            command.issueState !== undefined ? command.issueState : (worktree.issueState ?? null),
          pullRequests,
          updatedAt: command.updatedAt,
        },
      };
    }

    case "worktree.restore": {
      yield* requireWorktreeNotDeleted({ readModel, command, worktreeId: command.worktreeId });
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.restoredAt,
          commandId: command.commandId,
        }),
        type: "worktree.restored",
        payload: {
          worktreeId: command.worktreeId,
          ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
          restoredAt: command.restoredAt,
        },
      };
    }

    case "worktree.delete": {
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      if (worktree.origin === "main") {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The main workspace record is protected.",
        });
      }
      // A workspace record is provenance for its conversations. It is never deleted
      // around them, and conversations are never deleted or moved to another
      // workspace (silently resuming in main) to make room for it.
      if (command.sessions === "delete") {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail:
            "Workspace actions never delete conversations. Move conversations to Trash individually.",
        });
      }
      const referencing = listThreadsByWorktree(readModel, worktree).filter(
        (thread) => isThreadLive(thread) || isThreadTrashed(thread),
      );
      if (referencing.length > 0) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Workspace '${command.worktreeId}' still records ${referencing.length} conversation(s); remove its checkout instead to keep their provenance.`,
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.deletedAt,
          commandId: command.commandId,
        }),
        type: "worktree.deleted",
        payload: {
          worktreeId: command.worktreeId,
          deletedAt: command.deletedAt,
          deletedBranch: command.deletedBranch,
        },
      };
    }

    case "worktree.checkout.remove": {
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      const project = yield* requireProject({ readModel, command, projectId: worktree.projectId });
      if (
        worktree.origin === "main" ||
        worktree.worktreePath === null ||
        worktree.worktreePath === project.workspaceRoot
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The project root/main checkout is never a removable workspace.",
        });
      }
      // Deleting a workspace whose checkout is already removed only re-records the
      // removal as deleted; a deleted workspace is final.
      if (
        worktree.checkoutRemovedAt != null &&
        (command.reason !== "deleted" || worktree.checkoutRemovalReason === "deleted")
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail:
            worktree.checkoutRemovalReason === "deleted"
              ? `Workspace '${command.worktreeId}' was deleted.`
              : `Workspace '${command.worktreeId}' already records its checkout as removed.`,
        });
      }
      const removed: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.removedAt,
          commandId: command.commandId,
        }),
        type: "worktree.checkoutRemoved",
        payload: {
          worktreeId: command.worktreeId,
          reason: command.reason,
          removedAt: command.removedAt,
        },
      };
      // Watches end with the checkout: the chats working in it take no more turns, and a
      // pull request linked to it lost the workspace it was read from. They end first, so the
      // command's last event (its receipt) stays the workspace's.
      const attachedThreadIds = new Set(
        listThreadsByWorktree(readModel, worktree).map((thread) => thread.id),
      );
      const watchesEnded = readModel.threads.flatMap((thread) => {
        const watches = thread.pullRequestWatchState?.active ?? [];
        if (watches.length === 0) return [];
        const ending = attachedThreadIds.has(thread.id)
          ? undefined
          : new Set(
              watches
                .filter((watch) => watch.worktreeId === command.worktreeId)
                .map((watch) => watch.watchId),
            );
        const ended = pullRequestWatchesEndedEvent({
          command,
          thread,
          reason: "unlinked",
          occurredAt: command.removedAt,
          ...(ending === undefined ? {} : { watchIds: ending }),
        });
        return ended === null ? [] : [ended];
      });
      if (worktree.archivedAt !== null) return [...watchesEnded, removed];
      return [
        ...watchesEnded,
        removed,
        {
          ...withEventBase({
            aggregateKind: "worktree",
            aggregateId: command.worktreeId,
            occurredAt: command.removedAt,
            commandId: command.commandId,
          }),
          type: "worktree.archived",
          payload: {
            worktreeId: command.worktreeId,
            archivedAt: command.removedAt,
            deletedBranch: false,
          },
        },
      ];
    }

    case "worktree.relocate": {
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      if (
        worktree.origin === "main" ||
        worktree.checkoutRemovedAt != null ||
        worktree.projectId !== command.projectId ||
        worktree.worktreePath !== command.sourcePath ||
        worktree.updatedAt !== command.expectedUpdatedAt
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Workspace changed before its managed checkout relocation could commit.",
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.relocatedAt,
          commandId: command.commandId,
        }),
        type: "worktree.relocated",
        payload: {
          worktreeId: command.worktreeId,
          projectId: command.projectId,
          sourcePath: command.sourcePath,
          destinationPath: command.destinationPath,
          relocatedAt: command.relocatedAt,
        },
      };
    }

    case "worktree.checkout.restore": {
      yield* requireWorktreeNotDeleted({ readModel, command, worktreeId: command.worktreeId });
      const worktree = yield* requireWorktree({
        readModel,
        command,
        worktreeId: command.worktreeId,
      });
      if (worktree.checkoutRemovedAt == null) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Workspace '${command.worktreeId}' does not record a removed checkout.`,
        });
      }
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.restoredAt,
          commandId: command.commandId,
        }),
        type: "worktree.checkoutRestored",
        payload: {
          worktreeId: command.worktreeId,
          worktreePath: command.worktreePath,
          restoredAt: command.restoredAt,
        },
      };
    }

    case "thread.attach-to-worktree": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.attachedAt,
          commandId: command.commandId,
        }),
        type: "thread.attachedToWorktree",
        payload: {
          threadId: command.threadId,
          worktreeId: command.worktreeId,
          attachedAt: command.attachedAt,
        },
      };
    }

    case "thread.status-bucket.override": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.changedAt,
          commandId: command.commandId,
        }),
        type: "thread.statusBucketOverridden",
        payload: {
          threadId: command.threadId,
          bucket: command.bucket,
          changedAt: command.changedAt,
        },
      };
    }

    case "thread.manual-position.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.changedAt,
          commandId: command.commandId,
        }),
        type: "thread.manualPositionSet",
        payload: {
          threadId: command.threadId,
          position: command.position,
          changedAt: command.changedAt,
        },
      };
    }

    case "worktree.manual-position.set": {
      return {
        ...withEventBase({
          aggregateKind: "worktree",
          aggregateId: command.worktreeId,
          occurredAt: command.changedAt,
          commandId: command.commandId,
        }),
        type: "worktree.manualPositionSet",
        payload: {
          worktreeId: command.worktreeId,
          position: command.position,
          changedAt: command.changedAt,
        },
      };
    }

    case "thread.session.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Atomic against server-decided transitions: an update from a runtime that has since
      // been replaced or stopped must not overwrite the session bound now.
      if (
        command.expectedRuntime !== undefined &&
        runtimeSessionMismatch(thread.session, command.expectedRuntime) !== null
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: SUPERSEDED_RUNTIME_SESSION_SET_DETAIL,
        });
      }
      // The decider is the one place that decides which turn a release ends and how,
      // using the authoritative in-memory model; every reducer applies `releasedTurn`.
      const releasedTurn = resolveReleasedTurn({
        thread,
        nextSession: command.session,
        outcome: command.turnOutcome,
      });
      const sessionEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {},
        }),
        type: "thread.session-set",
        payload: {
          threadId: command.threadId,
          session: command.session,
          ...(releasedTurn ? { releasedTurn } : {}),
        },
      };
      // A provider error wakes a snoozed thread; a release the server decided on its own
      // (startup reconciliation, a handoff rollback) is not new activity and does not.
      if (command.session.status === "error" && command.wakesSnoozed !== false) {
        const wake = activityUnsnoozedEvent({
          command,
          thread,
          occurredAt: command.session.updatedAt,
        });
        if (wake) return [wake, sessionEvent];
      }
      if (command.session.status !== "starting" && command.session.status !== "running") {
        return sessionEvent;
      }
      // A different turn running (a provider wake, a send that raced the record) makes the
      // recorded limit stale.
      const limitCleared =
        command.session.status === "running" &&
        command.session.activeTurnId !== null &&
        thread.usageLimit != null &&
        thread.usageLimit.turnId !== command.session.activeTurnId
          ? usageLimitClearedEvent({
              command,
              thread,
              reason: "turn-started",
              occurredAt: command.createdAt,
            })
          : null;
      const unsettledEvent = activityUnsettledEvent({
        command,
        thread,
        occurredAt: command.createdAt,
      });
      if (limitCleared === null && unsettledEvent === null) return sessionEvent;
      return [
        ...(limitCleared === null ? [] : [limitCleared]),
        ...(unsettledEvent === null ? [] : [unsettledEvent]),
        sessionEvent,
      ];
    }

    case "thread.history.restore": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (
        thread.updatedAt !== command.expectedUpdatedAt ||
        thread.session?.providerInstanceId !== command.providerInstanceId ||
        thread.session.runtimeSessionId !== command.runtimeSessionId
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Thread changed while provider history was being read; retry recovery.",
        });
      }
      const events: Array<PlannedOrchestrationEvent> = [];
      const base = () =>
        withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        });
      for (const message of command.messages) {
        events.push({
          ...base(),
          type: "thread.message-sent",
          payload: {
            threadId: command.threadId,
            messageId: message.id,
            role: message.role,
            text: message.text,
            turnId: message.turnId,
            streaming: false,
            createdAt: message.createdAt,
            updatedAt: command.createdAt,
          },
        });
      }
      for (const activity of command.activities) {
        events.push({
          ...base(),
          type: "thread.activity-appended",
          payload: {
            threadId: command.threadId,
            activity,
          },
        });
      }
      if (
        thread.session.activeTurnId &&
        command.completedTurnIds.includes(thread.session.activeTurnId)
      ) {
        const failed = command.failedTurnIds.includes(thread.session.activeTurnId);
        const restoredSession = {
          ...thread.session,
          status: failed ? ("error" as const) : ("ready" as const),
          activeTurnId: null,
          lastError: failed ? "Codex reported that the recovered turn failed." : null,
          updatedAt: command.createdAt,
        };
        const releasedTurn = resolveReleasedTurn({
          thread,
          nextSession: restoredSession,
          outcome: {
            turnId: thread.session.activeTurnId,
            state: failed ? "error" : "completed",
            reason: TURN_FINALIZATION_REASON.providerHistory,
            completedAt: command.createdAt,
          },
        });
        events.push({
          ...base(),
          type: "thread.session-set",
          payload: {
            threadId: command.threadId,
            session: restoredSession,
            ...(releasedTurn ? { releasedTurn } : {}),
          },
        });
      }
      return events;
    }

    case "thread.message.assistant.delta": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          text: command.delta,
          turnId: command.turnId ?? null,
          streaming: true,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.message.assistant.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          text: command.text ?? "",
          ...(command.attachments !== undefined ? { attachments: command.attachments } : {}),
          turnId: command.turnId ?? null,
          streaming: false,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.proposed-plan.upsert": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.proposed-plan-upserted",
        payload: {
          threadId: command.threadId,
          proposedPlan: command.proposedPlan,
        },
      };
    }

    case "thread.turn.diff.complete": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const event: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.turn-diff-completed",
        payload: {
          threadId: command.threadId,
          turnId: command.turnId,
          checkpointTurnCount: command.checkpointTurnCount,
          checkpointRef: command.checkpointRef,
          status: command.status,
          files: command.files,
          assistantMessageId: command.assistantMessageId ?? null,
          completedAt: command.completedAt,
        },
      };
      const wake = activityUnsnoozedEvent({ command, thread, occurredAt: command.completedAt });
      return wake ? [wake, event] : event;
    }

    case "thread.revert.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        }),
        type: "thread.reverted",
        payload: {
          threadId: command.threadId,
          turnCount: command.turnCount,
          ...(command.droppedTurnIds !== undefined
            ? { droppedTurnIds: command.droppedTurnIds }
            : {}),
          ...(command.latestTurn !== undefined ? { latestTurn: command.latestTurn } : {}),
        },
      };
    }

    case "thread.activity.append": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Any kind may name the request it belongs to (approvals, questions, secrets).
      const payloadRecord = activityPayloadRecord(command.activity.payload);
      const requestId =
        typeof payloadRecord?.requestId === "string"
          ? (payloadRecord.requestId as OrchestrationEvent["metadata"]["requestId"])
          : undefined;
      const activity =
        command.activity.kind === "approval.requested" ||
        command.activity.kind === "user-input.requested"
          ? {
              ...command.activity,
              payload: {
                ...payloadRecord,
                [command.activity.kind === "approval.requested"
                  ? "approvalIdentity"
                  : "userInputIdentity"]: {
                  requestEventId: command.activity.id,
                  ...(typeof payloadRecord?.runtimeSessionId === "string"
                    ? { runtimeSessionId: payloadRecord.runtimeSessionId }
                    : {}),
                },
              },
            }
          : command.activity;
      const activityEvent: PlannedOrchestrationEvent = {
        ...withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          ...(requestId !== undefined ? { metadata: { requestId } } : {}),
        }),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity,
        },
      };
      if (
        command.activity.kind !== "approval.requested" &&
        command.activity.kind !== "user-input.requested"
      ) {
        return activityEvent;
      }
      const unsettledEvent = activityUnsettledEvent({
        command,
        thread,
        occurredAt: command.createdAt,
      });
      return unsettledEvent === null ? activityEvent : [unsettledEvent, activityEvent];
    }

    case "thread.turn.steer.resolve": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const resolvedAt = command.resolution.resolvedAt;
      if (command.resolution.status === "accepted") {
        if (command.resolution.turnId !== command.expectedTurnId) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `Accepted steer turn '${command.resolution.turnId}' does not match expected turn '${command.expectedTurnId}'.`,
          });
        }
        const messageEvent: PlannedOrchestrationEvent = {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: resolvedAt,
            commandId: command.commandId,
          }),
          type: "thread.message-sent",
          payload: {
            threadId: command.threadId,
            messageId: command.message.messageId,
            role: "user",
            text: command.message.text,
            attachments: command.message.attachments,
            dispatchMode: "steer",
            turnId: command.resolution.turnId,
            streaming: false,
            createdAt: command.createdAt,
            updatedAt: resolvedAt,
          },
        };
        const acceptedEvent: PlannedOrchestrationEvent = {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: resolvedAt,
            commandId: command.commandId,
          }),
          causationEventId: messageEvent.eventId,
          type: "thread.turn-steer-accepted",
          payload: {
            threadId: command.threadId,
            messageId: command.message.messageId,
            expectedTurnId: command.expectedTurnId,
            turnId: command.resolution.turnId,
            resolvedAt,
          },
        };
        return [messageEvent, acceptedEvent];
      }

      return planTurnSteerRejection({
        commandId: command.commandId,
        requestCommandId: command.requestCommandId,
        threadId: command.threadId,
        expectedTurnId: command.expectedTurnId,
        messageId: command.message.messageId,
        error: command.resolution.error,
        reason: command.resolution.reason ?? "failed",
        deliveryUncertain: command.resolution.deliveryUncertain,
        restartedTurn: command.resolution.restartedTurn,
        occurredAt: resolvedAt,
      });
    }

    default: {
      command satisfies never;
      const fallback = command as never as { type: string };
      return yield* new OrchestrationCommandInvariantError({
        commandType: fallback.type,
        detail: `Unknown command type: ${fallback.type}`,
      });
    }
  }
});

/**
 * `decided`, after what it ends of a project's bot: first, because a deletion is its thread's last
 * word. Every command that takes a thread out of its project goes through here, whatever its path.
 */
const withBotsEnded = Effect.fnUntraced(function* (
  command: OrchestrationCommand,
  readModel: OrchestrationReadModel,
  decided: DecideOrchestrationCommandResult,
) {
  const events = plannedEventList(decided);
  if (!projectBotConcernedBy(readModel, events)) return decided;
  const ended = (yield* loadProjectBotRules).endedBy(readModel, events);
  return ended.length === 0 ? decided : [...projectBotEvents(command, ended, nowIso()), ...events];
});

/**
 * Decides one command: its own events, then the follow-up queue events they cause in the same
 * batch (a Stop's hold, a sent message leaving the queue, Trash ending it; `followUpQueueFollowOns`).
 */

/**
 * The pin and archive changes of a `project.meta.update`: only a flag that changes the state
 * stamps a time, so re-pinning keeps the first pin's order and a no-op stays one.
 */
function projectOrganizationChanges(
  project: Pick<OrchestrationProject, "pinnedAt" | "archivedAt">,
  command: { readonly pinned?: boolean | undefined; readonly archived?: boolean | undefined },
  occurredAt: string,
): { pinnedAt?: string | null; archivedAt?: string | null } {
  const pinned = (project.pinnedAt ?? null) !== null;
  const archived = (project.archivedAt ?? null) !== null;
  return {
    ...(command.pinned !== undefined && command.pinned !== pinned
      ? { pinnedAt: command.pinned ? occurredAt : null }
      : {}),
    ...(command.archived !== undefined && command.archived !== archived
      ? { archivedAt: command.archived ? occurredAt : null }
      : {}),
  };
}

export const decideOrchestrationCommand = Effect.fn("decideOrchestrationCommand")(function* ({
  command,
  readModel,
}: {
  readonly command: OrchestrationCommand;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<DecideOrchestrationCommandResult, OrchestrationCommandInvariantError> {
  const decided = yield* withBotsEnded(
    command,
    readModel,
    yield* decideCommand({ command, readModel }),
  );
  const events = plannedEventList(decided);
  // Only a thread with a queue can need queue events; the rules load for those alone.
  if (!followUpQueueConcernedBy(readModel, events)) return decided;
  const followOns = (yield* loadFollowUpQueueRules).followOns({ command, readModel, events });
  if (followOns.length === 0) return decided;
  return [...events, ...followOns.map((draft) => followUpQueueEvent(command, draft))];
});
