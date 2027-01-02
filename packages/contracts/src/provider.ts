import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ApprovalRequestId,
  EventId,
  IsoDateTime,
  MessageId,
  ProjectId,
  ProviderItemId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "./baseSchemas.ts";
import {
  BackgroundTaskStopIdentity,
  OrchestrationMessageBackgroundTaskInput,
  ChatAttachment,
  ModelSelection,
  ProjectCustomSystemPrompt,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  CONTEXT_HANDOFF_MAX_INPUT_CHARS,
  ProviderApprovalDecision,
  ProviderApprovalPolicy,
  ProviderInteractionMode,
  ProviderRequestKind,
  ProviderSandboxMode,
  ProviderUserInputAnswers,
  RuntimeMode,
  AgentTokenMode,
} from "./orchestration.ts";
import { ProviderInstanceId, ProviderDriverKind } from "./providerInstance.ts";
import { AgentToolOverrides, ProviderSessionAgentTools } from "./agentTools.ts";
import { ComposerSourceControlContext } from "./sourceControl.ts";

export const PROVIDER_SEND_TURN_MAX_SOURCE_CONTROL_CONTEXTS = 10;

const ProviderSessionStatus = Schema.Literals([
  "connecting",
  "ready",
  "running",
  "error",
  "closed",
]);

/**
 * What a session may do beyond its runtime mode. `project-bot`: the thread is its project's bot
 * (`project-bot` module), which reads the project and never changes it, in every runtime mode. The
 * adapter enforces it, so one that cannot refuses the start. Absent: an ordinary session.
 */
export const ProviderSessionRole = /* @__PURE__ */ Schema.Literals(["project-bot"]);
export type ProviderSessionRole = typeof ProviderSessionRole.Type;

export const ProviderSession = /* @__PURE__ */ Schema.Struct({
  provider: ProviderDriverKind,
  // Optional during the driver/instance migration. Once every producer
  // populates it (post-slice-4), routing flips to instance-id-only and the
  // legacy `provider` field is removed.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  /** Runtime epoch. Optional only while decoding sessions produced before context handoffs. */
  runtimeSessionId: Schema.optional(RuntimeSessionId),
  status: ProviderSessionStatus,
  runtimeMode: RuntimeMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** The role this runtime was started with and keeps to. */
  role: Schema.optionalKey(ProviderSessionRole),
  cwd: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  threadId: ThreadId,
  resumeCursor: Schema.optional(Schema.Unknown),
  activeTurnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastError: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderSession = typeof ProviderSession.Type;

export const ProviderSessionResumePolicy = Schema.Literals(["compatible", "fresh"]);
export type ProviderSessionResumePolicy = typeof ProviderSessionResumePolicy.Type;

export const ProviderSessionStartInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  /** Reserved by orchestration for new sessions; optional for historical callers during rollout. */
  runtimeSessionId: Schema.optional(RuntimeSessionId),
  provider: Schema.optional(ProviderDriverKind),
  // See ProviderSession for the migration story.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  cwd: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  resumeCursor: Schema.optional(Schema.Unknown),
  resumePolicy: ProviderSessionResumePolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed("compatible" as const)),
  ),
  approvalPolicy: Schema.optional(ProviderApprovalPolicy),
  sandboxMode: Schema.optional(ProviderSandboxMode),
  runtimeMode: RuntimeMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  role: Schema.optionalKey(ProviderSessionRole),
  /** False while the node's token saving is off: installed plugins for it stay out of the session. */
  tokenSaving: Schema.optionalKey(Schema.Boolean),
  customSystemPrompt: Schema.optional(ProjectCustomSystemPrompt),
  /**
   * Ryco's own MCP servers and hidden skills for this session, resolved from settings, the
   * project and the thread. Secrets stay `Redacted`; never persisted. Absent: none.
   */
  agentTools: Schema.optionalKey(ProviderSessionAgentTools),
});
type DecodedProviderSessionStartInput = typeof ProviderSessionStartInput.Type;
/**
 * Callers may omit the compatibility default. Schema decoding always materializes
 * `resumePolicy` before the runtime uses the input.
 */
export type ProviderSessionStartInput = Omit<DecodedProviderSessionStartInput, "resumePolicy"> & {
  readonly resumePolicy?: DecodedProviderSessionStartInput["resumePolicy"];
};

export const ProviderSendTurnInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  input: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(CONTEXT_HANDOFF_MAX_INPUT_CHARS)),
  ),
  attachments: Schema.optional(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  sourceControlContexts: Schema.optional(
    Schema.Array(ComposerSourceControlContext).check(
      Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_SOURCE_CONTROL_CONTEXTS),
    ),
  ),
  modelSelection: Schema.optional(ModelSelection),
  interactionMode: Schema.optional(ProviderInteractionMode),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  customSystemPrompt: Schema.optional(ProjectCustomSystemPrompt),
  /**
   * The turn Ryco starts to pursue the thread's goal (`threadGoalTurnPrompt`). A provider whose
   * goals start with their own command (Claude's `/goal`) sends that command instead.
   */
  goalTurn: Schema.optional(Schema.Boolean),
});
export type ProviderSendTurnInput = typeof ProviderSendTurnInput.Type;

export const ProviderSteerTurnInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  expectedTurnId: TurnId,
  messageId: MessageId,
  input: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  ),
  attachments: Schema.optional(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
});
export type ProviderSteerTurnInput = typeof ProviderSteerTurnInput.Type;

