import {
  isApprovalActivity,
  isUserInputActivity,
  readApprovalActivityPayload,
  readUserInputActivityPayload,
} from "@ryco/shared/threadActivityPayloads";
import {
  storageLifecycleLock,
  storagePathBlocker,
  isWorktreeRelocationBlocked,
  canonicalStoragePath,
} from "../../storage/lifecycle.ts";
import { ProjectionThreadUserInputRequestRepository } from "../../persistence/Services/ProjectionThreadUserInputRequests.ts";
import { ProjectionThreadUserInputRequestRepositoryLive } from "../../persistence/Layers/ProjectionThreadUserInputRequests.ts";
import { ApprovalRequestId, PROJECT_RELOCATION_PENDING_MESSAGE } from "@ryco/contracts";
import {
  requireApprovalClaim,
  requireApprovalSource,
  requireUserInputClaim,
  questionAsCallback,
} from "../approvalResponses.ts";
import { ProjectionPendingApprovalRepository } from "../../persistence/Services/ProjectionPendingApprovals.ts";
import { ProjectionPendingApprovalRepositoryLive } from "../../persistence/Layers/ProjectionPendingApprovals.ts";
import { ProviderEffectIntentRepository } from "../../persistence/Services/ProviderEffectIntents.ts";
import { ProviderEffectIntentRepositoryLive } from "../../persistence/Layers/ProviderEffectIntents.ts";
import type {
  OrchestrationEvent,
  OrchestrationReadModel,
  ProjectId,
  ThreadId,
  WorktreeId,
} from "@ryco/contracts";
import { OrchestrationCommand } from "@ryco/contracts";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Metric,
  Option,
  PubSub,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  metricAttributes,
  orchestrationCommandAckDuration,
  orchestrationCommandsTotal,
  orchestrationCommandDuration,
} from "../../observability/Metrics.ts";
import { makeServerQueueMetrics } from "../../observability/QueueMetrics.ts";
import { toPersistenceSqlError } from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { orderBySequence } from "../sequenceOrderedStream.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import {
  OrchestrationCommandAdmissionError,
  OrchestrationCommandInvariantError,
  OrchestrationCommandPreviouslyRejectedError,
  type OrchestrationDispatchError,
  type OrchestrationProjectorDecodeError,
} from "../Errors.ts";
import {
  deletedWorkspaceTurnBlocker,
  findThreadWorktree,
  requireNoBackgroundWorkForModelSwitch,
} from "../commandInvariants.ts";
import { ThreadBackgroundLivenessService } from "../ThreadBackgroundLiveness.ts";
import { ThreadSessionModelSelectionsService } from "../ThreadSessionModelSelections.ts";
import { createSidebarUndoReceipts } from "../sidebarUndo.ts";
import { isProcessScopedCommandId, makeProcessScopedReceipts } from "../processScopedCommandIds.ts";
import { decideOrchestrationCommand } from "../decider.ts";
import { createWorkspaceCommitFence } from "../workspaceCommitFence.ts";
import { createEmptyReadModel, projectEvent } from "../projector.ts";
import { findThreadInArray } from "../threadIndex.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { trackStartupPhase } from "../../startupStallMonitor.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";

interface CommandEnvelope {
  command: OrchestrationCommand;
  result: Deferred.Deferred<{ sequence: number }, OrchestrationDispatchError>;
  startedAtMs: number;
  admission?: Parameters<OrchestrationEngineShape["dispatch"]>[1];
}

/**
 * Commands that are accepted when there is nothing left to change: a follow-up that was already
 * queued or sent, a released hold, a bot or a place with it that is already as asked. Any other
 * command without events is a mistake and is refused.
 */
const mayChangeNothing = (type: OrchestrationCommand["type"]): boolean =>
  type.startsWith("thread.queue.") ||
  type === "project.bot.set" ||
  type === "project.bot.remove" ||
  type === "thread.bot-membership.set";

