/**
 * ProviderService - Service interface for provider sessions, turns, and checkpoints.
 *
 * Acts as the cross-provider facade used by transports (WebSocket/RPC). It
 * resolves provider adapters through `ProviderAdapterRegistry`, routes
 * session-scoped calls via `ProviderSessionDirectory`, and exposes one unified
 * provider event stream to callers.
 *
 * Uses Effect `Context.Service` for dependency injection and returns typed
 * domain errors for validation, session, codex, and checkpoint workflows.
 *
 * @module ProviderService
 */
import type {
  ProviderInterruptTurnInput,
  ProviderInstanceId,
  ProviderProjectCommands,
  ProviderRespondToRequestInput,
  ProviderRespondToUserInputInput,
  ProviderRuntimeEvent,
  ThreadGoal,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionRole,
  ProviderSessionStartInput,
  ProviderSteerTurnInput,
  RuntimeSessionId,
  ProviderStopBackgroundTaskInput,
  ProviderMessageBackgroundTaskInput,
  ProviderStopSessionInput,
  ThreadId,
  TurnId,
  ProviderTurnStartResult,
  ProviderTurnSteerResult,
} from "@ryco/contracts";
import { Context } from "effect";
import type { Effect, Option, Stream } from "effect";

import type { HeldStoragePathUseLease } from "../../storage/lifecycle.ts";
import type { ProviderServiceError, ProviderTaskEndedError } from "../Errors.ts";
import type { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type {
  ProviderAdapterCapabilities,
  ProviderMcpAppRequestInput,
  ProviderThreadHistory,
} from "./ProviderAdapter.ts";
import type { ProviderInstanceRoutingInfo } from "./ProviderAdapterRegistry.ts";
import type { ProviderRuntimeBinding } from "./ProviderSessionDirectory.ts";

export type ProviderFreshSessionStartInput = Omit<
  ProviderSessionStartInput,
  "runtimeSessionId" | "resumeCursor" | "resumePolicy"
> & {
  readonly runtimeSessionId: RuntimeSessionId;
};

export interface ProviderFreshSessionStartResult {
  readonly session: ProviderSession;
  readonly previousBinding?: ProviderRuntimeBinding;
}

export type ProviderSessionBindingStopResult = "stopped" | "not-found" | "timed-out";

/** Payload-free runtime event metadata retained only in a small in-memory ring. */
export interface ProviderRuntimeEventSummary {
  readonly eventId: ProviderRuntimeEvent["eventId"];
  readonly type: ProviderRuntimeEvent["type"];
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly turnId: ProviderRuntimeEvent["turnId"] | null;
  readonly occurredAt: string;
}

/** What a compatible (non-fresh) start of a thread would resume, from its persisted binding. */
export interface ProviderResumeTarget {
  readonly providerInstanceId: ProviderInstanceId;
  /** The directory the native conversation last ran in, when recorded. */
  readonly cwd?: string;
  readonly hasResumeCursor: boolean;
}

/** Where the thread runs now, for {@link ProviderServiceShape.readThreadHistory}. */
export interface ProviderThreadHistoryReadInput {
  /** The thread's current working directory: its worktree, else its project's root. */
  readonly cwd?: string;
}

/** The last time a live runtime showed any activity, by `Clock` milliseconds. */
export interface ProviderRuntimeActivity {
  readonly threadId: ThreadId;
  readonly runtimeSessionId: RuntimeSessionId;
  readonly lastActivityAtMs: number;
}

/**
 * ProviderServiceShape - Service API for provider session and turn orchestration.
 */
/** In-process start options that are not part of the start input schema. */
export interface ProviderSessionStartOptions {
  /**
   * A path use lease the caller holds for the whole start. When it covers the start's cwd the
   * start retains it instead of acquiring its own (no second realpath and admission query).
   */
  readonly heldPathLease?: HeldStoragePathUseLease;
  /**
   * A start nobody asked a turn of yet (the session prewarm). Checked under the thread's start
   * lock: when the thread has a live runtime by then (a turn's start that took the lock first),
   * the start fails instead of replacing it.
   */
  readonly speculative?: boolean;
}

export interface ProviderServiceShape {
  /**
   * Delete what a provider itself keeps of a conversation that no session runs any more, for a
   * temporary chat that is gone. A provider that cannot delete keeps its copy.
   */
  readonly deleteConversation?: (input: {
    readonly instanceId: ProviderInstanceId;
    readonly resumeCursor: unknown;
    readonly cwd?: string;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Read-only history recovery, stamped with the binding that authorized the read.
   *
   * A move (a chat turned into a project, a relocated worktree) leaves the binding's recorded
   * directory behind until the next start, and that folder may be gone. A conversation that
   * survives the move (`resumeSurvivesCwdChange`) is read in `input.cwd`, where the next start
   * resumes it; any other still lives in the recorded directory. The binding is never rewritten:
   * cwd-relocation detection (`readResumeTarget`) compares the recorded directory to the new one.
   */
  readonly readThreadHistory?: (
    threadId: ThreadId,
    input?: ProviderThreadHistoryReadInput,
  ) => Effect.Effect<
    Option.Option<{
      readonly binding: ProviderRuntimeBinding;
      readonly history: ProviderThreadHistory;
    }>,
    ProviderServiceError
  >;
  /**
   * The skills and slash commands `instanceId` offers in `cwd`, read without a session and
   * kept for five minutes (stale-while-revalidate). Empty when the instance cannot list per
   * directory or its first read fails; a failed refresh keeps serving the last good list, and
   * a failure is never cached. A list a running session in `cwd` pushed is served instead,
   * uncached. Optional so existing test doubles stay valid.
   */
  readonly readProjectCommands?: (
    instanceId: ProviderInstanceId,
    cwd: string,
  ) => Effect.Effect<ProviderProjectCommands>;

  /**
   * Start a provider session.
   */
  readonly startSession: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
    options?: ProviderSessionStartOptions,
  ) => Effect.Effect<ProviderSession, ProviderServiceError>;

  /** Start a fresh epoch and return the exact prior binding as a rollback token. */
  readonly startFreshSession: (
    threadId: ThreadId,
    input: ProviderFreshSessionStartInput,
  ) => Effect.Effect<ProviderFreshSessionStartResult, ProviderServiceError>;

  /**
   * The persisted binding's resume target, read without starting, recovering or
   * routing a runtime. None when the thread has no binding with an instance id.
   */
  readonly readResumeTarget?: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProviderResumeTarget>, ProviderServiceError>;

  /** Resolve only the adapter session matching the authoritative persisted binding. */
  readonly getSession: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProviderSession>, ProviderServiceError>;

  /** Restore a prior binding only while its exact instance/runtime is still live. */
  readonly restoreSessionBinding: (
    binding: ProviderRuntimeBinding,
  ) => Effect.Effect<boolean, ProviderServiceError>;

  /**
   * Retire an exact failed target epoch if it is still authoritative, clearing its
   * provider-native resume state. When it replaced a binding on its own instance (a
   * fresh start stops that runtime first), that binding is put back, stopped, with its
   * resume cursor and working directory: the conversation stays resumable without
   * reviving its runtime.
   */
  readonly retireSessionBinding: (
    binding: ProviderRuntimeBinding,
  ) => Effect.Effect<boolean, ProviderServiceError>;

  /** Stop one exact binding with a bounded deadline and queue timed-out cleanup. */
  readonly stopSessionBinding: (
    binding: ProviderRuntimeBinding,
  ) => Effect.Effect<ProviderSessionBindingStopResult, ProviderServiceError>;

  /** In-memory stale bindings awaiting a later bounded reaper retry. */
  readonly listStaleSessionBindings: () => Effect.Effect<ReadonlyArray<ProviderRuntimeBinding>>;

  /**
   * Send a provider turn. Recovers a dead runtime from its persisted resume
   * state. Fails `ProviderOperationTimeoutError` when the provider does not
   * accept the turn within the acceptance deadline (for `"completion"`
   * adapters, until their `turn.started`).
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
  ) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;

  /**
   * An MCP app's request of its own server through the thread's live session
   * (`ProviderAdapterShape.mcpAppRequest`). Fails `unavailable` when the thread has no running
   * session or its provider cannot reach app servers. Absent in test doubles.
   */
  readonly mcpAppRequest?: (
    input: ProviderMcpAppRequestInput,
  ) => Effect.Effect<Record<string, unknown>, McpAppCallError>;

  /** Synchronize a goal and return the provider-confirmed state; false means unsupported. Inactive sessions fail. */
  readonly setThreadGoal?: (
    threadId: ThreadId,
    goal: ThreadGoal,
  ) => Effect.Effect<ThreadGoal | false, ProviderServiceError>;
  /** The provider's goal; `current` is the thread's goal as Ryco has it (see the adapter). */
  readonly getThreadGoal?: (
    threadId: ThreadId,
    current: ThreadGoal | null,
  ) => Effect.Effect<ThreadGoal | null | false, ProviderServiceError>;
  readonly clearThreadGoal?: (threadId: ThreadId) => Effect.Effect<boolean, ProviderServiceError>;

  /** Steer the exact active provider turn without creating a new turn. */
  readonly steerTurn: (
    input: ProviderSteerTurnInput,
  ) => Effect.Effect<ProviderTurnSteerResult, ProviderServiceError>;

  /**
   * Interrupt a running provider turn. Never recovers a runtime. Fails
   * `ProviderSessionNotFoundError` when no runtime is live for the thread.
   */
  readonly interruptTurn: (
    input: ProviderInterruptTurnInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop one live background task without interrupting the turn. Fails with
   * ProviderUnsupportedError when the routed adapter cannot stop tasks
   * individually.
   */
  readonly stopBackgroundTask: (
    input: ProviderStopBackgroundTaskInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Queue a person's message for one running agent (it reads it at its next step). Fails with
   * ProviderUnsupportedError when the routed adapter has no channel into running agents, and
   * with ProviderTaskEndedError once the task settled.
   */
  readonly messageBackgroundTask: (
    input: ProviderMessageBackgroundTaskInput,
  ) => Effect.Effect<void, ProviderServiceError | ProviderTaskEndedError>;

  /**
   * Respond to a provider approval request.
   */
  readonly respondToRequest: (
    input: ProviderRespondToRequestInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Respond to a provider structured user-input request.
   */
  readonly respondToUserInput: (
    input: ProviderRespondToUserInputInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop a provider session.
   */
  readonly stopSession: (
    input: ProviderStopSessionInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * List active provider sessions.
   *
   * Aggregates runtime session lists from all registered adapters.
   */
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /**
   * The live session of one thread, exactly as `listSessions()` reports it, but
   * reading only that thread's binding and its instance's sessions. Hot paths
   * (turn start, ingestion, checkpoints) need one thread, never the whole list.
   * Optional so existing test doubles stay valid; callers go through
   * `findThreadSession`, which falls back to `listSessions`.
   */
  readonly getSessionForThread?: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProviderSession>>;

  /**
   * Read capabilities for the adapter bound to a configured provider instance.
   */
  readonly getCapabilities: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderAdapterCapabilities, ProviderServiceError>;

  readonly getInstanceInfo: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderInstanceRoutingInfo, ProviderServiceError>;

  /**
   * Make the bound provider conversation forget its newest turns. Fails with
   * `ProviderOperationUnsupportedError` before any session recovery when the
   * provider cannot roll back, and persists the adapter's new resume cursor.
   */
  readonly rollbackConversation: (input: {
    readonly threadId: ThreadId;
    readonly numTurns: number;
    readonly targetTurnId: TurnId | null;
    readonly droppedTurnIds: ReadonlyArray<TurnId>;
    /**
     * The thread's current working directory: its worktree, else its project's root. A session
     * recovered for the rollback resumes a conversation that survives a move there, like the next
     * start would; any other still resumes in the binding's recorded directory.
     */
    readonly cwd?: string;
    /** The thread's role now: it may have become its project's bot since its session ended. */
    readonly role?: ProviderSessionRole | undefined;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Canonical provider runtime event stream.
   *
   * Fan-out is owned by ProviderService (not by a standalone event-bus service).
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;

  /**
   * The last provider activity per thread (runtime events, start, accepted
   * send, steer), from the process clock. In memory only; cleared on stop.
   */
  readonly listRuntimeActivity?: () => Effect.Effect<ReadonlyArray<ProviderRuntimeActivity>>;

  /**
   * Drops `activity` from the map when it is still the thread's latest entry (same runtime and
   * time), so an entry no turn liveness applies to stops costing the sweep a thread read. Any
   * later send or runtime event records the thread again.
   */
  readonly forgetRuntimeActivity?: (activity: ProviderRuntimeActivity) => Effect.Effect<void>;

  /** Newest-first bounded metadata only; never includes payload/raw/session data. */
  readonly readRecentEventSummaries?: (input: {
    readonly since: string;
    readonly limit: number;
    readonly threadId?: ThreadId;
    readonly providerInstanceId?: ProviderInstanceId;
  }) => Effect.Effect<ReadonlyArray<ProviderRuntimeEventSummary>>;
}

/**
 * ProviderService - Service tag for provider orchestration.
 */
export class ProviderService extends Context.Service<ProviderService, ProviderServiceShape>()(
  "ryco/provider/Services/ProviderService",
) {}
