import { WorkspaceLifecycle } from "./workspace/WorkspaceLifecycle.ts";
import { storageActivityVersion } from "./storage/lifecycle.ts";
import {
  callbackRepositories,
  pendingCallbackInvalidation,
} from "./orchestration/approvalResponses.ts";
import { pendingSecretRequests } from "@ryco/shared/secretRequestState";
import { pendingUserActionRequests } from "@ryco/shared/userActionRequestState";
import { derivePendingProviderCallbackRequests } from "@ryco/shared/threadActivity";
import {
  TURN_FINALIZATION_REASON,
  fallbackReleasedTurnState,
} from "./orchestration/turnFinalization.ts";
import {
  isOrphanedProviderSession,
  lastObservedWorkAt,
  orphanedSessionRelease,
} from "./orchestration/restartReconciliation.ts";
import {
  handoffDigestFailureRelease,
  hasHandoffDigestFailureSession,
  latestDigestFailedHandoff,
} from "./orchestration/handoffDigestRepair.ts";
import {
  CommandId,
  EventId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type OrchestrationReadModel,
  ProjectId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import {
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Path,
  Queue,
  Ref,
  Schedule,
  Scope,
  Context,
  Console,
  Duration,
  Clock,
  Cause,
  Metric,
} from "effect";

import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "./config.ts";
import { flushCompileCacheBestEffort } from "./compileCache.ts";
import {
  DESKTOP_STARTUP_COMPLETE_PHASE,
  recordDesktopStartupPhase,
  writeDesktopLifecycleFrame,
} from "./desktopLifecycle.ts";
import { ContextHandoffRepository } from "./persistence/Services/ContextHandoffs.ts";
import { ProjectionProjectRepository } from "./persistence/Services/ProjectionProjects.ts";
import { ProjectRelocationRepository } from "./persistence/Services/ProjectRelocations.ts";
import { ThreadForkRepository } from "./persistence/Services/ThreadForks.ts";
import { ChatFolders } from "./project/chatFolders.ts";
import { removeOrphanChatProjects } from "./project/orphanChatProjects.ts";
import {
  CHAT_FOLDER_CLEANUP_INTERVAL,
  removeIdleChatFolders,
} from "./project/chatFolderCleanup.ts";
import { TerminalManager } from "./terminal/Services/Manager.ts";
import { resolveProjectPreferences } from "./project/projectPreferences.ts";
import { runRepositoryIdentitySync } from "./project/repositoryIdentitySync.ts";
import { RepositoryIdentityResolver } from "./project/Services/RepositoryIdentityResolver.ts";
import { Keybindings } from "./keybindings.ts";
import { Open } from "./open.ts";
import { currentCommandReadModel } from "./orchestration/currentCommandReadModel.ts";
import { findThreadInArray } from "./orchestration/threadIndex.ts";
import { ContextHandoffService } from "./orchestration/contextHandoff/ContextHandoffServiceTag.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationReactor } from "./orchestration/Services/OrchestrationReactor.ts";
import type { ProviderIntentRecoverySummary } from "./orchestration/Services/ProviderCommandReactor.ts";
import { RestartContinuation } from "./orchestration/Services/RestartContinuation.ts";
import { ServerLifecycleEvents } from "./serverLifecycleEvents.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { ServerEnvironment } from "./environment/Services/ServerEnvironment.ts";
import { AnalyticsService } from "./telemetry/Services/AnalyticsService.ts";
import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { WorkspaceAccessPolicy } from "./workspace/Services/WorkspaceAccessPolicy.ts";
import { ProviderSessionReaper } from "./provider/Services/ProviderSessionReaper.ts";
import { ProviderService } from "./provider/Services/ProviderService.ts";
import { ProviderSessionDirectory } from "./provider/Services/ProviderSessionDirectory.ts";
import { ProviderInstanceBootGate } from "./provider/Services/ProviderInstanceBootGate.ts";
import { trackStartupPhase } from "./startupStallMonitor.ts";
import {
  increment,
  metricAttributes,
  startupCommandGateEnqueuesTotal,
  startupCommandGateQueueDepth,
  startupCommandGateQueueHighWater,
  startupCommandGateQueueWaitDuration,
} from "./observability/Metrics.ts";
import {
  formatHeadlessServeOutput,
  formatHostForUrl,
  isWildcardHost,
  issueHeadlessServeAccessInfo,
  loadTerminalQrCode,
} from "./startupAccess.ts";

export const DEFAULT_STARTUP_COMMAND_GATE_MAX_PENDING = 2_048;
export const DEFAULT_STARTUP_COMMAND_GATE_READY_TIMEOUT_MS = 30_000;
/** A hanging shutdown-hint write must never hold up shutdown. */
export const RESTART_SHUTDOWN_HINT_TIMEOUT = Duration.seconds(2);
/** Removing a large interrupted copy can be slow; whatever is left is retried on the next start. */
export const PROJECT_RELOCATION_RECOVERY_TIMEOUT = Duration.seconds(30);

export type ServerRuntimeStartupErrorReason = "startup" | "busy" | "timeout";

export class ServerRuntimeStartupError extends Data.TaggedError("ServerRuntimeStartupError")<{
  readonly message: string;
  readonly reason?: ServerRuntimeStartupErrorReason;
  readonly cause?: unknown;
}> {}

export interface ServerRuntimeStartupShape {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  /** Signalled once the router's request handlers are attached. */
  readonly markHttpServing: Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

export class ServerRuntimeStartup extends Context.Service<
  ServerRuntimeStartup,
  ServerRuntimeStartupShape
>()("ryco/serverRuntimeStartup") {}

interface QueuedCommand {
  readonly run: Effect.Effect<void, never>;
}

type CommandReadinessState = "pending" | "ready" | ServerRuntimeStartupError;

export interface CommandGateOptions {
  readonly maxPendingCommands?: number;
  readonly readyTimeoutMs?: number;
}

interface CommandGate {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  readonly signalCommandReady: Effect.Effect<void>;
  readonly failCommandReady: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

const settleQueuedCommand = <A, E>(deferred: Deferred.Deferred<A, E>, exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? Deferred.succeed(deferred, exit.value)
    : Deferred.failCause(deferred, exit.cause);

const normalizePositiveInt = (value: number | undefined, fallback: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.max(1, Math.floor(value));

const recordStartupCommandGateDepth = (input: {
  readonly depth: number;
  readonly highWater: number;
  readonly maxPendingCommands: number;
}) =>
  Effect.gen(function* () {
    const attributes = metricAttributes({
      maxPendingCommands: input.maxPendingCommands,
    });
    yield* Metric.update(
      Metric.withAttributes(startupCommandGateQueueDepth, attributes),
      input.depth,
    );
    yield* Metric.update(
      Metric.withAttributes(startupCommandGateQueueHighWater, attributes),
      input.highWater,
    );
  });

const recordStartupCommandGateWait = (input: {
  readonly queuedAtMs: number;
  readonly outcome: string;
  readonly maxPendingCommands: number;
}) =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* Metric.update(
      Metric.withAttributes(
        startupCommandGateQueueWaitDuration,
        metricAttributes({
          outcome: input.outcome,
          maxPendingCommands: input.maxPendingCommands,
        }),
      ),
      Duration.millis(Math.max(0, nowMs - input.queuedAtMs)),
    );
  });

export const makeCommandGate = (options: CommandGateOptions = {}) =>
  Effect.gen(function* () {
    const maxPendingCommands = normalizePositiveInt(
      options.maxPendingCommands,
      DEFAULT_STARTUP_COMMAND_GATE_MAX_PENDING,
    );
    const readyTimeoutMs = normalizePositiveInt(
      options.readyTimeoutMs,
      DEFAULT_STARTUP_COMMAND_GATE_READY_TIMEOUT_MS,
    );
    const commandReady = yield* Deferred.make<void, ServerRuntimeStartupError>();
    const commandQueue = yield* Queue.bounded<QueuedCommand>(maxPendingCommands);
    const commandReadinessState = yield* Ref.make<CommandReadinessState>("pending");
    const pendingCommandCount = yield* Ref.make(0);
    const pendingCommandHighWater = yield* Ref.make(0);

    const commandWorker = Effect.forever(
      Queue.take(commandQueue).pipe(Effect.flatMap((command) => command.run)),
    );
    yield* Effect.forkScoped(commandWorker);

    return {
      awaitCommandReady: Deferred.await(commandReady),
      signalCommandReady: Effect.gen(function* () {
        yield* Ref.set(commandReadinessState, "ready");
        yield* Deferred.succeed(commandReady, undefined).pipe(Effect.orDie);
      }),
      failCommandReady: (error) =>
        Effect.gen(function* () {
          yield* Ref.set(commandReadinessState, error);
          yield* Deferred.fail(commandReady, error).pipe(Effect.orDie);
        }),
      enqueueCommand: <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const readinessState = yield* Ref.get(commandReadinessState);
          if (readinessState === "ready") {
            return yield* effect;
          }
          if (readinessState !== "pending") {
            return yield* readinessState;
          }

          const reservation = yield* Ref.modify(pendingCommandCount, (count) => {
            if (count >= maxPendingCommands) {
              return [Option.none<number>(), count] as const;
            }
            const nextCount = count + 1;
            return [Option.some(nextCount), nextCount] as const;
          });
          if (Option.isNone(reservation)) {
            yield* increment(startupCommandGateEnqueuesTotal, {
              outcome: "busy",
              maxPendingCommands,
            });
            return yield* new ServerRuntimeStartupError({
              reason: "busy",
              message: `Server startup command gate is busy (${maxPendingCommands} pending commands).`,
            });
          }

          const highWater = yield* Ref.updateAndGet(pendingCommandHighWater, (current) =>
            Math.max(current, reservation.value),
          );
          yield* increment(startupCommandGateEnqueuesTotal, {
            outcome: "queued",
            maxPendingCommands,
          });
          yield* recordStartupCommandGateDepth({
            depth: reservation.value,
            highWater,
            maxPendingCommands,
          });

          const result = yield* Deferred.make<A, E | ServerRuntimeStartupError>();
          const queuedAtMs = yield* Clock.currentTimeMillis;
          const releaseReservation = Effect.gen(function* () {
            const depth = yield* Ref.updateAndGet(pendingCommandCount, (count) =>
              Math.max(0, count - 1),
            );
            const currentHighWater = yield* Ref.get(pendingCommandHighWater);
            yield* recordStartupCommandGateDepth({
              depth,
              highWater: currentHighWater,
              maxPendingCommands,
            });
          });
          yield* Queue.offer(commandQueue, {
            run: Effect.gen(function* () {
              const latestReadinessState = yield* Ref.get(commandReadinessState);
              if (latestReadinessState === "ready") {
                const exit = yield* effect.pipe(Effect.exit);
                yield* increment(startupCommandGateEnqueuesTotal, {
                  outcome: Exit.isSuccess(exit) ? "drained_success" : "drained_failure",
                  maxPendingCommands,
                });
                yield* recordStartupCommandGateWait({
                  queuedAtMs,
                  outcome: Exit.isSuccess(exit) ? "success" : "failure",
                  maxPendingCommands,
                });
                yield* settleQueuedCommand(result, exit);
                return;
              }
              if (latestReadinessState !== "pending") {
                yield* increment(startupCommandGateEnqueuesTotal, {
                  outcome: "readiness_failure",
                  maxPendingCommands,
                });
                yield* recordStartupCommandGateWait({
                  queuedAtMs,
                  outcome: "readiness_failure",
                  maxPendingCommands,
                });
                yield* Deferred.fail(result, latestReadinessState).pipe(Effect.orDie);
                return;
              }

              const nowMs = yield* Clock.currentTimeMillis;
              const elapsedMs = Math.max(0, nowMs - queuedAtMs);
              const remainingReadyTimeoutMs = Math.max(0, readyTimeoutMs - elapsedMs);
              const readyExit = yield* Deferred.await(commandReady).pipe(
                Effect.timeoutOption(Duration.millis(remainingReadyTimeoutMs)),
                Effect.exit,
              );
              if (Exit.isFailure(readyExit)) {
                yield* increment(startupCommandGateEnqueuesTotal, {
                  outcome: "readiness_failure",
                  maxPendingCommands,
                });
                yield* recordStartupCommandGateWait({
                  queuedAtMs,
                  outcome: "readiness_failure",
                  maxPendingCommands,
                });
                yield* Deferred.failCause(result, readyExit.cause).pipe(Effect.orDie);
                return;
              }
              const ready = readyExit.value;
              if (Option.isNone(ready)) {
                const error = new ServerRuntimeStartupError({
                  reason: "timeout",
                  message: `Server startup command gate timed out after ${readyTimeoutMs}ms waiting for command readiness.`,
                });
                yield* increment(startupCommandGateEnqueuesTotal, {
                  outcome: "timeout",
                  maxPendingCommands,
                });
                yield* recordStartupCommandGateWait({
                  queuedAtMs,
                  outcome: "timeout",
                  maxPendingCommands,
                });
                yield* Deferred.fail(result, error).pipe(Effect.orDie);
                return;
              }

              const exit = yield* effect.pipe(Effect.exit);
              yield* increment(startupCommandGateEnqueuesTotal, {
                outcome: Exit.isSuccess(exit) ? "drained_success" : "drained_failure",
                maxPendingCommands,
              });
              yield* recordStartupCommandGateWait({
                queuedAtMs,
                outcome: Exit.isSuccess(exit) ? "success" : "failure",
                maxPendingCommands,
              });
              yield* settleQueuedCommand(result, exit);
            }).pipe(Effect.ensuring(releaseReservation)),
          });
          return yield* Deferred.await(result);
        }),
    } satisfies CommandGate;
  });

export const recordStartupHeartbeat = Effect.gen(function* () {
  const analytics = yield* AnalyticsService;
  // The counts only feed the heartbeat; skip the query when telemetry is off.
  if (!analytics.enabled) {
    return;
  }
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;

  const { threadCount, projectCount } = yield* projectionSnapshotQuery.getCounts().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("failed to gather startup projection counts for telemetry", {
        cause,
      }).pipe(
        Effect.as({
          threadCount: 0,
          projectCount: 0,
        }),
      ),
    ),
  );

  yield* analytics.record("server.boot.heartbeat", {
    threadCount,
    projectCount,
  });
});