function commandToAggregateRef(command: OrchestrationCommand): {
  readonly aggregateKind: "project" | "thread" | "worktree";
  readonly aggregateId: ProjectId | ThreadId | WorktreeId;
} {
  switch (command.type) {
    case "project.create":
    case "project.meta.update":
    case "project.avatar.set":
    case "project.bot.set":
    case "project.bot.remove":
    case "project.delete":
      return {
        aggregateKind: "project",
        aggregateId: command.projectId,
      };
    case "worktree.create":
    case "worktree.archive":
    case "worktree.meta.update":
    case "worktree.source-control-state.update":
    case "worktree.pull-requests.update":
    case "worktree.restore":
    case "worktree.delete":
    case "worktree.checkout.remove":
    case "worktree.checkout.restore":
    case "worktree.relocate":
    case "worktree.manual-position.set":
      return {
        aggregateKind: "worktree",
        aggregateId: command.worktreeId,
      };
    case "thread.create":
    case "thread.delegated.create":
    case "thread.fork.create":
    case "thread.carried-files.arrive":
    case "thread.delete":
    case "thread.trash":
    case "thread.untrash":
    case "thread.sidebar.undo":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.project.move":
    case "thread.continuation.record":
    case "thread.hide":
    case "thread.unhide":
    case "thread.tag.set":
    case "thread.work-group.rename":
    case "thread.work-group.record":
    case "thread.temporary.set":
    case "thread.temporary.close":
    case "thread.temporary.delete":
    case "thread.bot-membership.set":
    case "thread.settle-when-idle":
    case "thread.usage-limit.record":
    case "thread.usage-limit.configure":
    case "thread.settle":
    case "thread.unsettle":
    case "thread.meta.update":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.token-mode.set":
    case "thread.tool-overrides.set":
    case "thread.goal.set":
    case "thread.goal.clear":
    case "thread.goal.sync":
    case "thread.goal.provider-clear":
    case "thread.turn.start":
    case "thread.turn.steer":
    case "thread.turn.steer.resolve":
    case "thread.turn.interrupt":
    case "thread.approval.respond":
    case "thread.user-input.respond":
    case "thread.checkpoint.revert":
    case "thread.conversation.revert":
    case "thread.files.revert":
    case "thread.session.stop":
    case "thread.attach-to-worktree":
    case "thread.status-bucket.override":
    case "thread.manual-position.set":
    case "thread.session.set":
    case "thread.message.assistant.delta":
    case "thread.message.assistant.complete":
    case "thread.history.import":
    case "thread.history.restore":
    case "thread.proposed-plan.upsert":
    case "thread.turn.diff.complete":
    case "thread.activity.append":
    case "thread.revert.complete":
    case "thread.pull-request-watch.update":
    case "thread.command-watch.update":
    case "thread.command-watch.stop":
    case "thread.queue.add":
    case "thread.queue.edit":
    case "thread.queue.move":
    case "thread.queue.remove":
    case "thread.queue.steer":
    case "thread.queue.hold":
    case "thread.queue.resume":
    case "thread.queue.retry":
    case "thread.queue.hold.record":
      return {
        aggregateKind: "thread",
        aggregateId: command.threadId,
      };
  }
}

/**
 * Live window of the domain-event bus. A subscriber further behind than this reads the events it
 * missed from the event store instead of holding back the command worker.
 */
export const ORCHESTRATION_DOMAIN_EVENT_BUS_CAPACITY = 4_096;

/** A failed read of missed events is retried after 50 ms, doubling up to every 5 s. */
const MISSED_EVENTS_READ_RETRY = Schedule.min([
  Schedule.exponential("50 millis"),
  Schedule.spaced("5 seconds"),
]);

export interface OrchestrationEngineOptions {
  /** Test seam: the live window of the domain-event bus. */
  readonly domainEventBusCapacity?: number;
}

