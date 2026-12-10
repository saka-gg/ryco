import {
  isProviderAvailable,
  type ClientOrchestrationCommand,
  type OrchestrationCommand,
  type OrchestrationDispatchCommandError,
  type OrchestrationThreadShell,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsError,
  type ThreadId,
  type ThreadUsageLimit,
} from "@ryco/contracts";
import {
  USAGE_LIMIT_HANDOFF_WINDOW_MS,
  USAGE_LIMIT_RESUME_GRACE_MS,
  USAGE_LIMIT_RESUME_MESSAGE,
  applicableUsageLimit,
  usageLimitAutoResumeBlocker,
  usageLimitHandoffBlocker,
  usageLimitHandoffIds,
  usageLimitResetFillCommandId,
  usageLimitResumeIds,
  usageLimitSnoozeCommandId,
} from "@ryco/shared/usageLimit";
import { Cause, Clock, Duration, Effect, Exit, Layer, Option, Queue, Stream } from "effect";

import type { PersistenceSqlError, ProjectionRepositoryError } from "../../persistence/Errors.ts";
import {
  CompletionReturnRepository,
  isPendingCompletionReturn,
} from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { ProjectionThreadRepository } from "../../persistence/Services/ProjectionThreads.ts";
import {
  findUsageFallbackAccount,
  usageLimitStateFromServerRateLimits,
} from "@ryco/shared/providerUsageLimit";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { isSettledDispatchRejection, type OrchestrationDispatchError } from "../Errors.ts";
import { OrchestrationCommandApplication } from "../Services/OrchestrationCommandApplication.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  UsageLimitRecovery,
  type UsageLimitRecoveryShape,
} from "../Services/UsageLimitRecovery.ts";
import { buildThreadContinuationTurnStart } from "../threadContinuation.ts";

/** A reset is only looked up while the limit is recent; later, Resume now is the path. */
const RESET_FILL_WINDOW_MS = 6 * 3_600_000;
/** Snoozing for less than this is not worth hiding the thread. */
const MIN_SNOOZE_MS = 60_000;
/** Transient dispatch failures are retried this often per command id, then given up. */
const MAX_TRANSIENT_ATTEMPTS = 5;
/** Re-check cadence while a thread could be resumed soon (busy, waiting on a request, retrying). */
const ACTIVE_SWEEP_MS = 30_000;
/** An account that stopped a thread counts as out of usage this long when its reset is unknown. */
const UNKNOWN_RESET_EXCLUSION_MS = 60 * 60_000;
/**
 * The longest the loop sleeps. New limits and settings changes wake it at once; this is the safety
 * net for anything else a sweep reads (provider availability, a per-thread override).
 */
const IDLE_SWEEP_MS = 10 * 60_000;

export type UsageLimitRecoveryAction =
  | {
      /**
       * Re-read the limited instance's usage once per limit, so new threads and handoffs see the
       * account as out of usage at once; when the limit's reset is unknown, record the one found.
       */
      readonly kind: "fill-reset";
      readonly threadId: ThreadId;
      readonly limit: ThreadUsageLimit;
    }
  | {
      /** Continue the thread now on another account of its driver (`handOffLimitedThreads`). */
      readonly kind: "handoff";
      readonly threadId: ThreadId;
      readonly command: Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }>;
    }
  | {
      readonly kind: "snooze";
      readonly threadId: ThreadId;
      readonly command: Extract<ClientOrchestrationCommand, { type: "thread.snooze" }>;
    }
  | {
      readonly kind: "resume";
      readonly threadId: ThreadId;
      readonly command: Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }>;
    };

export interface UsageLimitRecoveryCandidate {
  readonly thread: OrchestrationThreadShell;
  /** The thread is a delegated child whose return can no longer be delivered. */
  readonly delegatedReturnTerminal: boolean;
}

export type UsageLimitRecoverySettings = Pick<
  ServerSettings,
  "autoResumeLimitedThreads" | "snoozeLimitedThreads" | "handOffLimitedThreads"
>;

/**
 * Instances known to be out of usage from the limits threads recorded, until their reset (an hour
 * when unknown). A handoff never targets one, even before its usage snapshot shows it, so two
 * exhausted accounts can't pass a thread back and forth. Merged into the worker's own memory,
 * which keeps an instance after its thread moved on.
 */
