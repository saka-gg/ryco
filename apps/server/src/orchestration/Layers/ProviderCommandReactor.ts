import * as SqlClient from "effect/sql/SqlClient";
import { acquireStoragePathUseLeaseHandle } from "../../storage/lifecycle.ts";
import {
  compactsOnRequest,
  isNativeCompactionCommand,
  NATIVE_COMPACTION_COMMAND,
} from "@ryco/shared/threadActivity";
import { modelSelectionChangeRestartsSession } from "../../provider/sessionModelRestart.ts";
import { AgentControlSessionRegistry } from "../../agentControl/Services/AgentControlSessionRegistry.ts";
import { agentControlRestartDue } from "../agentControlRestart.ts";
import type { ComputerTurnIntent } from "@ryco/contracts";
import {
  stageComputerTurn,
  computerTurnPlan,
  computerTurnRuntimeMode,
  usesOriginalCua,
  type ComputerTurnPlan,
} from "../../computer/computerTurnLifecycle.ts";
import { parseComputerInvocation } from "@ryco/shared/computerInvocation";
import { threadGoalTurnPrompt } from "@ryco/shared/threadGoal";
import { sameModelSelection } from "@ryco/shared/model";
import { effectiveTokenMode, tokenSavingOn } from "@ryco/shared/tokenSaving";
import {
  hasRetiredProjectMemory,
  REMOVED_PROJECT_MEMORY_MESSAGE,
} from "@ryco/shared/retiredFeatures";
import { ProjectionThreadUserInputRequestRepository } from "../../persistence/Services/ProjectionThreadUserInputRequests.ts";
import { ProjectionThreadUserInputRequestRepositoryLive } from "../../persistence/Layers/ProjectionThreadUserInputRequests.ts";
import {
  ProviderSessionNotFoundError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterSessionClosedError,
  ProviderValidationError,
} from "../../provider/Errors.ts";
import { ProviderEffectIntentRepository } from "../../persistence/Services/ProviderEffectIntents.ts";
import type { ProviderEffectIntentRow } from "../../persistence/Services/ProviderEffectIntents.ts";
import { ProviderEffectIntentRepositoryLive } from "../../persistence/Layers/ProviderEffectIntents.ts";
import { PersistenceDecodeError } from "../../persistence/Errors.ts";
import {
  OrchestrationCommandInvariantError,
  OrchestrationCommandPreviouslyRejectedError,
  type OrchestrationDispatchError,
} from "../Errors.ts";
import {
  deliveryStateOf,
  isTrackedProviderIntentEvent,
  MAX_PROVIDER_INTENT_RECOVERY_ATTEMPTS,
  providerIntentFailureIds,
  providerIntentKindOf,
  providerIntentRecoveryIds,
  recoveryCopy,
  type TrackedProviderIntentEvent,
} from "../providerEffectIntents.ts";
import { serverWakeCopy, serverWakeSource } from "../serverWake.ts";
import { isProviderOriginatedCommandId, serverCommandId } from "../commandOrigin.ts";
import type { ServerWakeSource } from "@ryco/contracts";
import { matchesApprovalAttempt, questionAsCallback } from "../approvalResponses.ts";
import { ProjectionPendingApprovalRepository } from "../../persistence/Services/ProjectionPendingApprovals.ts";
import { ProjectionPendingApprovalRepositoryLive } from "../../persistence/Layers/ProjectionPendingApprovals.ts";
import type { ApprovalResponseState } from "@ryco/contracts";
import { lstatSync } from "node:fs";
import nodePath from "node:path";

import {
  type ChatAttachment,
  type ThreadGoal,
  CommandId,
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  ContextHandoffActivityPayload,
  type ContextHandoffReference,
  DEFAULT_AGENT_TOKEN_MODE,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationEvent,
  type OrchestrationProjectShell,
  ProviderDriverKind,
  type OrchestrationThreadShell,
  type ProjectId,
  type OrchestrationSession,
  type OrchestrationTurnOutcome,
  ThreadId,
  type ProviderInteractionMode,
  type ProviderSession,
  type ProviderSessionResumePolicy,
  type RuntimeMode,
  type AgentTokenMode,
  type TurnId,
  type TurnOrigin,
  type TurnSteerRejectionReason,
  type WorktreeId,
} from "@ryco/contracts";
import {
  buildGeneratedWorktreeBranchName,
  extractTemporaryWorktreeBranchPrefix,
} from "@ryco/shared/git";
import { resolveProjectPreferences } from "../../project/projectPreferences.ts";
import {
  Cache,
  Cause,
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Equal,
  Exit,
  Fiber,
  Layer,
  Option,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import { makeKeyedSerialExecutor } from "@ryco/shared/KeyedSerialExecutor";
import { makeKeyedSerialWorker } from "@ryco/shared/KeyedSerialWorker";
import { losslessBackpressureQueuePolicy } from "@ryco/shared/QueuePolicy";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { increment, orchestrationEventsProcessedTotal } from "../../observability/Metrics.ts";
import { ProviderAdapterRequestError } from "../../provider/Errors.ts";
import type { ProviderServiceError } from "../../provider/Errors.ts";
import { resolveProviderOperationTimeouts } from "../../provider/providerOperationPolicy.ts";
import { isMissingConversationError } from "../../provider/resumeFailure.ts";
import {
  TextGeneration,
  type ThreadTitleGenerationResult,
} from "../../textGeneration/TextGeneration.ts";
import {
  ProviderService,
  type ProviderRuntimeActivity,
} from "../../provider/Services/ProviderService.ts";
import { findThreadSession } from "../../provider/threadSessionLookup.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import {
  applyGeneratedThreadTitle as writeGeneratedThreadTitle,
  canReplaceThreadTitle,
  readyTextGenerationSelection,
} from "../threadTitleGeneration.ts";
import { ProviderSessionPrewarm } from "../Services/ProviderSessionPrewarm.ts";
import {
  projectStartSystemPrompt,
  type ThreadProviderStart,
  threadProviderStartInput,
  threadSessionRole,
} from "../threadProviderStart.ts";
import { sessionAgentToolsForStart } from "../../agentTools/sessionAgentToolsOnDemand.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import {
  ProjectionSnapshotQuery,
  readPendingGoalSyncThreads,
  type ThreadUserMessageCountBound,
} from "../Services/ProjectionSnapshotQuery.ts";
import { ContextHandoffCoordinator } from "../Services/ContextHandoffCoordinator.ts";
import { CheckpointReactor } from "../Services/CheckpointReactor.ts";
import { ProviderRuntimeIngestionService } from "../Services/ProviderRuntimeIngestion.ts";
import { ThreadBackgroundLivenessService } from "../ThreadBackgroundLiveness.ts";
import { ThreadSessionModelSelectionsService } from "../ThreadSessionModelSelections.ts";
import {
  makeResumeFallbackRequestedActivity,
  type ResumeFallbackReason,
  resumeFallbackHandoffReference,
} from "../contextHandoff/ContextHandoffResumeFallback.ts";
import { TURN_FINALIZATION_REASON } from "../turnFinalization.ts";
import { type CwdRelocation, resolveCwdRelocation, worktreeIdentity } from "../cwdRelocation.ts";
import {
  ProviderCommandReactor,
  type ProviderCommandReactorShape,
  type ProviderIntentRecoverySummary,
} from "../Services/ProviderCommandReactor.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { VcsStatusBroadcaster } from "../../vcs/VcsStatusBroadcaster.ts";
import { readCheckoutHead } from "../../vcs/gitCheckoutHead.ts";
import { isBranchPreconditionFailure } from "../commandInvariants.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { withProviderGoalPrompt } from "../../provider/goalMode.ts";
import { withTurnOriginLine } from "../turnOrigin.ts";
import {
  type ProviderFailureActivityInput,
  providerFailureActivityCommand,
  providerNoticeActivityCommand,
} from "../providerFailureActivity.ts";
import {
  classifyTurnLiveness,
  type SilentTurnHistoryChecks,
  silentTurnHistoryCheckDue,
  TURN_LOST_DETAIL,
  turnLivenessApplies,
  type TurnLivenessVerdict,
  unresponsiveTurnDetail,
} from "../providerTurnLiveness.ts";
import {
  isProviderSessionStartCancelled,
  makeThreadLaneControl,
  type OutOfBandOutcome,
  type ProviderIntentEvent,
  START_CANCELLED_DETAIL,
  type StartKind,
} from "../threadLaneControl.ts";
import {
  failureTag,
  userFacingFailureDetail,
  UNEXPECTED_FAILURE_DETAIL,
} from "../userFacingErrors.ts";
import { classifyTurnSteerFailure } from "../turnSteerFailure.ts";
import {
  appendThreadReferenceContext,
  resolveThreadReferenceContext,
} from "../threadReferences.ts";

type CallbackResponseEvent = Extract<
  ProviderIntentEvent,
  { type: "thread.approval-response-requested" | "thread.user-input-response-requested" }
>;

type LifecycleIntentEvent = Exclude<ProviderIntentEvent, CallbackResponseEvent>;

type StopIntentEvent = Extract<
  ProviderIntentEvent,
  { type: "thread.turn-interrupt-requested" | "thread.session-stop-requested" }
>;

type LivenessVerdict = Extract<TurnLivenessVerdict, { kind: "lost" | "unresponsive" }>;

/** One item of a thread's lifecycle lane. */
type LaneItem =
  | {
      readonly kind: "event";
      readonly event: LifecycleIntentEvent;
      /** Sequence a stop must exceed to cancel this item; 0 for synthetic recovery. */
      readonly fenceSequence: number;
      readonly recovery?: true;
      /** An earlier process committed this event (startup intent recovery). */
      readonly priorProcess?: true;
    }
  | {
      readonly kind: "liveness";
      readonly threadId: ThreadId;
      readonly verdict: LivenessVerdict;
    }
  | {
      /** The thread became its project's bot, or its bot changed. */
      readonly kind: "bot-set";
      readonly threadId: ThreadId;
      readonly fenceSequence: number;
      readonly occurredAt: string;
    };

interface OutOfBandJob {
  readonly event: StopIntentEvent;
  readonly outcome: Deferred.Deferred<OutOfBandOutcome>;
}

const isCallbackResponseEvent = (event: ProviderIntentEvent): event is CallbackResponseEvent =>
  event.type === "thread.approval-response-requested" ||
  event.type === "thread.user-input-response-requested";

const isProviderIntentEvent = (event: OrchestrationEvent): event is ProviderIntentEvent =>
  event.type === "thread.runtime-mode-set" ||
  event.type === "thread.token-mode-set" ||
  event.type === "thread.tool-overrides-set" ||
  event.type === "thread.goal-updated" ||
  event.type === "thread.goal-cleared" ||
  event.type === "thread.turn-start-requested" ||
  event.type === "thread.turn-steer-requested" ||
  event.type === "thread.turn-interrupt-requested" ||
  event.type === "thread.approval-response-requested" ||
  event.type === "thread.user-input-response-requested" ||
  event.type === "thread.session-stop-requested";

export interface ProviderCommandReactorOptions {
  /** How often running turns are checked for liveness. Default 60 s. */
  readonly livenessSweepIntervalMs?: number;
  /** Silence on a live turn before one "unresponsive" notice. Default from the operator env, else 15 min. */
  readonly unresponsiveAfterMs?: number;
  /** Synthetic startup recoveries allowed to start sessions at once. Default 4. */
  readonly maxConcurrentRecoveries?: number;
  /** Total outstanding lifecycle items across all threads. Default 1024. */
  readonly lifecycleCapacity?: number;
  /** After a first turn started, how long title and branch generation wait for it to stream. Default 1 s. */
  readonly firstTurnGenerationDelayMs?: number;
  /** Wait before the one retry of a failed title generation. Default 2 s. */
  readonly generationRetryDelayMs?: number;
  /** How long a turn start waits for its pre-turn checkpoint baseline. Default 5 s. */
  readonly preTurnBaselineWaitMs?: number;
}

const DEFAULT_LIVENESS_SWEEP_INTERVAL_MS = 60_000;
const DEFAULT_MAX_CONCURRENT_RECOVERIES = 4;
const DEFAULT_FIRST_TURN_GENERATION_DELAY_MS = 1_000;
const DEFAULT_GENERATION_RETRY_DELAY_MS = 2_000;
const GOALLESS_RUNTIMES_MAX = 4_096;
const SESSION_AGENT_TOOLS_KEYS_MAX = 4_096;
/** First-turn generation starts by then even when the turn never visibly starts. */
const FIRST_TURN_GENERATION_MAX_WAIT = Duration.seconds(15);
/** A generated branch name is dropped when the agent works longer than this. */
const BRANCH_RENAME_MAX_IDLE_WAIT = Duration.hours(12);
/**
 * How long a turn start waits for its pre-turn checkpoint baseline. The
 * capture runs alongside the session start, so the wait rarely shows.
 */
const DEFAULT_PRE_TURN_BASELINE_WAIT_MS = 5_000;
/** setTimeout's ceiling; larger sweep intervals only ever matter to the classifier. */
const MAX_TIMER_MS = 2_147_483_647;

type TurnStartRequestedEvent = Extract<
  ProviderIntentEvent,
  { type: "thread.turn-start-requested" }
>;

const CWD_RELOCATION_RESTART_DETAIL =
  "This thread's folder moved. Send a message to continue the conversation in a fresh session there.";

/**
 * The thread's working directory moved since its native conversation last
 * ran (a chat turned into a project, a new workspace root, a relocated
 * worktree), and that conversation cannot continue there: the provider keeps
 * conversations per directory, or the resume found nothing. A turn start
 * carries the conversation over with a context handoff into a fresh session
 * on the same provider instance instead.
 */
class CwdRelocationResumeUnavailableError extends Data.TaggedError(
  "CwdRelocationResumeUnavailableError",
)<{
  readonly previousCwd: string;
  readonly cwd: string;
  readonly reason: "provider-unsupported" | "resume-failed";
  /** User-facing; shown only when a restart, which has no message to carry it, meets the move. */
  readonly detail: string;
}> {}

const cwdRelocationError = (
  relocation: CwdRelocation,
  reason: CwdRelocationResumeUnavailableError["reason"],
) =>
  new CwdRelocationResumeUnavailableError({
    previousCwd: relocation.previousCwd,
    cwd: relocation.cwd,
    reason,
    detail: CWD_RELOCATION_RESTART_DETAIL,
  });

/**
 * The provider no longer has the native conversation of a thread with history to carry (Claude
 * removed an old transcript, a Codex rollout is gone, a node moved to a machine without the
 * provider's store). Claude's pre-check reports a missing transcript only when the instance's
 * `projects` directory exists without it: a config root without `projects/` (Claude never ran a
 * session there, or runs through a wrapper or in a container) reads as unknown, so the resume
 * goes ahead and Claude fails the first send as before. An ACP runtime that does not resume
 * strictly (Cursor) still starts a new session silently (a follow-up). Only a turn start raises it:
 * like a relocation, the turn carries the conversation over with a context handoff into a fresh
 * session on the same provider instance. A restart has no message to carry the conversation, so
 * on such a thread it keeps the provider's failure, and the next turn hands off.
 */
class NativeHistoryUnavailableError extends Data.TaggedError("NativeHistoryUnavailableError")<{
  /** The provider's failure, user-facing; shown only if this ever escapes the handoff. */
  readonly detail: string;
}> {}

type ResumeFallbackError = CwdRelocationResumeUnavailableError | NativeHistoryUnavailableError;

const decodeContextHandoffActivity = Schema.decodeUnknownOption(ContextHandoffActivityPayload);

function toNonEmptyProviderInput(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

function mapProviderSessionStatusToOrchestrationStatus(
  status: "connecting" | "ready" | "running" | "error" | "closed",
): OrchestrationSession["status"] {
  switch (status) {
    case "connecting":
      return "starting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    default:
      return "ready";
  }
}

const turnStartKeyForEvent = (event: ProviderIntentEvent): string =>
  event.commandId !== null ? `command:${event.commandId}` : `event:${event.eventId}`;

const HANDLED_TURN_START_KEY_MAX = 10_000;
const HANDLED_TURN_START_KEY_TTL = Duration.minutes(30);
const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
const DEFAULT_TOKEN_MODE: AgentTokenMode = DEFAULT_AGENT_TOKEN_MODE;

function pathEntryExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function providerErrorLabel(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : "unknown";
}

export function providerErrorLabelFromInstanceHint(input: {
  readonly instanceId?: string | undefined;
  readonly modelSelectionInstanceId?: string | undefined;
  readonly sessionProvider?: string | undefined;
}): string {
  return providerErrorLabel(
    input.instanceId ?? input.modelSelectionInstanceId ?? input.sessionProvider,
  );
}

function findProviderAdapterRequestError(
  cause: Cause.Cause<ProviderServiceError>,
): ProviderAdapterRequestError | undefined {
  const failReason = cause.reasons.find(Cause.isFailReason);
  return Schema.is(ProviderAdapterRequestError)(failReason?.error) ? failReason.error : undefined;
}

function isUnknownPendingApprovalRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  if (error) {
    const detail = error.detail.toLowerCase();
    return (
      detail.includes("unknown pending approval request") ||
      detail.includes("unknown pending permission request") ||
      detail.includes("unknown pending codex approval request")
    );
  }
  const message = Cause.pretty(cause).toLowerCase();
  return (
    message.includes("unknown pending approval request") ||
    message.includes("unknown pending permission request") ||
    message.includes("unknown pending codex approval request")
  );
}

function isUnknownPendingUserInputRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  if (error) {
    return error.detail.toLowerCase().includes("unknown pending user-input request");
  }
  return Cause.pretty(cause).toLowerCase().includes("unknown pending user-input request");
}

function stalePendingRequestDetail(
  requestKind: "approval" | "user-input",
  requestId: string,
): string {
  return `Stale pending ${requestKind} request: ${requestId}. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.`;
}