export const launchStartupHeartbeat = recordStartupHeartbeat.pipe(
  Effect.annotateSpans({ "startup.phase": "heartbeat.record" }),
  Effect.withSpan("server.startup.heartbeat.record"),
  Effect.ignoreCause({ log: true }),
  Effect.forkScoped,
  Effect.asVoid,
);

export const resolveWelcomeBase = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const segments = serverConfig.cwd.split(/[/\\]/).filter(Boolean);
  const projectName = segments[segments.length - 1] ?? "project";

  return {
    cwd: serverConfig.cwd,
    projectName,
  } as const;
});

export const resolveAutoBootstrapWelcomeTargets = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const serverSettings = yield* ServerSettingsService;
  const projectionReadModelQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const path = yield* Path.Path;

  let bootstrapProjectId: ProjectId | undefined;
  let bootstrapThreadId: ThreadId | undefined;

  if (serverConfig.autoBootstrapProjectFromCwd) {
    yield* Effect.gen(function* () {
      const existingProject = yield* projectionReadModelQuery.getActiveProjectByWorkspaceRoot(
        serverConfig.cwd,
      );
      let nextProjectId: ProjectId;

      if (Option.isNone(existingProject)) {
        const createdAt = new Date().toISOString();
        nextProjectId = ProjectId.make(crypto.randomUUID());
        const bootstrapProjectTitle = path.basename(serverConfig.cwd) || "project";
        yield* orchestrationEngine.dispatch({
          type: "project.create",
          commandId: CommandId.make(crypto.randomUUID()),
          projectId: nextProjectId,
          title: bootstrapProjectTitle,
          workspaceRoot: serverConfig.cwd,
          createdAt,
        });
      } else {
        nextProjectId = existingProject.value.id;
      }

      const existingThreadId =
        yield* projectionReadModelQuery.getFirstActiveThreadIdByProjectId(nextProjectId);
      if (Option.isNone(existingThreadId)) {
        const settings = yield* serverSettings.getSettings;
        // The same model any new thread in this project would start with.
        const initialThreadModelSelection = resolveProjectPreferences({
          settings,
          ...(Option.isSome(existingProject) ? { project: existingProject.value } : {}),
        }).initialModelSelection.value;
        const createdAt = new Date().toISOString();
        const createdThreadId = ThreadId.make(crypto.randomUUID());
        yield* orchestrationEngine.dispatch({
          type: "thread.create",
          commandId: CommandId.make(crypto.randomUUID()),
          threadId: createdThreadId,
          projectId: nextProjectId,
          title: "New thread",
          modelSelection: initialThreadModelSelection,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "full-access",
          tokenMode: settings.defaultAgentTokenMode,
          branch: null,
          worktreePath: null,
          createdAt,
        });
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = createdThreadId;
      } else {
        bootstrapProjectId = nextProjectId;
        bootstrapThreadId = existingThreadId.value;
      }
    });
  }

  return {
    ...(bootstrapProjectId ? { bootstrapProjectId } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadId } : {}),
  } as const;
});