export function usageLimitedInstances(
  candidates: ReadonlyArray<UsageLimitRecoveryCandidate>,
  nowMs: number,
): ReadonlyMap<string, number> {
  const until = new Map<string, number>();
  for (const { thread } of candidates) {
    const limit = thread.usageLimit ?? null;
    if (limit === null) continue;
    const resetMs = limit.resetAt === null ? Number.NaN : Date.parse(limit.resetAt);
    const untilMs = Number.isFinite(resetMs)
      ? resetMs
      : Date.parse(limit.limitedAt) + UNKNOWN_RESET_EXCLUSION_MS;
    if (!(untilMs > nowMs)) continue;
    until.set(
      limit.providerInstanceId,
      Math.max(until.get(limit.providerInstanceId) ?? 0, untilMs),
    );
  }
  return until;
}

/** Pure planner: which fills, handoffs, snoozes and resumes one sweep should attempt. */
export function planUsageLimitRecovery(input: {
  readonly candidates: ReadonlyArray<UsageLimitRecoveryCandidate>;
  readonly settings: UsageLimitRecoverySettings;
  readonly enabledInstanceIds: ReadonlySet<ProviderInstanceId>;
  /** The registry's instances, in the node's order: handoff targets come from here. */
  readonly providers: ReadonlyArray<ServerProvider>;
  /** Instances out of usage that their snapshot may not show yet (`usageLimitedInstances`). */
  readonly limitedInstanceIds: ReadonlySet<string>;
  /** Command ids already settled in this process. */
  readonly attempted: ReadonlySet<string>;
  readonly nowMs: number;
}): ReadonlyArray<UsageLimitRecoveryAction> {
  const actions: UsageLimitRecoveryAction[] = [];
  const filledInstances = new Set<string>();
  const resumedInstances = new Set<string>();
  const limited = input.candidates.flatMap((candidate) => {
    const limit = applicableUsageLimit(candidate.thread);
    return limit === null ? [] : [{ ...candidate, limit }];
  });
  limited.sort(
    (left, right) => Date.parse(left.limit.limitedAt) - Date.parse(right.limit.limitedAt),
  );

  for (const { thread, limit, delegatedReturnTerminal } of limited) {
    const instanceId = limit.providerInstanceId;
    // One usage read per new limit (and per instance per sweep), whether or not its reset is known.
    if (
      input.nowMs - Date.parse(limit.limitedAt) < RESET_FILL_WINDOW_MS &&
      !input.attempted.has(usageLimitResetFillCommandId(limit.limitId)) &&
      !filledInstances.has(instanceId)
    ) {
      filledInstances.add(instanceId);
      actions.push({ kind: "fill-reset", threadId: thread.id, limit });
    }

    // Another account of the same driver takes the thread before any wait for the reset. A
    // handoff the node refuses (a busy-state race) is settled; one blocked by live background
    // tasks is retried like any transient failure, then given up. Either way the thread then
    // waits for its reset as before.
    const handoffIds = usageLimitHandoffIds(limit.limitId);
    if (
      !delegatedReturnTerminal &&
      !input.attempted.has(handoffIds.commandId) &&
      usageLimitHandoffBlocker({
        thread,
        nodeSetting: input.settings.handOffLimitedThreads,
        nowMs: input.nowMs,
      }) === null
    ) {
      const target = findUsageFallbackAccount({
        driver: limit.provider,
        selection: thread.modelSelection,
        providers: input.providers,
        nowMs: input.nowMs,
        excludeInstanceIds: input.limitedInstanceIds,
      });
      if (target !== null) {
        const continuation = buildThreadContinuationTurnStart(thread, {
          ...handoffIds,
          text: USAGE_LIMIT_RESUME_MESSAGE,
          createdAt: new Date(input.nowMs).toISOString(),
          guards: {
            usageLimitResumeGuard: {
              limitId: limit.limitId,
              origin: "auto",
              handoffInstanceId: target.selection.instanceId,
            },
          },
        });
        actions.push({
          kind: "handoff",
          threadId: thread.id,
          command: {
            ...continuation,
            modelSelection: target.selection,
            // Never end live background tasks unattended: the node refuses instead.
            keepBackgroundWork: true,
          },
        });
        continue;
      }
    }

    if (limit.resetAt === null) continue;

    const resetMs = Date.parse(limit.resetAt);
    const snoozeCommandId = usageLimitSnoozeCommandId(limit.limitId, limit.resetAt);
    const snoozedUntilMs = thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : Number.NaN;
    if (
      input.settings.snoozeLimitedThreads &&
      resetMs > input.nowMs + MIN_SNOOZE_MS &&
      !(snoozedUntilMs > input.nowMs) &&
      thread.archivedAt === null &&
      thread.settledOverride !== "settled" &&
      !input.attempted.has(snoozeCommandId)
    ) {
      actions.push({
        kind: "snooze",
        threadId: thread.id,
        command: {
          type: "thread.snooze",
          commandId: snoozeCommandId,
          threadId: thread.id,
          snoozedUntil: limit.resetAt,
        },
      });
    }

    const resumeIds = usageLimitResumeIds(limit.limitId);
    if (
      usageLimitAutoResumeBlocker({
        thread,
        nodeSetting: input.settings.autoResumeLimitedThreads,
        nowMs: input.nowMs,
      }) === null &&
      !delegatedReturnTerminal &&
      input.enabledInstanceIds.has(instanceId) &&
      !input.attempted.has(resumeIds.commandId) &&
      // Limits are account-wide: resume one thread per instance per sweep.
      !resumedInstances.has(instanceId)
    ) {
      resumedInstances.add(instanceId);
      actions.push({
        kind: "resume",
        threadId: thread.id,
        command: buildThreadContinuationTurnStart(thread, {
          ...resumeIds,
          text: USAGE_LIMIT_RESUME_MESSAGE,
          createdAt: new Date(input.nowMs).toISOString(),
          guards: { usageLimitResumeGuard: { limitId: limit.limitId, origin: "auto" } },
        }),
      });
    }
  }
  return actions;
}