const makeOrchestrationEngine = Effect.fnUntraced(function* (
  options: OrchestrationEngineOptions = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const approvals = yield* ProjectionPendingApprovalRepository;
  const questions = yield* ProjectionThreadUserInputRequestRepository;
  const eventStore = yield* OrchestrationEventStore;
  const commandReceiptRepository = yield* OrchestrationCommandReceiptRepository;
  const projectionPipeline = yield* OrchestrationProjectionPipeline;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const providerEffectIntents = yield* ProviderEffectIntentRepository;
  // Optional so engines built without runtime ingestion (tests, tools) skip the
  // background-work model-switch check instead of requiring the registry.
  const backgroundLiveness = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadBackgroundLivenessService),
  );
  // What each session runs, as the provider command reactor applied it: a pick a client stored
  // on the thread since then still restarts a Claude session at the next turn.
  const sessionModelSelections = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadSessionModelSelectionsService),
  );

  const sidebarUndo = createSidebarUndoReceipts();
  const processScopedReceipts = makeProcessScopedReceipts();
  let commandReadModel = createEmptyReadModel(new Date().toISOString());

  let workspaceAuthorityHealthy = true;
  const workspaceCommitFence = createWorkspaceCommitFence(() => commandReadModel);

  const commandQueue = yield* Queue.bounded<CommandEnvelope>(1_024);
  const commandQueueMetrics = yield* makeServerQueueMetrics({
    queue: "orchestration.command",
    component: "OrchestrationEngine",
  });
  // Never back-pressures: reactors dispatch commands while they consume these events, so waiting
  // for a slow subscriber here would stop the only command worker. A subscriber that falls behind
  // the live window reads the missed range from the event store (subscribeDomainEvents).
  const eventPubSub = yield* PubSub.sliding<OrchestrationEvent>(
    options.domainEventBusCapacity ?? ORCHESTRATION_DOMAIN_EVENT_BUS_CAPACITY,
  );
  const domainEventBusMetrics = yield* makeServerQueueMetrics({
    queue: "orchestration.domain-events",
    component: "OrchestrationEngine",
  });
  // Orders publication against subscription, so each subscription's starting cursor is exact.
  const publicationLock = yield* Semaphore.make(1);
  /** Highest sequence handed to the bus: the store head at boot until this process publishes. */
  let lastPublishedSequence = 0;
  /**
   * The shared thread list's feed (shellSnapshotCopy.ts), set once projections caught up at boot.
   * Every event is recorded before it is published, so a reader that saw it finds it recorded.
   */
  let recordShellChanges: ((events: ReadonlyArray<OrchestrationEvent>) => void) | undefined;
  /**
   * Publishes committed events (ascending) in one batch, each at most once: the reconcile path
   * re-reads events that may already be published. Never waits for a subscriber: the sliding bus
   * drops its oldest event instead, and that subscriber replays it.
   */
  const publishCommittedEvents = (events: ReadonlyArray<OrchestrationEvent>) =>
    publicationLock
      .withPermits(1)(
        Effect.suspend(() => {
          const unpublished = events.filter((event) => event.sequence > lastPublishedSequence);
          const last = unpublished.at(-1);
          if (last === undefined) return Effect.void;
          recordShellChanges?.(unpublished);
          return PubSub.publishAll(eventPubSub, unpublished).pipe(
            Effect.andThen(
              Effect.sync(() => {
                lastPublishedSequence = last.sequence;
              }),
            ),
          );
        }),
      )
      .pipe(Effect.uninterruptible);

  const projectEventsOntoReadModel = (
    baseReadModel: OrchestrationReadModel,
    events: ReadonlyArray<OrchestrationEvent>,
  ): Effect.Effect<OrchestrationReadModel, OrchestrationProjectorDecodeError, never> =>
    Effect.gen(function* () {
      let nextReadModel = baseReadModel;
      for (const event of events) {
        nextReadModel = yield* projectEvent(nextReadModel, event);
      }
      return nextReadModel;
    });

  const processEnvelope = (envelope: CommandEnvelope): Effect.Effect<void> => {
    const dispatchStartSequence = commandReadModel.snapshotSequence;
    const processingStartedAtMs = Date.now();
    const aggregateRef = commandToAggregateRef(envelope.command);
    const baseMetricAttributes = {
      commandType: envelope.command.type,
      aggregateKind: aggregateRef.aggregateKind,
    } as const;
    const reconcileReadModelAfterDispatchFailure = Effect.gen(function* () {
      const persistedEvents = yield* Stream.runCollect(
        eventStore.readFromSequence(dispatchStartSequence),
      ).pipe(Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)));
      if (persistedEvents.length === 0) {
        workspaceCommitFence.publish();
        workspaceAuthorityHealthy = true;
        return;
      }

      // A failure after the commit already advanced the model: fold only what it lacks.
      const appliedThrough = commandReadModel.snapshotSequence;
      const unapplied = persistedEvents.filter((event) => event.sequence > appliedThrough);
      if (unapplied.length > 0) {
        commandReadModel = yield* projectEventsOntoReadModel(commandReadModel, unapplied);
      }
      workspaceCommitFence.publish();
      workspaceAuthorityHealthy = true;

      yield* publishCommittedEvents(persistedEvents);
    });

    return Effect.exit(
      Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan({
          "orchestration.command_id": envelope.command.commandId,
          "orchestration.command_type": envelope.command.type,
          "orchestration.aggregate_kind": aggregateRef.aggregateKind,
          "orchestration.aggregate_id": aggregateRef.aggregateId,
        });

        const commandId = envelope.command.commandId;
        const processScoped = isProcessScopedCommandId(commandId);
        const existingReceipt = processScoped
          ? Option.fromUndefinedOr(processScopedReceipts.get(commandId))
          : yield* commandReceiptRepository.getByCommandId({ commandId });
        if (Option.isSome(existingReceipt)) {
          if (existingReceipt.value.status === "accepted") {
            return {
              sequence: existingReceipt.value.resultSequence,
            };
          }
          return yield* new OrchestrationCommandPreviouslyRejectedError({
            commandId: envelope.command.commandId,
            detail: existingReceipt.value.error ?? "Previously rejected.",
          });
        }

        const storageCommand = envelope.command;
        // Publications prepared outside the engine (imports, forks, a moved thread's arrival)
        // keep their command id retryable: a blocked checkout never writes a rejected receipt.
        const storageReadinessError = (detail: string, cause?: unknown) =>
          storageCommand.type === "thread.history.import" ||
          storageCommand.type === "thread.fork.create" ||
          storageCommand.type === "thread.carried-files.arrive"
            ? new OrchestrationCommandAdmissionError({ detail })
            : new OrchestrationCommandInvariantError({
                commandType: storageCommand.type,
                detail,
                cause,
              });
        if (storageCommand.type === "worktree.relocate") {
          const journal = yield* sql`SELECT worktree_id FROM managed_worktree_relocations
            WHERE worktree_id = ${storageCommand.worktreeId} AND project_id = ${storageCommand.projectId}
            AND source_path = ${storageCommand.sourcePath} AND destination_path = ${storageCommand.destinationPath}
            AND expected_updated_at = ${storageCommand.expectedUpdatedAt} AND state = 'moved'
            AND destination_identity_json IS NOT NULL`.pipe(
            Effect.mapError(toPersistenceSqlError("relocation.admission")),
          );
          if (journal.length !== 1)
            return yield* storageReadinessError(
              "No verified checkout relocation is ready to commit.",
            );
        }
        if ("worktreeId" in storageCommand && storageCommand.type !== "worktree.relocate") {
          const worktree = commandReadModel.worktrees?.find(
            (row) => row.worktreeId === storageCommand.worktreeId,
          );
          if (
            worktree?.worktreePath &&
            (yield* isWorktreeRelocationBlocked(sql, worktree.worktreePath).pipe(
              Effect.mapError(toPersistenceSqlError("relocation.metadataAdmission")),
            ))
          )
            return yield* storageReadinessError(
              "Checkout relocation is pending. Reload the workspace before changing its metadata.",
            );
        }
        const storageThread =
          "threadId" in storageCommand
            ? findThreadInArray(commandReadModel.threads, storageCommand.threadId)
            : undefined;
        const storageThreadPaths = storageThread
          ? [
              storageThread.worktreePath,
              findThreadWorktree(commandReadModel, storageThread)?.worktreePath,
              storageThread.worktreePath ??
                commandReadModel.projects.find((project) => project.id === storageThread.projectId)
                  ?.workspaceRoot,
            ]
          : [];
        const storagePaths =
          storageCommand.type === "thread.history.import"
            ? [
                commandReadModel.projects.find((project) => project.id === storageCommand.projectId)
                  ?.workspaceRoot,
              ]
            : storageCommand.type === "thread.fork.create"
              ? [
                  storageCommand.worktreePath ??
                    commandReadModel.projects.find(
                      (project) => project.id === storageCommand.projectId,
                    )?.workspaceRoot,
                ]
              : "worktreePath" in storageCommand
                ? [storageCommand.worktreePath]
                : storageCommand.type === "thread.attach-to-worktree"
                  ? [
                      commandReadModel.worktrees?.find(
                        (worktree) => worktree.worktreeId === storageCommand.worktreeId,
                      )?.worktreePath,
                    ]
                  : storageCommand.type === "thread.sidebar.undo" ||
                      storageCommand.type === "thread.turn.start" ||
                      storageCommand.type === "thread.turn.steer" ||
                      storageCommand.type === "thread.goal.set" ||
                      // A watch update's wake starts a turn in the thread's checkout.
                      ((storageCommand.type === "thread.pull-request-watch.update" ||
                        storageCommand.type === "thread.command-watch.update") &&
                        storageCommand.wake !== undefined)
                    ? storageThreadPaths
                    : [];
        // ID attachment and legacy path metadata can coexist. Neither may
        // replace the other's admission guard; providers still use the legacy
        // path (or project cwd). Resolve aliases and check their complete union.
        const canonicalPaths = new Set<string>();
        for (const storagePath of new Set(storagePaths)) {
          if (!storagePath) continue;
          const canonicalPath = yield* Effect.tryPromise(() =>
            canonicalStoragePath(storagePath),
          ).pipe(
            Effect.mapError((cause) =>
              storageReadinessError("Cannot establish checkout readiness.", cause),
            ),
          );
          if (canonicalPaths.has(canonicalPath)) continue;
          canonicalPaths.add(canonicalPath);
          const blocker = yield* storagePathBlocker(sql, canonicalPath).pipe(
            Effect.mapError(toPersistenceSqlError("storage.readiness")),
          );
          // A chat moving into a project settles in moments: refuse without a rejected
          // receipt, so the same command can be retried once the move is done.
          if (blocker === "project-relocation") {
            return yield* new OrchestrationCommandAdmissionError({
              detail: PROJECT_RELOCATION_PENDING_MESSAGE,
            });
          }
          if (blocker !== null) {
            const deletedWorkspace = storageThread
              ? findThreadWorktree(commandReadModel, storageThread)
              : undefined;
            return yield* storageReadinessError(
              deletedWorkspace?.checkoutRemovalReason === "deleted"
                ? deletedWorkspaceTurnBlocker(deletedWorkspace)
                : "Checkout cleanup is pending or complete. Restore/recreate the checkout before starting work.",
            );
          }
        }

        if (
          envelope.command.type === "thread.activity.append" &&
          (isApprovalActivity(envelope.command.activity) ||
            isUserInputActivity(envelope.command.activity)) &&
          !envelope.command.activity.kind.endsWith(".response.submitted")
        ) {
          const command = envelope.command;
          const isQuestion = isUserInputActivity(command.activity);
          const requestId = (
            readUserInputActivityPayload(command.activity) ??
            readApprovalActivityPayload(command.activity)
          )?.requestId;
          const key =
            requestId !== undefined
              ? { threadId: command.threadId, requestId: ApprovalRequestId.make(requestId) }
              : null;
          const question = isQuestion && key ? yield* questions.getByRequestId(key) : Option.none();
          const row = isQuestion
            ? Option.map(question, questionAsCallback)
            : key
              ? yield* approvals.getByRequestId(key)
              : Option.none();
          const seen = command.activity.kind.endsWith(".requested")
            ? yield* sql`SELECT activity_id FROM projection_thread_activities WHERE activity_id = ${command.activity.id} AND thread_id = ${command.threadId} LIMIT 1`.pipe(
                Effect.mapError(toPersistenceSqlError("approval.request.identity")),
              )
            : [];
          yield* requireApprovalSource(
            {
              command,
              row,
              seenRequest: seen.length > 0,
              optional: Option.getOrUndefined(question)?.nonBlocking === true,
              session: findThreadInArray(commandReadModel.threads, command.threadId)?.session,
            },
            isQuestion ? "user-input" : "approval",
          );
        }
        const beforeCommand = commandReadModel;
        const commit = Effect.gen(function* () {
          const restored =
            envelope.command.type === "thread.sidebar.undo"
              ? sidebarUndo.restore(envelope.command, commandReadModel)
              : null;
          if (envelope.command.type === "thread.sidebar.undo" && restored === null) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: envelope.command.type,
              detail: "Undo expired or the thread changed. Its current state was kept.",
            });
          }
          const eventBase =
            restored ??
            (yield* decideOrchestrationCommand({
              command: envelope.command,
              readModel: commandReadModel,
            }));

          const eventBases = Array.isArray(eventBase) ? eventBase : [eventBase];
          if (backgroundLiveness !== undefined && envelope.command.type === "thread.turn.start") {
            yield* requireNoBackgroundWorkForModelSwitch({
              command: envelope.command,
              events: eventBases,
              thread: findThreadInArray(commandReadModel.threads, envelope.command.threadId),
              liveTaskIds: backgroundLiveness.listLiveTaskIds,
              ...(sessionModelSelections !== undefined
                ? { sessionModelSelection: sessionModelSelections.get }
                : {}),
            });
          }
          workspaceCommitFence.begin(eventBases);
          return yield* sql
            .withTransaction(
              Effect.gen(function* () {
                if (envelope.command.type === "thread.approval.respond") {
                  const command = envelope.command;
                  yield* requireApprovalClaim({
                    command,
                    row: yield* approvals.getByRequestId({
                      threadId: command.threadId,
                      requestId: command.requestId,
                    }),
                    session: findThreadInArray(commandReadModel.threads, command.threadId)?.session,
                  });
                }
                if (envelope.command.type === "thread.user-input.respond") {
                  const command = envelope.command;
                  yield* requireUserInputClaim({
                    command,
                    row: yield* questions.getByRequestId({
                      threadId: command.threadId,
                      requestId: command.requestId,
                    }),
                    session: findThreadInArray(commandReadModel.threads, command.threadId)?.session,
                  });
                }
                // The message answers an optional question whose turn ended: the question is
                // claimed here, in the commit's transaction, so a second answer is refused.
                const turnStart =
                  envelope.command.type === "thread.turn.start" ? envelope.command : undefined;
                const answer = turnStart?.optionalAnswer;
                if (turnStart && answer) {
                  const row = yield* questions.getByRequestId({
                    threadId: turnStart.threadId,
                    requestId: answer.requestId,
                  });
                  const blocker = (yield* Effect.promise(
                    () => import("../optionalQuestionAnswers.ts"),
                  )).optionalAnswerClaimBlocker(
                    Option.getOrUndefined(row),
                    turnStart.threadId,
                    answer,
                  );
                  if (blocker !== null) {
                    return yield* new OrchestrationCommandInvariantError({
                      commandType: turnStart.type,
                      detail: blocker,
                    });
                  }
                }
                const committedEvents: OrchestrationEvent[] = [];
                const postCommitEffects: Array<Effect.Effect<void>> = [];
                let nextCommandReadModel = commandReadModel;

                for (const nextEvent of eventBases) {
                  const savedEvent = yield* eventStore.append(nextEvent);
                  // Same transaction: a provider-bound request and its intent row
                  // commit (or roll back) together, and an outcome settles its row
                  // atomically with becoming visible.
                  yield* providerEffectIntents.applyEvent(savedEvent);
                  nextCommandReadModel = yield* projectEvent(nextCommandReadModel, savedEvent);
                  postCommitEffects.push(
                    yield* projectionPipeline.projectEventInTransaction(savedEvent),
                  );
                  committedEvents.push(savedEvent);
                }

                const lastSavedEvent = committedEvents.at(-1) ?? null;
                if (lastSavedEvent === null && !mayChangeNothing(envelope.command.type)) {
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: envelope.command.type,
                    detail: "Command produced no events.",
                  });
                }
                const resultSequence =
                  lastSavedEvent?.sequence ?? commandReadModel.snapshotSequence;

                // A process-scoped id's receipt is recorded in memory once this commits.
                if (!processScoped) {
                  yield* commandReceiptRepository.upsert({
                    commandId: envelope.command.commandId,
                    aggregateKind: lastSavedEvent?.aggregateKind ?? aggregateRef.aggregateKind,
                    aggregateId: lastSavedEvent?.aggregateId ?? aggregateRef.aggregateId,
                    acceptedAt: lastSavedEvent?.occurredAt ?? new Date().toISOString(),
                    resultSequence,
                    status: "accepted",
                    error: null,
                  });
                }

                return {
                  committedEvents,
                  lastSequence: resultSequence,
                  nextCommandReadModel,
                  postCommitEffects,
                } as const;
              }),
            )
            .pipe(
              Effect.catchTag("SqlError", (sqlError) =>
                Effect.fail(
                  toPersistenceSqlError("OrchestrationEngine.processEnvelope:transaction")(
                    sqlError,
                  ),
                ),
              ),
            );
        });
        const committedCommand = yield* envelope.admission
          ? envelope.admission.admit(commit)
          : commit;

        if (processScoped) {
          processScopedReceipts.record(commandId, {
            status: "accepted",
            resultSequence: committedCommand.lastSequence,
          });
        }
        commandReadModel = committedCommand.nextCommandReadModel;
        sidebarUndo.record(envelope.command, beforeCommand, commandReadModel);
        if (envelope.command.type === "thread.sidebar.undo")
          sidebarUndo.consume(envelope.command.undoCommandId);
        workspaceCommitFence.publish();
        yield* Effect.forEach(committedCommand.postCommitEffects, (effect) => effect, {
          concurrency: 1,
          discard: true,
        });
        yield* publishCommittedEvents(committedCommand.committedEvents);
        const ackEvent = committedCommand.committedEvents[0];
        if (ackEvent !== undefined) {
          yield* Metric.update(
            Metric.withAttributes(
              orchestrationCommandAckDuration,
              metricAttributes({
                ...baseMetricAttributes,
                ackEventType: ackEvent.type,
              }),
            ),
            Duration.millis(Math.max(0, Date.now() - envelope.startedAtMs)),
          );
        }
        return { sequence: committedCommand.lastSequence };
      }).pipe(Effect.withSpan(`orchestration.command.${envelope.command.type}`)),
    ).pipe(
      Effect.flatMap((exit) =>
        Effect.gen(function* () {
          const outcome = Exit.isSuccess(exit)
            ? "success"
            : Cause.hasInterruptsOnly(exit.cause)
              ? "interrupt"
              : "failure";
          yield* Metric.update(
            Metric.withAttributes(
              orchestrationCommandDuration,
              metricAttributes(baseMetricAttributes),
            ),
            Duration.millis(Math.max(0, Date.now() - processingStartedAtMs)),
          );
          yield* Metric.update(
            Metric.withAttributes(
              orchestrationCommandsTotal,
              metricAttributes({
                ...baseMetricAttributes,
                outcome,
              }),
            ),
            1,
          );

          if (Exit.isSuccess(exit)) {
            yield* Deferred.succeed(envelope.result, exit.value);
            return;
          }

          const error = Cause.squash(exit.cause) as OrchestrationDispatchError;
          if (!Schema.is(OrchestrationCommandPreviouslyRejectedError)(error)) {
            yield* reconcileReadModelAfterDispatchFailure.pipe(
              Effect.catch(() => {
                workspaceAuthorityHealthy = false;
                return Effect.logWarning(
                  "failed to reconcile orchestration read model after dispatch failure",
                ).pipe(
                  Effect.annotateLogs({
                    commandId: envelope.command.commandId,
                    snapshotSequence: commandReadModel.snapshotSequence,
                  }),
                );
              }),
            );

            if (
              Schema.is(OrchestrationCommandInvariantError)(error) &&
              isProcessScopedCommandId(envelope.command.commandId)
            ) {
              processScopedReceipts.record(envelope.command.commandId, {
                status: "rejected",
                error: error.message,
              });
            } else if (Schema.is(OrchestrationCommandInvariantError)(error)) {
              yield* commandReceiptRepository
                .upsert({
                  commandId: envelope.command.commandId,
                  aggregateKind: aggregateRef.aggregateKind,
                  aggregateId: aggregateRef.aggregateId,
                  acceptedAt: new Date().toISOString(),
                  resultSequence: commandReadModel.snapshotSequence,
                  status: "rejected",
                  error: error.message,
                })
                .pipe(
                  Effect.ignore({
                    log: "Warn",
                    message: "Rejected command receipt could not be saved",
                  }),
                );
            }
          }

          yield* Deferred.fail(envelope.result, error);
        }),
      ),
    );
  };

  // Named startup phases: projector catch-up and the read-model load both scale with history.
  yield* trackStartupPhase("orchestration.projection.bootstrap", projectionPipeline.bootstrap);
  commandReadModel = yield* trackStartupPhase(
    "orchestration.read-model.load",
    projectionSnapshotQuery.getCommandReadModel(),
  );
  // Before the worker forks: everything at or below this was committed by an
  // earlier process, everything above by this one.
  const bootSequence = yield* eventStore.latestSequence;
  // Subscriptions start at the store head: events of earlier processes are never delivered live.
  lastPublishedSequence = bootSequence;
  // Projections are caught up: the shared thread list may start from them.
  recordShellChanges = projectionSnapshotQuery.trackShellChanges?.(bootSequence);

  const worker = Effect.forever(
    Queue.take(commandQueue).pipe(
      Effect.tap(() => commandQueueMetrics.recordDequeued()),
      Effect.flatMap((envelope) => {
        // Shared: commands are serialized by this worker already, and their storage admission
        // only reads fences, so path leases taken meanwhile (turn starts) need not wait. The one
        // fence a command writes, a relocation's commit, only lifts it: a racing lease is either
        // refused (before the commit) or admitted (after), never admitted into a fenced path.
        const processing = storageLifecycleLock.withShared(processEnvelope(envelope));
        // Settings writers take their semaphore before storage admission. Match
        // that order, before any import SQL transaction, to avoid lock inversion.
        return envelope.admission?.withCommitLease
          ? envelope.admission.withCommitLease(processing)
          : processing;
      }),
    ),
  );
  yield* Effect.forkScoped(worker);
  yield* Effect.addFinalizer(() =>
    Effect.andThen(commandQueueMetrics.reset, domainEventBusMetrics.reset),
  );
  yield* Effect.logDebug("orchestration engine started").pipe(
    Effect.annotateLogs({ sequence: commandReadModel.snapshotSequence, bootSequence }),
  );

  const readEvents: OrchestrationEngineShape["readEvents"] = (fromSequenceExclusive, limit) =>
    eventStore.readFromSequence(fromSequenceExclusive, limit);

  const readEventsPage: OrchestrationEngineShape["readEventsPage"] = (
    fromSequenceExclusive,
    limit,
  ) => eventStore.readPage(fromSequenceExclusive, limit);

  const readStreamEventsPage: NonNullable<OrchestrationEngineShape["readStreamEventsPage"]> = (
    input,
  ) => eventStore.readStreamEventsPage(input);

  const readRecentEvents: OrchestrationEngineShape["readRecentEvents"] = (input) =>
    eventStore.readRecent === undefined ? Effect.succeed([]) : eventStore.readRecent(input);

  /**
   * Every persisted event in `(fromExclusive, throughInclusive]`, for a subscriber that fell out of
   * the bus's live window. A failed read is retried from the last event it already handed on; an
   * event this process cannot decode ends the subscription with a defect instead of stalling it
   * forever.
   */
  const readMissedEvents = (fromExclusive: number, throughInclusive: number) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* domainEventBusMetrics.recordOverflow(1);
        yield* Effect.logDebug("domain event subscriber replays missed events", {
          fromExclusive,
          throughInclusive,
        });
        // Where a retry resumes, so it neither re-reads nor re-counts pages already handed on.
        let readAfter = fromExclusive;
        return Stream.suspend(() =>
          eventStore.readThroughSequence(readAfter, throughInclusive),
        ).pipe(
          Stream.mapArrayEffect((events) =>
            Effect.as(
              Effect.andThen(
                Effect.sync(() => {
                  readAfter = events[events.length - 1]!.sequence;
                }),
                domainEventBusMetrics.recordRecovery(events.length),
              ),
              events,
            ),
          ),
          Stream.catchTag("PersistenceDecodeError", (error) =>
            Stream.unwrap(
              Effect.logError("domain event subscriber cannot decode missed events", {
                fromExclusive,
                throughInclusive,
                readAfter,
                cause: error,
              }).pipe(Effect.as(Stream.die(error))),
            ),
          ),
          Stream.tapError((error) =>
            Effect.logWarning("domain event subscriber could not read missed events; retrying", {
              fromExclusive,
              throughInclusive,
              readAfter,
              cause: error,
            }),
          ),
          Stream.retry(MISSED_EVENTS_READ_RETRY),
          // Unreachable: the schedule never ends.
          Stream.orDie,
        );
      }),
    );

  const subscribeDomainEvents: OrchestrationEngineShape["subscribeDomainEvents"] = publicationLock
    .withPermits(1)(
      Effect.map(PubSub.subscribe(eventPubSub), (subscription) => ({
        subscription,
        cursor: lastPublishedSequence,
      })),
    )
    .pipe(
      Effect.map(({ subscription, cursor }) =>
        Stream.fromSubscription(subscription).pipe(
          orderBySequence({
            getSequence: (event: OrchestrationEvent) => event.sequence,
            initialSequence: cursor,
            fillGap: readMissedEvents,
          }),
        ),
      ),
    );

  const dispatch: OrchestrationEngineShape["dispatch"] = (command, options) =>
    Effect.gen(function* () {
      const result = yield* Deferred.make<{ sequence: number }, OrchestrationDispatchError>();
      const admissionStartedAtMs = Date.now();
      yield* Queue.offer(commandQueue, {
        command,
        result,
        startedAtMs: Date.now(),
        ...(options ? { admission: options } : {}),
      });
      yield* commandQueueMetrics.recordBlocked(Date.now() - admissionStartedAtMs);
      yield* commandQueueMetrics.recordEnqueued();
      return yield* Deferred.await(result);
    });

  return {
    bootSequence,
    getReadModel: () => Effect.sync(() => commandReadModel),
    captureThreadWorkspace: (input) => {
      if (!workspaceAuthorityHealthy) return undefined;
      const captured = workspaceCommitFence.capture(input);
      return captured ? () => workspaceAuthorityHealthy && captured() : undefined;
    },
    readEvents,
    readEventsPage,
    readStreamEventsPage,
    readRecentEvents,
    dispatch,
    // Each run of either one is its own subscription (wsServer, ProviderRuntimeIngestion,
    // CheckpointReactor, ...), and each receives every domain event from its start, in order.
    streamDomainEvents: Stream.unwrap(subscribeDomainEvents),
    subscribeDomainEvents,
  } satisfies OrchestrationEngineShape;
});

export const makeOrchestrationEngineLive = (options?: OrchestrationEngineOptions) =>
  Layer.effect(OrchestrationEngineService, makeOrchestrationEngine(options)).pipe(
    Layer.provide(ProjectionPendingApprovalRepositoryLive),
    Layer.provide(ProjectionThreadUserInputRequestRepositoryLive),
    Layer.provide(ProviderEffectIntentRepositoryLive),
  );

export const OrchestrationEngineLive = makeOrchestrationEngineLive();