const makeProviderCommandReactor = Effect.fnUntraced(function* (
  options?: ProviderCommandReactorOptions,
) {
  const storageSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const leaseThreadPath = (
    thread: OrchestrationThreadShell,
    project: OrchestrationProjectShell | undefined,
  ) =>
    Effect.gen(function* () {
      const candidate = thread.worktreePath ?? project?.workspaceRoot;
      if (!candidate || Option.isNone(storageSql)) return undefined;
      const held = yield* acquireStoragePathUseLeaseHandle(storageSql.value, candidate).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterRequestError({
              provider: providerErrorLabel(String(thread.modelSelection.instanceId)),
              method: "session.start",
              detail:
                cause instanceof Error ? cause.message : "Cannot establish checkout readiness.",
            }),
        ),
      );
      yield* Effect.addFinalizer(() => held.release);
      return held;
    });
  const approvals = yield* ProjectionPendingApprovalRepository;
  const questions = yield* ProjectionThreadUserInputRequestRepository;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const providerService = yield* ProviderService;
  const contextHandoffCoordinator = yield* ContextHandoffCoordinator;
  const providerEffectIntents = yield* ProviderEffectIntentRepository;
  const gitWorkflow = yield* GitWorkflowService;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster;
  const textGeneration = yield* TextGeneration;
  const serverSettingsService = yield* ServerSettingsService;
  // Optional so reactor tests without checkpointing keep working.
  const checkpointReactor = yield* Effect.serviceOption(CheckpointReactor);
  // Optional: without it every turn start starts its own session.
  const sessionPrewarm = yield* Effect.serviceOption(ProviderSessionPrewarm);
  // Optional: without it a turn whose completion was lost on a live runtime waits for a reopen.
  const runtimeIngestion = yield* Effect.serviceOption(ProviderRuntimeIngestionService);
  // Optional: without provider snapshots, generation runs on the configured provider as set.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry);
  // Optional: without it no session restarts to pick up Agent Control.
  const agentControlRegistry = yield* Effect.serviceOption(AgentControlSessionRegistry);
  const reactorScope = yield* Effect.scope;
  const handledTurnStartKeys = yield* Cache.make<string, true>({
    capacity: HANDLED_TURN_START_KEY_MAX,
    timeToLive: HANDLED_TURN_START_KEY_TTL,
    lookup: () => Effect.succeed(true),
  });

  const hasHandledRecently = (key: string) =>
    Cache.getOption(handledTurnStartKeys, key).pipe(
      Effect.flatMap((cached) =>
        Cache.set(handledTurnStartKeys, key, true).pipe(Effect.as(Option.isSome(cached))),
      ),
    );

  // What each session runs, shared with the engine's background-work check on turn starts.
  const threadModelSelections = yield* ThreadSessionModelSelectionsService;
  // Optional: without it a turn that names no selection never counts as stopping background work.
  const backgroundLiveness = yield* Effect.serviceOption(ThreadBackgroundLivenessService);
  /**
   * The `agentToolsKey` each thread's live runtime started with. In memory: a runtime outlives
   * no node restart, and one this reactor did not start (a recovery) reads as started without
   * tools, so its next turn restarts it when the thread has some.
   */
  const sessionAgentToolsKeys = new Map<
    ThreadId,
    { readonly runtimeSessionId: string; readonly key: string }
  >();
  const rememberSessionAgentTools = (threadId: ThreadId, runtimeSessionId: string, key: string) => {
    sessionAgentToolsKeys.delete(threadId);
    sessionAgentToolsKeys.set(threadId, { runtimeSessionId, key });
    for (const oldest of sessionAgentToolsKeys.keys()) {
      if (sessionAgentToolsKeys.size <= SESSION_AGENT_TOOLS_KEYS_MAX) break;
      sessionAgentToolsKeys.delete(oldest);
    }
  };
  const sessionAgentToolsKey = (threadId: ThreadId, runtimeSessionId: string | undefined) => {
    const entry = sessionAgentToolsKeys.get(threadId);
    return entry !== undefined && entry.runtimeSessionId === runtimeSessionId ? entry.key : "";
  };
  /** `threadId:runtimeSessionId` of runtimes that reported no goal, and whether goals are native there. */
  const goallessRuntimes = new Map<string, "native" | "unsupported">();
  const rememberGoallessRuntime = (runtimeKey: string, kind: "native" | "unsupported") => {
    goallessRuntimes.delete(runtimeKey);
    goallessRuntimes.set(runtimeKey, kind);
    for (const oldest of goallessRuntimes.keys()) {
      if (goallessRuntimes.size <= GOALLESS_RUNTIMES_MAX) break;
      goallessRuntimes.delete(oldest);
    }
  };

  const livenessSweepIntervalMs = Math.max(
    1,
    options?.livenessSweepIntervalMs ?? DEFAULT_LIVENESS_SWEEP_INTERVAL_MS,
  );
  const unresponsiveAfterMs =
    options?.unresponsiveAfterMs ??
    resolveProviderOperationTimeouts({ env: process.env }).unresponsiveAfterMs;
  const firstTurnGenerationDelayMs = Math.max(
    0,
    options?.firstTurnGenerationDelayMs ?? DEFAULT_FIRST_TURN_GENERATION_DELAY_MS,
  );
  const generationRetrySchedule = Schedule.exponential(
    Duration.millis(
      Math.max(0, options?.generationRetryDelayMs ?? DEFAULT_GENERATION_RETRY_DELAY_MS),
    ),
  );
  const preTurnBaselineWait = Duration.millis(
    Math.max(0, options?.preTurnBaselineWaitMs ?? DEFAULT_PRE_TURN_BASELINE_WAIT_MS),
  );
  const laneControl = yield* makeThreadLaneControl;
  // Serializes recreating one missing worktree across threads that record it.
  const worktreeLocks = yield* makeKeyedSerialExecutor<string>();
  // Startup goal recovery would otherwise burst into provider startup admission.
  const recoveryPermits = yield* Semaphore.make(
    Math.max(1, options?.maxConcurrentRecoveries ?? DEFAULT_MAX_CONCURRENT_RECOVERIES),
  );

  const appendProviderFailureActivity = (input: ProviderFailureActivityInput) =>
    orchestrationEngine.dispatch(providerFailureActivityCommand(input));

  const setThreadSession = (input: {
    readonly threadId: ThreadId;
    readonly session: OrchestrationSession;
    /** How the turn this session-set releases ended, when this caller knows. */
    readonly turnOutcome?: OrchestrationTurnOutcome | undefined;
    readonly createdAt: string;
  }) =>
    orchestrationEngine.dispatch({
      type: "thread.session.set",
      commandId: serverCommandId("provider-session-set"),
      threadId: input.threadId,
      session: input.session,
      ...(input.turnOutcome ? { turnOutcome: input.turnOutcome } : {}),
      createdAt: input.createdAt,
    });

  const setThreadSessionErrorOnTurnStartFailure = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly detail: string;
    readonly createdAt: string;
    /**
     * Set for failures before anything was submitted. A turn that is running
     * then belongs to someone else (a wake turn, a goal resume, a
     * provider-originated turn), so its session must not be reset.
     */
    readonly preserveActiveTurn: boolean;
  }) {
    const thread = yield* resolveThread(input.threadId);
    const session = thread?.session;
    if (!session) {
      return;
    }
    if (input.preserveActiveTurn && session.status === "running" && session.activeTurnId !== null) {
      return;
    }
    // Bind the error only to the turn this request started (its user message), never to
    // whatever turn happens to be running, so a failed send cannot mislabel another turn.
    const started =
      thread.latestTurn?.state === "running" && thread.latestTurn.userMessageId === input.messageId
        ? thread.latestTurn
        : undefined;
    yield* setThreadSession({
      threadId: input.threadId,
      session: {
        ...session,
        // Keep an error status that ingestion already set from the adapter's terminal.
        status:
          session.status === "stopped" ? "stopped" : session.status === "error" ? "error" : "ready",
        activeTurnId: null,
        lastError: input.detail,
        updatedAt: input.createdAt,
      },
      turnOutcome: started
        ? {
            turnId: started.turnId,
            state: "error",
            reason: TURN_FINALIZATION_REASON.turnStartFailed,
            completedAt: new Date().toISOString(),
          }
        : undefined,
      createdAt: input.createdAt,
    });
  });

  const resolveProject = Effect.fnUntraced(function* (projectId: ProjectId) {
    return yield* projectionSnapshotQuery
      .getProjectShellById(projectId)
      .pipe(Effect.map(Option.getOrUndefined));
  });

  const resolveThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    return yield* projectionSnapshotQuery
      .getThreadShellById(threadId)
      .pipe(Effect.map(Option.getOrUndefined));
  });

  /**
   * Targeted message reads for the turn-start path. Callers fall back to the
   * full detail load when a query double does not implement the narrow
   * methods, so behavior is identical either way.
   */
  const resolveTurnStartMessage = (threadId: ThreadId, messageId: MessageId) => {
    const targeted = projectionSnapshotQuery.getThreadMessageById;
    if (targeted) {
      return targeted({ threadId, messageId }).pipe(Effect.map(Option.getOrUndefined));
    }
    return projectionSnapshotQuery.getThreadDetailById(threadId).pipe(
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: (thread) => thread.messages.find((entry) => entry.id === messageId),
        }),
      ),
    );
  };

  const resolveUserMessageCount = (threadId: ThreadId, bound?: ThreadUserMessageCountBound) => {
    const targeted = projectionSnapshotQuery.countThreadUserMessages;
    if (targeted) {
      return targeted(threadId, bound);
    }
    return projectionSnapshotQuery.getThreadDetailById(threadId).pipe(
      Effect.map(
        Option.match({
          onNone: () => 0,
          onSome: (thread) =>
            thread.messages.filter(
              (entry) =>
                entry.role === "user" &&
                (bound === undefined ||
                  (entry.createdAt <= bound.createdAtOrBefore &&
                    entry.id !== bound.excludingMessageId)),
            ).length,
        }),
      ),
    );
  };

  /** The newest finished reply created in `[createdFrom, createdBefore)`. */
  const resolveAssistantTextWithin = (input: {
    readonly threadId: ThreadId;
    readonly createdFrom: string;
    readonly createdBefore: string;
  }) => {
    const targeted = projectionSnapshotQuery.getThreadAssistantTextWithin;
    if (targeted) {
      return targeted(input).pipe(Effect.map(Option.getOrUndefined));
    }
    return projectionSnapshotQuery.getThreadDetailById(input.threadId).pipe(
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: (thread) =>
            thread.messages
              .filter(
                (entry) =>
                  entry.role === "assistant" &&
                  !entry.streaming &&
                  entry.createdAt >= input.createdFrom &&
                  entry.createdAt < input.createdBefore,
              )
              .at(-1)?.text,
        }),
      ),
    );
  };

  /**
   * Whether a fresh session would lose part of the thread's conversation: a turn reached the
   * provider, whatever its outcome (a stopped or failed turn still left its prompt and partial
   * work in the native conversation), a user message was sent before this start (its prompt may
   * have reached the provider before the projection shows its turn started), or the thread
   * inherits a parent's history. Only messages recorded before the start count (`earlierThan`):
   * a turn start's own message, and one queued after it (or after the restart was requested),
   * never reached the provider. One created at the same instant counts, as the order is unknown.
   * The one rule that decides, when the native conversation is missing, between starting fresh
   * and carrying the conversation over (`recoverMissingConversation`). Read only then, and a
   * count that cannot be read counts as history: nothing is ever dropped silently.
   */
  const threadCarriesHistory = (
    thread: OrchestrationThreadShell,
    earlierThan: ThreadUserMessageCountBound,
  ) =>
    thread.latestCompletedTurnAt != null || thread.latestTurn !== null || thread.lineage != null
      ? Effect.succeed(true)
      : resolveUserMessageCount(thread.id, earlierThan).pipe(
          Effect.map((count) => count > 0),
          Effect.catch(() => Effect.succeed(true)),
        );

  const ensureRecordedWorktreeAvailable = Effect.fn("ensureRecordedWorktreeAvailable")(function* (
    thread: OrchestrationThreadShell,
    project: OrchestrationProjectShell | undefined,
    options?: {
      /** The caller already holds the lease on this thread's path for this scope. */
      readonly pathLeased?: boolean;
    },
  ) {
    if (options?.pathLeased !== true) yield* leaseThreadPath(thread, project);
    if (thread.worktreePath === null) {
      return;
    }
    if (!project) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(String(thread.modelSelection.instanceId)),
        method: "thread.turn.start",
        detail: `Cannot verify worktree '${thread.worktreePath}' because project '${thread.projectId}' is unavailable.`,
      });
    }

    const repositoryRoot = nodePath.resolve(project.workspaceRoot);
    const worktreePath = nodePath.resolve(thread.worktreePath);
    if (pathEntryExists(worktreePath)) yield* gitWorkflow.assertWorktreeSetupComplete(worktreePath);
    if (worktreeIdentity(worktreePath) === worktreeIdentity(repositoryRoot)) {
      return;
    }

    const registeredWorktreePaths = () =>
      gitWorkflow
        .listWorktreePaths(repositoryRoot)
        .pipe(Effect.map((paths) => paths.map(worktreeIdentity)));
    const failRecovery = (detail: string) =>
      new ProviderAdapterRequestError({
        provider: providerErrorLabel(String(thread.modelSelection.instanceId)),
        method: "thread.turn.start",
        detail,
      });

    // Threads that record the same missing worktree recreate it once: the
    // re-checks run under the path's lock, so the second thread sees the
    // recreated, registered worktree and returns.
    const recreated = yield* worktreeLocks.withLock(
      worktreeIdentity(worktreePath),
      Effect.gen(function* () {
        if (pathEntryExists(worktreePath)) {
          const registeredPaths = yield* registeredWorktreePaths();
          if (!registeredPaths.includes(worktreeIdentity(worktreePath))) {
            return yield* failRecovery(
              `Refusing to use '${worktreePath}' because it exists but is not a registered worktree for '${repositoryRoot}'.`,
            );
          }
          return false;
        }

        const branch = thread.branch;
        if (branch === null) {
          return yield* failRecovery(
            `Cannot recreate missing worktree '${worktreePath}' because the thread has no recorded branch.`,
          );
        }

        // The same routine as Restore: a stale registration of this exact path is replaced,
        // and no other registration is pruned. Loaded on first use, off the boot path.
        const recreation = yield* Effect.exit(
          Effect.promise(() => import("../../workspace/checkoutRecreation.ts")).pipe(
            Effect.flatMap(({ recreateRecordedCheckout }) =>
              recreateRecordedCheckout(gitWorkflow, {
                projectId: project.id,
                repositoryRoot,
                path: worktreePath,
                branch,
              }),
            ),
            Effect.catchTag("CheckoutRecreationError", (error) =>
              Effect.fail(
                failRecovery(
                  error.reason === "branch-missing"
                    ? `Cannot recreate missing worktree '${worktreePath}' because branch '${branch}' no longer exists.`
                    : `Worktree recovery returned unexpected metadata for '${worktreePath}' and branch '${branch}'.`,
                ),
              ),
            ),
          ),
        );
        if (recreation._tag === "Failure") {
          // Recreate checkout on the Projects page may have checked it out here first (the
          // driver then refuses the existing destination): use that checkout when Git registers
          // it and its setup completed; otherwise this attempt's error stands.
          if (
            pathEntryExists(worktreePath) &&
            (yield* registeredWorktreePaths().pipe(
              Effect.orElseSucceed((): readonly string[] => []),
            )).includes(worktreeIdentity(worktreePath)) &&
            (yield* Effect.exit(gitWorkflow.assertWorktreeSetupComplete(worktreePath)))._tag ===
              "Success"
          )
            return false;
          return yield* Effect.failCause(recreation.cause);
        }

        const changedAt = new Date().toISOString();
        yield* orchestrationEngine.dispatch({
          type: "thread.meta.update",
          commandId: serverCommandId("worktree-recovered"),
          threadId: thread.id,
          branch,
          worktreePath,
        });
        if (thread.worktreeId !== undefined && thread.worktreeId !== null) {
          yield* orchestrationEngine.dispatch({
            type: "worktree.meta.update",
            commandId: serverCommandId("worktree-recovered-meta"),
            worktreeId: thread.worktreeId,
            branch,
            changedAt,
          });
        }
        return true;
      }),
    );
    if (!recreated) return;
    yield* gitWorkflow.invalidateStatus(worktreePath);
    yield* vcsStatusBroadcaster.refreshStatus(worktreePath).pipe(Effect.ignoreCause({ log: true }));
  }, Effect.scoped);

  const ensureSessionForThread = Effect.fn("ensureSessionForThread")(function* (
    threadId: ThreadId,
    createdAt: string,
    options: {
      /** The lane item's fence: a later Stop cancels this start. */
      readonly fenceSequence: number;
      readonly kind: StartKind;
      /** A turn start's own message: history is what was recorded before it. */
      readonly turnMessage?: { readonly id: MessageId; readonly createdAt: string };
      readonly modelSelection?: ModelSelection;
      readonly computerSessionChanged?: boolean;
      /** Shells the caller read for this same lane item, to skip re-reading them. */
      readonly prefetched?: {
        readonly thread: OrchestrationThreadShell;
        readonly project: OrchestrationProjectShell | undefined;
      };
    },
  ) {
    const startFence = { threadId, fenceSequence: options.fenceSequence, kind: options.kind };
    yield* laneControl.failIfCancelled(startFence);
    const thread = options.prefetched?.thread ?? (yield* resolveThread(threadId));
    if (!thread) {
      return yield* Effect.die(new Error(`Thread '${threadId}' was not found in read model.`));
    }

    const project = options.prefetched
      ? options.prefetched.project
      : yield* resolveProject(thread.projectId);
    // One lease for the whole start, including the worktree check and the provider start.
    const heldPathLease = yield* leaseThreadPath(thread, project);
    yield* ensureRecordedWorktreeAvailable(thread, project, { pathLeased: true });

    const desiredRuntimeMode = thread.runtimeMode;
    const requestedModelSelection = options.modelSelection;

    const activeSession = yield* findThreadSession(providerService, threadId);
    const activeThreadSession =
      thread.session !== null && thread.session.status !== "stopped" && activeSession
        ? thread.session
        : null;
    if (
      activeThreadSession !== null &&
      activeSession !== undefined &&
      (activeThreadSession.providerInstanceId === undefined ||
        activeSession.providerInstanceId === undefined)
    ) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(activeThreadSession.providerName ?? undefined),
        method: "thread.turn.start",
        detail: `Thread '${threadId}' has an active provider session without a provider instance id.`,
      });
    }
    const currentInstanceId =
      activeThreadSession !== null &&
      activeSession !== undefined &&
      activeSession.providerInstanceId !== undefined
        ? activeSession.providerInstanceId
        : thread.modelSelection.instanceId;
    const desiredModelSelection = requestedModelSelection ?? thread.modelSelection;
    const desiredInstanceId = desiredModelSelection.instanceId;
    const currentInfo = yield* providerService.getInstanceInfo(currentInstanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: providerErrorLabelFromInstanceHint({
              instanceId: String(currentInstanceId),
              modelSelectionInstanceId: String(thread.modelSelection.instanceId),
              sessionProvider: thread.session?.providerName ?? undefined,
            }),
            method: "thread.turn.start",
            detail: `Thread '${threadId}' references unknown provider instance '${currentInstanceId}'. The instance is not configured in this build.`,
          }),
      ),
    );
    const desiredInfo = yield* providerService.getInstanceInfo(desiredInstanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: providerErrorLabelFromInstanceHint({
              instanceId: String(desiredModelSelection.instanceId),
            }),
            method: "thread.turn.start",
            detail: `Requested provider instance '${desiredInstanceId}' is not configured in this build.`,
          }),
      ),
    );
    const desiredDriverKind = desiredInfo.driverKind;
    if (!Schema.is(ProviderDriverKind)(desiredDriverKind)) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(String(desiredDriverKind)),
        method: "thread.turn.start",
        detail: `Requested provider instance '${desiredInstanceId}' uses unknown provider driver '${desiredDriverKind}'. The driver is not installed in this build.`,
      });
    }
    const preferredProvider: ProviderDriverKind = desiredDriverKind;
    if (
      thread.session !== null &&
      requestedModelSelection !== undefined &&
      requestedModelSelection.instanceId !== currentInstanceId
    ) {
      if (currentInfo.driverKind !== desiredInfo.driverKind) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail: `Thread '${threadId}' is bound to driver '${currentInfo.driverKind}' and cannot switch to '${desiredInfo.driverKind}'.`,
        });
      }
      if (
        currentInfo.continuationIdentity.continuationKey !==
        desiredInfo.continuationIdentity.continuationKey
      ) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail: `Thread '${threadId}' cannot switch from instance '${currentInstanceId}' to '${desiredInstanceId}' because their provider resume state is incompatible.`,
        });
      }
    }
    const effectiveCwd = resolveThreadWorkspaceCwd({
      thread,
      projects: project ? [project] : [],
    });
    const { agentTools, desiredTokenMode, tokenSaving } =
      yield* serverSettingsService.getSettings.pipe(
        Effect.flatMap((settings) =>
          sessionAgentToolsForStart({
            settings,
            threadId,
            projectId: thread.projectId,
            toolOverrides: thread.toolOverrides,
            driver: preferredProvider,
          }).pipe(
            Effect.map((agentTools) => ({
              agentTools,
              // A stored mode waits while token saving is off; the next turn follows the switch.
              desiredTokenMode: effectiveTokenMode(settings, thread.tokenMode),
              tokenSaving: tokenSavingOn(settings),
            })),
          ),
        ),
        Effect.mapError(
          () =>
            new ProviderAdapterRequestError({
              provider: preferredProvider,
              method: "thread.turn.start",
              detail: "Could not read the settings for this thread's session.",
            }),
        ),
      );
    const desiredStart: ThreadProviderStart = {
      threadId,
      provider: preferredProvider,
      providerInstanceId: desiredInstanceId,
      cwd: effectiveCwd,
      modelSelection: desiredModelSelection,
      runtimeMode: desiredRuntimeMode,
      role: threadSessionRole(project, threadId),
      tokenMode: desiredTokenMode,
      tokenSaving,
      customSystemPrompt: projectStartSystemPrompt(project),
      // Staged by the turn start before this call: a Computer turn never adopts a prewarmed
      // session that listed its tools without the Computer catalog.
      computerTurn: computerTurnPlan(threadId) !== undefined,
      computerInstructions: computerTurnPlan(threadId)?.instructions,
      agentTools: agentTools.tools,
      agentToolsKey: agentTools.key,
    };

    // Fenced: a Stop cancels the start (pending or in flight). The start is
    // detached inside ProviderService, so cancelling it returns at once.
    const startProviderSession = (input?: {
      readonly resumeCursor?: unknown;
      readonly resumePolicy?: ProviderSessionResumePolicy;
    }) =>
      laneControl.guardStart(
        startFence,
        providerService.startSession(
          threadId,
          threadProviderStartInput(desiredStart, input),
          heldPathLease !== undefined ? { heldPathLease } : undefined,
        ),
      );

    const bindSessionToThread = (session: ProviderSession) =>
      Effect.gen(function* () {
        if (session.providerInstanceId === undefined || session.runtimeSessionId === undefined) {
          return yield* new ProviderAdapterRequestError({
            provider: providerErrorLabel(session.provider),
            method: "thread.turn.start",
            detail: `Provider session '${session.threadId}' started without a provider instance id or runtime session id.`,
          });
        }
        rememberSessionAgentTools(threadId, session.runtimeSessionId, desiredStart.agentToolsKey);
        yield* setThreadSession({
          threadId,
          session: {
            threadId,
            status: mapProviderSessionStatusToOrchestrationStatus(session.status),
            providerName: session.provider,
            providerInstanceId: session.providerInstanceId,
            runtimeSessionId: session.runtimeSessionId,
            runtimeMode: desiredRuntimeMode,
            tokenMode: desiredTokenMode,
            // Provider turn ids are not orchestration turn ids.
            activeTurnId: null,
            lastError: session.lastError ?? null,
            updatedAt: session.updatedAt,
          },
          // A no-op when nothing runs (first start, turn start). When a turn was running,
          // the replacement killed it, whichever old-runtime terminal wins the race.
          turnOutcome: {
            state: "interrupted",
            reason: TURN_FINALIZATION_REASON.sessionReplaced,
            completedAt: createdAt,
          },
          createdAt,
        });
      });

    const existingSessionThreadId =
      thread.session && thread.session.status !== "stopped" && activeSession ? thread.id : null;
    const relocation = yield* resolveCwdRelocation(providerService, {
      threadId,
      liveSession: existingSessionThreadId ? activeSession : undefined,
      instanceId: desiredInstanceId,
      cwd: effectiveCwd,
    });
    const unresumableRelocation =
      relocation !== undefined && !relocation.resumeSurvives ? relocation : undefined;

    /**
     * A start or restart whose resume finds no conversation (`isMissingConversationError`):
     * - On a thread without history (`threadCarriesHistory`) it starts fresh: the cursor can only
     *   name a conversation the provider never kept (a prewarm's unused thread/start, a crash
     *   before the first turn, a Claude session never prompted; Codex writes a rollout and Claude
     *   a transcript with the first turn), so nothing is lost.
     * - A turn on any other thread continues with a context handoff instead of failing: as a
     *   relocation after a cwd move (Codex lost its rollout, a provider that resumed anyway),
     *   otherwise as missing native history.
     * - A restart on such a thread keeps the provider's failure: it has no message to carry the
     *   conversation, and the next turn hands it off.
     */
    const recoverMissingConversation = (start: ReturnType<typeof startProviderSession>) =>
      start.pipe(
        Effect.catchIf(isMissingConversationError, (error) =>
          Effect.gen(function* () {
            const cause = Cause.pretty(Cause.fail(error));
            const earlierThan: ThreadUserMessageCountBound = options.turnMessage
              ? {
                  createdAtOrBefore: options.turnMessage.createdAt,
                  excludingMessageId: options.turnMessage.id,
                }
              : { createdAtOrBefore: createdAt };
            if (!(yield* threadCarriesHistory(thread, earlierThan))) {
              yield* Effect.logInfo(
                "provider command reactor started fresh after the persisted conversation was not found",
                { threadId, kind: options.kind, cause },
              );
              return yield* startProviderSession({ resumePolicy: "fresh" });
            }
            if (options.kind !== "turn") return yield* Effect.fail(error);
            yield* Effect.logInfo(
              "provider command reactor continues a turn by handoff after its native conversation was not found",
              { threadId, moved: relocation !== undefined, cause },
            );
            return yield* Effect.fail<ResumeFallbackError>(
              relocation !== undefined
                ? cwdRelocationError(relocation, "resume-failed")
                : new NativeHistoryUnavailableError({
                    detail: userFacingFailureDetail(Cause.fail(error)),
                  }),
            );
          }),
        ),
      );
    if (existingSessionThreadId) {
      const runtimeModeChanged = thread.runtimeMode !== thread.session?.runtimeMode;
      const roleChanged = desiredStart.role !== activeSession?.role;
      const currentThreadSessionTokenMode = thread.session?.tokenMode ?? DEFAULT_TOKEN_MODE;
      const activeSessionTokenMode = activeSession?.tokenMode ?? DEFAULT_TOKEN_MODE;
      const tokenModeChanged =
        desiredTokenMode !== currentThreadSessionTokenMode ||
        desiredTokenMode !== activeSessionTokenMode;
      const cwdChanged = effectiveCwd !== activeSession?.cwd;
      // Thread switches, project switches or the node's servers (or a variable they name)
      // changed since the session started.
      const agentToolsChanged =
        sessionAgentToolsKey(threadId, activeSession?.runtimeSessionId) !==
        desiredStart.agentToolsKey;
      const sessionModelSwitch = (yield* providerService.getCapabilities(desiredInstanceId))
        .sessionModelSwitch;
      const instanceChanged =
        requestedModelSelection !== undefined &&
        activeSession?.providerInstanceId !== requestedModelSelection.instanceId;
      // A model change never restarts a session. "in-session" adapters apply
      // sendTurn.modelSelection to the live session. A session that cannot
      // switch rejects a *known* change. An unknown active model (undefined)
      // is never a change.
      const activeModel = activeSession?.model;
      if (
        sessionModelSwitch === "unsupported" &&
        requestedModelSelection !== undefined &&
        !instanceChanged &&
        activeModel !== undefined &&
        requestedModelSelection.model !== activeModel
      ) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail: `This provider session cannot switch from model '${activeModel}' to '${requestedModelSelection.model}'. Start a new thread to use '${requestedModelSelection.model}'.`,
        });
      }
      const previousModelSelection = threadModelSelections.get(threadId);
      const shouldRestartForModelSelectionChange = modelSelectionChangeRestartsSession({
        driver: preferredProvider,
        previous: previousModelSelection,
        requested: requestedModelSelection,
      });
      // A session that started without Agent Control, or lost it when it was turned off, gets it
      // from its next message. Only a turn restarts for it: idle sessions are left alone.
      const agentControlMissed =
        options.kind === "turn" &&
        (yield* agentControlRestartDue({
          registry: agentControlRegistry,
          providerService,
          session: activeSession,
        }));

      if (
        !options.computerSessionChanged &&
        !agentControlMissed &&
        !runtimeModeChanged &&
        !roleChanged &&
        !tokenModeChanged &&
        !agentToolsChanged &&
        !cwdChanged &&
        !instanceChanged &&
        !shouldRestartForModelSelectionChange
      ) {
        return existingSessionThreadId;
      }

      if (unresumableRelocation !== undefined) {
        if (options.kind === "turn") {
          return yield* cwdRelocationError(unresumableRelocation, "provider-unsupported");
        }
        const turnRunning =
          thread.session?.activeTurnId != null ||
          thread.session?.status === "running" ||
          activeSession?.status === "running";
        // Between turns, what the session left running can still change the project.
        const becameBot = roleChanged && desiredStart.role !== undefined;
        if (
          (becameBot || ((runtimeModeChanged || roleChanged) && turnRunning)) &&
          thread.session !== null
        ) {
          // The replacement this restart cannot make would have ended the running turn. A turn
          // never keeps working under a runtime mode or role the thread no longer has (it may
          // have been tightened), so the session stops; the next turn moves the conversation
          // with the new ones.
          yield* Effect.logInfo(
            "provider command reactor stopped a session whose mode changed after a working-directory move",
            {
              threadId,
              previousCwd: unresumableRelocation.previousCwd,
              desiredCwd: unresumableRelocation.cwd,
              previousRuntimeMode: thread.session.runtimeMode,
              desiredRuntimeMode,
              desiredRole: desiredStart.role,
            },
          );
          yield* providerService.stopSession({ threadId });
          yield* setThreadSession({
            threadId,
            session: {
              ...thread.session,
              status: "stopped",
              activeTurnId: null,
              updatedAt: createdAt,
            },
            ...(turnRunning
              ? {
                  turnOutcome: {
                    state: "interrupted" as const,
                    reason: TURN_FINALIZATION_REASON.sessionReplaced,
                    completedAt: createdAt,
                  },
                }
              : {}),
            createdAt,
          });
          return existingSessionThreadId;
        }
        // Resuming here would continue nothing. The live session keeps running in
        // its old directory; the next turn moves the conversation and applies
        // the current runtime and token modes to the fresh session.
        yield* Effect.logInfo(
          "provider command reactor deferred a restart to the next turn after a working-directory move",
          {
            threadId,
            previousCwd: unresumableRelocation.previousCwd,
            desiredCwd: unresumableRelocation.cwd,
            runtimeModeChanged,
            tokenModeChanged,
          },
        );
        return existingSessionThreadId;
      }

      // Every restart resumes the active native session explicitly.
      const resumeCursor = activeSession?.resumeCursor ?? undefined;
      yield* Effect.logInfo("provider command reactor restarting provider session", {
        threadId,
        existingSessionThreadId,
        currentProvider: activeSession?.provider,
        currentInstanceId,
        desiredInstanceId,
        desiredProvider: desiredModelSelection.instanceId,
        currentRuntimeMode: thread.session?.runtimeMode,
        desiredRuntimeMode: thread.runtimeMode,
        runtimeModeChanged,
        desiredRole: desiredStart.role,
        roleChanged,
        currentTokenMode: thread.session?.tokenMode,
        activeTokenMode: activeSession?.tokenMode,
        desiredTokenMode,
        tokenModeChanged,
        agentToolsChanged,
        previousCwd: activeSession?.cwd,
        desiredCwd: effectiveCwd,
        cwdChanged,
        sessionModelSwitch,
        instanceChanged,
        shouldRestartForModelSelectionChange,
        agentControlMissed,
        hasResumeCursor: resumeCursor !== undefined,
        movedConversation: relocation !== undefined,
      });
      const restartedSession = yield* startProviderSession(
        resumeCursor !== undefined ? { resumeCursor } : undefined,
      ).pipe(recoverMissingConversation);
      yield* Effect.logInfo("provider command reactor restarted provider session", {
        threadId,
        previousSessionId: existingSessionThreadId,
        restartedSessionThreadId: restartedSession.threadId,
        provider: restartedSession.provider,
        runtimeMode: restartedSession.runtimeMode,
        tokenMode: restartedSession.tokenMode,
        cwd: restartedSession.cwd,
      });
      yield* bindSessionToThread(restartedSession);
      return restartedSession.threadId;
    }

    if (unresumableRelocation !== undefined) {
      // ProviderService would merge the persisted cursor with the new cwd.
      return yield* cwdRelocationError(unresumableRelocation, "provider-unsupported");
    }
    // A session prewarmed for exactly this start (composer focus, first keystroke) is used as is.
    if (relocation === undefined && Option.isSome(sessionPrewarm)) {
      const prewarmed = yield* laneControl.guardStart(
        startFence,
        sessionPrewarm.value.claim(desiredStart),
      );
      if (prewarmed !== undefined) {
        yield* bindSessionToThread(prewarmed);
        return prewarmed.threadId;
      }
    }
    const startedSession = yield* startProviderSession(undefined).pipe(recoverMissingConversation);
    yield* bindSessionToThread(startedSession);
    return startedSession.threadId;
  }, Effect.scoped);

  const reconcileThreadGoal = Effect.fn("reconcileThreadGoal")(function* (threadId: ThreadId) {
    const thread = yield* resolveThread(threadId);
    const goal = thread?.goal ?? null;
    const request = goal?.synchronization;
    const now = new Date().toISOString();
    // A runtime that reported no goal keeps reporting none until the thread
    // gets one: provider goal changes are ingested into the thread, and a
    // user's goal makes `goal` non-null. Skips a provider round trip per turn.
    const runtimeKey = thread?.session?.runtimeSessionId
      ? `${threadId}:${thread.session.runtimeSessionId}`
      : undefined;
    const knownGoalless = runtimeKey !== undefined ? goallessRuntimes.get(runtimeKey) : undefined;
    if (goal === null && knownGoalless !== undefined) {
      return { goal: null, native: knownGoalless === "native" };
    }
    if (goal && request && request.state !== "unsupported") {
      const synchronize = Effect.gen(function* () {
        if (request.action === "clear") {
          yield* providerService.clearThreadGoal?.(threadId) ?? Effect.succeed(false as const);
          yield* orchestrationEngine.dispatch({
            type: "thread.goal.provider-clear",
            commandId: serverCommandId("goal-clear-confirmed"),
            threadId,
            expectedRequestId: request.requestId,
            createdAt: now,
          });
          return { goal: null, native: true };
        }
        const result = yield* (
          providerService.setThreadGoal?.(threadId, goal) ?? Effect.succeed(false as const)
        );
        const confirmed: ThreadGoal =
          result === false
            ? { ...goal, synchronization: { ...request, state: "unsupported" } }
            : result;
        yield* orchestrationEngine.dispatch({
          type: "thread.goal.sync",
          commandId: serverCommandId("goal-confirmed"),
          threadId,
          goal: confirmed,
          expectedRequestId: request.requestId,
          createdAt: now,
        });
        return { goal: confirmed, native: result !== false };
      });
      return yield* synchronize.pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause);
            const latest = yield* resolveThread(threadId);
            if (latest?.goal?.synchronization?.requestId !== request.requestId)
              return yield* Effect.failCause(cause);
            const detail = userFacingFailureDetail(cause);
            yield* orchestrationEngine
              .dispatch({
                type: "thread.goal.sync",
                commandId: serverCommandId("goal-failed"),
                threadId,
                expectedRequestId: request.requestId,
                goal: {
                  ...goal,
                  synchronization: { ...request, state: "failed", error: detail },
                },
                createdAt: now,
              })
              .pipe(Effect.catchCause(() => Effect.void));
            yield* appendProviderFailureActivity({
              threadId,
              kind: "provider.goal.update.failed",
              summary: "Goal change could not be confirmed",
              detail,
              turnId: null,
              createdAt: now,
            });
            return yield* Effect.failCause(cause);
          }),
        ),
      );
    }
    const nativeGoal = yield* (
      providerService.getThreadGoal?.(threadId, goal) ?? Effect.succeed(false as const)
    );
    if (
      goal === null &&
      runtimeKey !== undefined &&
      (nativeGoal === false || nativeGoal === null)
    ) {
      rememberGoallessRuntime(runtimeKey, nativeGoal === null ? "native" : "unsupported");
    }
    if (nativeGoal === false) {
      if (goal && !goal.synchronization) {
        const reminder: ThreadGoal = {
          ...goal,
          synchronization: {
            requestId: serverCommandId("goal-reminder"),
            state: "unsupported",
            action: "set",
          },
        };
        yield* orchestrationEngine.dispatch({
          type: "thread.goal.sync",
          commandId: serverCommandId("goal-reminder-confirmed"),
          threadId,
          goal: reminder,
          createdAt: now,
        });
        return { goal: reminder, native: false };
      }
      return { goal, native: false };
    }
    if (nativeGoal !== null) {
      yield* orchestrationEngine.dispatch({
        type: "thread.goal.sync",
        commandId: serverCommandId("goal-reconciled"),
        threadId,
        goal: nativeGoal,
        createdAt: now,
      });
    } else if (goal !== null) {
      yield* orchestrationEngine.dispatch({
        type: "thread.goal.provider-clear",
        commandId: serverCommandId("goal-reconciled-clear"),
        threadId,
        createdAt: now,
      });
    }
    return { goal: nativeGoal, native: true };
  });

  /** The plan with the user's Computer Use instructions, for the session start to read. */
  const withComputerInstructions = Effect.fnUntraced(function* (plan: ComputerTurnPlan) {
    const settings = yield* serverSettingsService.getSettings.pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: "computer-use",
            method: "thread.turn.start",
            detail: "Could not read the Computer Use settings for this turn.",
          }),
      ),
    );
    // Loaded with the first Computer turn, not at server startup.
    const { resolveComputerInstructions } = yield* Effect.promise(
      () => import("@ryco/shared/computerInstructions"),
    );
    const instructions = resolveComputerInstructions(
      settings.computerInstructions,
      usesOriginalCua(plan) ? "cua" : "guarded",
    );
    return instructions === undefined ? plan : { ...plan, instructions };
  });

  const buildSendTurnRequestForThread = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    /** The thread and project the turn start just read; nothing writes them in between. */
    readonly thread: OrchestrationThreadShell;
    readonly project: OrchestrationProjectShell | undefined;
    readonly fenceSequence: number;
    readonly turnMessage: { readonly id: MessageId; readonly createdAt: string };
    readonly messageText: string;
    /** Excerpts of the threads the message mentions; provider input only. */
    readonly referenceContext?: string;
    /** Where the user sent the turn from (`turnOrigin`): another device adds one line. */
    readonly origin?: TurnOrigin;
    readonly computerUse?: ComputerTurnIntent;
    readonly acceptedRuntimeMode: RuntimeMode;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly modelSelection?: ModelSelection;
    readonly interactionMode?: ProviderInteractionMode;
    readonly tokenMode?: AgentTokenMode;
    readonly createdAt: string;
  }) {
    const { thread, project } = input;
    const previousComputerPlan = computerTurnPlan(input.threadId);
    const previousAssistantText =
      input.computerUse && previousComputerPlan?.createdAt
        ? yield* resolveAssistantTextWithin({
            threadId: input.threadId,
            createdFrom: previousComputerPlan.createdAt,
            createdBefore: input.createdAt,
          })
        : undefined;
    const computerPlan = input.computerUse
      ? yield* withComputerInstructions({
          intent: input.computerUse,
          text: input.messageText,
          runtimeMode: computerTurnRuntimeMode(input.acceptedRuntimeMode, thread.runtimeMode),
          label: thread.title,
          temporary: thread.temporary !== undefined,
          createdAt: input.createdAt,
          ...(previousAssistantText ? { previousAssistantText } : {}),
        })
      : undefined;
    // A session takes its tools and instructions at start.
    const computerSessionChanged =
      Boolean(previousComputerPlan) !== Boolean(computerPlan) ||
      usesOriginalCua(previousComputerPlan) !== usesOriginalCua(computerPlan) ||
      previousComputerPlan?.instructions !== computerPlan?.instructions;
    stageComputerTurn(input.threadId, computerPlan);
    yield* ensureSessionForThread(input.threadId, input.createdAt, {
      fenceSequence: input.fenceSequence,
      kind: "turn",
      turnMessage: input.turnMessage,
      ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
      computerSessionChanged,
      prefetched: { thread, project },
    });
    const { goal, native } = yield* reconcileThreadGoal(input.threadId);
    if (input.modelSelection !== undefined) {
      threadModelSelections.set(input.threadId, input.modelSelection);
    } else if (threadModelSelections.get(input.threadId) === undefined) {
      // A session this process has no record for started on the thread's stored selection.
      threadModelSelections.set(input.threadId, thread.modelSelection);
    }
    const normalizedInput = withTurnOriginLine(
      appendThreadReferenceContext(
        withProviderGoalPrompt({
          message: toNonEmptyProviderInput(
            input.computerUse
              ? (parseComputerInvocation(input.messageText)?.prompt ?? input.messageText)
              : input.messageText,
          ),
          goal: native ? null : goal,
        }),
        input.referenceContext,
      ),
      input.origin,
    );
    // The goal turn this reactor (or the client) started for an active native goal: a provider
    // whose goals start with their own command sends it instead of this text.
    const goalTurn =
      native &&
      goal?.status === "active" &&
      input.messageText.trim() === threadGoalTurnPrompt(goal.objective);
    const normalizedAttachments = input.attachments ?? [];
    const customSystemPrompt = project?.customSystemPrompt?.trim() || undefined;
    const activeSession = yield* findThreadSession(providerService, input.threadId);
    const sessionModelSwitch =
      activeSession === undefined
        ? "in-session"
        : activeSession.providerInstanceId === undefined
          ? yield* new ProviderAdapterRequestError({
              provider: providerErrorLabel(activeSession.provider),
              method: "thread.turn.start",
              detail: `Active provider session '${activeSession.threadId}' is missing a provider instance id.`,
            })
          : (yield* providerService.getCapabilities(activeSession.providerInstanceId))
              .sessionModelSwitch;
    const requestedModelSelection =
      input.modelSelection ?? threadModelSelections.get(input.threadId) ?? thread.modelSelection;
    const modelForTurn =
      sessionModelSwitch === "unsupported" && input.modelSelection === undefined
        ? activeSession?.model !== undefined
          ? {
              ...requestedModelSelection,
              model: activeSession.model,
            }
          : requestedModelSelection
        : input.modelSelection;

    const nativeCompaction =
      compactsOnRequest(activeSession?.provider) &&
      !input.computerUse &&
      isNativeCompactionCommand({ input: input.messageText, attachments: normalizedAttachments });
    return {
      threadId: input.threadId,
      ...(nativeCompaction ? { input: NATIVE_COMPACTION_COMMAND } : {}),
      ...(!nativeCompaction && normalizedInput ? { input: normalizedInput } : {}),
      ...(normalizedAttachments.length > 0 ? { attachments: normalizedAttachments } : {}),
      ...(modelForTurn !== undefined ? { modelSelection: modelForTurn } : {}),
      ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
      tokenMode: input.tokenMode ?? thread.tokenMode ?? DEFAULT_TOKEN_MODE,
      ...(customSystemPrompt !== undefined ? { customSystemPrompt } : {}),
      ...(goalTurn ? { goalTurn: true } : {}),
    };
  });

  /** Whether the thread's agent may be working in its checkout now. */
  const isThreadWorking = (thread: OrchestrationThreadShell) =>
    thread.session?.status === "running" ||
    thread.session?.status === "starting" ||
    (thread.session?.activeTurnId ?? null) !== null ||
    thread.latestTurn?.state === "running";

  /**
   * The thread once its agent is not working, re-checked on each of its
   * session changes; undefined when the thread is gone.
   */
  const awaitThreadIdle = (threadId: ThreadId) =>
    Effect.scoped(
      Effect.gen(function* () {
        // Subscribed before every check, so a release in between is not missed.
        const events = yield* orchestrationEngine.subscribeDomainEvents;
        const thread = yield* resolveThread(threadId);
        if (!thread || !isThreadWorking(thread)) return thread;
        return yield* events.pipe(
          Stream.filter(
            (event) =>
              event.aggregateId === threadId &&
              (event.type === "thread.session-set" || event.type === "thread.deleted"),
          ),
          Stream.mapEffect(() => resolveThread(threadId)),
          Stream.filter((current) => !current || !isThreadWorking(current)),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );
      }),
    );

  /**
   * Resolves once a first turn is visibly under way: its first assistant
   * message is projected, or the turn started (the provider accepted it, or
   * its session is projected running) and `firstTurnGenerationDelayMs`
   * passed. Bounded, so a turn that never starts still gets its title.
   */
  const awaitFirstTurnUnderway = (input: {
    readonly threadId: ThreadId;
    readonly events: Stream.Stream<OrchestrationEvent>;
    readonly turnStarted: Deferred.Deferred<void>;
  }) => {
    const watch = input.events.pipe(
      Stream.filter((event) => event.aggregateId === input.threadId),
      Stream.mapEffect((event) =>
        event.type === "thread.message-sent" && event.payload.role === "assistant"
          ? Effect.succeed(true)
          : event.type === "thread.session-set" && event.payload.session.activeTurnId !== null
            ? Deferred.succeed(input.turnStarted, undefined).pipe(Effect.as(false))
            : Effect.succeed(false),
      ),
      Stream.filter(Boolean),
      Stream.runHead,
      Effect.asVoid,
    );
    return Effect.raceFirst(
      watch,
      Deferred.await(input.turnStarted).pipe(
        Effect.andThen(Effect.sleep(Duration.millis(firstTurnGenerationDelayMs))),
      ),
    ).pipe(Effect.timeoutOption(FIRST_TURN_GENERATION_MAX_WAIT), Effect.asVoid);
  };

  const applyGeneratedThreadTitle = Effect.fn("applyGeneratedThreadTitle")(function* (input: {
    readonly threadId: ThreadId;
    readonly title: string;
    readonly titleSeed?: string;
  }) {
    const thread = yield* resolveThread(input.threadId);
    if (!thread || !canReplaceThreadTitle(thread.title, input.titleSeed)) return;
    // Guarded by the title just read: a rename racing this write stands.
    yield* writeGeneratedThreadTitle(orchestrationEngine, {
      threadId: input.threadId,
      title: input.title,
      expectedTitle: thread.title,
    });
  });

  /**
   * Renames a worktree's temporary branch once the agent stopped working, so a
   * running turn never sees its branch move under its git commands. A branch
   * checked out or recorded meanwhile wins: the rename never moves it, and
   * never writes the generated name over it.
   */
  const renameWorktreeBranchWhenIdle = Effect.fn("renameWorktreeBranchWhenIdle")(function* (input: {
    readonly threadId: ThreadId;
    readonly oldBranch: string;
    readonly targetBranch: string;
    readonly worktreePath: string;
    readonly worktreeId: WorktreeId | null;
  }) {
    const idle = yield* awaitThreadIdle(input.threadId).pipe(
      Effect.timeoutOption(BRANCH_RENAME_MAX_IDLE_WAIT),
    );
    const thread = Option.getOrUndefined(idle);
    // Gone, still working after the wait, or moved to another branch meanwhile.
    if (
      !thread ||
      isThreadWorking(thread) ||
      thread.branch !== input.oldBranch ||
      thread.worktreePath !== input.worktreePath
    ) {
      return;
    }
    // The checkout is on another branch (the agent made its own): that stays, and
    // the abandoned temporary branch keeps its name. A detached HEAD or a layout
    // the file read cannot follow (null) renames as before; git itself refuses
    // while the branch is being rebased or bisected.
    const head = yield* readCheckoutHead(input.worktreePath);
    if (head !== null && head.branch !== null && head.branch !== input.oldBranch) return;
    const renamed = yield* gitWorkflow.renameBranch({
      cwd: input.worktreePath,
      oldBranch: input.oldBranch,
      newBranch: input.targetBranch,
    });
    // git renamed the branch already, so each record that still holds the old
    // name moves on its own: one that lost its guard to a newer branch must not
    // leave the other on a branch that no longer exists.
    const recordRename = (record: "workspace" | "thread") =>
      Effect.catch((error: OrchestrationDispatchError) =>
        isBranchPreconditionFailure(error)
          ? Effect.logInfo("worktree branch rename kept a newer branch", {
              threadId: input.threadId,
              record,
              detail: error.message,
            })
          : Effect.logWarning("worktree branch rename could not record the renamed branch", {
              threadId: input.threadId,
              record,
              branch: renamed.branch,
              detail: error.message,
            }),
      );
    // The worktree record moves first: clients trust a temporary live branch over
    // the thread's stored one only while the record still agrees with it.
    if (input.worktreeId !== null) {
      yield* orchestrationEngine
        .dispatch({
          type: "worktree.meta.update",
          commandId: serverCommandId("worktree-branch-rename-meta"),
          worktreeId: input.worktreeId,
          branch: renamed.branch,
          expectedBranch: input.oldBranch,
          changedAt: new Date().toISOString(),
        })
        .pipe(Effect.asVoid, recordRename("workspace"));
    }
    // Branch only: the guard covers the branch, and the thread's path was checked
    // above, so writing it again could only put back a path that moved meanwhile.
    yield* orchestrationEngine
      .dispatch({
        type: "thread.meta.update",
        commandId: serverCommandId("worktree-branch-rename"),
        threadId: input.threadId,
        branch: renamed.branch,
        expectedBranch: input.oldBranch,
      })
      .pipe(Effect.asVoid, recordRename("thread"));
    // Always: the checkout's branch changed even when a record kept a newer one.
    yield* vcsStatusBroadcaster
      .refreshStatus(input.worktreePath)
      .pipe(Effect.ignoreCause({ log: true }));
  });

  /**
   * Best-effort first-turn title and worktree branch name. Starts once the
   * turn is under way, so the generation CLI does not compete with the
   * provider's boot, and asks for both in one call when both are wanted.
   * Never fails.
   */
  const generateFirstTurnTitleAndBranch = Effect.fn("generateFirstTurnTitleAndBranch")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly thread: OrchestrationThreadShell;
      readonly project: Parameters<typeof resolveProjectPreferences>[0]["project"];
      readonly cwd: string;
      readonly messageText: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly titleSeed?: string;
      readonly underway: Effect.Effect<void>;
    }) {
      const { threadId, thread } = input;
      const attachments = input.attachments ?? [];
      const logFailure = (message: string) => (cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(message, {
              threadId,
              cwd: input.cwd,
              cause: Cause.pretty(cause),
            });

      yield* input.underway;
      // Detached: a failure here has no caller to reach, so it is logged.
      const settings = yield* serverSettingsService.getSettings.pipe(
        Effect.map(Option.some),
        Effect.catchCause((cause) =>
          logFailure("provider command reactor skipped first-turn generation")(cause).pipe(
            Effect.as(Option.none()),
          ),
        ),
      );
      if (Option.isNone(settings)) return;
      const { textGenerationModelSelection } = settings.value;
      // A signed-out or failing provider would only retry its errors in the
      // background: generation moves to a ready provider, or is skipped.
      const modelSelection = yield* readyTextGenerationSelection(
        providerRegistry,
        textGenerationModelSelection,
      );
      if (modelSelection === null) {
        yield* Effect.logDebug("provider command reactor skipped first-turn generation", {
          threadId,
          reason: "no ready text generation provider",
        });
        return;
      }
      // The temporary branch was named with the project's effective prefix.
      const effective = resolveProjectPreferences({
        settings: settings.value,
        ...(input.project !== undefined ? { project: input.project } : {}),
      });
      const worktreeBranchPrefix = effective.worktreeBranchPrefix.value;
      const worktreeBranchChangeTypes =
        effective.worktreeBranchChangeTypes?.value ?? settings.value.worktreeBranchChangeTypes;
      const wantsTitle = canReplaceThreadTitle(thread.title, input.titleSeed);
      const oldBranch = thread.branch;
      const worktreePath = thread.worktreePath;
      const branchPrefix =
        oldBranch !== null && worktreePath !== null
          ? extractTemporaryWorktreeBranchPrefix(oldBranch, worktreeBranchPrefix)
          : null;
      const generationInput = {
        cwd: input.cwd,
        message: input.messageText,
        ...(attachments.length > 0 ? { attachments } : {}),
        modelSelection,
        ...(worktreeBranchChangeTypes ? { branchChangeTypes: true } : {}),
      };

      const titled = wantsTitle
        ? yield* textGeneration
            .generateThreadTitle({
              ...generationInput,
              maxWords: settings.value.threadTitleMaxWords,
              ...(branchPrefix !== null ? { includeBranch: true } : {}),
            })
            .pipe(
              Effect.retry({ times: 1, schedule: generationRetrySchedule }),
              Effect.map(Option.some),
              Effect.catchCause((cause) =>
                logFailure("provider command reactor failed to generate or rename thread title")(
                  cause,
                ).pipe(Effect.as(Option.none<ThreadTitleGenerationResult>())),
              ),
            )
        : Option.none<ThreadTitleGenerationResult>();
      if (Option.isSome(titled)) {
        yield* applyGeneratedThreadTitle({
          threadId,
          title: titled.value.title,
          ...(input.titleSeed !== undefined ? { titleSeed: input.titleSeed } : {}),
        }).pipe(
          Effect.catchCause(
            logFailure("provider command reactor failed to generate or rename thread title"),
          ),
        );
      }

      if (branchPrefix === null || oldBranch === null || worktreePath === null) return;
      yield* Effect.gen(function* () {
        const generatedBranch =
          Option.getOrUndefined(titled)?.branch ??
          (yield* textGeneration.generateBranchName({ ...generationInput, cwd: worktreePath }))
            .branch;
        const targetBranch = buildGeneratedWorktreeBranchName(generatedBranch, branchPrefix, {
          changeTypes: worktreeBranchChangeTypes,
        });
        if (targetBranch === oldBranch) return;
        yield* renameWorktreeBranchWhenIdle({
          threadId,
          oldBranch,
          targetBranch,
          worktreePath,
          worktreeId: thread.worktreeId ?? null,
        });
      }).pipe(
        Effect.catchCause(
          logFailure("provider command reactor failed to generate or rename worktree branch"),
        ),
      );
    },
  );

  /**
   * The exact live runtime of a thread, or `unknown` when ProviderService could
   * not tell (a directory or adapter lookup failed). Only a successful lookup that
   * finds nothing means "no live runtime".
   */
  const readLiveRuntime = (threadId: ThreadId) =>
    providerService.getSession(threadId).pipe(
      Effect.map((live) => ({ known: true as const, live: Option.getOrUndefined(live) })),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("provider command reactor could not read the live runtime", {
              threadId,
              failureTag: failureTag(cause),
              cause: Cause.pretty(cause),
            }).pipe(Effect.as({ known: false as const, live: undefined })),
      ),
    );

  /**
   * Settles the projection after a Stop cancelled a session start. Status follows
   * liveness: if the exact projected runtime is still live, keep it (a starting
   * or running status becomes `ready`); otherwise `stopped`. `lastError` is kept.
   * A turn that the projected runtime is still running was never killed by the
   * cancelled start (it had not replaced the runtime yet), and a runtime whose
   * liveness is unknown is not claimed stopped: both keep the session as it is,
   * and the interrupt's own lane item interrupts the turn.
   * With `force`, always dispatches (it acknowledges a local dispatch, even when
   * no session was projected yet); without it, only an inconsistent projection
   * is corrected.
   */
  const settleSessionAfterCancelledStart = Effect.fnUntraced(function* (
    threadId: ThreadId,
    input: { readonly force: boolean },
  ) {
    const thread = yield* resolveThread(threadId);
    if (!thread) return;
    const session = thread.session;
    const { known, live } = yield* readLiveRuntime(threadId);
    const liveMatches =
      live !== undefined &&
      session !== null &&
      session.runtimeSessionId !== undefined &&
      live.runtimeSessionId === session.runtimeSessionId;
    if (session !== null && (!known || (liveMatches && session.activeTurnId !== null))) {
      if (!input.force) return;
      // Acknowledge the cancelled dispatch without releasing anyone's turn.
      const now = new Date().toISOString();
      return yield* setThreadSession({
        threadId,
        session: { ...session, updatedAt: now },
        createdAt: now,
      });
    }
    if (!input.force) {
      const inconsistent =
        session !== null &&
        (session.status === "starting" ||
          session.status === "running" ||
          (!liveMatches && session.status !== "stopped"));
      if (!inconsistent) return;
    }
    const status: OrchestrationSession["status"] =
      liveMatches && session !== null
        ? session.status === "starting" || session.status === "running"
          ? "ready"
          : session.status
        : "stopped";
    const now = new Date().toISOString();
    yield* setThreadSession({
      threadId,
      session: {
        ...(session ?? {
          threadId,
          providerName: null,
          runtimeMode: thread.runtimeMode,
          tokenMode: thread.tokenMode ?? DEFAULT_TOKEN_MODE,
          lastError: null,
        }),
        threadId,
        status,
        activeTurnId: null,
        updatedAt: now,
      },
      turnOutcome: {
        state: "interrupted",
        reason: TURN_FINALIZATION_REASON.turnStartCancelled,
        completedAt: now,
      },
      createdAt: now,
    });
  });

  /** A Stop cancelled this turn start: settle the session and say so, as info. */
  const settleCancelledTurnStart = Effect.fnUntraced(function* (event: TurnStartRequestedEvent) {
    yield* settleSessionAfterCancelledStart(event.payload.threadId, { force: true });
    yield* orchestrationEngine.dispatch(
      providerNoticeActivityCommand({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.cancelled",
        summary: "Turn start cancelled",
        payload: {
          detail: START_CANCELLED_DETAIL,
          messageId: event.payload.messageId,
          reason: "stopped-before-start",
        },
        turnId: null,
        createdAt: new Date().toISOString(),
      }),
    );
  });

  /**
   * Reports a turn start that did not reach the provider: logs the full cause,
   * records the short text on the session and appends the visible failure
   * activity. A start that a Stop cancelled (the cancel error itself, or any
   * failure after a session stop or turn-less interrupt noted past this start's
   * fence) is settled as cancelled instead. Never fails.
   */
  const reportTurnStartFailure = (input: {
    readonly event: TurnStartRequestedEvent;
    readonly fenceSequence: number;
    readonly cause: Cause.Cause<unknown>;
    readonly preserveActiveTurn: boolean;
  }): Effect.Effect<void> => {
    const { event, cause } = input;
    // Interrupt-only: no activity, and not re-raised (the lane logs and continues).
    if (Cause.hasInterruptsOnly(cause)) return Effect.void;
    const threadId = event.payload.threadId;
    const detail = userFacingFailureDetail(cause);
    const tag = failureTag(cause);
    return Effect.gen(function* () {
      // Before any other classification: a user's Stop is never a failure.
      const cancelled =
        isProviderSessionStartCancelled(cause) ||
        (yield* laneControl.cancelsStart({
          threadId,
          fenceSequence: input.fenceSequence,
          kind: "turn",
        }));
      if (cancelled) {
        yield* Effect.logInfo("provider command reactor cancelled a turn start after a stop", {
          threadId,
          messageId: event.payload.messageId,
          failureTag: tag,
        });
        return yield* settleCancelledTurnStart(event);
      }
      yield* Effect.annotateCurrentSpan({ "orchestration.failure_tag": tag });
      yield* Effect.logWarning("provider command reactor failed to start turn", {
        threadId,
        messageId: event.payload.messageId,
        commandId: event.commandId,
        failureTag: tag,
        cause: Cause.pretty(cause),
      });
      // Delegated wakes included: they cold-start sessions, so a failed wake must leave
      // lastError on the parent like any other turn start.
      yield* setThreadSessionErrorOnTurnStartFailure({
        threadId,
        messageId: event.payload.messageId,
        detail,
        createdAt: event.payload.createdAt,
        preserveActiveTurn: input.preserveActiveTurn,
      }).pipe(
        Effect.catchCause((sessionCause) =>
          Effect.logWarning(
            "provider command reactor failed to record turn start failure on the session",
            { threadId, cause: Cause.pretty(sessionCause) },
          ),
        ),
      );
      // One command, so a retry dedups on its receipt. If both attempts fail, the
      // intent row stays open and the next boot reports the start.
      yield* appendProviderFailureActivity({
        threadId,
        kind: "provider.turn.start.failed",
        messageId: event.payload.messageId,
        summary: "Provider turn start failed",
        detail,
        turnId: null,
        createdAt: event.payload.createdAt,
      }).pipe(Effect.retry(Schedule.recurs(1)));
    }).pipe(
      Effect.catchCause((recoveryCause) =>
        Effect.logWarning("provider command reactor failed to recover turn start failure", {
          eventType: event.type,
          threadId,
          cause: Cause.pretty(recoveryCause),
          originalCause: Cause.pretty(cause),
        }),
      ),
    );
  };

  /** Hands a turn start that carries a context-handoff reference to the coordinator. */
  const runContextHandoffTurnStart = Effect.fnUntraced(function* (input: {
    readonly event: TurnStartRequestedEvent;
    readonly fenceSequence: number;
    readonly thread: OrchestrationThreadShell;
    readonly messageText: string;
    /** False when the pre-turn checkpoint baseline was late: noted on the accepted turn. */
    readonly baselineConfirmed: boolean;
  }) {
    const { event, fenceSequence, thread } = input;
    const threadId = event.payload.threadId;
    const turnFence = { threadId, fenceSequence, kind: "turn" as const };
    // Handoff owns a separate session-start path. Its current human request
    // must replace (or clear) the previous turn's Computer catalog too.
    stageComputerTurn(threadId, undefined);
    if (event.payload.computerUse)
      stageComputerTurn(
        threadId,
        yield* withComputerInstructions({
          intent: event.payload.computerUse,
          text: input.messageText,
          runtimeMode: computerTurnRuntimeMode(event.payload.runtimeMode, thread.runtimeMode),
          label: thread.title,
          temporary: thread.temporary !== undefined,
          createdAt: event.payload.createdAt,
        }),
      );
    const project = yield* resolveProject(thread.projectId);
    yield* ensureRecordedWorktreeAvailable(thread, project);
    // The lane item stays busy for the whole handoff, which keeps the thread's
    // later items in order. Stop and interrupt reach the provider out of band
    // while it owns the running turn, and settle in order afterwards.
    yield* Effect.scoped(
      leaseThreadPath(thread, project).pipe(
        Effect.andThen(
          contextHandoffCoordinator.processTurnStart(event, {
            guardStart: (effect) => laneControl.guardStart(turnFence, effect),
            onDispatchStarted: laneControl.beginTurnOwnership(threadId, fenceSequence),
            stopRequested: laneControl.stopRequestedSince(threadId, fenceSequence),
            ...(input.baselineConfirmed
              ? {}
              : {
                  onTurnAccepted: (turnId: TurnId) =>
                    noteUnconfirmedPreTurnBaseline(threadId, turnId),
                }),
          }),
        ),
      ),
    ).pipe(Effect.ensuring(laneControl.endTurnOwnership(threadId)));
    // The coordinator started the target session on the handoff's selection, or restored the
    // source: then the thread's selection stands in for what it runs.
    const target = event.payload.modelSelection;
    const live = yield* findThreadSession(providerService, threadId);
    if (target !== undefined && live?.providerInstanceId === target.instanceId) {
      threadModelSelections.set(threadId, target);
    } else {
      threadModelSelections.forget(threadId);
    }
  });

  /**
   * A resume-fallback handoff's terminal divider is its turn start's outcome,
   * but the intent row was recorded before the handoff existed and so carries
   * no handoff id to settle by. Settles it once that outcome is visible;
   * otherwise the next boot resolves it through the coordinator.
   */
  const settleResumeFallbackTurnStart = Effect.fnUntraced(function* (
    event: TurnStartRequestedEvent,
    reference: ContextHandoffReference,
  ) {
    const detail = Option.getOrUndefined(
      yield* projectionSnapshotQuery.getThreadDetailById(event.payload.threadId),
    );
    const activity = detail?.activities.find(
      (entry) => entry.id === reference.activityId && entry.kind === CONTEXT_HANDOFF_ACTIVITY_KIND,
    );
    const status = activity
      ? Option.getOrUndefined(decodeContextHandoffActivity(activity.payload))?.status
      : undefined;
    if (status === "consumed" || status === "failed" || status === "delivery-uncertain") {
      yield* providerEffectIntents.settle({ sequence: event.sequence });
    }
  });

  /**
   * Continues a turn whose native conversation cannot be resumed: it cannot
   * follow the thread's moved working directory, or the provider no longer has
   * it. A server-initiated context handoff on the same provider instance starts
   * a fresh session in the thread's directory and sends the deterministic
   * context document ahead of the exact message, like any handoff; the visible
   * message is never rewritten.
   */
  const continueWithoutResume = Effect.fn("continueWithoutResume")(function* (input: {
    readonly event: TurnStartRequestedEvent;
    readonly fenceSequence: number;
    readonly thread: OrchestrationThreadShell;
    readonly messageText: string;
    readonly fallback: ResumeFallbackError;
    readonly baselineConfirmed: boolean;
  }) {
    const { event, thread, fallback } = input;
    const relocation = fallback._tag === "CwdRelocationResumeUnavailableError" ? fallback : null;
    const reason: ResumeFallbackReason = relocation
      ? "cwd-relocation"
      : "native-history-unavailable";
    const reference = resumeFallbackHandoffReference(event);
    yield* Effect.logInfo("provider command reactor continues a conversation by handoff", {
      threadId: thread.id,
      handoffId: reference.handoffId,
      reason,
      ...(relocation
        ? {
            previousCwd: relocation.previousCwd,
            cwd: relocation.cwd,
            relocationReason: relocation.reason,
          }
        : {}),
    });
    // Deterministic command id, one per turn start whatever the reason: a replay
    // of this turn start reuses the receipt.
    yield* orchestrationEngine.dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make(`server:cwd-relocation-handoff:${event.eventId}`),
      threadId: thread.id,
      activity: makeResumeFallbackRequestedActivity({
        reason,
        reference,
        sourceSelection: thread.modelSelection,
        targetSelection: event.payload.modelSelection ?? thread.modelSelection,
        sourceRuntimeSessionId: thread.session?.runtimeSessionId,
        createdAt: event.payload.createdAt,
      }),
      createdAt: new Date().toISOString(),
    });
    yield* runContextHandoffTurnStart({
      event: { ...event, payload: { ...event.payload, contextHandoff: reference } },
      fenceSequence: input.fenceSequence,
      thread,
      messageText: input.messageText,
      baselineConfirmed: input.baselineConfirmed,
    });
    // Best-effort: the outcome is already visible, and the next boot settles a
    // row this misses.
    yield* settleResumeFallbackTurnStart(event, reference).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "provider command reactor could not settle a resume-fallback turn start",
              {
                threadId: thread.id,
                handoffId: reference.handoffId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    );
  });

  /** True once the thread's pre-turn baseline landed; false when the wait ran out. */
  const awaitPreTurnBaseline = (threadId: ThreadId): Effect.Effect<boolean> =>
    Option.match(checkpointReactor, {
      onNone: () => Effect.succeed(true),
      onSome: (reactor) =>
        reactor
          .ensurePreTurnBaseline(threadId)
          .pipe(Effect.timeoutOption(preTurnBaselineWait), Effect.map(Option.isSome)),
    });

  /**
   * Joins the baseline before anything reaches the provider. The join is a guarded start: a
   * Stop noted while it waits cancels the turn start, as it would during the session start.
   * Returns whether the baseline landed; a late one is noted on the turn once it is accepted.
   */
  const joinPreTurnBaseline = Effect.fnUntraced(function* (
    baseline: Fiber.Fiber<boolean>,
    event: TurnStartRequestedEvent,
    fenceSequence: number,
  ) {
    const threadId = event.payload.threadId;
    const confirmed = yield* laneControl.guardStart(
      { threadId, fenceSequence, kind: "turn" },
      Fiber.join(baseline),
    );
    if (!confirmed) {
      yield* Effect.logWarning("provider command reactor started a turn before its checkpoint", {
        threadId,
        messageId: event.payload.messageId,
      });
    }
    return confirmed;
  });

  /**
   * Notes a late baseline on the turn the provider accepted. The work log shows only the latest
   * turn's activities, so the notice carries that turn's id.
   */
  const noteUnconfirmedPreTurnBaseline = (threadId: ThreadId, turnId: TurnId) => {
    const createdAt = new Date().toISOString();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: serverCommandId("checkpoint-baseline-unconfirmed"),
        threadId,
        activity: {
          id: EventId.make(crypto.randomUUID()),
          tone: "info",
          kind: "checkpoint.baseline.unconfirmed",
          summary: "Checkpoint was not ready before this turn",
          payload: {
            detail:
              "The checkpoint taken before this turn was still being saved when the turn started, so this turn's changes may also show in the previous turn's diff and revert.",
          },
          turnId,
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("provider command reactor could not note a late checkpoint", {
                threadId,
                cause: Cause.pretty(cause),
              }),
        ),
      );
  };

  /**
   * The chat's stored selection for a turn that names none (`implicitTurnModelSelection`), or
   * undefined to run on what the session applied last. Clients store a pick on the thread when
   * it is made; a model change never restarts or interrupts the session then, the next turn
   * applies it.
   */
  const resolveImplicitTurnModelSelection = (thread: OrchestrationThreadShell) => {
    const applied = threadModelSelections.get(thread.id);
    if (applied === undefined || sameModelSelection(applied, thread.modelSelection)) {
      return Effect.succeed(undefined);
    }
    return Effect.promise(() => import("../implicitTurnModelSelection.ts")).pipe(
      Effect.flatMap((module) =>
        module.resolveImplicitTurnModelSelection({
          thread,
          applied,
          providerService,
          backgroundLiveness: Option.getOrUndefined(backgroundLiveness),
          changeRestartsSession: modelSelectionChangeRestartsSession,
        }),
      ),
    );
  };

  const prepareAndSubmitTurnStart = Effect.fn("prepareAndSubmitTurnStart")(function* (
    event: TurnStartRequestedEvent,
    fenceSequence: number,
  ) {
    const threadId = event.payload.threadId;
    const turnFence = { threadId, fenceSequence, kind: "turn" as const };
    // Essential reads fail the turn visibly through the boundary in
    // processTurnStartRequested. A deleted thread stays silent: no outcome can
    // be shown, so its intent is settled explicitly.
    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread) {
      return yield* providerEffectIntents.settle({ sequence: event.sequence });
    }
    if (thread.session?.status === "running" && thread.session.activeTurnId !== null) {
      yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.failed",
        messageId: event.payload.messageId,
        summary: "Provider turn start rejected",
        detail: `Thread already has active turn '${thread.session.activeTurnId}'. Queuing overlapping turns is not supported; wait for the active turn to finish before starting another.`,
        turnId: null,
        createdAt: event.payload.createdAt,
      });
      return;
    }

    const message = yield* resolveTurnStartMessage(event.payload.threadId, event.payload.messageId);
    if (!message || message.role !== "user") {
      yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.failed",
        messageId: event.payload.messageId,
        summary: "Provider turn start failed",
        detail: `User message '${event.payload.messageId}' was not found for turn start request.`,
        turnId: null,
        createdAt: event.payload.createdAt,
      });
      return;
    }

    // Best-effort: the count only gates first-turn title and branch generation.
    const isFirstUserMessageTurn = yield* resolveUserMessageCount(event.payload.threadId).pipe(
      Effect.map((count) => count === 1),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "provider command reactor could not count user messages; skipping first-turn generation",
              { threadId: event.payload.threadId, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(false)),
      ),
    );

    if (hasRetiredProjectMemory(event.payload)) {
      return yield* Effect.fail(new Error(REMOVED_PROJECT_MEMORY_MESSAGE));
    }

    // A server wake (delegated result, pull request update) is a normal queued turn start:
    // ensureSessionForThread creates or resumes the session. The decider requires an
    // unchanged model selection, so a handoff is unreachable here; keep the defensive check
    // (never hand off on untrusted input). A queued follow-up is the user's own message: it
    // keeps the model it was queued with and hands off like a send.
    if (
      event.payload.delegationReturnGuard &&
      serverWakeSource(event.payload.delegationReturnGuard) !== "follow-up-queue" &&
      event.payload.contextHandoff !== undefined
    ) {
      const refused = serverWakeCopy(event.payload.delegationReturnGuard).handoffRefused;
      yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.failed",
        messageId: event.payload.messageId,
        summary: refused.summary,
        detail: refused.detail,
        turnId: null,
        createdAt: event.payload.createdAt,
      });
      return;
    }

    // The pre-turn baseline (and the previous turn's capture, if it is still
    // queued) lands alongside the session start and is joined before the
    // provider can touch files.
    const baseline = yield* Effect.forkScoped(awaitPreTurnBaseline(threadId));

    if (event.payload.contextHandoff !== undefined) {
      const baselineConfirmed = yield* joinPreTurnBaseline(baseline, event, fenceSequence);
      return yield* runContextHandoffTurnStart({
        event,
        fenceSequence,
        thread,
        messageText: message.text,
        baselineConfirmed,
      });
    }

    const project = yield* resolveProject(thread.projectId);
    const referenceContext = yield* resolveThreadReferenceContext(
      projectionSnapshotQuery,
      event.payload.threadReferences,
    );
    const turnModelSelection =
      event.payload.modelSelection ?? (yield* resolveImplicitTurnModelSelection(thread));
    const prepared = yield* buildSendTurnRequestForThread({
      threadId: event.payload.threadId,
      thread,
      project,
      fenceSequence,
      turnMessage: { id: message.id, createdAt: message.createdAt },
      messageText: message.text,
      ...(referenceContext !== undefined ? { referenceContext } : {}),
      ...(event.payload.origin !== undefined ? { origin: event.payload.origin } : {}),
      ...(event.payload.computerUse ? { computerUse: event.payload.computerUse } : {}),
      acceptedRuntimeMode: event.payload.runtimeMode,
      ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
      ...(turnModelSelection !== undefined ? { modelSelection: turnModelSelection } : {}),
      interactionMode: event.payload.interactionMode,
      tokenMode: event.payload.tokenMode,
      createdAt: event.payload.createdAt,
    }).pipe(
      Effect.map(Option.some),
      Effect.catchTag(
        ["CwdRelocationResumeUnavailableError", "NativeHistoryUnavailableError"],
        (fallback) =>
          joinPreTurnBaseline(baseline, event, fenceSequence).pipe(
            Effect.flatMap((baselineConfirmed) =>
              continueWithoutResume({
                event,
                fenceSequence,
                thread,
                messageText: message.text,
                fallback,
                baselineConfirmed,
              }),
            ),
            Effect.as(Option.none()),
          ),
      ),
    );
    if (Option.isNone(prepared)) return;
    const sendTurnRequest = prepared.value;

    // Settled by the send below; first-turn generation waits for it.
    const turnStarted = yield* Deferred.make<void>();
    if (isFirstUserMessageTurn) {
      // Best-effort and detached: it must never fail or delay a turn whose
      // session is already started. Subscribed now, so the turn's start is seen.
      const generationScope = yield* Scope.make();
      const events = yield* orchestrationEngine.subscribeDomainEvents.pipe(
        Scope.provide(generationScope),
      );
      yield* generateFirstTurnTitleAndBranch({
        threadId: event.payload.threadId,
        thread,
        project,
        cwd:
          resolveThreadWorkspaceCwd({ thread, projects: project ? [project] : [] }) ??
          process.cwd(),
        messageText: message.text,
        ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
        ...(event.payload.titleSeed !== undefined ? { titleSeed: event.payload.titleSeed } : {}),
        underway: awaitFirstTurnUnderway({ threadId, events, turnStarted }).pipe(
          Effect.ensuring(Scope.close(generationScope, Exit.void)),
        ),
      }).pipe(Effect.ensuring(Scope.close(generationScope, Exit.void)), Effect.forkScoped);
    }

    // The thread's stored selection is the chat's: clients store a pick when it is made, and
    // the session takes it at its next turn. A turn's own selection becomes the chat's when it
    // differs (an older client stores a pick only by sending it, or by queueing it), but never
    // over a pick stored since the turn was started: since this turn started for a send, since
    // the entry was queued for a person's queued follow-up (`queuedOverModelSelection`; absent
    // on entries queued before it was recorded, which then keep the chat's pick). Server wakes
    // name no selection, so they never change the chat's.
    const acceptedModelSelection = event.payload.modelSelection;
    const startedOverModelSelection =
      serverWakeSource(event.payload.delegationReturnGuard) === "follow-up-queue"
        ? event.payload.queuedOverModelSelection
        : thread.modelSelection;
    const commitAcceptedModelSelection =
      acceptedModelSelection !== undefined &&
      startedOverModelSelection !== undefined &&
      !Equal.equals(thread.modelSelection, acceptedModelSelection)
        ? resolveThread(threadId).pipe(
            Effect.flatMap((current) =>
              current !== undefined &&
              sameModelSelection(current.modelSelection, startedOverModelSelection)
                ? orchestrationEngine.dispatch({
                    type: "thread.meta.update",
                    commandId: serverCommandId("accepted-model-selection"),
                    threadId: event.payload.threadId,
                    modelSelection: acceptedModelSelection,
                  })
                : Effect.void,
            ),
          )
        : Effect.void;

    // A Stop that arrived while the session was prepared, or while the baseline
    // is joined, ends the turn here, before anything is submitted.
    yield* laneControl.failIfCancelled(turnFence);
    const baselineConfirmed = yield* joinPreTurnBaseline(baseline, event, fenceSequence);

    // Submission failures may follow this request's own turn.started, so they
    // reset a running session (preserveActiveTurn: false), as before. A turn the
    // provider accepted is never reported as a failed start: the model-selection
    // commit after it only logs. The thread's fence state is retained until the
    // send settles, so a failure after a Stop is still recognised as a cancel.
    const send = Effect.suspend(() => providerService.sendTurn(sendTurnRequest)).pipe(
      Effect.ensuring(Deferred.succeed(turnStarted, undefined)),
      Effect.matchCauseEffect({
        onFailure: (cause) =>
          reportTurnStartFailure({ event, fenceSequence, cause, preserveActiveTurn: false }),
        onSuccess: (accepted) =>
          (baselineConfirmed
            ? Effect.void
            : noteUnconfirmedPreTurnBaseline(threadId, accepted.turnId)
          ).pipe(
            Effect.andThen(commitAcceptedModelSelection),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "provider command reactor failed to commit accepted model selection",
                    { threadId, cause: Cause.pretty(cause) },
                  ),
            ),
          ),
      }),
    );
    const releaseFenceState = yield* laneControl.retain(threadId);
    // Marked immediately before the provider call: from here the provider may
    // have received the turn, so recovery reports it as unconfirmed, not unsent.
    // A failed mark is a start failure before anything was submitted.
    yield* providerEffectIntents
      .markDispatched({ sequence: event.sequence, dispatchedAt: new Date().toISOString() })
      .pipe(
        Effect.matchCauseEffect({
          onFailure: (cause) =>
            reportTurnStartFailure({ event, fenceSequence, cause, preserveActiveTurn: true }),
          onSuccess: () => send,
        }),
        Effect.ensuring(releaseFenceState),
        Effect.forkScoped,
      );
  });

  const processTurnStartRequested = Effect.fn("processTurnStartRequested")(function* (
    event: TurnStartRequestedEvent,
    fenceSequence: number,
  ) {
    const key = turnStartKeyForEvent(event);
    if (yield* hasHandledRecently(key)) {
      return;
    }
    // One visible failure boundary for every preparation step. Nothing was
    // submitted yet, so a turn that is running belongs to someone else.
    yield* prepareAndSubmitTurnStart(event, fenceSequence).pipe(
      Effect.catchCause((cause) =>
        reportTurnStartFailure({ event, fenceSequence, cause, preserveActiveTurn: true }),
      ),
    );
  });

  type InterruptEvent = Extract<ProviderIntentEvent, { type: "thread.turn-interrupt-requested" }>;

  const appendInterruptFailure = (event: InterruptEvent, detail: string) =>
    appendProviderFailureActivity({
      threadId: event.payload.threadId,
      kind: "provider.turn.interrupt.failed",
      summary: "Provider turn interrupt failed",
      detail,
      turnId: event.payload.turnId ?? null,
      createdAt: event.payload.createdAt,
    });

  /** The stop an interrupt failure escalated to failed as well. */
  const appendEscalatedStopFailure = (event: InterruptEvent, stopFailed: string | undefined) =>
    stopFailed === undefined
      ? Effect.void
      : appendProviderFailureActivity({
          threadId: event.payload.threadId,
          kind: "provider.session.stop.failed",
          summary: "Provider session stop failed",
          detail: stopFailed,
          turnId: null,
          createdAt: event.payload.createdAt,
        });

  /**
   * The projection write after an interrupt failed and the session was stopped:
   * session `stopped` with the failure text, and the interrupt failure activity.
   * Skips sessions that settled on their own meanwhile. With `alwaysReport` (the
   * out-of-band path, whose handoff may already have projected its source
   * `stopped`), the failures are shown whatever the projection says.
   */
  const projectInterruptFailure = Effect.fnUntraced(function* (
    event: InterruptEvent,
    detail: string,
    options?: { readonly alwaysReport?: boolean; readonly stopFailed?: string | undefined },
  ) {
    const stoppedThread = yield* resolveThread(event.payload.threadId);
    const stoppedSession = stoppedThread?.session;
    if (
      !stoppedSession ||
      stoppedSession.status === "stopped" ||
      stoppedSession.status === "ready" ||
      stoppedSession.activeTurnId === null ||
      (event.payload.turnId !== undefined && stoppedSession.activeTurnId !== event.payload.turnId)
    ) {
      if (options?.alwaysReport) {
        yield* appendInterruptFailure(event, detail);
        yield* appendEscalatedStopFailure(event, options.stopFailed);
      }
      return;
    }

    yield* setThreadSession({
      threadId: event.payload.threadId,
      session: {
        ...stoppedSession,
        status: "stopped",
        activeTurnId: null,
        lastError: detail,
        updatedAt: event.payload.createdAt,
      },
      turnOutcome: {
        turnId: stoppedSession.activeTurnId,
        state: "interrupted",
        reason: TURN_FINALIZATION_REASON.interruptFailed,
        completedAt: event.payload.createdAt,
      },
      createdAt: event.payload.createdAt,
    });
    yield* appendInterruptFailure(event, detail);
    yield* appendEscalatedStopFailure(event, options?.stopFailed);
  });

  /**
   * No runtime was live to interrupt: release the projected turn as interrupted.
   * Not a failure; nothing to report.
   */
  const settleAfterInterruptWithoutRuntime = Effect.fnUntraced(function* (event: InterruptEvent) {
    const thread = yield* resolveThread(event.payload.threadId);
    const session = thread?.session;
    if (!session || session.status === "stopped") return;
    yield* setThreadSession({
      threadId: event.payload.threadId,
      session: {
        ...session,
        status: "stopped",
        activeTurnId: null,
        updatedAt: event.payload.createdAt,
      },
      turnOutcome: {
        ...(event.payload.turnId !== undefined ? { turnId: event.payload.turnId } : {}),
        state: "interrupted",
        reason: TURN_FINALIZATION_REASON.interruptWithoutRuntime,
        completedAt: event.payload.createdAt,
      },
      createdAt: event.payload.createdAt,
    });
  });

  const isSessionNotFound = (cause: Cause.Cause<unknown>): boolean =>
    cause.reasons.some(
      (reason) =>
        Cause.isFailReason(reason) && Schema.is(ProviderSessionNotFoundError)(reason.error),
    );

  const processTurnInterruptRequested = Effect.fn("processTurnInterruptRequested")(function* (
    event: InterruptEvent,
  ) {
    if (isProviderOriginatedCommandId(event.commandId)) {
      return;
    }
    const threadId = event.payload.threadId;

    // The provider side already ran out of band (the lane was busy with a
    // handoff turn); this in-order item only settles the projection.
    const outOfBand = yield* laneControl.takeOutOfBand(threadId, event.eventId);
    if (Option.isSome(outOfBand)) {
      const outcome = yield* Deferred.await(outOfBand.value);
      switch (outcome.kind) {
        case "interrupted":
          // Ingestion or the handoff's own success path settles the turn.
          return;
        case "nothing-live":
          return yield* settleAfterInterruptWithoutRuntime(event);
        case "interrupt-failed-turn-not-current":
          // As in lane: the targeted turn already ended; nothing to settle or show.
          return;
        case "stopped-after-interrupt-failure":
          // Always shown: the handoff may already have projected its source stopped.
          return yield* projectInterruptFailure(event, outcome.detail, {
            alwaysReport: true,
            stopFailed: outcome.stopFailed,
          });
        case "stop-failed":
          // Only an unexpected out-of-band failure reports this for an interrupt.
          return yield* appendInterruptFailure(event, outcome.detail);
        case "stopped":
          return;
      }
    }

    // This interrupt cancelled a start, whose item already settled the projection.
    // It still interrupts whatever runtime is live: the cancelled start may not
    // have replaced the running turn's runtime yet. ProviderService never
    // recovers a runtime to interrupt it, so nothing dead is resurrected.
    const cancelledAStart = yield* laneControl.cancelledAStart(threadId, event.eventId);

    const thread = yield* resolveThread(threadId);
    if (!thread) {
      return;
    }
    const session = thread.session;
    if (!session || session.status === "stopped") {
      // The cancelled start found no live runtime and settled the session stopped.
      if (cancelledAStart) return;
      return yield* appendProviderFailureActivity({
        threadId,
        kind: "provider.turn.interrupt.failed",
        summary: "Provider turn interrupt failed",
        detail: "No active provider session is bound to this thread.",
        turnId: event.payload.turnId ?? null,
        createdAt: event.payload.createdAt,
      });
    }

    const recoverInterruptFailure = (cause: Cause.Cause<unknown>) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.interrupt;
      }
      if (isSessionNotFound(cause)) {
        return settleAfterInterruptWithoutRuntime(event);
      }

      const detail = userFacingFailureDetail(cause);
      return Effect.gen(function* () {
        yield* Effect.logWarning("provider command reactor failed to interrupt turn", {
          threadId,
          failureTag: failureTag(cause),
          cause: Cause.pretty(cause),
        });
        const latestThread = yield* resolveThread(threadId);
        const latestSession = latestThread?.session;
        if (
          !latestSession ||
          latestSession.status === "stopped" ||
          latestSession.status === "ready" ||
          latestSession.activeTurnId === null ||
          (event.payload.turnId !== undefined &&
            latestSession.activeTurnId !== event.payload.turnId)
        ) {
          return;
        }

        // Bounded inside ProviderService.
        yield* providerService.stopSession({ threadId }).pipe(
          Effect.catchCause((stopCause) =>
            Cause.hasInterruptsOnly(stopCause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "provider command reactor failed to stop session after interrupt failure",
                  {
                    threadId,
                    cause: Cause.pretty(stopCause),
                    originalCause: Cause.pretty(cause),
                  },
                ),
          ),
        );

        yield* projectInterruptFailure(event, detail);
      });
    };

    // Orchestration turn ids are not provider turn ids, so interrupt by session.
    // ProviderService never recovers a runtime to interrupt it.
    yield* providerService
      .interruptTurn({ threadId })
      .pipe(Effect.catchCause(recoverInterruptFailure));
  });

  const processGoalUpdated = Effect.fn("processGoalUpdated")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.goal-updated" }>,
    fenceSequence: number,
  ) {
    if (event.payload.origin !== "client" || event.payload.goal.synchronization?.deferUntilTurn)
      return;
    const thread = yield* resolveThread(event.payload.threadId);
    if (thread?.goal?.synchronization?.requestId !== event.payload.goal.synchronization?.requestId)
      return;
    const threadId = event.payload.threadId;
    const session = yield* ensureSessionForThread(threadId, event.occurredAt, {
      fenceSequence,
      kind: "restart",
    }).pipe(
      Effect.map(() => "ready" as const),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          // A Stop cancelled the start: the goal stays pending, and the next
          // session start reconciles it.
          if (isProviderSessionStartCancelled(cause)) {
            yield* settleSessionAfterCancelledStart(threadId, { force: false });
            return "cancelled" as const;
          }
          const goal = thread?.goal;
          if (goal?.synchronization) {
            yield* orchestrationEngine.dispatch({
              type: "thread.goal.sync",
              commandId: serverCommandId("goal-session-failed"),
              threadId,
              expectedRequestId: goal.synchronization.requestId,
              goal: {
                ...goal,
                synchronization: {
                  ...goal.synchronization,
                  state: "failed",
                  error: userFacingFailureDetail(cause),
                },
              },
              createdAt: new Date().toISOString(),
            });
          }
          return yield* Effect.failCause(cause);
        }),
      ),
    );
    if (session === "cancelled") return;
    const result = yield* reconcileThreadGoal(threadId);
    if (event.payload.goal.synchronization?.startTurn && result.goal?.status === "active") {
      // A Stop noted while the goal was reconciled wins: no new agent turn after it.
      if (yield* laneControl.cancelsStart({ threadId, fenceSequence, kind: "restart" })) return;
      if ((yield* findThreadSession(providerService, threadId))?.status === "running") return;
      const current = yield* resolveThread(threadId);
      if (!current || current.goal?.synchronization?.state === "pending") return;
      yield* orchestrationEngine.dispatch({
        type: "thread.turn.start",
        commandId: serverCommandId("goal-resume-turn"),
        threadId,
        message: {
          messageId: MessageId.make(crypto.randomUUID()),
          role: "user",
          text: threadGoalTurnPrompt(result.goal.objective),
          attachments: [],
        },
        runtimeMode: current.runtimeMode,
        interactionMode: current.interactionMode,
        createdAt: new Date().toISOString(),
      });
    }
  });

  // Older persisted client clear events are still accepted during replay.
  const processGoalCleared = Effect.fn("processGoalCleared")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.goal-cleared" }>,
  ) {
    if (event.payload.origin !== "client") return;
    yield* (
      providerService.clearThreadGoal?.(event.payload.threadId) ?? Effect.succeed(false as const)
    );
  });

  type SteerEvent = Extract<ProviderIntentEvent, { type: "thread.turn-steer-requested" }>;

  /** The steer request a resolution answers; shared by live resolution and recovery. */
  const steerRequestCommandId = (event: SteerEvent): CommandId =>
    event.commandId ?? CommandId.make(`event:${event.eventId}:turn-steer-request`);

  /**
   * Resolves a steer request. A rejection makes the decider append the visible
   * `provider.turn.steer.failed` activity; either outcome settles the intent.
   */
  const resolveSteer = (
    event: SteerEvent,
    resolution:
      | {
          readonly status: "accepted";
          readonly turnId: TurnId;
          readonly resolvedAt: string;
        }
      | {
          readonly status: "rejected";
          readonly error: string;
          readonly reason: TurnSteerRejectionReason;
          readonly deliveryUncertain?: boolean;
          readonly restartedTurn?: true;
          readonly resolvedAt: string;
        },
    commandId: CommandId = serverCommandId("turn-steer-resolve"),
  ) => {
    const commandBase = {
      type: "thread.turn.steer.resolve" as const,
      commandId,
      requestCommandId: steerRequestCommandId(event),
      threadId: event.payload.threadId,
      expectedTurnId: event.payload.expectedTurnId,
      message: event.payload.message,
      createdAt: event.payload.createdAt,
      requestedAt: event.payload.requestedAt,
    };
    if (resolution.status === "accepted") {
      return orchestrationEngine.dispatch({ ...commandBase, resolution });
    }
    return orchestrationEngine.dispatch({ ...commandBase, resolution });
  };

  const processTurnSteerRequested = Effect.fn("processTurnSteerRequested")(function* (
    event: SteerEvent,
  ) {
    const key = turnStartKeyForEvent(event);
    if (yield* hasHandledRecently(key)) return;
    const steerInput = withTurnOriginLine(
      appendThreadReferenceContext(
        toNonEmptyProviderInput(event.payload.message.text),
        yield* resolveThreadReferenceContext(
          projectionSnapshotQuery,
          event.payload.threadReferences,
        ),
      ),
      event.payload.origin,
    );
    const steer = Effect.suspend(() =>
      providerService.steerTurn({
        threadId: event.payload.threadId,
        expectedTurnId: event.payload.expectedTurnId,
        messageId: event.payload.message.messageId,
        ...(steerInput ? { input: steerInput } : {}),
        ...(event.payload.message.attachments.length > 0
          ? { attachments: event.payload.message.attachments }
          : {}),
      }),
    );

    // Marked immediately before the provider call, as for a turn start.
    yield* providerEffectIntents
      .markDispatched({ sequence: event.sequence, dispatchedAt: new Date().toISOString() })
      .pipe(
        Effect.andThen(steer),
        Effect.flatMap((result) =>
          resolveSteer(event, {
            status: "accepted",
            turnId: result.turnId,
            resolvedAt: new Date().toISOString(),
          }),
        ),
        Effect.catchCause((cause) =>
          // Shutdown: the intent stays open and the next boot reports it.
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.gen(function* () {
                const classified = classifyTurnSteerFailure(cause, (failed) =>
                  userFacingFailureDetail(failed, { fallback: "Provider rejected turn steering." }),
                );
                yield* Effect.logWarning("provider command reactor failed to steer turn", {
                  threadId: event.payload.threadId,
                  failureTag: failureTag(cause),
                  reason: classified.reason,
                  cause: Cause.pretty(cause),
                });
                yield* resolveSteer(event, {
                  status: "rejected",
                  error: classified.error,
                  reason: classified.reason,
                  ...(classified.restartedTurn ? { restartedTurn: true as const } : {}),
                  resolvedAt: new Date().toISOString(),
                });
              }),
        ),
        Effect.forkScoped,
      );
  });

  const processCallbackResponseRequested = Effect.fn("processCallbackResponseRequested")(function* (
    event: CallbackResponseEvent,
  ) {
    const isApproval = event.type === "thread.approval-response-requested";
    const kind = isApproval ? "approval" : "user-input";
    const label = isApproval ? "Approval" : "Question";
    const identity =
      event.type === "thread.approval-response-requested"
        ? event.payload.approvalIdentity
        : event.payload.userInputIdentity;
    const identityPayload = identity
      ? isApproval
        ? { approvalIdentity: identity }
        : { userInputIdentity: identity }
      : {};
    const key = { threadId: event.payload.threadId, requestId: event.payload.requestId };
    const question = isApproval ? Option.none() : yield* questions.getByRequestId(key);
    const claim = isApproval
      ? yield* approvals.getByRequestId(key)
      : Option.map(question, questionAsCallback);
    if (
      Option.isNone(claim) ||
      claim.value.status !== "pending" ||
      claim.value.responseState !== "submitting" ||
      !matchesApprovalAttempt(claim.value, identity, event.commandId)
    )
      return;
    const optional = Option.isSome(question) && question.value.nonBlocking === true;
    const settle = (summary: string) =>
      orchestrationEngine.dispatch({
        type: "thread.activity.append",
        commandId: serverCommandId(`${kind}-settled`),
        threadId: key.threadId,
        activity: {
          id: EventId.make(`${kind}-settled:${event.commandId}`),
          kind: `${kind}.resolved`,
          tone: "info",
          summary,
          payload: {
            requestId: key.requestId,
            ...identityPayload,
            runtimeSessionId: identity?.runtimeSessionId,
            responseAttemptId: event.commandId,
            ...(event.type === "thread.approval-response-requested"
              ? { decision: event.payload.decision }
              : { answers: event.payload.answers }),
          },
          turnId: null,
          createdAt: new Date().toISOString(),
        },
        createdAt: new Date().toISOString(),
      });
    // Dismissing an optional question sends the agent nothing: the node settles it itself,
    // during its turn or after it, whatever became of the session.
    if (
      optional &&
      event.type === "thread.user-input-response-requested" &&
      Object.keys(event.payload.answers).length === 0
    ) {
      return yield* settle("Question dismissed");
    }
    const fail = (detail: string, responseState: ApprovalResponseState) =>
      appendProviderFailureActivity({
        ...key,
        kind: `provider.${kind}.respond.failed`,
        summary: `Provider ${label.toLowerCase()} response failed`,
        detail,
        turnId: null,
        createdAt: new Date().toISOString(),
        ...identityPayload,
        ...(event.commandId ? { responseAttemptId: event.commandId } : {}),
        responseState,
      });
    // An optional question's steer that never went out leaves the question open: once its
    // turn ended, the answer is sent again as a new message, which starts the next turn.
    const failNotSent = optional
      ? fail("The turn ended before this answer reached it. Send it again.", "retryable")
      : fail(stalePendingRequestDetail(kind, key.requestId), "invalidated");
    const thread = yield* resolveThread(key.threadId);
    if (
      !thread?.session ||
      thread.session.status === "stopped" ||
      thread.session.runtimeSessionId !== identity?.runtimeSessionId
    ) {
      return yield* failNotSent;
    }
    const runtime = identity?.runtimeSessionId
      ? { expectedRuntimeSessionId: identity.runtimeSessionId }
      : {};
    const respond =
      event.type === "thread.approval-response-requested"
        ? providerService.respondToRequest({
            ...key,
            ...runtime,
            decision: event.payload.decision,
          })
        : providerService.respondToUserInput({
            ...key,
            ...runtime,
            answers: event.payload.answers,
          });
    yield* respond.pipe(
      Effect.matchCauseEffect({
        onFailure: (cause) => {
          // The process-local authority no longer holds an optional question once its turn
          // ended: nothing was sent, so its answer may go again, as a new message.
          if (
            optional &&
            (isUnknownPendingUserInputRequestError(cause) ||
              cause.reasons.some(
                (reason) =>
                  Cause.isFailReason(reason) &&
                  (Schema.is(ProviderSessionNotFoundError)(reason.error) ||
                    Schema.is(ProviderAdapterSessionNotFoundError)(reason.error)),
              ))
          ) {
            return failNotSent;
          }
          const stale =
            (isApproval
              ? isUnknownPendingApprovalRequestError(cause)
              : isUnknownPendingUserInputRequestError(cause)) ||
            cause.reasons.some(
              (reason) =>
                Cause.isFailReason(reason) &&
                (Schema.is(ProviderSessionNotFoundError)(reason.error) ||
                  (!isApproval &&
                    (Schema.is(ProviderAdapterSessionNotFoundError)(reason.error) ||
                      Schema.is(ProviderAdapterSessionClosedError)(reason.error)))),
            );
          // Only explicit adapter evidence of non-delivery permits another attempt.
          // A transport error remains claimed, including optional question steers.
          const requestError = findProviderAdapterRequestError(cause);
          const retryable = isApproval
            ? requestError?.approvalResponseNotSent === true
            : requestError?.userInputResponseNotSent === true;
          return Effect.logWarning(`provider command reactor failed to deliver ${kind} response`, {
            threadId: key.threadId,
            requestId: key.requestId,
            failureTag: failureTag(cause),
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.andThen(
              fail(
                stale
                  ? stalePendingRequestDetail(kind, key.requestId)
                  : userFacingFailureDetail(cause),
                stale ? "invalidated" : retryable ? "retryable" : "uncertain",
              ),
            ),
          );
        },
        onSuccess: () => settle(`${label} response delivered`),
      }),
    );
  });

  /**
   * The provider has nothing left to stop: no runtime (gone with an earlier
   * process, or reaped) or no persisted binding at all, which `stopSession`
   * reports as a validation error.
   */
  const isNothingLeftToStop = (cause: Cause.Cause<unknown>): boolean =>
    cause.reasons.some(
      (reason) =>
        Cause.isFailReason(reason) &&
        (Schema.is(ProviderSessionNotFoundError)(reason.error) ||
          Schema.is(ProviderAdapterSessionNotFoundError)(reason.error) ||
          Schema.is(ProviderAdapterSessionClosedError)(reason.error) ||
          Schema.is(ProviderValidationError)(reason.error)),
    );

  /**
   * The user's Stop: stops the provider session and always projects `stopped`,
   * so the thread never stays busy. A failed stop is shown. The live path stamps
   * the request's time; startup recovery of an earlier process's stop stamps the
   * recovery time (`at: "now"`). Idempotent, so recovery may retry it.
   */
  const stopThreadSession = Effect.fn("stopThreadSession")(function* (input: {
    readonly event: Extract<ProviderIntentEvent, { type: "thread.session-stop-requested" }>;
    readonly at: "requested" | "now";
  }) {
    const { event } = input;
    const threadId = event.payload.threadId;
    let stopFailure: string | undefined;
    // The provider stop already ran out of band (the lane was busy with a
    // handoff turn); this in-order item only settles the projection.
    const outOfBand = yield* laneControl.takeOutOfBand(threadId, event.eventId);
    if (Option.isSome(outOfBand)) {
      const outcome = yield* Deferred.await(outOfBand.value);
      if (outcome.kind === "stop-failed") stopFailure = outcome.detail;
    }

    const thread = yield* resolveThread(threadId);
    if (!thread) {
      // No outcome can be shown for a thread that is gone.
      return yield* providerEffectIntents.settle({ sequence: event.sequence });
    }

    // A stopped session runs nothing: the next turn starts one on the chat's stored selection.
    threadModelSelections.forget(threadId);
    sessionAgentToolsKeys.delete(threadId);
    const now = input.at === "now" ? new Date().toISOString() : event.payload.createdAt;
    if (Option.isNone(outOfBand) && thread.session && thread.session.status !== "stopped") {
      // Bounded inside ProviderService; a timed-out stop is retried by the reaper.
      const stopExit = yield* Effect.exit(providerService.stopSession({ threadId: thread.id }));
      if (Exit.isFailure(stopExit)) {
        if (Cause.hasInterruptsOnly(stopExit.cause)) return yield* stopExit;
        if (isNothingLeftToStop(stopExit.cause)) {
          yield* Effect.logDebug("provider command reactor found no provider session to stop", {
            threadId,
            failureTag: failureTag(stopExit.cause),
          });
        } else {
          yield* Effect.logWarning("provider command reactor failed to stop session", {
            threadId,
            failureTag: failureTag(stopExit.cause),
            cause: Cause.pretty(stopExit.cause),
          });
          stopFailure = userFacingFailureDetail(stopExit.cause);
        }
      }
    }
    if (stopFailure !== undefined) {
      yield* appendProviderFailureActivity({
        threadId,
        kind: "provider.session.stop.failed",
        summary: "Provider session stop failed",
        detail: stopFailure,
        turnId: null,
        createdAt: now,
      });
    }

    // Always settled: the user asked for the stop, so the thread never stays busy.
    // Deliberately without the stopped runtime's id, unlike the runtime's own `session.exited`:
    // the stop is final for that runtime, so every event it still emits (a late `ready`,
    // `turn.completed`) fails ingestion's runtime match and the decider's runtime fence instead
    // of reviving the session. A Claude resume review of this state guards on "no runtime".
    yield* setThreadSession({
      threadId: thread.id,
      session: {
        threadId: thread.id,
        status: "stopped",
        providerName: thread.session?.providerName ?? null,
        ...(thread.session?.providerInstanceId !== undefined
          ? { providerInstanceId: thread.session.providerInstanceId }
          : {}),
        runtimeMode: thread.session?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        tokenMode: thread.session?.tokenMode ?? DEFAULT_TOKEN_MODE,
        activeTurnId: null,
        lastError: stopFailure ?? thread.session?.lastError ?? null,
        updatedAt: now,
      },
      // The user stopped the session; a carried-over lastError must not label the turn.
      turnOutcome: {
        state: "interrupted",
        reason: TURN_FINALIZATION_REASON.sessionStopped,
        completedAt: now,
      },
      createdAt: now,
    });
  });

  /**
   * A runtime-mode, token-mode, tool-switch or bot restart that did not complete. A Stop cancel
   * only settles the projection. Any other failure is reported visibly, and the
   * session is projected stopped when no live runtime matches it any more.
   */
  const reportRestartFailure = (
    threadId: ThreadId,
    cause: Cause.Cause<unknown>,
  ): Effect.Effect<void, never> => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
    if (isProviderSessionStartCancelled(cause)) {
      return settleSessionAfterCancelledStart(threadId, { force: false }).pipe(
        Effect.catchCause((settleCause) =>
          Effect.logWarning("provider command reactor failed to settle a cancelled restart", {
            threadId,
            cause: Cause.pretty(settleCause),
          }),
        ),
      );
    }
    const detail = userFacingFailureDetail(cause);
    return Effect.gen(function* () {
      yield* Effect.logWarning("provider command reactor failed to restart provider session", {
        threadId,
        failureTag: failureTag(cause),
        cause: Cause.pretty(cause),
      });
      const now = new Date().toISOString();
      yield* appendProviderFailureActivity({
        threadId,
        kind: "provider.session.restart.failed",
        summary: "Provider session restart failed",
        detail,
        turnId: null,
        createdAt: now,
      });
      const thread = yield* resolveThread(threadId);
      const session = thread?.session;
      if (!session || session.status === "stopped") return;
      const { known, live } = yield* readLiveRuntime(threadId);
      // Unknown liveness is not "gone": leave the session as it is.
      if (!known || (live !== undefined && live.runtimeSessionId === session.runtimeSessionId))
        return;
      yield* setThreadSession({
        threadId,
        session: {
          ...session,
          status: "stopped",
          activeTurnId: null,
          lastError: detail,
          updatedAt: now,
        },
        turnOutcome: {
          state: "interrupted",
          reason: TURN_FINALIZATION_REASON.sessionReplaced,
          completedAt: now,
        },
        createdAt: now,
      });
    }).pipe(
      Effect.catchCause((reportCause) =>
        Effect.logWarning("provider command reactor failed to report a restart failure", {
          threadId,
          cause: Cause.pretty(reportCause),
          originalCause: Cause.pretty(cause),
        }),
      ),
    );
  };

  /** Gives a live session what its thread has now: its modes, tool switches and role. */
  const processModeChange = Effect.fn("processModeChange")(function* (
    threadId: ThreadId,
    occurredAt: string,
    fenceSequence: number,
  ) {
    const thread = yield* resolveThread(threadId);
    if (!thread?.session || thread.session.status === "stopped") {
      return;
    }
    const cachedModelSelection = threadModelSelections.get(threadId);
    yield* ensureSessionForThread(threadId, occurredAt, {
      fenceSequence,
      kind: "restart",
      ...(cachedModelSelection !== undefined ? { modelSelection: cachedModelSelection } : {}),
    }).pipe(Effect.catchCause((cause) => reportRestartFailure(threadId, cause)));
  });

  const annotateIntentEvent = (event: ProviderIntentEvent) =>
    Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({
        "orchestration.event_type": event.type,
        "orchestration.thread_id": event.payload.threadId,
        ...(event.commandId ? { "orchestration.command_id": event.commandId } : {}),
      });
      yield* increment(orchestrationEventsProcessedTotal, {
        eventType: event.type,
      });
    });

  const processLifecycleEvent = Effect.fn("processLifecycleEvent")(function* (
    event: LifecycleIntentEvent,
    fenceSequence: number,
    options: { readonly priorProcess?: true } = {},
  ) {
    yield* annotateIntentEvent(event);
    switch (event.type) {
      case "thread.runtime-mode-set":
      case "thread.token-mode-set":
      case "thread.tool-overrides-set":
        yield* processModeChange(event.payload.threadId, event.occurredAt, fenceSequence);
        return;
      case "thread.goal-updated":
        yield* processGoalUpdated(event, fenceSequence);
        return;
      case "thread.goal-cleared":
        yield* processGoalCleared(event);
        return;
      case "thread.turn-start-requested":
        yield* processTurnStartRequested(event, fenceSequence);
        return;
      case "thread.turn-steer-requested":
        yield* processTurnSteerRequested(event);
        return;
      case "thread.turn-interrupt-requested":
        yield* processTurnInterruptRequested(event);
        return;
      case "thread.session-stop-requested":
        yield* stopThreadSession({ event, at: options.priorProcess ? "now" : "requested" });
        return;
    }
  });

  // Turn liveness bookkeeping, owned by the sweep: the previous suspicion per
  // thread, and the turn already reported unresponsive.
  const livenessSuspects = new Map<ThreadId, TurnLivenessVerdict>();
  const livenessWarned = new Map<ThreadId, TurnId>();
  // Provider history checks for silent running turns, per thread (its current turn only).
  const livenessHistoryChecks = new Map<ThreadId, SilentTurnHistoryChecks>();

  /**
   * Classifies one thread's turn. The live-runtime lookup runs only for a running
   * turn whose runtime has an activity record. A `null` verdict means liveness is
   * unknown (the lookup failed): never act on it, and keep any suspicion as is.
   */
  const classifyThreadLiveness = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly activity: ProviderRuntimeActivity | null;
    readonly previous: TurnLivenessVerdict | null;
  }) {
    const nowMs = yield* Clock.currentTimeMillis;
    const thread = yield* resolveThread(input.threadId);
    const session = thread?.session ?? null;
    const activity = input.activity;
    if (!turnLivenessApplies({ session, activity })) {
      return { verdict: { kind: "not-applicable" } as TurnLivenessVerdict, session };
    }
    const { known, live } = yield* readLiveRuntime(input.threadId);
    if (!known) return { verdict: null, session };
    const historyCheckDue = silentTurnHistoryCheckDue({
      session,
      backgroundLiveness: thread?.backgroundLiveness,
      liveRuntimeSessionId: live?.runtimeSessionId ?? null,
      liveTurnRunning: live?.status === "running" && live.activeTurnId === session?.activeTurnId,
      activity,
      previous: livenessHistoryChecks.get(input.threadId) ?? null,
      nowMs,
      sweepIntervalMs: livenessSweepIntervalMs,
    });
    const verdict = classifyTurnLiveness({
      session,
      hasPendingRequest: Boolean(thread?.hasPendingApprovals || thread?.hasPendingUserInput),
      backgroundLiveness: thread?.backgroundLiveness,
      liveRuntimeSessionId: live?.runtimeSessionId ?? null,
      activity,
      previous: input.previous,
      alreadyWarned:
        session?.activeTurnId != null &&
        livenessWarned.get(input.threadId) === session.activeTurnId,
      nowMs,
      sweepIntervalMs: livenessSweepIntervalMs,
      unresponsiveAfterMs,
    });
    return { verdict, session, historyCheckDue };
  });

  /**
   * Asks provider history whether a silent running turn ended. A lost turn completion on a
   * live runtime is otherwise never settled: nothing else emits a settling session. The read
   * is coalesced and spaced by ingestion, and runs beside the sweep, never blocking it.
   */
  const requestSilentTurnHistoryCheck = (threadId: ThreadId, turnId: TurnId, nowMs: number) =>
    Option.match(runtimeIngestion, {
      onNone: () => Effect.void,
      onSome: (ingestion) => {
        const reconcile = ingestion.reconcileThread;
        if (reconcile === undefined) return Effect.void;
        const previous = livenessHistoryChecks.get(threadId);
        livenessHistoryChecks.set(threadId, {
          turnId,
          count: previous?.turnId === turnId ? previous.count + 1 : 1,
          lastCheckAtMs: nowMs,
        });
        return reconcile(threadId, "liveness").pipe(Effect.forkIn(reactorScope), Effect.asVoid);
      },
    });

  /** Runs in the thread's lifecycle lane: acts only if the verdict still holds. */
  const applyLivenessVerdict = Effect.fnUntraced(function* (
    threadId: ThreadId,
    verdict: LivenessVerdict,
  ) {
    const activities = yield* providerService.listRuntimeActivity?.() ?? Effect.succeed([]);
    const { verdict: current, session } = yield* classifyThreadLiveness({
      threadId,
      activity: activities.find((entry) => entry.threadId === threadId) ?? null,
      previous: verdict,
    });
    if (
      current === null ||
      session === null ||
      current.kind !== verdict.kind ||
      current.runtimeSessionId !== verdict.runtimeSessionId ||
      current.turnId !== verdict.turnId
    ) {
      return;
    }
    const now = new Date().toISOString();
    if (current.kind === "lost") {
      livenessSuspects.delete(threadId);
      yield* setThreadSession({
        threadId,
        session: {
          ...session,
          status: "error",
          activeTurnId: null,
          lastError: TURN_LOST_DETAIL,
          updatedAt: now,
        },
        turnOutcome: {
          turnId: current.turnId,
          state: "error",
          reason: TURN_FINALIZATION_REASON.providerRuntimeLost,
          completedAt: now,
        },
        createdAt: now,
      });
      yield* appendProviderFailureActivity({
        threadId,
        kind: "provider.turn.lost",
        summary: "Provider turn lost",
        detail: TURN_LOST_DETAIL,
        turnId: current.turnId,
        createdAt: now,
      });
      return;
    }
    if (current.kind === "unresponsive") {
      livenessWarned.set(threadId, current.turnId);
      yield* orchestrationEngine.dispatch(
        providerNoticeActivityCommand({
          threadId,
          kind: "provider.turn.unresponsive",
          summary: "Provider is quiet",
          payload: {
            detail: unresponsiveTurnDetail(current.silentForMs),
            turnId: current.turnId,
            runtimeSessionId: current.runtimeSessionId,
            lastActivityAt: new Date(current.lastActivityAtMs).toISOString(),
            thresholdMs: unresponsiveAfterMs,
          },
          turnId: current.turnId,
          createdAt: now,
        }),
      );
    }
  });

  /**
   * A failure that escaped a tracked handler becomes a visible outcome, which
   * settles its intent. An intent already handed to the provider is left to the
   * provider's outcome (or to the next boot's "unconfirmed"): a failure here
   * cannot prove the provider never received it. Never fails; if the outcome
   * cannot be appended, the intent stays open for the next boot.
   */
  const surfaceIntentFailure = (
    event: TrackedProviderIntentEvent,
    cause: Cause.Cause<unknown>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const row = yield* providerEffectIntents.get({ sequence: event.sequence });
      if (Option.isNone(row)) return;
      const threadId = event.payload.threadId;
      if (row.value.dispatchedAt !== null) {
        return yield* Effect.logWarning(
          "provider command reactor left a dispatched intent to its provider outcome",
          { threadId, eventType: event.type, sequence: event.sequence },
        );
      }
      const detail = userFacingFailureDetail(cause);
      const ids = providerIntentFailureIds(event.sequence);
      const createdAt = new Date().toISOString();
      switch (event.type) {
        case "thread.turn-start-requested":
          return yield* appendProviderFailureActivity({
            threadId,
            kind: "provider.turn.start.failed",
            messageId: event.payload.messageId,
            summary: "Provider turn start failed",
            detail,
            turnId: null,
            createdAt,
            ...ids,
          });
        case "thread.turn-steer-requested": {
          // It never reached the provider: a session that ended defers it (the message stays
          // queued and is sent next), anything else is a visible failure.
          const classified = classifyTurnSteerFailure(cause, () => detail);
          return yield* resolveSteer(
            event,
            {
              status: "rejected",
              error: classified.error,
              reason: classified.reason,
              resolvedAt: createdAt,
            },
            ids.commandId,
          );
        }
        case "thread.session-stop-requested":
          return yield* appendProviderFailureActivity({
            threadId,
            kind: "provider.session.stop.failed",
            summary: "Provider session stop failed",
            detail,
            turnId: null,
            createdAt,
            ...ids,
          });
      }
    }).pipe(
      Effect.catchCause((surfaceCause) =>
        Cause.hasInterruptsOnly(surfaceCause)
          ? Effect.interrupt
          : Effect.logWarning("provider command reactor could not surface an intent failure", {
              eventType: event.type,
              sequence: event.sequence,
              cause: Cause.pretty(surfaceCause),
            }),
      ),
    );

  /**
   * The one per-item failure wrapper of the lifecycle lanes. Interrupt-only
   * causes (from inner fibers) are logged and not re-raised; their intents stay
   * open for the next boot. Any other failure of a tracked request is surfaced
   * visibly before it is logged.
   */
  const processLaneItemSafely = (item: LaneItem) => {
    const run =
      item.kind === "event"
        ? processLifecycleEvent(
            item.event,
            item.fenceSequence,
            item.priorProcess ? { priorProcess: true } : {},
          )
        : item.kind === "bot-set"
          ? processModeChange(item.threadId, item.occurredAt, item.fenceSequence)
          : applyLivenessVerdict(item.threadId, item.verdict);
    const threadId = item.kind === "event" ? item.event.payload.threadId : item.threadId;
    const guarded =
      item.kind === "event" && item.recovery ? recoveryPermits.withPermits(1)(run) : run;
    return guarded.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.logDebug("provider command reactor lane item was interrupted", {
              itemKind: item.kind,
              threadId,
            })
          : (item.kind === "event" && isTrackedProviderIntentEvent(item.event)
              ? surfaceIntentFailure(item.event, cause)
              : Effect.void
            ).pipe(
              Effect.andThen(
                Effect.logWarning("provider command reactor failed to process event", {
                  eventType: item.kind === "event" ? item.event.type : item.kind,
                  threadId,
                  cause: Cause.pretty(cause),
                }),
              ),
            ),
      ),
      Effect.andThen(
        item.kind === "liveness" ? Effect.void : laneControl.prune(threadId, item.fenceSequence),
      ),
    );
  };

  const processCallbackSafely = (event: CallbackResponseEvent): Effect.Effect<void> =>
    Effect.gen(function* () {
      yield* annotateIntentEvent(event);
      yield* processCallbackResponseRequested(event);
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.logDebug("provider command reactor callback item was interrupted", {
              threadId: event.payload.threadId,
            })
          : Effect.logWarning("provider command reactor failed to process event", {
              eventType: event.type,
              cause: Cause.pretty(cause),
            }),
      ),
    );

  /**
   * A user stop or interrupt for a thread whose lane owns a running handoff turn.
   * Performs only the provider side (bounded) and records the outcome; the
   * in-order lane item settles the projection afterwards.
   */
  const runOutOfBandControl = (job: OutOfBandJob): Effect.Effect<void> => {
    const threadId = job.event.payload.threadId;
    // Built only when it runs: an escalation is conditional.
    const stop = Effect.suspend(() => providerService.stopSession({ threadId })).pipe(Effect.exit);
    const resolveOutcome: Effect.Effect<OutOfBandOutcome> = Effect.gen(function* () {
      if (job.event.type === "thread.turn-interrupt-requested") {
        const interruptExit = yield* Effect.exit(providerService.interruptTurn({ threadId }));
        if (Exit.isSuccess(interruptExit)) return { kind: "interrupted" } as const;
        if (isSessionNotFound(interruptExit.cause)) return { kind: "nothing-live" } as const;
        const detail = userFacingFailureDetail(interruptExit.cause);
        yield* Effect.logWarning("provider command reactor failed to interrupt a handoff turn", {
          threadId,
          failureTag: failureTag(interruptExit.cause),
          cause: Cause.pretty(interruptExit.cause),
        });
        // The in-lane rule: an interrupt aimed at a turn that is no longer the
        // active one never escalates to stopping the whole session.
        // When the projection cannot be read, the user's Stop still escalates.
        const targetTurnId = job.event.payload.turnId;
        if (targetTurnId !== undefined) {
          const latest = yield* resolveThread(threadId).pipe(
            Effect.map((thread) => ({ known: true as const, thread })),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.succeed({ known: false as const, thread: undefined }),
            ),
          );
          if (latest.known && latest.thread?.session?.activeTurnId !== targetTurnId) {
            return { kind: "interrupt-failed-turn-not-current", detail } as const;
          }
        }
        const stopExit = yield* stop;
        return {
          kind: "stopped-after-interrupt-failure",
          detail,
          ...(Exit.isFailure(stopExit)
            ? { stopFailed: userFacingFailureDetail(stopExit.cause) }
            : {}),
        } as const;
      }
      const stopExit = yield* stop;
      return Exit.isSuccess(stopExit)
        ? ({ kind: "stopped" } as const)
        : ({ kind: "stop-failed", detail: userFacingFailureDetail(stopExit.cause) } as const);
    });
    return resolveOutcome.pipe(
      Effect.flatMap((outcome) => Deferred.succeed(job.outcome, outcome)),
      // Completes the outcome exactly once, even on a defect or interrupt.
      Effect.onExit(() =>
        Deferred.succeed(job.outcome, { kind: "stop-failed", detail: UNEXPECTED_FAILURE_DETAIL }),
      ),
      Effect.asVoid,
    );
  };

  const lifecycleLanes = yield* makeKeyedSerialWorker({
    policy: losslessBackpressureQueuePolicy({
      component: "ProviderCommandReactor.lifecycle",
      capacity: Math.max(1, options?.lifecycleCapacity ?? 1024),
    }),
    process: (_threadId: ThreadId, item: LaneItem) => processLaneItemSafely(item),
  });
  const callbackLanes = yield* makeKeyedSerialWorker({
    policy: losslessBackpressureQueuePolicy({
      component: "ProviderCommandReactor.callback",
      capacity: 512,
    }),
    process: (_threadId: ThreadId, event: CallbackResponseEvent) => processCallbackSafely(event),
  });
  const outOfBandLanes = yield* makeKeyedSerialWorker({
    policy: losslessBackpressureQueuePolicy({
      component: "ProviderCommandReactor.out-of-band",
      capacity: 256,
    }),
    process: (_threadId: ThreadId, job: OutOfBandJob) => runOutOfBandControl(job),
  });

  /**
   * The single per-thread entry point for live and synthetic provider-intent
   * events. Stop intent is recorded before enqueueing, so it never waits behind
   * a busy lane.
   */
  const routeProviderIntentEvent = (
    event: ProviderIntentEvent,
    route: {
      readonly fenceSequence?: number;
      readonly recovery?: true;
      readonly priorProcess?: true;
    } = {},
  ): Effect.Effect<void> => {
    const threadId = event.payload.threadId;
    // Pure deliveries to one exact runtime: they cannot overtake into the wrong
    // runtime (identity is checked), and must not queue behind a turn waiting on them.
    if (isCallbackResponseEvent(event)) {
      return callbackLanes.enqueue(threadId, event);
    }
    return Effect.gen(function* () {
      // Once per process: startup intent recovery and the live subscription may
      // both deliver a request committed while the reactor was subscribing.
      if (
        isTrackedProviderIntentEvent(event) &&
        (yield* hasHandledRecently(`route:${event.eventId}`))
      ) {
        return;
      }
      const { outOfBand } = yield* laneControl.noteEvent(event);
      if (
        outOfBand &&
        (event.type === "thread.turn-interrupt-requested" ||
          event.type === "thread.session-stop-requested")
      ) {
        const outcome = yield* laneControl.registerOutOfBand(threadId, event.eventId);
        yield* outOfBandLanes.enqueue(threadId, { event, outcome });
      }
      yield* lifecycleLanes.enqueue(threadId, {
        kind: "event",
        event,
        fenceSequence: route.fenceSequence ?? event.sequence,
        ...(route.recovery ? { recovery: true as const } : {}),
        ...(route.priorProcess ? { priorProcess: true as const } : {}),
      });
    });
  };

  const sweepLiveness: ProviderCommandReactorShape["sweepLiveness"] = Effect.gen(function* () {
    const activities = yield* providerService.listRuntimeActivity?.() ?? Effect.succeed([]);
    const seen = new Set<ThreadId>();
    for (const activity of activities) {
      const threadId = activity.threadId;
      seen.add(threadId);
      // A busy lane may be restarting or stopping the runtime right now.
      if (!(yield* lifecycleLanes.isIdle(threadId))) continue;
      const { verdict, session, historyCheckDue } = yield* classifyThreadLiveness({
        threadId,
        activity,
        previous: livenessSuspects.get(threadId) ?? null,
      });
      // Unknown this sweep: keep the suspicion for the next one.
      if (verdict === null) continue;
      // Liveness applies only to a running turn. An entry of a settled thread (an idle warm
      // session, or one whose exit events came after its stop) would cost this sweep a thread
      // read every interval for as long as the process lives; the next send or runtime event
      // records the thread again.
      if (
        verdict.kind === "not-applicable" &&
        !(session?.status === "running" && session.activeTurnId !== null)
      ) {
        yield* providerService.forgetRuntimeActivity?.(activity) ?? Effect.void;
      }
      if (historyCheckDue && session?.activeTurnId != null) {
        yield* requestSilentTurnHistoryCheck(
          threadId,
          session.activeTurnId,
          yield* Clock.currentTimeMillis,
        );
      }
      switch (verdict.kind) {
        case "suspect-lost":
          livenessSuspects.set(threadId, verdict);
          break;
        case "lost":
        case "unresponsive":
          livenessSuspects.set(threadId, verdict);
          yield* lifecycleLanes.enqueue(threadId, { kind: "liveness", threadId, verdict });
          break;
        default:
          livenessSuspects.delete(threadId);
      }
    }
    // Forget threads whose runtime is gone from the activity map, and warnings
    // for turns that are no longer active.
    for (const threadId of livenessSuspects.keys()) {
      if (!seen.has(threadId)) livenessSuspects.delete(threadId);
    }
    for (const threadId of livenessHistoryChecks.keys()) {
      if (!seen.has(threadId)) livenessHistoryChecks.delete(threadId);
    }
    for (const [threadId, turnId] of livenessWarned) {
      const thread = yield* resolveThread(threadId);
      if (thread?.session?.activeTurnId !== turnId) livenessWarned.delete(threadId);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("provider command reactor liveness sweep failed", {
            cause: Cause.pretty(cause),
          }),
    ),
    Effect.withSpan("ProviderCommandReactor.sweepLiveness"),
  );

  const start: ProviderCommandReactorShape["start"] = Effect.fn("start")(function* () {
    const processEvent = (event: OrchestrationEvent): Effect.Effect<void> => {
      if (isProviderIntentEvent(event)) return routeProviderIntentEvent(event);
      // A chat that becomes the bot must not go on changing the project: like a tightened runtime
      // mode, its role replaces the live session at once. A chat that stops being the bot has the
      // stricter session until its next turn.
      return event.type === "project.meta-updated" && event.payload.bot
        ? lifecycleLanes.enqueue(event.payload.bot.threadId, {
            kind: "bot-set",
            threadId: event.payload.bot.threadId,
            fenceSequence: event.sequence,
            occurredAt: event.occurredAt,
          })
        : Effect.void;
    };

    // Subscribed synchronously: every request committed after this point is
    // delivered live, and startup intent recovery replays the ones before it.
    const events = yield* orchestrationEngine.subscribeDomainEvents;
    yield* Effect.forkScoped(Stream.runForEach(events, processEvent));
    yield* Effect.forkScoped(
      sweepLiveness.pipe(
        Effect.repeat(
          Schedule.spaced(Duration.millis(Math.min(livenessSweepIntervalMs, MAX_TIMER_MS))),
        ),
        Effect.delay(Duration.millis(Math.min(livenessSweepIntervalMs, MAX_TIMER_MS))),
      ),
    );
    // A narrow read of pending goal synchronizations, not a whole shell snapshot: this runs
    // inside reactors.start, before the command gate opens.
    const pending = yield* readPendingGoalSyncThreads(projectionSnapshotQuery).pipe(Effect.orDie);
    for (const { threadId, goal } of pending.threads) {
      if (goal.synchronization?.state !== "pending") continue;
      // Deferred first-turn work is recovered by the normal turn lifecycle. It
      // must not bind to the previous provider ahead of a context handoff.
      if (goal.synchronization.deferUntilTurn) continue;
      // Fence 0: any stop or interrupt this process observes cancels it before it runs.
      yield* routeProviderIntentEvent(
        {
          sequence: pending.snapshotSequence,
          eventId: EventId.make(crypto.randomUUID()),
          type: "thread.goal-updated",
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: goal.updatedAt,
          commandId: CommandId.make(goal.synchronization.requestId),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: { threadId, goal, origin: "client" },
        },
        { fenceSequence: 0, recovery: true },
      );
    }
  });

  /**
   * The request event of an intent row, or undefined when it is unreadable:
   * missing at its sequence, a different event, or undecodable.
   */
  const readIntentEvent = (row: ProviderEffectIntentRow) =>
    orchestrationEngine.readEventsPage(row.sequence - 1, 1).pipe(
      Effect.map(({ events }): TrackedProviderIntentEvent | undefined => {
        const event = events[0];
        return event !== undefined &&
          event.sequence === row.sequence &&
          isTrackedProviderIntentEvent(event) &&
          providerIntentKindOf(event.type) === row.kind
          ? event
          : undefined;
      }),
      Effect.catch((error) =>
        Schema.is(PersistenceDecodeError)(error) ? Effect.succeed(undefined) : Effect.fail(error),
      ),
    );

  const isTerminalDispatchError = (error: unknown): boolean =>
    Schema.is(OrchestrationCommandInvariantError)(error) ||
    Schema.is(OrchestrationCommandPreviouslyRejectedError)(error);

  /**
   * One recovery outcome: deterministic ids, retried once. A decider rejection
   * is terminal (the row is settled and logged); any other failure keeps the row
   * for the next boot. Settling after a success is idempotent: the outcome event
   * normally settled the row already, and a receipt replay commits no event.
   */
  const commitRecoveryOutcome = (
    row: ProviderEffectIntentRow,
    outcome: Effect.Effect<unknown, OrchestrationDispatchError>,
  ) =>
    outcome.pipe(
      Effect.retry({ times: 1, while: (error) => !isTerminalDispatchError(error) }),
      Effect.as("committed" as const),
      Effect.catch((error) =>
        isTerminalDispatchError(error)
          ? Effect.logWarning("provider intent recovery outcome was rejected; settling", {
              threadId: row.threadId,
              kind: row.kind,
              sequence: row.sequence,
              detail: error.message,
            }).pipe(Effect.as("rejected" as const))
          : Effect.fail(error),
      ),
      Effect.tap(() => providerEffectIntents.settle({ sequence: row.sequence })),
    );

  /** The visible end of a prior-process turn start; never re-sent. */
  const cancelTurnStart = (input: {
    readonly row: ProviderEffectIntentRow;
    readonly messageId: MessageId;
    readonly serverWake: ServerWakeSource | null;
    readonly deliveryState: "not-sent" | "uncertain";
  }) => {
    const copy = recoveryCopy({
      kind: "turn-start",
      deliveryState: input.deliveryState,
      serverWake: input.serverWake,
    });
    return commitRecoveryOutcome(
      input.row,
      appendProviderFailureActivity({
        threadId: input.row.threadId,
        kind: "provider.turn.start.failed",
        messageId: input.messageId,
        summary: copy.summary,
        detail: copy.detail,
        deliveryState: input.deliveryState,
        turnId: null,
        createdAt: new Date().toISOString(),
        ...providerIntentRecoveryIds(input.row.sequence),
      }),
    );
  };

  const recoverIntents: ProviderCommandReactorShape["recoverIntents"] = () =>
    Effect.gen(function* () {
      const bootSequence = orchestrationEngine.bootSequence;
      const cancelledTurnStarts: Array<
        ProviderIntentRecoverySummary["cancelledTurnStarts"][number]
      > = [];
      const counts = {
        replayed: 0,
        rejectedSteers: 0,
        retriedSessionStops: 0,
        handoffsAbandoned: 0,
        settledWithoutOutcome: 0,
      };
      const settleWithoutOutcome = (row: ProviderEffectIntentRow, reason: string) =>
        Effect.logWarning("provider intent recovery settled an intent without an outcome", {
          threadId: row.threadId,
          kind: row.kind,
          sequence: row.sequence,
          reason,
        }).pipe(
          Effect.andThen(providerEffectIntents.settle({ sequence: row.sequence })),
          Effect.tap(() =>
            Effect.sync(() => {
              counts.settledWithoutOutcome += 1;
            }),
          ),
        );

      const recoverRow = Effect.fnUntraced(function* (row: ProviderEffectIntentRow) {
        const event = yield* readIntentEvent(row);
        if (row.sequence > bootSequence) {
          // Committed by this process before the reactor subscribed: deliver it
          // through the live entry, whose dedup absorbs a live copy.
          if (event === undefined) {
            return yield* Effect.logWarning("provider intent recovery could not read an event", {
              threadId: row.threadId,
              sequence: row.sequence,
            });
          }
          yield* routeProviderIntentEvent(event);
          counts.replayed += 1;
          return;
        }

        const attempts = yield* providerEffectIntents.noteRecoveryAttempt({
          sequence: row.sequence,
        });
        if (attempts > MAX_PROVIDER_INTENT_RECOVERY_ATTEMPTS) {
          yield* Effect.logError("provider intent recovery gave up on an intent", {
            threadId: row.threadId,
            kind: row.kind,
            sequence: row.sequence,
            attempts,
          });
          return yield* settleWithoutOutcome(row, "recovery-attempts-exhausted");
        }
        if ((yield* resolveThread(row.threadId)) === undefined) {
          return yield* settleWithoutOutcome(row, "thread-missing");
        }
        const deliveryState = deliveryStateOf(row.dispatchedAt);

        switch (row.kind) {
          case "turn-start": {
            const turnStart = event?.type === "thread.turn-start-requested" ? event : undefined;
            const messageId = turnStart?.payload.messageId ?? row.messageId;
            if (messageId === null) return yield* settleWithoutOutcome(row, "event-unreadable");
            // A plain start may have become a resume-fallback handoff (a moved working
            // directory or missing native history), whose deterministic reference finds
            // the operation if it exists.
            const relocated =
              turnStart !== undefined && turnStart.payload.contextHandoff === undefined;
            const handoffStart =
              turnStart === undefined
                ? undefined
                : relocated
                  ? {
                      ...turnStart,
                      payload: {
                        ...turnStart.payload,
                        contextHandoff: resumeFallbackHandoffReference(turnStart),
                      },
                    }
                  : turnStart;
            if (handoffStart !== undefined) {
              const result = yield* contextHandoffCoordinator.abandonUnstartedTurnStart(
                handoffStart,
                recoveryCopy({
                  kind: "turn-start",
                  deliveryState,
                  serverWake: serverWakeSource(handoffStart.payload.delegationReturnGuard),
                }).detail,
              );
              if (result === "owned") return yield* settleWithoutOutcome(row, "handoff-owned");
              if (result === "abandoned") {
                counts.handoffsAbandoned += 1;
                cancelledTurnStarts.push({ threadId: row.threadId, messageId, deliveryState });
                // Its failed divider names a handoff id this row never recorded.
                if (relocated) yield* providerEffectIntents.settle({ sequence: row.sequence });
                return;
              }
            }
            yield* cancelTurnStart({
              row,
              messageId,
              serverWake: serverWakeSource(turnStart?.payload.delegationReturnGuard),
              // An unreadable request cannot prove it was never sent.
              deliveryState: turnStart === undefined ? "uncertain" : deliveryState,
            });
            cancelledTurnStarts.push({
              threadId: row.threadId,
              messageId,
              deliveryState: turnStart === undefined ? "uncertain" : deliveryState,
            });
            return;
          }
          case "turn-steer": {
            if (event?.type !== "thread.turn-steer-requested") {
              return yield* settleWithoutOutcome(row, "event-unreadable");
            }
            yield* commitRecoveryOutcome(
              row,
              resolveSteer(
                event,
                {
                  status: "rejected",
                  error: recoveryCopy({ kind: "turn-steer", deliveryState, serverWake: null })
                    .detail,
                  // Only a steer that provably never reached the provider defers
                  // (stays queued, sent next). One that may have reached it fails
                  // visibly and is marked uncertain: clients hold the message for an
                  // explicit retry or removal instead of sending it again as a turn.
                  ...(deliveryState === "not-sent"
                    ? { reason: "deferred" as const }
                    : { reason: "failed" as const, deliveryUncertain: true }),
                  resolvedAt: new Date().toISOString(),
                },
                providerIntentRecoveryIds(row.sequence).commandId,
              ),
            );
            counts.rejectedSteers += 1;
            return;
          }
          case "session-stop": {
            if (event?.type !== "thread.session-stop-requested") {
              return yield* settleWithoutOutcome(row, "event-unreadable");
            }
            // Idempotent: retried through the thread's lane, so it orders with the
            // thread's other startup work and its fence cancels startup restarts.
            yield* routeProviderIntentEvent(event, { priorProcess: true });
            counts.retriedSessionStops += 1;
            return;
          }
        }
      });

      const rows = yield* providerEffectIntents.listOpen().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("provider intent recovery could not list open intents", {
                cause: Cause.pretty(cause),
              }).pipe(Effect.as([] as ReadonlyArray<ProviderEffectIntentRow>)),
        ),
      );
      for (const row of rows) {
        yield* recoverRow(row).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("provider intent recovery kept an intent for the next boot", {
                  threadId: row.threadId,
                  kind: row.kind,
                  sequence: row.sequence,
                  cause: Cause.pretty(cause),
                }),
          ),
        );
      }
      const summary: ProviderIntentRecoverySummary = { ...counts, cancelledTurnStarts };
      yield* Effect.logInfo("provider intent recovery finished", {
        open: rows.length,
        bootSequence,
        replayed: summary.replayed,
        cancelledTurnStarts: summary.cancelledTurnStarts.length,
        rejectedSteers: summary.rejectedSteers,
        retriedSessionStops: summary.retriedSessionStops,
        handoffsAbandoned: summary.handoffsAbandoned,
        settledWithoutOutcome: summary.settledWithoutOutcome,
      });
      return summary;
    }).pipe(Effect.withSpan("ProviderCommandReactor.recoverIntents"));

  return {
    start,
    recoverIntents,
    // Forked sendTurn and steer stay untracked, as before.
    drain: Effect.all([lifecycleLanes.drain, callbackLanes.drain, outOfBandLanes.drain], {
      discard: true,
    }),
    sweepLiveness,
  } satisfies ProviderCommandReactorShape;
});

/** The reactor without its intent ledger, for tests that decorate the repository. */
export const makeProviderCommandReactorLayer = (options?: ProviderCommandReactorOptions) =>
  Layer.effect(ProviderCommandReactor, makeProviderCommandReactor(options)).pipe(
    Layer.provide(ProjectionPendingApprovalRepositoryLive),
    Layer.provide(ProjectionThreadUserInputRequestRepositoryLive),
  );

export const makeProviderCommandReactorLive = (options?: ProviderCommandReactorOptions) =>
  makeProviderCommandReactorLayer(options).pipe(Layer.provide(ProviderEffectIntentRepositoryLive));

export const ProviderCommandReactorLive = makeProviderCommandReactorLive();