/**
 * How long until another sweep can change anything, after one ran at `nowMs`: the earliest reset
 * (plus the resume grace) or snooze end among the limited threads, `ACTIVE_SWEEP_MS` while one
 * waits on something only polling sees (a running turn, a pending request, an unavailable
 * provider, a retry), and null when nothing is due by time (a new limit or a settings change
 * wakes the loop).
 */
export function nextUsageLimitSweepDelayMs(input: {
  readonly candidates: ReadonlyArray<UsageLimitRecoveryCandidate>;
  readonly settings: Pick<ServerSettings, "autoResumeLimitedThreads" | "handOffLimitedThreads">;
  /** The registry's instances: a handoff is only waited for where the driver has another one. */
  readonly providers: ReadonlyArray<Pick<ServerProvider, "driver" | "instanceId" | "enabled">>;
  readonly enabledInstanceIds: ReadonlySet<ProviderInstanceId>;
  readonly retrying: boolean;
  readonly nowMs: number;
}): number | null {
  let delay: number | null = input.retrying ? ACTIVE_SWEEP_MS : null;
  const consider = (ms: number) => {
    const bounded = Math.max(1_000, ms);
    delay = delay === null ? bounded : Math.min(delay, bounded);
  };
  for (const { thread, delegatedReturnTerminal } of input.candidates) {
    const limit = applicableUsageLimit(thread);
    if (limit === null || delegatedReturnTerminal) continue;
    // A handoff still possible soon: once the thread is idle, or another account is ready.
    const handoffBlocker = usageLimitHandoffBlocker({
      thread,
      nodeSetting: input.settings.handOffLimitedThreads,
      nowMs: input.nowMs,
    });
    const hasOtherAccount = input.providers.some(
      (provider) =>
        provider.enabled &&
        provider.driver === limit.provider &&
        provider.instanceId !== limit.providerInstanceId,
    );
    if (
      hasOtherAccount &&
      (handoffBlocker === null || handoffBlocker === "busy" || handoffBlocker === "pending-request")
    ) {
      consider(
        Math.min(
          ACTIVE_SWEEP_MS,
          Date.parse(limit.limitedAt) + USAGE_LIMIT_HANDOFF_WINDOW_MS - input.nowMs,
        ),
      );
    }
    const blocker = usageLimitAutoResumeBlocker({
      thread,
      nodeSetting: input.settings.autoResumeLimitedThreads,
      nowMs: input.nowMs,
    });
    const resetMs = limit.resetAt === null ? Number.NaN : Date.parse(limit.resetAt);
    if (blocker === "before-reset" && Number.isFinite(resetMs)) {
      consider(resetMs + USAGE_LIMIT_RESUME_GRACE_MS - input.nowMs);
    } else if (blocker === "snoozed" && thread.snoozedUntil) {
      consider(Date.parse(thread.snoozedUntil) - input.nowMs);
    } else if (
      blocker === "busy" ||
      blocker === "pending-request" ||
      (blocker === null && !input.enabledInstanceIds.has(limit.providerInstanceId))
    ) {
      consider(ACTIVE_SWEEP_MS);
    }
  }
  return delay;
}

