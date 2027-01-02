import { stat } from "node:fs/promises";

import {
  DEFAULT_AGENT_TOKEN_MODE,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderSession,
  type ProviderSessionPrewarmInput,
  type ProviderSessionPrewarmResult,
  type RuntimeSessionId,
  type ThreadId,
} from "@ryco/contracts";
import { isProviderKnownUnusable } from "@ryco/shared/providerCapabilities";
import { effectiveTokenMode, tokenSavingOn } from "@ryco/shared/tokenSaving";
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";

import { AgentControlSessionRegistry } from "../../agentControl/Services/AgentControlSessionRegistry.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { computerTurnPlan } from "../../computer/computerTurnLifecycle.ts";
import { ProviderSessionHolds } from "../../provider/ProviderSessionHolds.ts";
import {
  NO_SESSION_AGENT_TOOLS,
  sessionAgentToolsForStart,
} from "../../agentTools/sessionAgentToolsOnDemand.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { findThreadSession } from "../../provider/threadSessionLookup.ts";
import { agentControlRestartDue } from "../agentControlRestart.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  ProviderSessionPrewarm,
  type ProviderSessionPrewarmShape,
} from "../Services/ProviderSessionPrewarm.ts";
import {
  projectStartSystemPrompt,
  type ThreadProviderStart,
  threadProviderStartInput,
  threadProviderStartKey,
  threadSessionRole,
} from "../threadProviderStart.ts";

export interface ProviderSessionPrewarmOptions {
  /**
   * How long an unclaimed prewarmed session lives after its last prewarm request (default
   * 2 minutes). A repeat of the same request (the composer renews while the user types) restarts it.
   */
  readonly idleTimeout?: Duration.Input;
  /**
   * How long a released session lives (default 3 seconds): a send already on its way when the
   * user left the thread still adopts it, and coming back with the same settings keeps it.
   */
  readonly releaseGrace?: Duration.Input;
  /** Prewarmed sessions per provider instance (default 2). */
  readonly perInstanceLimit?: number;
  /** Prewarmed sessions overall (default 4). */
  readonly totalLimit?: number;
}

interface Entry {
  readonly threadId: ThreadId;
  readonly key: string;
  readonly start: ThreadProviderStart;
  readonly startedAtMs: number;
  /**
   * The start opened a brand-new native conversation (no cursor to resume). A provider may keep
   * nothing durable for one that never ran a turn (Codex writes its rollout with the first turn),
   * so an unclaimed stop must drop the cursor the start persisted, or the next start resumes a
   * conversation that does not exist.
   */
  readonly opensNativeConversation: boolean;
  /** The started session, or undefined when the start failed. */
  readonly session: Deferred.Deferred<ProviderSession | undefined>;
  ready: ProviderSession | undefined;
  /** The client gave it up (`release`): it lives only for the release grace. */
  released: boolean;
  /**
   * Bumped by every deadline change and by `take`: an expiry sleeper retires the entry only
   * while its generation is current, so a renewal or release racing an older sleeper is safe.
   */
  deadlineGeneration: number;
  expiry: Fiber.Fiber<void> | undefined;
  /** Ends the reaper hold on the started runtime (set while the pool holds it). */
  unhold: Effect.Effect<void> | undefined;
}

const skipped = (reason: string): ProviderSessionPrewarmResult => ({ status: "skipped", reason });

const directoryExists = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      (entry) => entry.isDirectory(),
      () => false,
    ),
  );