const resolveStartupBrowserTarget = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig;
  const serverAuth = yield* ServerAuth;
  const localUrl = `http://localhost:${serverConfig.port}`;
  const bindUrl =
    serverConfig.host && !isWildcardHost(serverConfig.host)
      ? `http://${formatHostForUrl(serverConfig.host)}:${serverConfig.port}`
      : localUrl;
  const baseTarget = serverConfig.devUrl?.toString() ?? bindUrl;
  return yield* Effect.succeed(serverConfig.mode === "desktop" ? baseTarget : undefined).pipe(
    Effect.flatMap((target) =>
      target ? Effect.succeed(target) : serverAuth.issueStartupPairingUrl(baseTarget),
    ),
  );
});

const maybeOpenBrowser = (target: string) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig;
    if (serverConfig.noBrowser) {
      return;
    }
    const { openBrowser } = yield* Open;

    yield* openBrowser(target).pipe(
      Effect.catch(() =>
        Effect.logInfo("browser auto-open unavailable").pipe(
          Effect.andThen(Console.log(`Open ${target} in your browser.`)),
        ),
      ),
    );
  });

const runStartupPhase = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
  trackStartupPhase(
    `server.startup.${phase}`,
    effect.pipe(
      Effect.annotateSpans({ "startup.phase": phase }),
      Effect.withSpan(`server.startup.${phase}`),
    ),
  );