/** `E` is the union of the storage and dispatch errors the sweep may hit. */
export interface UsageLimitRecoveryDeps<E> {
  readonly listLimitedThreadIds: () => Effect.Effect<ReadonlyArray<ThreadId>, E>;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, E>;
  /** The delegated-return status for a child thread, if it has a return record. */
  readonly getDelegatedReturnStatus: (threadId: ThreadId) => Effect.Effect<string | undefined, E>;
  readonly getSettings: Effect.Effect<UsageLimitRecoverySettings, E>;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>, E>;
  readonly refreshInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>, E>;
  /** Client commands (snooze, resume, handoff) go through normal command application. */
  readonly apply: (
    command: ClientOrchestrationCommand,
  ) => Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError>;
  /** The reset fill is internal-only, so it goes to the engine directly. */
  readonly dispatchInternal: (
    command: OrchestrationCommand,
  ) => Effect.Effect<{ readonly sequence: number }, E>;
}

export const makeUsageLimitRecovery = <E>(deps: UsageLimitRecoveryDeps<E>) =>
  Effect.sync((): UsageLimitRecoveryShape => {
    const attempted = new Set<string>();
    const transientFailures = new Map<string, number>();

    /** Instance id → until when it is out of usage, as this process saw limits. */
    const limitedUntil = new Map<string, number>();

    const settleApply = (
      action: Extract<UsageLimitRecoveryAction, { kind: "snooze" | "resume" | "handoff" }>,
    ) =>
      Effect.gen(function* () {
        const commandId = action.command.commandId;
        const exit = yield* Effect.exit(deps.apply(action.command));
        if (Exit.isSuccess(exit)) {
          attempted.add(commandId);
          transientFailures.delete(commandId);
          return;
        }
        if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
        const error = Cause.findErrorOption(exit.cause);
        if (Option.isSome(error) && isSettledDispatchRejection(error.value)) {
          attempted.add(commandId);
          transientFailures.delete(commandId);
          yield* Effect.logInfo("usage-limit recovery action rejected", {
            kind: action.kind,
            threadId: action.threadId,
            commandId,
            reason: error.value.message,
          });
          return;
        }
        const failures = (transientFailures.get(commandId) ?? 0) + 1;
        if (failures >= MAX_TRANSIENT_ATTEMPTS) {
          attempted.add(commandId);
          transientFailures.delete(commandId);
          yield* Effect.logWarning("usage-limit recovery action gave up", {
            kind: action.kind,
            threadId: action.threadId,
            commandId,
            cause: Cause.pretty(exit.cause),
          });
          return;
        }
        transientFailures.set(commandId, failures);
      });

    const fillReset = (limit: ThreadUsageLimit, threadId: ThreadId, nowMs: number) =>
      Effect.gen(function* () {
        const commandId = usageLimitResetFillCommandId(limit.limitId);
        // One probe per limit per process, whatever it finds.
        attempted.add(commandId);
        const providers = yield* deps.refreshInstance(limit.providerInstanceId);
        // A known reset needs no fill: the read only refreshed the usage snapshot.
        if (limit.resetAt !== null) return;
        const snapshot = providers.find(
          (provider) => provider.instanceId === limit.providerInstanceId,
        );
        const state = usageLimitStateFromServerRateLimits(snapshot?.rateLimits, nowMs);
        if (
          !state.exhausted ||
          state.resetAt === null ||
          Date.parse(state.resetAt) <= Date.parse(limit.limitedAt)
        ) {
          return;
        }
        yield* deps.dispatchInternal({
          type: "thread.usage-limit.record",
          commandId,
          threadId,
          limitId: limit.limitId,
          provider: limit.provider,
          providerInstanceId: limit.providerInstanceId,
          turnId: limit.turnId,
          message: limit.message,
          resetAt: state.resetAt,
          createdAt: new Date(nowMs).toISOString(),
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logDebug("usage-limit reset lookup failed", {
                threadId,
                limitId: limit.limitId,
                cause: Cause.pretty(cause),
              }),
        ),
      );

    const runSweep = Effect.gen(function* () {
      const threadIds = yield* deps.listLimitedThreadIds();
      if (threadIds.length === 0) return null;
      const nowMs = yield* Clock.currentTimeMillis;
      const settings = yield* deps.getSettings;
      const providers = yield* deps.getProviders;
      const enabledInstanceIds = new Set(
        providers
          .filter((provider) => provider.enabled && isProviderAvailable(provider))
          .map((provider) => provider.instanceId),
      );
      const candidates: UsageLimitRecoveryCandidate[] = [];
      for (const threadId of threadIds) {
        const shell = yield* deps.getThreadShell(threadId);
        if (Option.isNone(shell)) continue;
        const returnStatus = yield* deps.getDelegatedReturnStatus(threadId);
        candidates.push({
          thread: shell.value,
          delegatedReturnTerminal:
            returnStatus !== undefined && !isPendingCompletionReturn({ status: returnStatus }),
        });
      }
      for (const [instanceId, untilMs] of usageLimitedInstances(candidates, nowMs)) {
        limitedUntil.set(instanceId, Math.max(limitedUntil.get(instanceId) ?? 0, untilMs));
      }
      for (const [instanceId, untilMs] of limitedUntil) {
        if (untilMs <= nowMs) limitedUntil.delete(instanceId);
      }
      const actions = planUsageLimitRecovery({
        candidates,
        settings,
        enabledInstanceIds,
        providers,
        limitedInstanceIds: new Set(limitedUntil.keys()),
        attempted,
        nowMs,
      });
      for (const action of actions) {
        if (action.kind === "fill-reset") {
          yield* fillReset(action.limit, action.threadId, nowMs);
        } else {
          yield* settleApply(action);
        }
      }
      // A handoff, resume or snooze this sweep dispatched changes the thread: look again soon.
      return actions.some((action) => action.kind !== "fill-reset")
        ? ACTIVE_SWEEP_MS
        : nextUsageLimitSweepDelayMs({
            candidates,
            settings,
            providers,
            enabledInstanceIds,
            retrying: transientFailures.size > 0,
            nowMs,
          });
    });

    const sweep: UsageLimitRecoveryShape["sweep"] = () =>
      runSweep.pipe(
        // A defect must never end the loop; only interruption stops it.
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("usage-limit recovery sweep failed; retrying", {
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(ACTIVE_SWEEP_MS)),
        ),
      );

    return { sweep };
  });

type UsageLimitRecoveryLiveError =
  | ProjectionRepositoryError
  | PersistenceSqlError
  | ServerSettingsError
  | OrchestrationDispatchError;

const makeUsageLimitRecoveryLive = Effect.gen(function* () {
  const threads = yield* ProjectionThreadRepository;
  const snapshots = yield* ProjectionSnapshotQuery;
  const completionReturns = yield* CompletionReturnRepository;
  const settings = yield* ServerSettingsService;
  const registry = yield* ProviderRegistry;
  const application = yield* OrchestrationCommandApplication;
  const engine = yield* OrchestrationEngineService;
  return yield* makeUsageLimitRecovery<UsageLimitRecoveryLiveError>({
    listLimitedThreadIds: () => threads.listUsageLimitedThreadIds(),
    getThreadShell: (threadId) => snapshots.getThreadShellById(threadId),
    getDelegatedReturnStatus: (threadId) =>
      completionReturns.get(threadId).pipe(Effect.map((record) => record?.status)),
    getSettings: settings.getSettings.pipe(
      Effect.map(({ autoResumeLimitedThreads, snoozeLimitedThreads, handOffLimitedThreads }) => ({
        autoResumeLimitedThreads,
        snoozeLimitedThreads,
        handOffLimitedThreads,
      })),
    ),
    getProviders: registry.getProviders,
    refreshInstance: (instanceId) => registry.refreshInstance(instanceId),
    apply: (command) => application.apply(command),
    dispatchInternal: (command) => engine.dispatch(command),
  });
});

export const UsageLimitRecoveryLive = Layer.effect(
  UsageLimitRecovery,
  Effect.gen(function* () {
    const recovery = yield* makeUsageLimitRecoveryLive;
    const startup = yield* ServerRuntimeStartup;
    const engine = yield* OrchestrationEngineService;
    const settings = yield* ServerSettingsService;
    // A new limit or a settings change (auto-resume, snoozing) wakes the loop at once.
    const wake = yield* Queue.sliding<void>(1);
    const signal = Queue.offer(wake, undefined).pipe(Effect.asVoid);
    yield* Effect.forkScoped(
      engine.streamDomainEvents.pipe(
        Stream.filter((event) => event.type === "thread.usage-limit-set"),
        Stream.runForEach(() => signal),
      ),
    );
    yield* Effect.forkScoped(settings.streamChanges.pipe(Stream.runForEach(() => signal)));
    // Sleeps until the next sweep can change something (`nextUsageLimitSweepDelayMs`).
    const loop = Effect.forever(
      Effect.gen(function* () {
        const delayMs = yield* recovery.sweep();
        yield* Effect.raceFirst(
          Effect.sleep(Duration.millis(Math.min(delayMs ?? IDLE_SWEEP_MS, IDLE_SWEEP_MS))),
          Queue.take(wake),
        );
      }),
    );
    yield* Effect.forkScoped(
      startup.awaitCommandReady.pipe(
        Effect.andThen(loop),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("usage-limit recovery did not start", {
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    );
    return recovery;
  }),
);