export const makeProviderSessionPrewarm = Effect.fnUntraced(function* (
  options?: ProviderSessionPrewarmOptions,
) {
  const providerService = yield* ProviderService;
  const snapshots = yield* ProjectionSnapshotQuery;
  // Optional: without provider snapshots, any enabled instance is prewarmed.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry);
  // Optional: without it a prewarmed session is never set aside for Agent Control.
  const agentControlRegistry = yield* Effect.serviceOption(AgentControlSessionRegistry);
  // Optional: without it the idle reaper may stop a prewarmed session it finds idle.
  const sessionHolds = yield* Effect.serviceOption(ProviderSessionHolds);
  // Optional: without it a prewarmed session gets no MCP servers or skill switches.
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const scope = yield* Effect.scope;
  const idleTimeout = Duration.fromInputUnsafe(options?.idleTimeout ?? Duration.minutes(2));
  const releaseGrace = Duration.fromInputUnsafe(options?.releaseGrace ?? Duration.seconds(3));
  const perInstanceLimit = Math.max(1, options?.perInstanceLimit ?? 2);
  const totalLimit = Math.max(1, options?.totalLimit ?? 4);
  const entries = new Map<ThreadId, Entry>();

  /**
   * Removes `entry` when it is still current; the caller then owns its runtime and must run the
   * returned cleanup (it ends the expiry sleeper and the reaper hold).
   */
  const take = (entry: Entry): Effect.Effect<void> | undefined => {
    if (entries.get(entry.threadId) !== entry) return undefined;
    entries.delete(entry.threadId);
    entry.deadlineGeneration += 1;
    const expiry = entry.expiry;
    const unhold = entry.unhold;
    entry.expiry = undefined;
    entry.unhold = undefined;
    return (expiry ? Fiber.interrupt(expiry) : Effect.void).pipe(
      Effect.andThen(unhold ?? Effect.void),
    );
  };

  type StartedSession = ProviderSession & {
    readonly providerInstanceId: ProviderInstanceId;
    readonly runtimeSessionId: RuntimeSessionId;
  };
  const isStarted = (session: ProviderSession | undefined): session is StartedSession =>
    session?.runtimeSessionId !== undefined && session.providerInstanceId !== undefined;
  const bindingOf = (session: StartedSession) => ({
    threadId: session.threadId,
    provider: session.provider,
    providerInstanceId: session.providerInstanceId,
    runtimeSessionId: session.runtimeSessionId,
  });

  /**
   * Clears the resume cursor a start persisted for a conversation the provider never kept, but
   * only while the binding is still that runtime's: a successor's binding is left alone.
   */
  const discardNativeConversation = (session: StartedSession, reason: string) =>
    providerService.retireSessionBinding(bindingOf(session)).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning("provider.session.prewarm.discard-failed", {
          threadId: session.threadId,
          reason,
          cause: Cause.pretty(cause),
        }),
      ),
    );

  /** Stops exactly the runtime an entry started (never a successor bound since). */
  const stopRuntime = (
    session: ProviderSession | undefined,
    reason: string,
    discardConversation: boolean,
  ) => {
    if (!isStarted(session)) return Effect.void;
    // The cursor goes first. Each step takes the thread's start lock on its own, so a send
    // landing between them then starts fresh instead of resuming what this runtime never kept.
    return (discardConversation ? discardNativeConversation(session, reason) : Effect.void).pipe(
      Effect.andThen(
        providerService.stopSessionBinding(bindingOf(session)).pipe(
          Effect.tap((result) =>
            Effect.logDebug("provider.session.prewarm.stopped", {
              threadId: session.threadId,
              reason,
              result,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.session.prewarm.stop-failed", {
              threadId: session.threadId,
              reason,
              cause: Cause.pretty(cause),
            }),
          ),
        ),
      ),
    );
  };

  const retire = (entry: Entry, reason: string) =>
    Effect.suspend(() => {
      const cleanup = take(entry);
      if (!cleanup) return Effect.void;
      return cleanup.pipe(
        Effect.andThen(Deferred.await(entry.session)),
        Effect.flatMap((session) => stopRuntime(session, reason, entry.opensNativeConversation)),
      );
    });

  /**
   * Makes room under the limits by retiring ready entries, released ones first, then the oldest;
   * false when none can go.
   */
  const makeRoom = Effect.fnUntraced(function* (start: ThreadProviderStart) {
    const ready = () =>
      [...entries.values()]
        .filter((entry) => entry.ready !== undefined)
        .toSorted(
          (left, right) =>
            Number(right.released) - Number(left.released) || left.startedAtMs - right.startedAtMs,
        );
    const onInstance = () =>
      [...entries.values()].filter(
        (entry) => entry.start.providerInstanceId === start.providerInstanceId,
      ).length;
    while (onInstance() >= perInstanceLimit) {
      const victim = ready().find(
        (entry) => entry.start.providerInstanceId === start.providerInstanceId,
      );
      if (!victim) return false;
      yield* retire(victim, "pool-limit");
    }
    while (entries.size >= totalLimit) {
      const victim = ready()[0];
      if (!victim) return false;
      yield* retire(victim, "pool-limit");
    }
    return true;
  });

  /** The start the thread's next send would make, or why there is nothing to prewarm. */
  const resolveStart = Effect.fnUntraced(function* (input: ProviderSessionPrewarmInput) {
    const thread = Option.getOrUndefined(yield* snapshots.getThreadShellById(input.threadId));
    if (thread?.archivedAt) return "archived thread";
    // A turn runs (or its session is starting for it): that turn owns the thread's session.
    if (thread?.session?.activeTurnId != null || thread?.session?.status === "starting") {
      return "already-running";
    }
    if (thread) {
      const live = yield* findThreadSession(providerService, thread.id);
      if (thread.session !== null && thread.session.status !== "stopped" && live) {
        return "already-running";
      }
    }
    const projectId = thread?.projectId ?? input.projectId;
    if (projectId === undefined) return "unknown thread";
    const project = Option.getOrUndefined(yield* snapshots.getProjectShellById(projectId));
    if (!project) return "unknown project";
    const modelSelection =
      input.modelSelection ?? thread?.modelSelection ?? project.defaultModelSelection ?? undefined;
    const runtimeMode = input.runtimeMode ?? thread?.runtimeMode;
    if (!modelSelection || !runtimeMode) return "no model or runtime mode";
    const cwd = thread
      ? resolveThreadWorkspaceCwd({ thread, projects: [project] })
      : project.workspaceRoot;
    if (!cwd || !(yield* directoryExists(cwd))) return "working directory unavailable";
    const info = yield* providerService
      .getInstanceInfo(modelSelection.instanceId)
      .pipe(Effect.option);
    if (Option.isNone(info) || !info.value.enabled) return "provider instance unavailable";
    // The cached snapshot only: a signed-out or failing provider would just retry its errors.
    if (Option.isSome(providerRegistry)) {
      const snapshot = (yield* providerRegistry.value.getProviders).find(
        (provider) => provider.instanceId === modelSelection.instanceId,
      );
      if (snapshot && isProviderKnownUnusable(snapshot)) return "provider not ready";
    }
    const driverKind = info.value.driverKind;
    if (!Schema.is(ProviderDriverKind)(driverKind)) return "unknown provider driver";
    // A resume elsewhere (another instance, a moved directory) is the turn start's decision.
    const target = providerService.readResumeTarget
      ? Option.getOrUndefined(yield* providerService.readResumeTarget(input.threadId))
      : undefined;
    if (
      target !== undefined &&
      (target.providerInstanceId !== modelSelection.instanceId ||
        (target.cwd !== undefined && target.cwd !== cwd))
    ) {
      return "resume target differs";
    }
    let agentTools = NO_SESSION_AGENT_TOOLS;
    const storedTokenMode = input.tokenMode ?? thread?.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE;
    let tokenMode = storedTokenMode;
    let tokenSaving = true;
    if (Option.isSome(serverSettings)) {
      const settings = yield* serverSettings.value.getSettings.pipe(Effect.option);
      if (Option.isNone(settings)) return "settings unavailable";
      tokenSaving = tokenSavingOn(settings.value);
      tokenMode = effectiveTokenMode(settings.value, storedTokenMode);
      agentTools = yield* sessionAgentToolsForStart({
        settings: settings.value,
        threadId: input.threadId,
        projectId,
        toolOverrides: thread ? thread.toolOverrides : input.toolOverrides,
        driver: driverKind,
      });
    }
    const start: ThreadProviderStart = {
      threadId: input.threadId,
      provider: driverKind,
      providerInstanceId: modelSelection.instanceId,
      cwd,
      modelSelection,
      runtimeMode,
      role: threadSessionRole(project, input.threadId),
      tokenMode,
      tokenSaving,
      customSystemPrompt: projectStartSystemPrompt(project),
      computerTurn: computerTurnPlan(input.threadId) !== undefined,
      computerInstructions: computerTurnPlan(input.threadId)?.instructions,
      agentTools: agentTools.tools,
      agentToolsKey: agentTools.key,
    };
    return { start, opensNativeConversation: target?.hasResumeCursor !== true };
  });

  /**
   * (Re)starts the entry's deadline: the idle timeout, or the release grace once released. Only
   * for a ready entry that is still current; one still starting gets its deadline when it is.
   */
  const scheduleExpiry = (entry: Entry) =>
    Effect.suspend(() => {
      if (entries.get(entry.threadId) !== entry || entry.ready === undefined) return Effect.void;
      entry.deadlineGeneration += 1;
      const generation = entry.deadlineGeneration;
      const previous = entry.expiry;
      entry.expiry = undefined;
      const reason = entry.released ? "released" : "idle";
      return (previous ? Fiber.interrupt(previous) : Effect.void).pipe(
        Effect.andThen(
          Effect.sleep(entry.released ? releaseGrace : idleTimeout).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                // Renewed, released or taken since: a newer deadline (or the owner) decides.
                if (entry.deadlineGeneration !== generation) return Effect.void;
                // The expiry retires the entry itself: it must not interrupt its own fiber.
                entry.expiry = undefined;
                return retire(entry, reason);
              }),
            ),
            Effect.forkIn(scope),
          ),
        ),
        Effect.tap((fiber) =>
          Effect.sync(() => {
            if (entry.deadlineGeneration === generation) entry.expiry = fiber;
          }),
        ),
        Effect.asVoid,
      );
    });

  /** Keeps the idle reaper off the runtime while the pool owns it. */
  const holdRuntime = (entry: Entry, session: ProviderSession) =>
    Effect.gen(function* () {
      if (Option.isNone(sessionHolds) || session.runtimeSessionId === undefined) return;
      const unhold = yield* sessionHolds.value.hold({
        threadId: entry.threadId,
        runtimeSessionId: session.runtimeSessionId,
      });
      if (entries.get(entry.threadId) === entry) entry.unhold = unhold;
      else yield* unhold;
    });

  const prewarm: ProviderSessionPrewarmShape["prewarm"] = (input) =>
    Effect.gen(function* () {
      const resolved = yield* resolveStart(input);
      if (resolved === "already-running") return { status: "already-running" } as const;
      if (typeof resolved === "string") return skipped(resolved);
      const { start } = resolved;
      const key = threadProviderStartKey(start);
      const existing = entries.get(input.threadId);
      if (existing?.key === key) {
        // The composer asks again while the user types: the session is still wanted.
        existing.released = false;
        yield* scheduleExpiry(existing);
        return { status: "pending" } as const;
      }
      // The cursor `resolveStart` saw may be the one the entry being replaced persisted; retiring
      // that entry drops it, so the replacement opens a new conversation just the same.
      const opensNativeConversation =
        resolved.opensNativeConversation || existing?.opensNativeConversation === true;
      if (existing) yield* retire(existing, "replaced");
      if (!(yield* makeRoom(start))) return skipped("prewarm pool full");
      const entry: Entry = {
        threadId: input.threadId,
        key,
        start,
        startedAtMs: Date.now(),
        opensNativeConversation,
        session: yield* Deferred.make<ProviderSession | undefined>(),
        ready: undefined,
        released: false,
        deadlineGeneration: 0,
        expiry: undefined,
        unhold: undefined,
      };
      entries.set(input.threadId, entry);
      yield* providerService
        .startSession(input.threadId, threadProviderStartInput(start), { speculative: true })
        .pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              if (Exit.isFailure(exit)) {
                yield* take(entry) ?? Effect.void;
                yield* Effect.logDebug("provider.session.prewarm.start-failed", {
                  threadId: input.threadId,
                  cause: Cause.pretty(exit.cause),
                });
                yield* Deferred.succeed(entry.session, undefined);
                return;
              }
              entry.ready = exit.value;
              // Retired or claimed while it started: whoever took it owns the runtime now.
              if (entries.get(entry.threadId) === entry) {
                yield* holdRuntime(entry, exit.value);
                yield* scheduleExpiry(entry);
              }
              yield* Deferred.succeed(entry.session, exit.value);
            }),
          ),
          Effect.onInterrupt(() => Deferred.succeed(entry.session, undefined)),
          Effect.forkIn(scope),
        );
      yield* Effect.logDebug("provider.session.prewarm.started", {
        threadId: input.threadId,
        providerInstanceId: start.providerInstanceId,
      });
      return { status: "started" } as const;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("provider.session.prewarm.failed", {
              threadId: input.threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(skipped("prewarm failed"))),
      ),
    );

  const claim: ProviderSessionPrewarmShape["claim"] = (start) =>
    Effect.gen(function* () {
      const entry = entries.get(start.threadId);
      const cleanup = entry ? take(entry) : undefined;
      if (!entry || !cleanup) return undefined;
      yield* cleanup;
      // From here the turn start owns the runtime: a cancelled claim must not leave it running.
      const session = yield* Deferred.await(entry.session).pipe(
        Effect.onInterrupt(() =>
          Deferred.await(entry.session).pipe(
            Effect.flatMap((started) =>
              stopRuntime(started, "claim-cancelled", entry.opensNativeConversation),
            ),
          ),
        ),
      );
      if (!session) return undefined;
      if (threadProviderStartKey(start) !== entry.key) {
        yield* stopRuntime(session, "mismatch", entry.opensNativeConversation);
        return undefined;
      }
      // Prewarmed while Agent Control was off, and it is on now: the turn starts a session
      // that has it instead of restarting this one before its first turn.
      if (
        yield* agentControlRestartDue({
          registry: agentControlRegistry,
          providerService,
          session,
        })
      ) {
        yield* stopRuntime(session, "agent-control", entry.opensNativeConversation);
        return undefined;
      }
      const live = yield* findThreadSession(providerService, start.threadId);
      if (live === undefined || live.runtimeSessionId !== session.runtimeSessionId) {
        return undefined;
      }
      yield* Effect.logDebug("provider.session.prewarm.claimed", {
        threadId: start.threadId,
        warmMs: Date.now() - entry.startedAtMs,
      });
      return live;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("provider.session.prewarm.claim-failed", {
              threadId: start.threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(undefined)),
      ),
    );

  const release: ProviderSessionPrewarmShape["release"] = (input) =>
    Effect.gen(function* () {
      const entry = entries.get(input.threadId);
      if (!entry) return { status: "none" } as const;
      if (!entry.released) {
        entry.released = true;
        yield* scheduleExpiry(entry);
        yield* Effect.logDebug("provider.session.prewarm.released", {
          threadId: input.threadId,
          ready: entry.ready !== undefined,
        });
      }
      return { status: "released" } as const;
    });

  // A shutdown stops every runtime (the adapters do), but a cursor a prewarm persisted for a
  // conversation the provider never kept would make the first send after the restart try to
  // resume it: drop those, bounded so a slow store never holds the shutdown.
  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      [...entries.values()],
      (entry) => {
        const session = entry.ready;
        const cleanup = take(entry);
        if (cleanup === undefined) return Effect.void;
        return entry.opensNativeConversation && isStarted(session)
          ? cleanup.pipe(Effect.andThen(discardNativeConversation(session, "shutdown")))
          : cleanup;
      },
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.timeoutOption(Duration.seconds(2)), Effect.asVoid),
  );

  return { prewarm, claim, release } satisfies ProviderSessionPrewarmShape;
});

export const makeProviderSessionPrewarmLayer = (options?: ProviderSessionPrewarmOptions) =>
  Layer.effect(ProviderSessionPrewarm, makeProviderSessionPrewarm(options));

export const ProviderSessionPrewarmLive = makeProviderSessionPrewarmLayer();