/**
 * Shows the browser target and opens it. Outside desktop mode the target is a pairing URL holding
 * a one-time owner credential, so it is printed to the terminal and never logged: log records
 * reach the trace file and, when traces or logs are exported, an OTLP collector.
 */
export const presentStartupBrowserTarget = (target: string) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig;
    if (serverConfig.mode !== "desktop") {
      yield* Effect.logInfo("Authentication required. Open Ryco using the pairing URL below.");
      yield* Console.log(`Pairing URL: ${target}`);
    }
    yield* runStartupPhase("browser.open", maybeOpenBrowser(target));
  });

const incompatibleWorkspaceStateError = (cause: unknown) =>
  new ServerRuntimeStartupError({
    reason: "startup",
    message:
      "Restricted workspace startup found an active project or worktree outside the configured root. Restart without --restrict-to-cwd to archive or remove it, or use a fresh --base-dir.",
    cause,
  });

export const validateRestrictedWorkspaceSnapshot = (snapshot: OrchestrationReadModel) =>
  Effect.gen(function* () {
    const workspaceAccessPolicy = yield* WorkspaceAccessPolicy;
    if (!workspaceAccessPolicy.isRestricted) return;

    const activeProjectRoots = snapshot.projects
      .filter((project) => project.deletedAt === null)
      .map((project) => project.workspaceRoot);
    const liveWorktreePaths = [
      ...(snapshot.worktrees ?? [])
        .filter((worktree) => worktree.archivedAt === null)
        .flatMap((worktree) => (worktree.worktreePath === null ? [] : [worktree.worktreePath])),
      ...snapshot.threads
        .filter((thread) => thread.deletedAt === null && thread.archivedAt === null)
        .flatMap((thread) => (thread.worktreePath === null ? [] : [thread.worktreePath])),
    ];

    yield* Effect.forEach(
      activeProjectRoots,
      (workspaceRoot) =>
        workspaceAccessPolicy.assertExistingPath({
          path: workspaceRoot,
          operation: "persisted project startup validation",
        }),
      { discard: true },
    );
    yield* Effect.forEach(
      new Set(liveWorktreePaths),
      (worktreePath) =>
        workspaceAccessPolicy.assertExistingPath({
          path: worktreePath,
          operation: "persisted worktree startup validation",
        }),
      { discard: true },
    );
  }).pipe(Effect.mapError(incompatibleWorkspaceStateError));

function clearRuntimePayloadActiveTurn(runtimePayload: unknown): unknown {
  if (
    typeof runtimePayload === "object" &&
    runtimePayload !== null &&
    !Array.isArray(runtimePayload)
  ) {
    return {
      ...runtimePayload,
      activeTurnId: null,
    };
  }
  return { activeTurnId: null };
}

/**
 * Settle latest turns still projected as running behind a session that no longer
 * runs one (legacy releases that never finalized the turn). Fails closed: a turn
 * behind an `error` session becomes `error`, any other becomes `interrupted`, since
 * nobody can know whether it completed. Disjoint from the orphan set, which only
 * holds running/starting sessions or sessions that still name an active turn.
 */
const settleStaleProjectedTurns = Effect.fn("settleStaleProjectedTurns")(function* (
  snapshot: OrchestrationReadModel,
) {
  const orchestrationEngine = yield* OrchestrationEngineService;
  for (const thread of snapshot.threads) {
    if (thread.deletedAt !== null || thread.latestTurn?.state !== "running") continue;
    const session = thread.session;
    if (session === null) {
      yield* Effect.logDebug("running projected turn has no session; skipping startup repair", {
        threadId: thread.id,
        turnId: thread.latestTurn.turnId,
      });
      continue;
    }
    if (
      session.activeTurnId !== null ||
      session.status === "running" ||
      session.status === "starting"
    ) {
      continue;
    }
    const turnId = thread.latestTurn.turnId;
    const command = {
      type: "thread.session.set" as const,
      commandId: CommandId.make(`server:startup-turn-reconciliation:${crypto.randomUUID()}`),
      threadId: thread.id,
      // The session is unchanged; the release only settles the stale turn.
      session,
      turnOutcome: {
        turnId,
        state: fallbackReleasedTurnState(session),
        reason: TURN_FINALIZATION_REASON.startupStaleTurn,
        completedAt: lastObservedWorkAt(thread, session),
      },
      createdAt: new Date().toISOString(),
    };
    yield* Effect.suspend(() => orchestrationEngine.dispatch(command)).pipe(
      Effect.retry(Schedule.recurs(1)),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to settle stale projected turn", {
              threadId: thread.id,
              turnId,
              cause: Cause.pretty(cause),
            }),
      ),
    );
  }
});

