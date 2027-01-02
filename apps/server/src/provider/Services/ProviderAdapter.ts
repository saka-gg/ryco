/**
 * ProviderAdapter - Provider-specific runtime adapter contract.
 *
 * Defines the provider-native session/protocol operations that `ProviderService`
 * routes to after resolving the target provider. Implementations should focus
 * on provider behavior only and avoid cross-provider orchestration concerns.
 *
 * @module ProviderAdapter
 */
import type {
  BackgroundTaskStopIdentity,
  ApprovalRequestId,
  ProviderApprovalDecision,
  ProviderDriverKind,
  ProviderProjectCommands,
  ProviderUserInputAnswers,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionRole,
  ProviderSessionStartInput,
  ProviderSteerTurnInput,
  ThreadId,
  ProviderTurnSteerResult,
  ProviderTurnStartResult,
  TurnId,
  ThreadGoal,
  MessageId,
} from "@ryco/contracts";
import type { Effect } from "effect";
import type { McpAppOrigin } from "@ryco/contracts";
import type { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type { McpAppServerRequest } from "@ryco/contracts/mcp-app-rpc";
import type { ProviderTaskEndedError, ProviderUnsupportedError } from "../Errors.ts";
import type { Stream } from "effect";

export type ProviderSessionModelSwitchMode = "in-session" | "unsupported";
/**
 * - `native`: the adapter adds a message to the running turn (`steerTurn`).
 * - `interrupt-restart`: no native steering, but the turn can be stopped and the message sent as
 *   the next turn. ProviderService stops the turn and defers the steer, so the message goes
 *   next from the follow-up queue (T3's steering degradation for providers without it).
 * - `unsupported`: the message stays queued until the turn ends on its own.
 */
export type ProviderTurnSteeringMode = "native" | "interrupt-restart" | "unsupported";
export type ProviderConversationRollbackMode = "native" | "unsupported";

export interface ProviderAdapterCapabilities {
  /**
   * Declares whether the model of a live session can change.
   *
   * - `"in-session"`: the adapter applies `sendTurn.modelSelection` to the live session.
   * - `"unsupported"`: the live session cannot change model. Ryco rejects a turn that
   *   requests a model other than the session's known model, and never restarts a
   *   session to change model.
   */
  readonly sessionModelSwitch: ProviderSessionModelSwitchMode;
  /** How a running turn takes a steer (`ProviderTurnSteeringMode`). Missing is treated as unsupported. */
  readonly turnSteering?: ProviderTurnSteeringMode;
  /**
   * Whether the provider can make its conversation forget turns. Missing is
   * treated as unsupported: Ryco refuses a checkpoint revert before touching
   * the session or any files.
   */
  readonly conversationRollback?: ProviderConversationRollbackMode;
  /**
   * How long `sendTurn` runs. Missing is treated as `"acceptance"`.
   *
   * - `"acceptance"`: `sendTurn` resolves once the provider accepted the turn.
   * - `"completion"`: `sendTurn` spans the whole turn; acceptance is the adapter's
   *   `turn.started`, which MUST be emitted before the long-running call. Ryco's
   *   turn-acceptance deadline then covers only the time until that event.
   */
  readonly turnSubmission?: ProviderTurnSubmissionMode;
  /**
   * Whether a native conversation can be resumed after the thread's working
   * directory moved (a chat turned into a project, a changed workspace root,
   * a relocated worktree). Missing is treated as `false`: Ryco then starts a
   * fresh native session in the new directory and carries the conversation
   * over with a context handoff instead of resuming the old one there.
   */
  readonly resumeSurvivesCwdChange?: boolean;
  /**
   * Where Ryco's assistant-attachment instructions reach the provider. Missing
   * is treated as `"first-turn"`: ProviderService prefixes them to the first
   * turn of each runtime session. `"session"`: the adapter carries them in its
   * session-level system or developer instructions, so turn input reaches the
   * provider exactly as sent.
   */
  readonly attachmentInstructions?: "session" | "first-turn";
  /**
   * Whether the provider's prompt cache can go cold between turns, so a resume
   * may re-send the whole context at full price. When `true`, Ryco reviews a
   * resume against the latest cache observation before sending one
   * automatically (restart continuation, queued follow-ups) and leaves a large
   * conversation with a cold cache to the user. Missing is treated as `false`.
   */
  readonly resumeCacheReview?: boolean;
  /**
   * How a running session that started without Agent Control, or lost it when Agent Control was
   * turned off, gets it once Agent Control is on again (`missedAgentControl`). Missing: the
   * session keeps running without it until it restarts for another reason.
   *
   * - `"live"`: the adapter adds Agent Control to the running session at its next turn.
   * - `"restart"`: Ryco restarts and resumes the session before its next turn.
   */
  readonly agentControlLateAttach?: ProviderAgentControlLateAttachMode;
  /**
   * The roles (`ProviderSessionStartInput.role`) whose limits the adapter enforces in every runtime
   * and interaction mode, also after a resume and a compaction. ProviderService refuses a start
   * with any other role. Missing: none.
   */
  readonly sessionRoles?: ReadonlyArray<ProviderSessionRole>;
}

export type ProviderAgentControlLateAttachMode = "live" | "restart";

export type ProviderTurnSubmissionMode = "acceptance" | "completion";

/**
 * A precise rollback target. Turn ids are orchestration turn ids, which equal
 * provider turn ids (Claude prompt uuid, Codex native turn id).
 */
export interface ProviderRollbackInput {
  /** Number of turns to drop from the end of the conversation (>= 1). */
  readonly numTurns: number;
  /** The newest kept turn, or null when reverting to checkpoint 0. */
  readonly targetTurnId: TurnId | null;
  /** Dropped turns, oldest first. */
  readonly droppedTurnIds: ReadonlyArray<TurnId>;
}

/**
 * One turn of a provider thread snapshot. Codex and OpenCode read `items` from the provider's own
 * store on demand. Claude, Copilot, Grok Build and ACP have no store to read, so they report only turn
 * ids, with empty `items` (`providerThreadSnapshotFromTurnIds`): completed turns for Claude, Grok Build
 * and ACP; one id per started assistant round for Copilot.
 *
 * An adapter session may keep ids, counters and working state that is bounded per item (or per
 * segment, for streamed text), but never an append-only list of message bodies, tool input or
 * output, prompts or stream deltas: nothing in production reads snapshot items, and such a list
 * grows with every event for as long as the session lives. Each adapter's `retention:` test cases
 * check this with `testUtils/adapterRetention.ts`.
 */
export interface ProviderThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<unknown>;
}