export const ProviderTurnStartResult = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  resumeCursor: Schema.optional(Schema.Unknown),
});
export type ProviderTurnStartResult = typeof ProviderTurnStartResult.Type;

export const ProviderTurnSteerResult = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
});
export type ProviderTurnSteerResult = typeof ProviderTurnSteerResult.Type;

export const ProviderInterruptTurnInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
});
export type ProviderInterruptTurnInput = typeof ProviderInterruptTurnInput.Type;

export const ProviderStopSessionInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
});
export type ProviderStopSessionInput = typeof ProviderStopSessionInput.Type;

export const ProviderStopBackgroundTaskInput = /* @__PURE__ */ Schema.Struct({
  expected: Schema.optional(BackgroundTaskStopIdentity),
  threadId: ThreadId,
  /** Provider-runtime task id (task.* linkage fields). */
  taskId: TrimmedNonEmptyString,
});
export type ProviderStopBackgroundTaskInput = typeof ProviderStopBackgroundTaskInput.Type;

/** A person's message to one running agent (`orchestration.messageBackgroundTask`). */
export const ProviderMessageBackgroundTaskInput = OrchestrationMessageBackgroundTaskInput;
export type ProviderMessageBackgroundTaskInput = typeof ProviderMessageBackgroundTaskInput.Type;

export const ProviderRespondToRequestInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  expectedRuntimeSessionId: Schema.optional(RuntimeSessionId),
});
export type ProviderRespondToRequestInput = typeof ProviderRespondToRequestInput.Type;

export const ProviderRespondToUserInputInput = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  expectedRuntimeSessionId: Schema.optional(RuntimeSessionId),
});
export type ProviderRespondToUserInputInput = typeof ProviderRespondToUserInputInput.Type;

const ProviderEventKind = Schema.Literals(["session", "notification", "request", "error"]);

export const ProviderEvent = /* @__PURE__ */ Schema.Struct({
  id: EventId,
  kind: ProviderEventKind,
  provider: ProviderDriverKind,
  // See ProviderSession for the migration story.
  providerInstanceId: Schema.optional(ProviderInstanceId),
  threadId: ThreadId,
  createdAt: IsoDateTime,
  method: TrimmedNonEmptyString,
  message: Schema.optional(TrimmedNonEmptyString),
  turnId: Schema.optional(TurnId),
  itemId: Schema.optional(ProviderItemId),
  requestId: Schema.optional(ApprovalRequestId),
  requestKind: Schema.optional(ProviderRequestKind),
  textDelta: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Unknown),
});
export type ProviderEvent = typeof ProviderEvent.Type;

/**
 * `provider.prewarmSession`: start the provider session a thread's next send would start, ahead
 * of the send (on composer focus or while the user types). A send adopts it when it asks for the
 * same session; an unused one stops after a short idle period, which a repeat of the same request
 * renews. A thread whose session runs (or starts for a turn) is never prewarmed. Starting a
 * session never starts a turn. Clients call it only when the server advertises `providerSessionPrewarm`.
 */
export const ProviderSessionPrewarmInput = Schema.Struct({
  threadId: ThreadId,
  /** The project of a draft that has no server thread yet. Ignored for existing threads. */
  projectId: Schema.optional(ProjectId),
  /** What the composer would send with; the thread's (or project's) settings when absent. */
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  tokenMode: Schema.optional(AgentTokenMode),
  /** The draft's tool switches, for a thread not created yet. Ignored for existing threads. */
  toolOverrides: Schema.optional(AgentToolOverrides),
});
export type ProviderSessionPrewarmInput = typeof ProviderSessionPrewarmInput.Type;

export const ProviderSessionPrewarmResult = Schema.Struct({
  /**
   * `started`: a session is starting for the thread. `pending`: one already is (or is warm).
   * `already-running`: the thread's session is live. `skipped`: nothing to do, see `reason`.
   */
  status: Schema.Literals(["started", "pending", "already-running", "skipped"]),
  reason: Schema.optional(Schema.String),
});
export type ProviderSessionPrewarmResult = typeof ProviderSessionPrewarmResult.Type;

/**
 * `provider.releasePrewarmedSession`: the composer no longer needs the session it prewarmed for
 * the thread (its draft was cleared, or the user left the thread). The node stops it after a short
 * grace, in which a send already on its way still adopts it and a new prewarm with the same
 * settings keeps it. Never touches a session a turn uses. Clients call it only when the server
 * advertises `providerSessionPrewarmRelease`.
 */
export const ProviderSessionPrewarmReleaseInput = Schema.Struct({
  threadId: ThreadId,
});
export type ProviderSessionPrewarmReleaseInput = typeof ProviderSessionPrewarmReleaseInput.Type;

export const ProviderSessionPrewarmReleaseResult = Schema.Struct({
  /** `released`: the thread's prewarmed session stops after the grace. `none`: there was none. */
  status: Schema.Literals(["released", "none"]),
});
export type ProviderSessionPrewarmReleaseResult = typeof ProviderSessionPrewarmReleaseResult.Type;

/**
 * `provider.readProjectCommands`: the skills and slash commands a provider instance offers in
 * one working directory (project and local ones included), which the instance's status
 * snapshot cannot carry because it is probed once, outside any project. Clients ask on the
 * first `/` or `$` in a directory and merge the result into the snapshot's lists. Clients call
 * it only when the server advertises `providerProjectCommands`.
 */
export const ProviderProjectCommandsInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  cwd: TrimmedNonEmptyString,
});
export type ProviderProjectCommandsInput = typeof ProviderProjectCommandsInput.Type;