/**
 * Put sessions a context handoff left in the digest error back to rest once the failed
 * handoff's stored document verifies (see `handoffDigestRepair`). Only threads still in that
 * exact state are read further. A document that still fails its check keeps the error.
 */
const repairHandoffDigestFailures = Effect.fn("repairHandoffDigestFailures")(function* (
  snapshot: OrchestrationReadModel,
  liveThreadIds: ReadonlySet<ThreadId>,
) {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const handoffs = yield* ContextHandoffRepository;
  const contextHandoffs = yield* ContextHandoffService;
  for (const thread of snapshot.threads) {
    const session = thread.session;
    if (session === null || !hasHandoffDigestFailureSession(thread, liveThreadIds)) continue;
    yield* Effect.gen(function* () {
      const failed = latestDigestFailedHandoff(
        yield* handoffs.listByThread({ threadId: thread.id }),
      );
      if (failed === undefined) return;
      const verifies = yield* contextHandoffs
        .loadStoredContext({ handoffId: failed.handoffId })
        .pipe(
          Effect.as(true),
          Effect.catchTag("ContextHandoffArtifactError", () => Effect.succeed(false)),
        );
      if (!verifies) return;
      const command = handoffDigestFailureRelease({
        threadId: thread.id,
        session,
        repairedAt: new Date().toISOString(),
      });
      yield* Effect.suspend(() => orchestrationEngine.dispatch(command)).pipe(
        Effect.retry(Schedule.recurs(1)),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to repair a session left in a handoff digest error", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }),
      ),
    );
  }
});

/**
 * Secret requests (`ryco_request_secret`) outlive a restart, but their expiry timers do not: set
 * them again, and sweep what an answer that crashed mid-write left behind. Their module loads
 * only when a request is pending.
 */
const rescheduleSecretRequestExpiries = (
  snapshot: OrchestrationReadModel,
  engine: typeof OrchestrationEngineService.Service,
  projections: typeof ProjectionSnapshotQuery.Service,
) =>
  snapshot.threads.some(
    (thread) => thread.deletedAt === null && pendingSecretRequests(thread.activities).length > 0,
  )
    ? Effect.promise(() => import("./secretRequests/secretRequests.ts")).pipe(
        Effect.flatMap((module) =>
          module.reconcileSecretRequestsAfterRestart(
            { engine, projections, findThreadInArray },
            snapshot.threads,
          ),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("failed to schedule secret request expiries", {
                cause: Cause.pretty(cause),
              }),
        ),
      )
    : Effect.void;

/**
 * User action requests (a browser tab or terminal handed to the user) outlive a restart, but
 * their expiry timers do not: set them again. Their module loads only when a request is pending.
 */
const rescheduleUserActionRequestExpiries = (
  snapshot: OrchestrationReadModel,
  engine: typeof OrchestrationEngineService.Service,
) =>
  snapshot.threads.some(
    (thread) =>
      thread.deletedAt === null && pendingUserActionRequests(thread.activities).length > 0,
  )
    ? Effect.promise(() => import("./userActionRequests/userActionRequests.ts")).pipe(
        Effect.flatMap((module) =>
          module.reconcileUserActionRequestsAfterRestart(
            { engine, findThreadInArray },
            snapshot.threads,
          ),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("failed to schedule user action request expiries", {
                cause: Cause.pretty(cause),
              }),
        ),
      )
    : Effect.void;

/**
 * Settle projected provider sessions whose native process did not survive this
 * server process, and put back to rest the ones a handoff left in the digest
 * error. This runs after the provider/orchestration roots subscribe, but before
 * the startup command gate opens, so repaired state is authoritative before
 * clients can mutate it.
 */
export const reconcileOrphanedProviderSessions = Effect.gen(function* () {
  const directory = yield* ProviderSessionDirectory;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;

  // One snapshot serves both repairs. Stale turns behind released sessions are
  // settled even when the provider inventory below fails. The engine already holds the
  // command read model in memory; hydrating it from SQL again cost a full read per boot.
  const snapshot = yield* currentCommandReadModel(orchestrationEngine, projectionSnapshotQuery);
  yield* settleStaleProjectedTurns(snapshot);
  yield* rescheduleSecretRequestExpiries(snapshot, orchestrationEngine, projectionSnapshotQuery);
  yield* rescheduleUserActionRequestExpiries(snapshot, orchestrationEngine);

  const liveSessionsExit = yield* Effect.exit(providerService.listSessions());
  if (Exit.isFailure(liveSessionsExit)) {
    if (Cause.hasInterrupts(liveSessionsExit.cause)) {
      return yield* Effect.failCause(liveSessionsExit.cause);
    }
    yield* Effect.logWarning("provider session startup inventory failed", {
      cause: Cause.pretty(liveSessionsExit.cause),
    });
    return;
  }

  const liveThreadIds = new Set(liveSessionsExit.value.map((session) => session.threadId));
  // Capture what the restart cut off before anything below rewrites it: pending
  // requests are cleared and orphaned turns are released next.
  const restartContinuation = yield* RestartContinuation;
  const captured = yield* restartContinuation.capture({ snapshot, liveThreadIds });
  // Provider callbacks are process-local. Even ready/error sessions can retain
  // requests from an earlier process; resolve them through normal events so the
  // inbox summary, conversation and settlement policy all recover together.
  for (const thread of snapshot.threads) {
    if (thread.deletedAt !== null) continue;
    for (const request of derivePendingProviderCallbackRequests(thread.activities)) {
      const payload = yield* pendingCallbackInvalidation({
        threadId: thread.id,
        ...request,
        detail: "the provider session did not survive restart",
      });
      if (!payload) continue;
      const identity =
        "approvalIdentity" in payload
          ? payload.approvalIdentity
          : "userInputIdentity" in payload
            ? payload.userInputIdentity
            : undefined;
      const live = liveSessionsExit.value.find((session) => session.threadId === thread.id);
      if (
        live?.runtimeSessionId &&
        typeof identity === "object" &&
        identity !== null &&
        "runtimeSessionId" in identity &&
        identity.runtimeSessionId === live.runtimeSessionId
      )
        continue;
      const createdAt = new Date().toISOString();
      yield* orchestrationEngine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make(`server:startup-request-reconciliation:${crypto.randomUUID()}`),
        threadId: thread.id,
        activity: {
          id: EventId.make(crypto.randomUUID()),
          kind: `provider.${request.kind}.respond.failed`,
          tone: "info",
          summary: "Pending request cleared because its provider session is no longer running",
          payload,
          turnId: request.turnId === null ? null : TurnId.make(request.turnId),
          createdAt,
        },
        createdAt,
      });
    }
  }
  const orphanedThreads = snapshot.threads.filter((thread) =>
    isOrphanedProviderSession(thread, liveThreadIds),
  );

  for (const thread of orphanedThreads) {
    const session = thread.session;
    if (session === null) continue;

    yield* Effect.gen(function* () {
      const binding = yield* directory.getBinding(thread.id);
      if (Option.isNone(binding)) return;

      yield* providerService.stopSessionBinding(binding.value).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("failed to stop orphaned provider runtime binding", {
                threadId: thread.id,
                cause: Cause.pretty(cause),
              }),
        ),
      );
      yield* directory.upsert({
        ...binding.value,
        status: "stopped",
        runtimePayload: clearRuntimePayloadActiveTurn(binding.value.runtimePayload),
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to reconcile orphaned provider session binding", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }),
      ),
    );

    const sessionCommand = orphanedSessionRelease({
      thread,
      session,
      commandId: CommandId.make(`server:startup-reconciliation:${crypto.randomUUID()}`),
      reconciledAt: new Date().toISOString(),
    });
    yield* Effect.suspend(() => orchestrationEngine.dispatch(sessionCommand)).pipe(
      Effect.retry(Schedule.recurs(1)),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("failed to settle orphaned provider session projection", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }),
      ),
    );
  }
  // Background-work boundaries, the stopped-work note and capture-time notices.
  yield* restartContinuation.publishCaptureEffects(captured);
  yield* repairHandoffDigestFailures(snapshot, liveThreadIds);
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.failCause(cause)
      : Effect.logWarning("provider session startup reconciliation failed", {
          cause: Cause.pretty(cause),
        }),
  ),
);