export interface ProviderThreadSnapshot {
  readonly threadId: ThreadId;
  readonly turns: ReadonlyArray<ProviderThreadTurnSnapshot>;
}

/** Immutable, completed provider turns suitable for repairing a missed stream. */
export interface ProviderThreadHistory {
  readonly messages: ReadonlyArray<{
    readonly id: MessageId;
    readonly turnId: TurnId;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly createdAt: string;
  }>;
  readonly items: ReadonlyArray<ProviderRuntimeEvent>;
  readonly completedTurnIds: ReadonlyArray<TurnId>;
  readonly failedTurnIds: ReadonlyArray<TurnId>;
}

export interface ProviderAdapterShape<TError> {
  /**
   * Provider kind implemented by this adapter.
   */
  readonly provider: ProviderDriverKind;
  readonly capabilities: ProviderAdapterCapabilities;

  /**
   * Start a provider-backed session.
   */
  readonly startSession: (
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ProviderSession, TError>;

  /**
   * Send a turn to an active provider session.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  /** Add user input to the exact active turn without starting a new turn. */
  readonly steerTurn?: (
    input: ProviderSteerTurnInput,
  ) => Effect.Effect<ProviderTurnSteerResult, TError>;

  /**
   * Interrupt an active turn.
   */
  readonly interruptTurn: (threadId: ThreadId, turnId?: TurnId) => Effect.Effect<void, TError>;

  /**
   * Stop one live background task without interrupting the turn. Optional:
   * only providers whose runtime tracks individually stoppable tasks
   * implement it; callers must feature-detect.
   */
  // Implementations must validate expected identity again at the native call
  // boundary: routing and invocation can straddle a runtime replacement.
  readonly stopBackgroundTask?: (
    threadId: ThreadId,
    taskId: string,
    expected?: BackgroundTaskStopIdentity,
  ) => Effect.Effect<void, TError>;

  /**
   * Queue a person's message for one running agent, which reads it at its next step without
   * the agent or the turn being interrupted. Optional: only providers with a channel into a
   * running agent implement it. Fails with ProviderTaskEndedError once the task settled.
   */
  readonly messageBackgroundTask?: (
    threadId: ThreadId,
    taskId: string,
    text: string,
    expected: BackgroundTaskStopIdentity,
  ) => Effect.Effect<void, TError | ProviderTaskEndedError | ProviderUnsupportedError>;

  /**
   * An MCP app's request of its own MCP server (MCP Apps `tools/call`, `resources/read`),
   * made through the live session that dialed the server and decided as the session would
   * decide the agent's own call (docs/mcp-apps.md). Optional: only drivers whose runtime can
   * reach an app's server implement it. Interrupting it withdraws an approval it waits for.
   */
  readonly mcpAppRequest?: (
    input: ProviderMcpAppRequestInput,
  ) => Effect.Effect<Record<string, unknown>, McpAppCallError>;

  /**
   * Respond to an interactive approval request.
   */
  readonly respondToRequest: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, TError>;

  /**
   * Respond to a structured user-input request.
   */
  readonly respondToUserInput: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, TError>;

  /**
   * Stop one provider session.
   */
  readonly stopSession: (threadId: ThreadId) => Effect.Effect<void, TError>;

  /**
   * List currently active provider sessions for this adapter.
   */
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /**
   * Check whether this adapter owns an active session id.
   */
  readonly hasSession: (threadId: ThreadId) => Effect.Effect<boolean>;

  /**
   * Read a provider thread snapshot.
   */
  readonly readThread: (threadId: ThreadId) => Effect.Effect<ProviderThreadSnapshot, TError>;
  /**
   * The skills and slash commands the provider offers in `cwd` (project and local ones
   * included), without starting a session or a turn. Optional: the instance's status snapshot
   * lists only what it probed outside any project.
   */
  readonly readProjectCommands?: (cwd: string) => Effect.Effect<ProviderProjectCommands, TError>;
  /**
   * The full command list a running session in `cwd` last pushed (Claude's
   * `commands_changed`, ACP's `available_commands_update`), or undefined when none did. While
   * present it supersedes the cached `readProjectCommands` read: it is the live CLI's own list,
   * fresher than any probe. ACP adapters keep serving the newest
   * list per directory after its session ends, because ACP lists commands only inside a session.
   */
  readonly readLiveProjectCommands?: (
    cwd: string,
  ) => Effect.Effect<ProviderProjectCommands | undefined>;

  /** Read stored history without resuming, acquiring a writer, or starting a turn. */
  readonly readThreadHistory?: (input: {
    readonly threadId: ThreadId;
    readonly resumeCursor: unknown;
    readonly cwd?: string;
  }) => Effect.Effect<ProviderThreadHistory, TError>;

  /**
   * Delete what the provider itself keeps of a conversation (its transcript), for a temporary chat
   * that is gone. Only called once no session runs it. `false`: it held nothing of it. Optional:
   * a provider without it keeps its own copy.
   */
  readonly deleteConversation?: (input: {
    readonly resumeCursor: unknown;
    readonly cwd?: string;
  }) => Effect.Effect<boolean, TError>;

  /**
   * Make the provider conversation forget the newest turns. Only called when
   * `capabilities.conversationRollback === "native"`.
   */
  readonly rollbackThread: (
    threadId: ThreadId,
    input: ProviderRollbackInput,
  ) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Native thread-goal integration. Providers without it use prompt injection, and so does a
   * session that answers `false` (its CLI has no goals).
   */
  readonly setThreadGoal?: (
    threadId: ThreadId,
    goal: ThreadGoal,
  ) => Effect.Effect<ThreadGoal | false, TError>;
  /**
   * The provider's goal. `current` is the thread's goal as Ryco has it, for a provider whose
   * goal state Ryco owns (Claude cannot report its goal outside a turn).
   */
  readonly getThreadGoal?: (
    threadId: ThreadId,
    current: ThreadGoal | null,
  ) => Effect.Effect<ThreadGoal | null | false, TError>;
  readonly clearThreadGoal?: (threadId: ThreadId) => Effect.Effect<void, TError>;

  /**
   * Stop all sessions owned by this adapter.
   */
  readonly stopAll: () => Effect.Effect<void, TError>;

  /**
   * Canonical runtime event stream emitted by this adapter.
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
}

export interface ProviderMcpAppRequestInput {
  readonly threadId: ThreadId;
  readonly callId: string;
  /** The app making the request: its server (the only one it may reach) and tool. */
  readonly app: McpAppOrigin;
  readonly request: McpAppServerRequest;
}