/**
 * The orchestration startup phases, in order: reactors subscribe, orphaned
 * provider sessions are reconciled (that owns session and turn state), then the
 * provider intents left open by an earlier process are resolved. Returns the
 * intent recovery summary for later phases.
 */
export const startOrchestrationRuntime = (reactorScope: Scope.Closeable) =>
  Effect.gen(function* () {
    const orchestrationReactor = yield* OrchestrationReactor;
    const providerSessionReaper = yield* ProviderSessionReaper;

    yield* Effect.logDebug("startup phase: starting orchestration reactors");
    yield* runStartupPhase(
      "reactors.start",
      Effect.all(
        [
          orchestrationReactor.start().pipe(Scope.provide(reactorScope)),
          providerSessionReaper.start().pipe(Scope.provide(reactorScope)),
        ],
        { concurrency: "unbounded", discard: true },
      ),
    );

    yield* Effect.logDebug("startup phase: reconciling orphaned provider sessions");
    yield* runStartupPhase("provider-sessions.reconcile", reconcileOrphanedProviderSessions);

    yield* Effect.logDebug("startup phase: recovering provider intents");
    return yield* runStartupPhase(
      "provider-intents.recover",
      orchestrationReactor.recoverProviderIntents(),
    );
  });

export const makeServerRuntimeStartup = Effect.gen(function* () {
  const runtimeStartedAt = Date.now();
  const serverConfig = yield* ServerConfig;
  const keybindings = yield* Keybindings;
  const lifecycleEvents = yield* ServerLifecycleEvents;
  const serverSettings = yield* ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const restartContinuation = yield* RestartContinuation;
  const providerService = yield* ProviderService;
  const workspaceLifecycle = yield* Effect.serviceOption(WorkspaceLifecycle);
  const projectRelocations = yield* Effect.serviceOption(ProjectRelocationRepository);
  const projectionProjects = yield* Effect.serviceOption(ProjectionProjectRepository);
  const chatFolders = yield* Effect.serviceOption(ChatFolders);
  const threadForks = yield* Effect.serviceOption(ThreadForkRepository);
  const repositoryIdentityResolver = yield* Effect.serviceOption(RepositoryIdentityResolver);
  const providerInstanceBootGate = yield* Effect.serviceOption(ProviderInstanceBootGate);
  const storageSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sessionDirectory = yield* Effect.serviceOption(ProviderSessionDirectory);
  const terminalManager = yield* Effect.serviceOption(TerminalManager);

  const commandGate = yield* makeCommandGate();
  const httpServing = yield* Deferred.make<void>();
  const reactorScope = yield* Scope.make("sequential");

  yield* Effect.addFinalizer(() => Scope.close(reactorScope, Exit.void));
  // Registered after the reactor-scope finalizer, so it runs BEFORE it (finalizers run in
  // reverse): the in-memory background liveness is still populated, and the projection
  // still names the running turns a graceful shutdown is about to cut off. Only threads
  // with a live provider session are hinted as running: a projection this process never
  // ran (an orphan it did not reconcile) must not look freshly cut off.
  yield* Effect.addFinalizer(() =>
    providerService.listSessions().pipe(
      Effect.map((sessions) => new Set(sessions.map((session) => session.threadId))),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("shutdown provider session inventory failed", {
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(new Set<ThreadId>())),
      ),
      Effect.flatMap((liveThreadIds) => restartContinuation.recordShutdownHints({ liveThreadIds })),
      Effect.timeout(RESTART_SHUTDOWN_HINT_TIMEOUT),
      Effect.ignoreCause({ log: true }),
    ),
  );

  const startup = Effect.gen(function* () {
    if (Option.isSome(workspaceLifecycle) && workspaceLifecycle.value.recoverManagedWorktrees) {
      // Commit verified destinations (or restore untouched source admission) before
      // provider/continuation recovery can select a working directory.
      yield* runStartupPhase(
        "worktree-relocations.recover",
        workspaceLifecycle.value.recoverManagedWorktrees(),
      );
    }
    if (Option.isSome(projectRelocations) && Option.isSome(projectionProjects)) {
      // Settle chat promotions an earlier process left mid-move, before anything reads project
      // roots. Never blocks startup: failures are logged and retried on the next start.
      const orchestrationEngine = yield* OrchestrationEngineService;
      // The recovery (with the promotion's folder copy) loads only when a move was left behind.
      yield* runStartupPhase(
        "project-relocations.recover",
        projectRelocations.value.listUnresolved().pipe(
          Effect.flatMap((unresolved) =>
            unresolved.length === 0
              ? Effect.void
              : Effect.promise(() => import("./project/chatPromotion.ts")).pipe(
                  Effect.flatMap(({ recoverProjectRelocations }) =>
                    recoverProjectRelocations({
                      relocations: projectRelocations.value,
                      projects: projectionProjects.value,
                      dispatch: orchestrationEngine.dispatch,
                    }),
                  ),
                ),
          ),
          Effect.timeout(PROJECT_RELOCATION_RECOVERY_TIMEOUT),
          Effect.ignoreCause({ log: true }),
        ),
      );
    }
    yield* Effect.logDebug("startup phase: validating restricted workspace state");
    yield* runStartupPhase(
      "workspace.validate",
      Effect.gen(function* () {
        // Unrestricted (the default): nothing to validate, so nothing to load.
        if (!(yield* WorkspaceAccessPolicy).isRestricted) return;
        const orchestrationEngine = yield* OrchestrationEngineService;
        yield* currentCommandReadModel(orchestrationEngine, projectionSnapshotQuery).pipe(
          Effect.mapError(incompatibleWorkspaceStateError),
          Effect.flatMap(validateRestrictedWorkspaceSnapshot),
        );
      }),
    );

    yield* Effect.logDebug("startup phase: starting keybindings runtime");
    yield* runStartupPhase(
      "keybindings.start",
      keybindings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start keybindings runtime", {
            path: error.configPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
        Effect.forkScoped,
      ),
    );

    yield* Effect.logDebug("startup phase: starting server settings runtime");
    yield* runStartupPhase(
      "settings.start",
      serverSettings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start server settings runtime", {
            path: error.settingsPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
        Effect.forkScoped,
      ),
    );

    const intentRecovery = yield* startOrchestrationRuntime(reactorScope);

    const welcomeBase = yield* resolveWelcomeBase;
    const environment = yield* serverEnvironment.getDescriptor;
    yield* Effect.logDebug("startup phase: preparing welcome payload");
    yield* Effect.logDebug("startup phase: publishing welcome event", {
      environmentId: environment.environmentId,
      cwd: welcomeBase.cwd,
      projectName: welcomeBase.projectName,
    });
    yield* runStartupPhase(
      "welcome.publish",
      lifecycleEvents.publish({
        version: 1,
        type: "welcome",
        payload: {
          environment,
          ...welcomeBase,
        },
      }),
    );

    if (serverConfig.autoBootstrapProjectFromCwd) {
      yield* Effect.forkScoped(
        runStartupPhase(
          "welcome.autobootstrap",
          Effect.gen(function* () {
            const bootstrapTargets = yield* resolveAutoBootstrapWelcomeTargets;
            if (!bootstrapTargets.bootstrapProjectId && !bootstrapTargets.bootstrapThreadId) {
              return;
            }

            yield* Effect.logDebug("startup phase: publishing bootstrapped welcome event", {
              environmentId: environment.environmentId,
              cwd: welcomeBase.cwd,
              projectName: welcomeBase.projectName,
              bootstrapProjectId: bootstrapTargets.bootstrapProjectId,
              bootstrapThreadId: bootstrapTargets.bootstrapThreadId,
            });
            yield* lifecycleEvents.publish({
              version: 1,
              type: "welcome",
              payload: {
                environment,
                ...welcomeBase,
                ...bootstrapTargets,
              },
            });
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("startup auto-bootstrap welcome failed", {
                cause,
              }),
            ),
          ),
        ),
      );
    }
    return intentRecovery;
  }).pipe(
    Effect.annotateSpans({
      "server.mode": serverConfig.mode,
      "server.port": serverConfig.port,
      "server.host": serverConfig.host ?? "default",
    }),
    Effect.withSpan("server.startup", { kind: "server", root: true }),
  );

  yield* Effect.forkScoped(
    Effect.gen(function* () {
      const startupExit = yield* Effect.exit(startup);
      if (Exit.isFailure(startupExit)) {
        const error = new ServerRuntimeStartupError({
          message: "Server runtime startup failed before command readiness.",
          cause: startupExit.cause,
        });
        yield* Effect.logError("server runtime startup failed", { cause: startupExit.cause });
        yield* commandGate.failCommandReady(error);
        return;
      }

      yield* Effect.logInfo("startup command gate ready", {
        durationMs: Date.now() - runtimeStartedAt,
      });
      yield* commandGate.signalCommandReady;
      writeDesktopLifecycleFrame({ type: "startup-ready" });
      recordDesktopStartupPhase("command-gate-ready");
      yield* Effect.logDebug("startup phase: waiting for http listener");
      yield* runStartupPhase("http.wait", Deferred.await(httpServing));
      yield* Effect.logInfo("startup http listener ready", {
        durationMs: Date.now() - runtimeStartedAt,
      });
      yield* Effect.logDebug("startup phase: publishing ready event");
      yield* runStartupPhase(
        "ready.publish",
        lifecycleEvents.publish({
          version: 1,
          type: "ready",
          payload: {
            at: new Date().toISOString(),
            environment: yield* serverEnvironment.getDescriptor,
          },
        }),
      );

      if (
        Option.isSome(projectionProjects) &&
        Option.isSome(chatFolders) &&
        // Without the fork ledger a chat an unfinished fork still needs looks unused: no sweep.
        Option.isSome(threadForks)
      ) {
        // Housekeeping after the gate, so it never competes with startup for the connection.
        // Project relocations were recovered before the gate, so every move is settled.
        // A failure is logged and retried on the next start.
        const orchestrationEngine = yield* OrchestrationEngineService;
        yield* runStartupPhase(
          "chat-projects.remove-orphans",
          removeOrphanChatProjects({
            projects: projectionProjects.value,
            chatFolders: chatFolders.value,
            threadForks: threadForks.value,
            dispatch: orchestrationEngine.dispatch,
          }),
        ).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);
      }

      if (
        Option.isSome(storageSql) &&
        Option.isSome(chatFolders) &&
        Option.isSome(sessionDirectory) &&
        Option.isSome(terminalManager)
      ) {
        // Empty chat folders of chats idle past `chatFolderCleanupAfterDays` go away; they come
        // back on use. One sweep now, then hourly; a failed sweep is logged and retried.
        const sweep = removeIdleChatFolders({
          sql: storageSql.value,
          settings: serverSettings,
          chatFolders: chatFolders.value,
          sessionDirectory: sessionDirectory.value,
          terminals: terminalManager.value,
        }).pipe(Effect.ignoreCause({ log: true }));
        yield* runStartupPhase("chat-folders.remove-idle", sweep).pipe(
          Effect.andThen(
            Effect.repeat(Effect.delay(sweep, CHAT_FOLDER_CLEANUP_INTERVAL), Schedule.forever),
          ),
          Effect.forkScoped,
        );
      }

      if (Option.isSome(projectionProjects) && Option.isSome(repositoryIdentityResolver)) {
        // Shell snapshots read persisted repository identities and never wait on git; this
        // background task keeps them current (a few stats per project when nothing changed).
        const orchestrationEngine = yield* OrchestrationEngineService;
        yield* runStartupPhase(
          "repository-identities.sync",
          runRepositoryIdentitySync({
            projects: projectionProjects.value,
            resolver: repositoryIdentityResolver.value,
            dispatch: orchestrationEngine.dispatch,
            subscribe: orchestrationEngine.subscribeDomainEvents,
          }),
        );
      }

      // Every runtime layer is built (http.wait) and provider intent recovery finished
      // before the gate opened, so continued sessions get the full tool surface.
      const intentRecovery: ProviderIntentRecoverySummary = startupExit.value;
      yield* Effect.forkScoped(
        runStartupPhase(
          "restart-continuations.dispatch",
          restartContinuation.dispatchPending({
            cancelledTurnStarts: intentRecovery.cancelledTurnStarts,
          }),
        ),
      );

      if (Option.isSome(workspaceLifecycle) && workspaceLifecycle.value.migrateManagedWorktrees) {
        const migrate = workspaceLifecycle.value.migrateManagedWorktrees;
        let lastPass = 0;
        let activity = -1;
        // One pass after recovery, then resource-release wakeups or the five-minute backstop.
        yield* Effect.forkScoped(
          Effect.repeat(
            Effect.gen(function* () {
              const current = storageActivityVersion();
              if (current === activity && Date.now() - lastPass < 300_000) return;
              activity = current;
              lastPass = Date.now();
              yield* migrate().pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Managed worktree migration pass failed", { cause }),
                ),
              );
            }),
            Schedule.spaced("10 seconds"),
          ),
        );
      }

      yield* Effect.logDebug("startup phase: recording startup heartbeat");
      yield* launchStartupHeartbeat;
      if (serverConfig.startupPresentation === "headless") {
        yield* Effect.logDebug("startup phase: headless access info");
        // A background service restarts unattended; see `HeadlessServeAccessInfo.token`.
        const accessInfo = yield* issueHeadlessServeAccessInfo({
          mintToken: process.env.RYCO_SERVICE_LABEL === undefined,
        });
        yield* runStartupPhase(
          "headless.output",
          Effect.flatMap(loadTerminalQrCode, (renderQrCode) =>
            Console.log(formatHeadlessServeOutput(accessInfo, renderQrCode)),
          ),
        );
      } else {
        yield* Effect.logDebug("startup phase: browser open check");
        yield* presentStartupBrowserTarget(yield* resolveStartupBrowserTarget);
      }
      yield* Effect.logInfo("startup phase complete", {
        durationMs: Date.now() - runtimeStartedAt,
      });
      recordDesktopStartupPhase(DESKTOP_STARTUP_COMPLETE_PHASE);
      // Persist the module compile cache now: a later shutdown may be killed.
      flushCompileCacheBestEffort();
    }),
  );

  return {
    awaitCommandReady: commandGate.awaitCommandReady,
    markHttpServing: Effect.gen(function* () {
      yield* Effect.logDebug("startup http listener marked");
      yield* Deferred.succeed(httpServing, undefined);
      // Provider drivers are built only once the listener serves.
      if (Option.isSome(providerInstanceBootGate)) yield* providerInstanceBootGate.value.release;
    }),
    enqueueCommand: commandGate.enqueueCommand,
  } satisfies ServerRuntimeStartupShape;
}).pipe(Effect.provide(callbackRepositories));

export const ServerRuntimeStartupLive = Layer.effect(
  ServerRuntimeStartup,
  makeServerRuntimeStartup,
);
