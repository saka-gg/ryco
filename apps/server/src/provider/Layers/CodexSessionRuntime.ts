import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { CodexOptionalQuestions, readCodexOptionalQuestions } from "../codexOptionalQuestions.ts";
import {
  answerCodexElicitation,
  autoAcceptInRuntimeMode,
  CODEX_ELICITATION_CANCEL,
  CODEX_ELICITATION_TIMEOUT_MS,
  type CodexElicitationPlan,
  type CodexElicitationResponse,
  planCodexElicitation,
} from "../codexMcpElicitation.ts";
import {
  ApprovalRequestId,
  type AgentTokenMode,
  DEFAULT_MODEL,
  EventId,
  MessageId,
  ProviderDriverKind,
  ProviderItemId,
  type ProviderInstanceId,
  type RuntimeSessionId,
  type ProviderApprovalDecision,
  type ProviderEvent,
  type ProviderInteractionMode,
  type ProviderRequestKind,
  type ProviderSession,
  type ProviderSessionRole,
  type ProviderTurnStartResult,
  type ProviderTurnSteerResult,
  type ProviderUserInputAnswers,
  RuntimeMode,
  ThreadId,
  TurnId,
  type ProviderSessionAgentTools,
} from "@ryco/contracts";
import { sessionDisabledSkills, sessionMcpServers } from "../../agentTools/providerSessionTools.ts";
import { normalizeModelSlug } from "@ryco/shared/model";
import { timeoutWhileResponsiveOrElse } from "@ryco/shared/responsiveDeadline";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Redacted,
  Ref,
  Scope,
  Schema,
  Stream,
} from "effect";
import * as SchemaIssue from "effect/SchemaIssue";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as CodexRpc from "effect-codex-app-server/rpc";
import * as EffectCodexSchema from "effect-codex-app-server/schema";
import { readTurnCompletedStructurally } from "./CodexAdapter.mapEvent.ts";

import { buildCodexInitializeParams } from "../codexInitializeParams.ts";
import { expandHomePath } from "../../pathExpansion.ts";
import {
  CODEX_ASK_MODE_DEVELOPER_INSTRUCTIONS,
  CODEX_DEFAULT_MODE_DEVELOPER_INSTRUCTIONS,
  CODEX_PLAN_MODE_DEVELOPER_INSTRUCTIONS,
} from "../CodexDeveloperInstructions.ts";
import {
  CODEX_PROJECT_BOT_APPROVAL_POLICY,
  CODEX_PROJECT_BOT_DEVELOPER_INSTRUCTIONS,
  codexProjectBotConfig,
  codexProjectBotContext,
  type CodexProjectBotSetup,
  codexProjectBotVersionIssue,
  isCodexProjectBotThread,
  makeCodexProjectBotPermissions,
  readConfiguredMcpServers,
} from "../codexProjectBot.ts";
import { appendProjectCustomSystemPrompt } from "../ProjectCustomSystemPrompt.ts";
import { ASSISTANT_ATTACHMENT_INSTRUCTIONS } from "../../assistantAttachments.ts";
import { DEVICE_ROUTING_INSTRUCTIONS } from "../../providerTools/deviceToolRouting.ts";
import { isSlashCommandInput } from "../attachmentInstructionDelivery.ts";
import { providerStartupPhaseTimeoutDetail } from "../providerOperationPolicy.ts";
import {
  createProcessDeviceToolBinding,
  type DeviceToolBinding,
} from "../../providerTools/deviceToolGateway.ts";
import { type CodexResumeCursor, CodexResumeCursorSchema } from "../codexResumeCursor.ts";
import { classifyCodexStderrLine } from "../codexStderr.ts";
import { type AgentProcessPriorityShape, spawnAgentProcess } from "../agentProcessPriority.ts";
import {
  CODEX_API_ENDPOINT_PROVIDER_ID,
  codexAppServerArgs,
  hasCodexApiEndpoint,
} from "../codexApiEndpoint.ts";
import { withThreadAttribution } from "../../localServers/threadAttributionEnv.ts";
import { withTokenSavingEnvironment } from "../../tokenReduction.ts";

const PROVIDER = ProviderDriverKind.make("codex");

const CodexUserInputAnswerObject = Schema.Struct({
  answers: Schema.Array(Schema.String),
});

// TODO: Verify `packages/effect-codex-app-server/scripts/generate.ts` so the generated
// `V2TurnStartParams` schema includes `collaborationMode` directly.
const CodexTurnStartParamsWithCollaborationMode = EffectCodexSchema.V2TurnStartParams.pipe(
  Schema.fieldsAssign({
    collaborationMode: Schema.optionalKey(EffectCodexSchema.V2TurnStartParams__CollaborationMode),
    additionalContext: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Struct({ kind: Schema.Literal("application"), value: Schema.String }),
      ),
    ),
    permissions: Schema.optionalKey(Schema.String),
  }),
);

export type CodexTurnStartParamsWithCollaborationMode =
  typeof CodexTurnStartParamsWithCollaborationMode.Type;
const formatSchemaIssue = SchemaIssue.makeFormatterDefault();

export { CodexResumeCursorSchema, type CodexResumeCursor };
type CodexThreadItem =
  | EffectCodexSchema.V2ThreadReadResponse["thread"]["turns"][number]["items"][number]
  | EffectCodexSchema.V2ThreadRollbackResponse["thread"]["turns"][number]["items"][number];
type CodexServiceTier = NonNullable<EffectCodexSchema.V2ThreadStartParams["serviceTier"]>;

/**
 * Injected per-runtime Agent Control MCP connection. The bearer enters
 * exactly one channel: the `thread/start` `config` record, which lands in
 * the app-server's in-memory session-flags layer. It is never written to
 * any config.toml, never placed in the process environment or argv, and
 * therefore can never be inherited by shell subprocesses codex spawns.
 */
export interface CodexAgentControlInjection {
  readonly serverName: string;
  readonly endpointUrl: string;
  readonly authorization: Redacted.Redacted<string>;
  readonly instructions: string;
}

// Keep this distinct from the user-installed `mcp_servers.ryco` external
// integration. Codex merges per-thread MCP config with the user's global
// config by server name, so reusing `ryco` would combine the external stdio
// command with this runtime-scoped URL and reject the entry as invalid.
export const CODEX_AGENT_CONTROL_SERVER_NAME = "ryco_agent_control";

/**
 * Session-flags config record advertising the private MCP endpoint to this
 * runtime's codex app-server. `http_headers` carries the literal bearer —
 * deliberately not `bearer_token_env_var`, which would force the token
 * into the codex process env where agent shell commands inherit it.
 */
export function buildAgentControlThreadConfig(
  injection: CodexAgentControlInjection,
): Record<string, unknown> {
  return {
    mcp_servers: {
      [injection.serverName]: {
        url: injection.endpointUrl,
        http_headers: {
          Authorization: `Bearer ${Redacted.value(injection.authorization)}`,
        },
        startup_timeout_sec: 10,
      },
    },
  };
}

export interface CodexSessionRuntimeOptions {
  readonly threadId: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly runtimeSessionId: RuntimeSessionId;
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly runtimeMode: RuntimeMode;
  /** A project's bot only reads, in every runtime and interaction mode (`codexProjectBot`). */
  readonly role?: ProviderSessionRole | undefined;
  readonly tokenMode: AgentTokenMode;
  /** False while the node's token saving is off (`withTokenSavingEnvironment`). */
  readonly tokenSaving?: boolean;
  readonly model?: string;
  readonly serviceTier?: CodexServiceTier | undefined;
  readonly tokenReductionInstructions?: string | undefined;
  readonly agentControl?: CodexAgentControlInjection | undefined;
  /** Ryco's MCP servers and hidden skills for this thread (`agentTools/sessionAgentTools`). */
  readonly agentTools?: ProviderSessionAgentTools | undefined;
  readonly resumeCursor?: CodexResumeCursor;
  /** Per-phase startup deadlines; unset phases use `DEFAULT_CODEX_STARTUP_PHASE_TIMEOUTS`. */
  readonly startupPhaseTimeouts?: Partial<Record<CodexStartupPhase, Duration.Input>>;
  /** How often unsettled collab children are re-read from Codex. Default 5 s. */
  readonly collabReconcileInterval?: Duration.Input;
  /** How long Stop waits for each collab child's turn interrupt. Default 3 s. */
  readonly collabChildInterruptTimeout?: Duration.Input;
  /** Lowers `codex app-server` (and everything it starts); undefined spawns it unchanged. */
  readonly processPriority?: AgentProcessPriorityShape | undefined;
  /** How long an MCP elicitation waits for an answer before Ryco answers `cancel`. */
  readonly elicitationTimeout?: Duration.Input;
}

/**
 * Startup requests that get their own deadline, like the ACP runtime's. Without one, a hung
 * `codex app-server` surfaces only through the 120 s session-start deadline with a generic
 * message.
 */
export type CodexStartupPhase = "initialize" | "thread/start" | "thread/resume";

export const DEFAULT_CODEX_STARTUP_PHASE_TIMEOUTS: Readonly<
  Record<CodexStartupPhase, Duration.Input>
> = {
  initialize: Duration.seconds(15),
  "thread/start": Duration.seconds(30),
  // A resume reads the thread's rollout before it answers (its turns stay out of the reply).
  "thread/resume": Duration.seconds(60),
};

/** `cause` of the transport error a startup phase fails with when its deadline passes. */
export class CodexStartupPhaseTimeout extends Error {
  readonly phase: CodexStartupPhase;
  readonly timeoutMs: number;

  constructor(phase: CodexStartupPhase, timeoutMs: number) {
    super(`Codex ${phase} did not answer within ${timeoutMs} ms`);
    this.name = "CodexStartupPhaseTimeout";
    this.phase = phase;
    this.timeoutMs = timeoutMs;
  }
}

const isCodexTransportError = Schema.is(CodexErrors.CodexAppServerTransportError);

export const isCodexStartupPhaseTimeout = (
  error: unknown,
): error is CodexErrors.CodexAppServerTransportError & {
  readonly cause: CodexStartupPhaseTimeout;
} => isCodexTransportError(error) && error.cause instanceof CodexStartupPhaseTimeout;

function codexStartupPhaseHint(command: string, phase: CodexStartupPhase): string {
  return phase === "initialize"
    ? `Check that \`${command}\` is the Codex CLI and that it is up to date (\`${command} --version\`).`
    : `Run \`${command}\` in a terminal to check that it is signed in (\`${command} login\`) and that its MCP servers start.`;
}

/**
 * Fails `effect` with an actionable transport error when `codex app-server` does not answer the
 * startup `phase` in time. The process is left to the runtime scope, which the failed start
 * closes.
 */
export const withCodexStartupPhaseDeadline = <A, R>(
  input: {
    readonly command: string;
    readonly phase: CodexStartupPhase;
    readonly timeouts?: Partial<Record<CodexStartupPhase, Duration.Input>> | undefined;
  },
  effect: Effect.Effect<A, CodexErrors.CodexAppServerError, R>,
): Effect.Effect<A, CodexErrors.CodexAppServerError, R> => {
  const timeoutMs = Duration.toMillis(
    Duration.fromInputUnsafe(
      input.timeouts?.[input.phase] ?? DEFAULT_CODEX_STARTUP_PHASE_TIMEOUTS[input.phase],
    ),
  );
  return effect.pipe(
    timeoutWhileResponsiveOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new CodexErrors.CodexAppServerTransportError({
            detail: providerStartupPhaseTimeoutDetail({
              command: input.command,
              request: `Codex \`${input.phase}\``,
              timeoutMs,
              hint: codexStartupPhaseHint(input.command, input.phase),
            }),
            cause: new CodexStartupPhaseTimeout(input.phase, timeoutMs),
          }),
        ),
    }),
  );
};

export interface CodexSessionRuntimeSendTurnInput {
  readonly input?: string;
  readonly attachments?: ReadonlyArray<{
    readonly type: "image";
    readonly url: string;
  }>;
  readonly model?: string;
  readonly serviceTier?: CodexServiceTier | undefined;
  readonly effort?: EffectCodexSchema.V2TurnStartParams__ReasoningEffort | undefined;
  readonly interactionMode?: ProviderInteractionMode;
  readonly customSystemPrompt?: string;
}

export interface CodexSessionRuntimeSteerTurnInput {
  readonly expectedTurnId: TurnId;
  readonly messageId: MessageId;
  readonly input?: string;
  readonly attachments?: ReadonlyArray<{
    readonly type: "image";
    readonly url: string;
  }>;
}

export interface CodexThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<CodexThreadItem>;
  readonly status?: "completed" | "failed" | "interrupted" | "inProgress";
  readonly startedAt?: number | null;
}

export interface CodexThreadSnapshot {
  readonly threadId: string;
  readonly turns: ReadonlyArray<CodexThreadTurnSnapshot>;
}

export interface CodexSessionRuntimeShape {
  readonly start: () => Effect.Effect<ProviderSession, CodexSessionRuntimeError>;
  readonly getSession: Effect.Effect<ProviderSession>;
  readonly sendTurn: (
    input: CodexSessionRuntimeSendTurnInput,
  ) => Effect.Effect<ProviderTurnStartResult, CodexSessionRuntimeError>;
  /**
   * Codex's own compaction of the thread (`thread/compact/start`), run as a turn. Refused while
   * a turn runs or starts.
   */
  readonly compactThread: () => Effect.Effect<ProviderTurnStartResult, CodexSessionRuntimeError>;
  /**
   * One low-effort response to `prompt` on a hidden fork of the thread that shares its prompt
   * cache (Codex's experimental `thread/sample`, 0.165+), after the completed turn `turnId`.
   * Codex rejects it once a newer turn started. Null when the reply has no text.
   */
  readonly sampleThread: (input: {
    readonly turnId: TurnId;
    readonly prompt: string;
  }) => Effect.Effect<string | null, CodexSessionRuntimeError>;
  readonly steerTurn: (
    input: CodexSessionRuntimeSteerTurnInput,
  ) => Effect.Effect<ProviderTurnSteerResult, CodexSessionRuntimeError>;
  readonly interruptTurn: (turnId?: TurnId) => Effect.Effect<void, CodexSessionRuntimeError>;
  readonly readThread: Effect.Effect<CodexThreadSnapshot, CodexSessionRuntimeError>;
  readonly rollbackThread: (input: {
    readonly numTurns: number;
    /** The first dropped turn; `thread/revert` keeps the history before it. */
    readonly beforeTurnId?: string | undefined;
  }) => Effect.Effect<CodexThreadSnapshot, CodexSessionRuntimeError>;
  readonly setGoal: (
    input: Omit<EffectCodexSchema.V2ThreadGoalSetParams, "threadId">,
  ) => Effect.Effect<EffectCodexSchema.V2ThreadGoalSetResponse, CodexSessionRuntimeError>;
  readonly getGoal: Effect.Effect<
    EffectCodexSchema.V2ThreadGoalGetResponse,
    CodexSessionRuntimeError
  >;
  readonly clearGoal: Effect.Effect<
    EffectCodexSchema.V2ThreadGoalClearResponse,
    CodexSessionRuntimeError
  >;
  readonly respondToRequest: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, CodexSessionRuntimeError>;
  readonly respondToUserInput: (
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, CodexSessionRuntimeError>;
  readonly events: Stream.Stream<ProviderEvent, never>;
  readonly close: Effect.Effect<void>;
}

export type CodexSessionRuntimeError =
  | CodexErrors.CodexAppServerError
  | CodexSessionRuntimePendingApprovalNotFoundError
  | CodexSessionRuntimePendingUserInputNotFoundError
  | CodexSessionRuntimeInvalidUserInputAnswersError
  | CodexSessionRuntimeThreadIdMissingError
  | CodexSessionRuntimeCompactionNotStartedError;

export class CodexSessionRuntimePendingApprovalNotFoundError extends Schema.TaggedError<CodexSessionRuntimePendingApprovalNotFoundError>()(
  "CodexSessionRuntimePendingApprovalNotFoundError",
  {
    requestId: Schema.String,
  },
) {
  override get message(): string {
    return `Unknown pending Codex approval request: ${this.requestId}`;
  }
}

export class CodexSessionRuntimePendingUserInputNotFoundError extends Schema.TaggedError<CodexSessionRuntimePendingUserInputNotFoundError>()(
  "CodexSessionRuntimePendingUserInputNotFoundError",
  {
    requestId: Schema.String,
  },
) {
  override get message(): string {
    return `Unknown pending Codex user input request: ${this.requestId}`;
  }
}

export class CodexSessionRuntimeInvalidUserInputAnswersError extends Schema.TaggedError<CodexSessionRuntimeInvalidUserInputAnswersError>()(
  "CodexSessionRuntimeInvalidUserInputAnswersError",
  {
    questionId: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid Codex user input answers for question '${this.questionId}'`;
  }
}

export class CodexSessionRuntimeThreadIdMissingError extends Schema.TaggedError<CodexSessionRuntimeThreadIdMissingError>()(
  "CodexSessionRuntimeThreadIdMissingError",
  {
    threadId: Schema.String,
  },
) {
  override get message(): string {
    return `Codex session is missing a provider thread id for ${this.threadId}`;
  }
}

/**
 * Compaction was refused while a turn ran, or Codex refused the request or never reported its
 * turn; it is not sent again.
 */
export class CodexSessionRuntimeCompactionNotStartedError extends Schema.TaggedError<CodexSessionRuntimeCompactionNotStartedError>()(
  "CodexSessionRuntimeCompactionNotStartedError",
  {
    threadId: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Codex did not start compaction: ${this.detail}`;
  }
}

interface PendingApproval {
  readonly requestId: ApprovalRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly turnId: TurnId | undefined;
  readonly itemId: ProviderItemId | undefined;
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
}

interface ApprovalCorrelation {
  readonly requestId: ApprovalRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly turnId: TurnId | undefined;
  readonly itemId: ProviderItemId | undefined;
}

/** An MCP elicitation shown as a question; the server keeps the request and builds the answer. */
interface PendingElicitation {
  readonly requestId: ApprovalRequestId;
  /** Codex's JSON-RPC id for the request, which `serverRequest/resolved` names. */
  readonly jsonRpcId: string;
  readonly turnId: TurnId | undefined;
  readonly plan: Exclude<CodexElicitationPlan, { kind: "unsupported" }>;
  readonly response: Deferred.Deferred<CodexElicitationResponse>;
}

interface PendingUserInput {
  readonly requestId: ApprovalRequestId;
  readonly turnId: TurnId | undefined;
  readonly itemId: ProviderItemId | undefined;
  readonly answers: Deferred.Deferred<ProviderUserInputAnswers>;
}

type CodexServerNotification = {
  readonly [M in CodexRpc.ServerNotificationMethod]: {
    readonly method: M;
    readonly params: CodexRpc.ServerNotificationParamsByMethod[M];
  };
}[CodexRpc.ServerNotificationMethod];

function makeCodexServerNotification<M extends CodexRpc.ServerNotificationMethod>(
  method: M,
  params: CodexRpc.ServerNotificationParamsByMethod[M],
): CodexServerNotification {
  return { method, params } as CodexServerNotification;
}

function normalizeCodexModelSlug(
  model: string | undefined | null,
  preferredId?: string,
): string | undefined {
  const normalized = normalizeModelSlug(model);
  if (!normalized) {
    return undefined;
  }
  if (preferredId?.endsWith("-codex") && preferredId !== normalized) {
    return preferredId;
  }
  return normalized;
}

function readResumeCursorThreadId(
  resumeCursor: ProviderSession["resumeCursor"],
): string | undefined {
  return Schema.is(CodexResumeCursorSchema)(resumeCursor) ? resumeCursor.threadId : undefined;
}

function runtimeModeToThreadConfig(input: RuntimeMode): {
  readonly approvalPolicy: EffectCodexSchema.V2ThreadStartParams__AskForApproval;
  readonly sandbox: EffectCodexSchema.V2ThreadStartParams__SandboxMode;
  // Always explicit: omitting the field on resume keeps the thread's previous
  // reviewer, which would leave the subagent sticky after switching modes.
  readonly approvalsReviewer: EffectCodexSchema.V2ThreadStartParams__ApprovalsReviewer;
} {
  switch (input) {
    case "approval-required":
      return {
        approvalPolicy: "untrusted",
        sandbox: "read-only",
        approvalsReviewer: "user",
      };
    case "auto-accept-edits":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "user",
      };
    case "auto":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "guardian_subagent",
      };
    case "full-access":
    default:
      return {
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        approvalsReviewer: "user",
      };
  }
}

function buildThreadStartParams(input: {
  readonly cwd: string;
  readonly runtimeMode: RuntimeMode;
  /** Set for a project's bot. */
  readonly projectBot?: ReturnType<typeof codexProjectBotConfig> | undefined;
  readonly model: string | undefined;
  readonly serviceTier: CodexServiceTier | undefined;
  readonly deviceToolBinding?: DeviceToolBinding | null;
  readonly agentControl?: CodexAgentControlInjection | undefined;
  readonly agentTools?: ProviderSessionAgentTools | undefined;
}): EffectCodexSchema.V2ThreadStartParams {
  const config = runtimeModeToThreadConfig(input.runtimeMode);
  const disabledSkills = sessionDisabledSkills(input.agentTools);
  const agentControlMcpServers = input.agentControl
    ? (buildAgentControlThreadConfig(input.agentControl).mcp_servers as Record<string, unknown>)
    : {};
  const { projectBot } = input;
  const mcpServers = {
    ...projectBot?.mcpServers,
    // Thread config merges with the user's by server name: Ryco's names never start with
    // `ryco` (`AGENT_MCP_RESERVED_NAME_PREFIX`), so its own servers below stay whole.
    ...Object.fromEntries(
      (projectBot ? [] : sessionMcpServers(input.agentTools)).map((server) => [
        server.name,
        server.type === "stdio"
          ? { command: server.command, args: [...server.args], env: { ...server.env } }
          : { url: server.url, http_headers: { ...server.headers } },
      ]),
    ),
    ...(input.deviceToolBinding
      ? {
          ryco_device: {
            url: input.deviceToolBinding.url,
            http_headers: { ...input.deviceToolBinding.headers },
          },
        }
      : {}),
    ...agentControlMcpServers,
  };
  return {
    cwd: input.cwd,
    approvalPolicy: projectBot ? CODEX_PROJECT_BOT_APPROVAL_POLICY : config.approvalPolicy,
    // The bot's config names its permission profile, which Codex takes only without a sandbox mode.
    ...(projectBot ? {} : { sandbox: config.sandbox }),
    approvalsReviewer: config.approvalsReviewer,
    config: {
      "features.goals": true,
      ...projectBot?.settings,
      ...(Object.keys(mcpServers).length > 0 ? { mcp_servers: mcpServers } : {}),
      // A session-flags layer of `[[skills.config]]`: Codex applies each layer's entries in
      // turn, so these hide skills for this thread only and leave the user's own entries be.
      ...(disabledSkills.length > 0
        ? { "skills.config": disabledSkills.map((name) => ({ name, enabled: false })) }
        : {}),
    },
    ...(input.model ? { model: input.model } : {}),
    ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
  };
}

function runtimeModeToTurnSandboxPolicy(
  input: RuntimeMode,
): EffectCodexSchema.V2TurnStartParams__SandboxPolicy {
  switch (input) {
    case "approval-required":
      return {
        type: "readOnly",
      };
    case "auto-accept-edits":
    case "auto":
      return {
        type: "workspaceWrite",
      };
    case "full-access":
    default:
      return {
        type: "dangerFullAccess",
      };
  }
}

function buildCodexCollaborationMode(input: {
  readonly interactionMode?: ProviderInteractionMode;
  readonly role?: ProviderSessionRole | undefined;
  readonly model?: string;
  readonly effort?: EffectCodexSchema.V2TurnStartParams__ReasoningEffort;
  readonly customSystemPrompt?: string;
  readonly tokenReductionInstructions?: string;
  readonly hostContextInstructions?: string;
  readonly attachmentInstructions?: string;
}): EffectCodexSchema.V2TurnStartParams__CollaborationMode | undefined {
  // A bot keeps to its role in every mode: "plan" would only keep it from handing out work.
  const isProjectBot = input.role === "project-bot";
  if (input.interactionMode === undefined && !isProjectBot) {
    return undefined;
  }
  const model = normalizeCodexModelSlug(input.model) ?? DEFAULT_MODEL;
  const modeInstructions = isProjectBot
    ? CODEX_PROJECT_BOT_DEVELOPER_INSTRUCTIONS
    : input.interactionMode === "plan"
      ? CODEX_PLAN_MODE_DEVELOPER_INSTRUCTIONS
      : input.interactionMode === "ask"
        ? CODEX_ASK_MODE_DEVELOPER_INSTRUCTIONS
        : CODEX_DEFAULT_MODE_DEVELOPER_INSTRUCTIONS;
  const baseInstructions = appendProjectCustomSystemPrompt(
    appendProjectCustomSystemPrompt(
      input.attachmentInstructions
        ? `${modeInstructions}\n\n${input.attachmentInstructions}`
        : modeInstructions,
      input.tokenReductionInstructions,
    ),
    input.customSystemPrompt,
  );
  const developerInstructions = input.hostContextInstructions
    ? `${baseInstructions}\n\n${input.hostContextInstructions}`
    : baseInstructions;
  return {
    // The Codex app-server protocol only knows the "plan" and "default"
    // collaboration modes; "ask" rides on "default" with ask developer
    // instructions plus a read-only turn sandbox (see buildTurnStartParams).
    mode: input.interactionMode === "plan" && !isProjectBot ? "plan" : "default",
    settings: {
      model,
      reasoning_effort: input.effort ?? "medium",
      developer_instructions: developerInstructions,
    },
  };
}

export function buildTurnStartParams(input: {
  readonly threadId: string;
  readonly runtimeMode: RuntimeMode;
  /** Set for a project's bot: the name of its permission profile. */
  readonly projectBotPermissions?: string | undefined;
  readonly prompt?: string;
  readonly attachments?: ReadonlyArray<{
    readonly type: "image";
    readonly url: string;
  }>;
  readonly model?: string;
  readonly serviceTier?: CodexServiceTier;
  readonly effort?: EffectCodexSchema.V2TurnStartParams__ReasoningEffort;
  readonly interactionMode?: ProviderInteractionMode;
  readonly customSystemPrompt?: string;
  readonly tokenReductionInstructions?: string;
  readonly hostContextInstructions?: string;
  /** Session-wide instructions for the developer channel (attachment delivery). */
  readonly attachmentInstructions?: string;
}): Effect.Effect<
  CodexTurnStartParamsWithCollaborationMode,
  CodexErrors.CodexAppServerProtocolParseError
> {
  const config = runtimeModeToThreadConfig(input.runtimeMode);
  const isProjectBot = input.projectBotPermissions !== undefined;
  const collaborationMode = buildCodexCollaborationMode({
    role: isProjectBot ? "project-bot" : undefined,
    ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.customSystemPrompt ? { customSystemPrompt: input.customSystemPrompt } : {}),
    ...(input.tokenReductionInstructions
      ? { tokenReductionInstructions: input.tokenReductionInstructions }
      : {}),
    ...(input.hostContextInstructions
      ? { hostContextInstructions: input.hostContextInstructions }
      : {}),
    ...(input.attachmentInstructions
      ? { attachmentInstructions: input.attachmentInstructions }
      : {}),
  });

  // Without a collaboration mode there is no developer channel: the
  // instructions then lead the prompt, unless it is a native command.
  const prompt =
    collaborationMode === undefined &&
    input.attachmentInstructions &&
    input.prompt &&
    !isSlashCommandInput(input.prompt)
      ? `${input.attachmentInstructions}\n\n${input.prompt}`
      : input.prompt;
  const turnInput: Array<EffectCodexSchema.V2TurnStartParams__UserInput> = [];
  if (prompt) {
    turnInput.push({
      type: "text",
      text: prompt,
    });
  }
  for (const attachment of input.attachments ?? []) {
    turnInput.push(attachment);
  }

  // Ask mode forces a read-only sandbox so the turn cannot edit files,
  // regardless of the thread's runtime mode.
  const sandboxPolicy: EffectCodexSchema.V2TurnStartParams__SandboxPolicy =
    input.interactionMode === "ask"
      ? { type: "readOnly" }
      : runtimeModeToTurnSandboxPolicy(input.runtimeMode);

  return Schema.decodeUnknownEffect(CodexTurnStartParamsWithCollaborationMode)({
    threadId: input.threadId,
    input: turnInput,
    approvalPolicy: isProjectBot ? CODEX_PROJECT_BOT_APPROVAL_POLICY : config.approvalPolicy,
    approvalsReviewer: config.approvalsReviewer,
    ...(isProjectBot ? { permissions: input.projectBotPermissions } : { sandboxPolicy }),
    ...(input.model ? { model: input.model } : {}),
    ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    // The transcript renders reasoning summaries; "auto" asks for the richest
    // summarizer the model supports instead of relying on local config.
    summary: "auto",
    ...(collaborationMode ? { collaborationMode } : {}),
    ...(isProjectBot && collaborationMode?.settings.developer_instructions
      ? {
          additionalContext: codexProjectBotContext(
            collaborationMode.settings.developer_instructions,
          ),
        }
      : {}),
  }).pipe(
    Effect.mapError((error) => toProtocolParseError("Invalid turn/start request payload", error)),
  );
}

export function buildTurnSteerParams(input: {
  readonly threadId: string;
  readonly expectedTurnId: TurnId;
  readonly messageId: MessageId;
  readonly prompt?: string;
  readonly attachments?: ReadonlyArray<{ readonly type: "image"; readonly url: string }>;
}): Effect.Effect<
  EffectCodexSchema.V2TurnSteerParams,
  CodexErrors.CodexAppServerProtocolParseError
> {
  const turnInput: Array<EffectCodexSchema.V2TurnSteerParams__UserInput> = [];
  if (input.prompt) turnInput.push({ type: "text", text: input.prompt });
  for (const attachment of input.attachments ?? []) turnInput.push(attachment);
  return Schema.decodeUnknownEffect(EffectCodexSchema.V2TurnSteerParams)({
    threadId: input.threadId,
    expectedTurnId: input.expectedTurnId,
    clientUserMessageId: input.messageId,
    input: turnInput,
  }).pipe(
    Effect.mapError((error) => toProtocolParseError("Invalid turn/steer request payload", error)),
  );
}

type CodexThreadOpenResponse =
  | CodexRpc.ClientRequestResponsesByMethod["thread/start"]
  | CodexRpc.ClientRequestResponsesByMethod["thread/resume"];

type CodexThreadOpenMethod = "thread/start" | "thread/resume";

interface CodexThreadOpenClient {
  readonly request: <M extends CodexThreadOpenMethod>(
    method: M,
    payload: CodexRpc.ClientRequestParamsByMethod[M],
  ) => Effect.Effect<CodexRpc.ClientRequestResponsesByMethod[M], CodexErrors.CodexAppServerError>;
  /** Untyped, for `thread/read` metadata and `thread/fork` with fields newer than the schema. */
  readonly raw: {
    readonly request: (
      method: string,
      payload?: unknown,
    ) => Effect.Effect<unknown, CodexErrors.CodexAppServerError>;
  };
}

/** The model provider Codex stored for a thread. */
const CodexThreadModelProvider = Schema.Struct({
  thread: Schema.Struct({ modelProvider: Schema.String }),
});

const decodeForkedThread = Schema.decodeUnknownEffect(EffectCodexSchema.V2ThreadForkResponse);

/**
 * A client for a bot's thread, which fails unless Codex says the thread runs under the bot's own
 * permissions. The vendored schema lacks that field, so this reads every answer before decoding it.
 */
const projectBotThreadClient = (
  client: CodexThreadOpenClient,
  permissions: string,
): CodexThreadOpenClient => {
  const openRaw = (method: string, payload?: unknown) =>
    client.raw.request(method, payload).pipe(
      Effect.filterOrFail(
        (response) => method === "thread/read" || isCodexProjectBotThread(response, permissions),
        () =>
          new CodexErrors.CodexAppServerRequestError({
            code: -32600,
            errorMessage:
              "Codex did not confirm that this project's bot can only read, so Ryco stopped it.",
          }),
      ),
    );
  return {
    raw: { request: openRaw },
    request: <M extends CodexThreadOpenMethod>(
      method: M,
      payload: CodexRpc.ClientRequestParamsByMethod[M],
    ) =>
      openRaw(method, payload).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(CodexRpc.CLIENT_REQUEST_RESPONSES[method])),
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new CodexErrors.CodexAppServerProtocolParseError({
              detail: `Codex returned an unexpected ${method} response.`,
              cause,
            }),
          ),
        ),
      ),
  };
};

/** Codex refuses a thread of Ryco's API endpoint in a process that does not define that provider. */
const isApiEndpointThreadError = (error: CodexErrors.CodexAppServerError): boolean =>
  error._tag === "CodexAppServerRequestError" &&
  error.message.includes(CODEX_API_ENDPOINT_PROVIDER_ID);

export const openCodexThread = (input: {
  readonly client: CodexThreadOpenClient;
  readonly threadId: ThreadId;
  readonly runtimeMode: RuntimeMode;
  /** Set for a project's bot. */
  readonly projectBot?: CodexProjectBotSetup | undefined;
  readonly cwd: string;
  readonly requestedModel: string | undefined;
  readonly serviceTier: CodexServiceTier | undefined;
  readonly resumeThreadId: string | undefined;
  readonly deviceToolBinding?: DeviceToolBinding | null;
  readonly agentControl?: CodexAgentControlInjection | undefined;
  readonly agentTools?: ProviderSessionAgentTools | undefined;
  /** The process sends its requests to an API endpoint of its own (`codexApiEndpoint`). */
  readonly apiEndpoint?: boolean | undefined;
}): Effect.Effect<CodexThreadOpenResponse, CodexErrors.CodexAppServerError> => {
  const resumeThreadId = input.resumeThreadId;
  const client = input.projectBot
    ? projectBotThreadClient(input.client, input.projectBot.permissions)
    : input.client;
  const startParams = buildThreadStartParams({
    cwd: input.cwd,
    runtimeMode: input.runtimeMode,
    ...(input.projectBot ? { projectBot: codexProjectBotConfig(input.projectBot) } : {}),
    model: input.requestedModel,
    serviceTier: input.serviceTier,
    ...(input.deviceToolBinding !== undefined
      ? { deviceToolBinding: input.deviceToolBinding }
      : {}),
    ...(input.agentControl ? { agentControl: input.agentControl } : {}),
    ...(input.agentTools ? { agentTools: input.agentTools } : {}),
  });

  if (resumeThreadId === undefined) {
    return client.request("thread/start", startParams);
  }

  // A thread keeps the model provider it was created with: resumed as it is, a thread from before
  // the endpoint was set would go on using the login, and Codex refuses to change it. A fork takes
  // the provider of this process and carries the conversation and its turn ids over.
  const forkToThisProvider = Effect.suspend(() =>
    client.raw
      .request("thread/fork", {
        threadId: resumeThreadId,
        ...startParams,
        ephemeral: false,
        excludeTurns: true,
      })
      .pipe(
        Effect.flatMap((response) =>
          decodeForkedThread(response).pipe(
            Effect.mapError(
              (cause) =>
                new CodexErrors.CodexAppServerProtocolParseError({
                  detail: "Codex returned an unexpected thread/fork response.",
                  cause,
                }),
            ),
          ),
        ),
        Effect.tap((response) =>
          Effect.logInfo("moved a Codex thread to this instance's model provider", {
            threadId: input.threadId,
            from: resumeThreadId,
            to: response.thread.id,
            modelProvider: response.modelProvider,
          }),
        ),
      ),
  );

  const resume = Effect.suspend(() =>
    client
      .request("thread/resume", {
        threadId: resumeThreadId,
        ...startParams,
        // Ryco owns the transcript. Hydrating it here can exceed the protocol frame limit.
        excludeTurns: true,
        initialTurnsPage: { limit: 1, sortDirection: "desc", itemsView: "notLoaded" },
      })
      .pipe(
        // Preserve active-turn recovery using only the latest turn metadata.
        Effect.map((response) => ({
          ...response,
          thread: {
            ...response.thread,
            turns: response.initialTurnsPage?.data ?? response.thread.turns,
          },
        })),
        Effect.mapError((error) =>
          error.message.includes("already has an active writer")
            ? new CodexErrors.CodexAppServerRequestError({
                code: -32600,
                errorMessage:
                  "This Codex thread already has an active writer in another process. Its history can still be recovered. Release the thread in that process before continuing it here.",
              })
            : error,
        ),
      ),
  );

  if (!input.apiEndpoint) {
    return resume.pipe(Effect.catchIf(isApiEndpointThreadError, () => forkToThisProvider));
  }
  // Whatever the lookup below missed: a turn must never go past the endpoint unnoticed.
  const resumeOnEndpoint = resume.pipe(
    Effect.filterOrFail(
      (response) => response.modelProvider === CODEX_API_ENDPOINT_PROVIDER_ID,
      (response) =>
        new CodexErrors.CodexAppServerRequestError({
          code: -32600,
          errorMessage: `Codex resumed this thread with its model provider "${response.modelProvider}" instead of this instance's API endpoint, so Ryco stopped it. Try again.`,
        }),
    ),
  );
  return client.raw.request("thread/read", { threadId: resumeThreadId }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CodexThreadModelProvider)),
    Effect.map(({ thread }) => thread.modelProvider === CODEX_API_ENDPOINT_PROVIDER_ID),
    // An unreadable thread fails its resume too, with the error callers recognize.
    Effect.orElseSucceed(() => true),
    Effect.flatMap((ownProvider): typeof resumeOnEndpoint | typeof forkToThisProvider =>
      ownProvider ? resumeOnEndpoint : forkToThisProvider,
    ),
  );
};

interface CodexThreadRevertClient {
  readonly raw: {
    readonly request: (
      method: string,
      payload?: unknown,
    ) => Effect.Effect<unknown, CodexErrors.CodexAppServerError>;
  };
  readonly request: (
    method: "thread/rollback",
    payload: CodexRpc.ClientRequestParamsByMethod["thread/rollback"],
  ) => Effect.Effect<
    CodexRpc.ClientRequestResponsesByMethod["thread/rollback"],
    CodexErrors.CodexAppServerError
  >;
}

// `thread/revert` is newer than the vendored schema; decode only what is used.
const CodexThreadRevertResponse = Schema.Struct({
  thread: Schema.Struct({ id: Schema.String }),
});

function isUnknownCodexMethod(error: CodexErrors.CodexAppServerError): boolean {
  return (
    Schema.is(CodexErrors.CodexAppServerRequestError)(error) &&
    (error.code === -32601 ||
      (error.code === -32600 && /unknown variant/i.test(error.errorMessage)))
  );
}

/**
 * Makes a Codex thread forget its newest turns. Current binaries replace the
 * durable history with the prefix before `beforeTurnId` (`thread/revert`); old
 * binaries only know the deprecated `thread/rollback`. Neither touches files.
 */
export const revertCodexThread = (
  client: CodexThreadRevertClient,
  input: {
    readonly threadId: string;
    readonly beforeTurnId?: string | undefined;
    readonly numTurns: number;
  },
): Effect.Effect<CodexThreadSnapshot, CodexErrors.CodexAppServerError> => {
  const legacyRollback = (revertError: CodexErrors.CodexAppServerError | undefined) =>
    client.request("thread/rollback", { threadId: input.threadId, numTurns: input.numTurns }).pipe(
      Effect.as<CodexThreadSnapshot>({ threadId: input.threadId, turns: [] }),
      Effect.catch((rollbackError) =>
        !isUnknownCodexMethod(rollbackError)
          ? Effect.fail(rollbackError)
          : // A legacy-history thread on a new binary: report Codex's own reason.
            Effect.fail(
              revertError ??
                new CodexErrors.CodexAppServerRequestError({
                  code: -32601,
                  errorMessage: "This Codex version can't rewind threads.",
                }),
            ),
      ),
    );
  if (input.beforeTurnId === undefined) return legacyRollback(undefined);
  return client.raw
    .request("thread/revert", { threadId: input.threadId, beforeTurnId: input.beforeTurnId })
    .pipe(
      Effect.flatMap((raw) =>
        Schema.decodeUnknownEffect(CodexThreadRevertResponse)(raw).pipe(
          Effect.mapError((error) =>
            toProtocolParseError("Invalid thread/revert response payload", error),
          ),
        ),
      ),
      Effect.as<CodexThreadSnapshot>({ threadId: input.threadId, turns: [] }),
      Effect.catch((error) =>
        Schema.is(CodexErrors.CodexAppServerRequestError)(error)
          ? legacyRollback(error)
          : Effect.fail(error),
      ),
    );
};

/** How long Codex gets to take a compaction request and start its turn. */
export const CODEX_COMPACTION_START_TIMEOUT: Duration.Input = Duration.seconds(30);

interface CodexCompactionClient {
  readonly raw: {
    readonly request: (
      method: string,
      payload?: unknown,
    ) => Effect.Effect<unknown, CodexErrors.CodexAppServerError>;
  };
}

/**
 * Codex's own compaction on request. `thread/compact/start` answers `{}` without naming a turn,
 * and Codex may report the turn it starts before or after that answer, so the root thread's next
 * `turn/started` is the compaction's turn. That holds only while nothing else can start a turn:
 * compaction is refused while a turn runs or a `turn/start` is on its way, and a `turn/start`
 * (`sendingTurn`) waits while a compaction waits for its turn. One compaction waits at a time.
 */
export function makeCodexCompactionStarter(
  client: CodexCompactionClient,
  options: {
    /** Whether the root thread has a turn running. */
    readonly turnRunning: () => boolean;
  },
) {
  let pending:
    | {
        readonly providerThreadId: string;
        readonly turn: Deferred.Deferred<TurnId>;
        /** Done once the compaction returned or failed. */
        readonly settled: Deferred.Deferred<void>;
      }
    | undefined;
  let turnStartsInFlight = 0;

  return {
    /** Whether a compaction still waits for its turn. */
    waiting: (): boolean => pending !== undefined,
    /**
     * Each `turn/started` the runtime takes as its own. Only a turn of the thread a compaction
     * waits on settles it; a child thread's turn never does.
     */
    turnStarted: (providerThreadId: string, turnId: TurnId): Effect.Effect<void> =>
      Effect.suspend(() => {
        const waiter = pending;
        if (waiter === undefined || waiter.providerThreadId !== providerThreadId) {
          return Effect.void;
        }
        pending = undefined;
        return Deferred.succeed(waiter.turn, turnId).pipe(Effect.asVoid);
      }),
    /**
     * Runs `send`, a `turn/start`, once no compaction waits for its turn, and refuses compaction
     * until it returns: the turn it starts would be taken for the compaction's. `send` marks its
     * turn running before it returns, which keeps compaction refused from then on.
     */
    sendingTurn: <A, E, R>(send: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        // Checked again after each wait, with no step between the last check and the count.
        for (let waiter = pending; waiter !== undefined; waiter = pending) {
          yield* Deferred.await(waiter.settled);
        }
        turnStartsInFlight += 1;
        return yield* send.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              turnStartsInFlight -= 1;
            }),
          ),
        );
      }),
    /**
     * Asks Codex to compact `providerThreadId` and returns the turn it starts. The wait is in
     * place before the request is sent, so a turn that starts before the answer counts. A refused
     * request, or a turn that does not start in time, drops the wait and is never sent again:
     * Codex may have taken it.
     */
    start: (input: {
      readonly threadId: ThreadId;
      readonly providerThreadId: string;
      readonly timeout?: Duration.Input;
    }): Effect.Effect<TurnId, CodexSessionRuntimeCompactionNotStartedError> => {
      const timeoutMs = Duration.toMillis(
        Duration.fromInputUnsafe(input.timeout ?? CODEX_COMPACTION_START_TIMEOUT),
      );
      const notStarted = (detail: string, cause?: unknown) =>
        new CodexSessionRuntimeCompactionNotStartedError({
          threadId: input.threadId,
          detail,
          ...(cause !== undefined ? { cause } : {}),
        });
      return Effect.acquireUseRelease(
        // One synchronous step: nothing can start a turn between these checks and the wait.
        Effect.suspend(() => {
          if (pending !== undefined) {
            return Effect.fail(notStarted("another compaction is still starting."));
          }
          if (turnStartsInFlight > 0 || options.turnRunning()) {
            return Effect.fail(notStarted("a turn is running. Compact once it finishes."));
          }
          const waiter = {
            providerThreadId: input.providerThreadId,
            turn: Deferred.makeUnsafe<TurnId>(),
            settled: Deferred.makeUnsafe<void>(),
          };
          pending = waiter;
          return Effect.succeed(waiter);
        }),
        (waiter) =>
          client.raw.request("thread/compact/start", { threadId: input.providerThreadId }).pipe(
            Effect.mapError((cause) => notStarted(cause.message, cause)),
            Effect.andThen(Deferred.await(waiter.turn)),
            timeoutWhileResponsiveOrElse({
              duration: timeoutMs,
              orElse: () =>
                Effect.fail(
                  notStarted(
                    `no compaction turn started within ${timeoutMs / 1000} seconds. It may still start; check the thread before compacting again.`,
                  ),
                ),
            }),
          ),
        (waiter) =>
          Effect.suspend(() => {
            if (pending === waiter) pending = undefined;
            return Deferred.succeed(waiter.settled, undefined).pipe(Effect.asVoid);
          }),
      );
    },
  };
}

function readNotificationThreadId(notification: CodexServerNotification): string | undefined {
  switch (notification.method) {
    case "thread/started":
      return notification.params.thread.id;
    case "error":
    case "thread/status/changed":
    case "thread/archived":
    case "thread/unarchived":
    case "thread/closed":
    case "thread/name/updated":
    case "thread/tokenUsage/updated":
    case "thread/goal/updated":
    case "thread/goal/cleared":
    case "turn/started":
    case "hook/started":
    case "turn/completed":
    case "hook/completed":
    case "turn/diff/updated":
    case "turn/plan/updated":
    case "item/started":
    case "item/autoApprovalReview/started":
    case "item/autoApprovalReview/completed":
    case "item/completed":
    case "rawResponseItem/completed":
    case "item/agentMessage/delta":
    case "item/plan/delta":
    case "item/commandExecution/outputDelta":
    case "item/commandExecution/terminalInteraction":
    case "item/fileChange/outputDelta":
    case "item/fileChange/patchUpdated":
    case "serverRequest/resolved":
    case "item/mcpToolCall/progress":
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/summaryPartAdded":
    case "item/reasoning/textDelta":
    case "thread/compacted":
    case "thread/realtime/started":
    case "thread/realtime/itemAdded":
    case "thread/realtime/transcript/delta":
    case "thread/realtime/transcript/done":
    case "thread/realtime/outputAudio/delta":
    case "thread/realtime/sdp":
    case "thread/realtime/error":
    case "thread/realtime/closed":
      return notification.params.threadId;
    default:
      return undefined;
  }
}

function readRouteFields(notification: CodexServerNotification): {
  readonly turnId: TurnId | undefined;
  readonly itemId: ProviderItemId | undefined;
} {
  switch (notification.method) {
    case "thread/started":
      return {
        turnId: undefined,
        itemId: undefined,
      };
    case "turn/started":
    case "turn/completed":
      return {
        turnId: TurnId.make(notification.params.turn.id),
        itemId: undefined,
      };
    case "error":
      return {
        turnId: TurnId.make(notification.params.turnId),
        itemId: undefined,
      };
    case "turn/diff/updated":
    case "turn/plan/updated":
      return {
        turnId: TurnId.make(notification.params.turnId),
        itemId: undefined,
      };
    case "serverRequest/resolved":
      return {
        turnId: undefined,
        itemId: undefined,
      };
    case "item/started":
    case "item/completed":
      return {
        turnId: TurnId.make(notification.params.turnId),
        itemId: ProviderItemId.make(notification.params.item.id),
      };
    case "item/agentMessage/delta":
    case "item/plan/delta":
    case "item/commandExecution/outputDelta":
    case "item/commandExecution/terminalInteraction":
    case "item/fileChange/outputDelta":
    case "item/fileChange/patchUpdated":
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/summaryPartAdded":
    case "item/reasoning/textDelta":
      return {
        turnId: TurnId.make(notification.params.turnId),
        itemId: ProviderItemId.make(notification.params.itemId),
      };
    default:
      return {
        turnId: undefined,
        itemId: undefined,
      };
  }
}

function rememberCollabReceiverTurns(
  collabReceiverTurns: Map<string, TurnId>,
  notification: CodexServerNotification,
  parentTurnId: TurnId | undefined,
): void {
  if (!parentTurnId) {
    return;
  }

  if (notification.method !== "item/started" && notification.method !== "item/completed") {
    return;
  }

  if (notification.params.item.type !== "collabAgentToolCall") {
    return;
  }

  for (const receiverThreadId of notification.params.item.receiverThreadIds) {
    collabReceiverTurns.set(receiverThreadId, parentTurnId);
  }
}

function shouldSuppressChildConversationNotification(
  method: CodexRpc.ServerNotificationMethod,
): boolean {
  return (
    method === "thread/started" ||
    method === "thread/status/changed" ||
    method === "thread/archived" ||
    method === "thread/unarchived" ||
    method === "thread/closed" ||
    method === "thread/compacted" ||
    method === "thread/name/updated" ||
    method === "thread/tokenUsage/updated" ||
    method === "thread/goal/updated" ||
    method === "thread/goal/cleared" ||
    method === "turn/started" ||
    method === "turn/completed" ||
    method === "turn/plan/updated" ||
    method === "item/plan/delta"
  );
}

/**
 * Native collab child-agent tracking (multi-agent v2). Under v2 subagents are
 * full app-server threads: identity arrives on `thread/started` with
 * source.subAgent.thread_spawn, lifecycle on `subAgentActivity` items and the
 * child thread's own turn/status/tokenUsage notifications. The runtime
 * registers children from those explicit signals, intercepts their
 * notifications before parent-timeline mapping, and re-emits them as
 * synthetic `collabAgent/*` provider events the adapter turns into task.*
 * runtime events (timelineBypass keeps them out of the parent chat).
 *
 * Registration is deliberately explicit-signals-only: a child whose first
 * notification precedes registration passes through as today (no regression
 * vs main, which passes everything through).
 */
interface CollabChildAgentState {
  readonly agentThreadId: string;
  readonly nickname: string | undefined;
  readonly role: string | undefined;
  readonly agentPath: string | undefined;
  readonly depth: number | undefined;
  readonly parentThreadId: string | undefined;
  /**
   * Parent canonical turn active when the child registered. Stamped on every
   * synthetic collabAgent/* event so clients can batch a fleet by its spawn
   * turn — without it, separate fleets in one thread collapse into a single
   * "direct:no-turn" CTA.
   */
  readonly spawnTurnId: TurnId | undefined;
}

function readThreadSpawnSource(thread: { readonly source: unknown }):
  | {
      nickname: string | undefined;
      role: string | undefined;
      agentPath: string | undefined;
      depth: number | undefined;
      parentThreadId: string | undefined;
    }
  | undefined {
  const source = thread.source;
  if (typeof source !== "object" || source === null || !("subAgent" in source)) {
    return undefined;
  }
  const subAgent = (source as { subAgent: unknown }).subAgent;
  if (typeof subAgent !== "object" || subAgent === null || !("thread_spawn" in subAgent)) {
    return undefined;
  }
  const spawn = (subAgent as { thread_spawn: unknown }).thread_spawn;
  if (typeof spawn !== "object" || spawn === null) {
    return undefined;
  }
  const record = spawn as Record<string, unknown>;
  return {
    nickname: typeof record.agent_nickname === "string" ? record.agent_nickname : undefined,
    role: typeof record.agent_role === "string" ? record.agent_role : undefined,
    agentPath: typeof record.agent_path === "string" ? record.agent_path : undefined,
    depth: typeof record.depth === "number" ? record.depth : undefined,
    parentThreadId:
      typeof record.parent_thread_id === "string" ? record.parent_thread_id : undefined,
  };
}

/**
 * How a notification addressed to a REGISTERED child thread is handled.
 *
 * Exported and pure so the routing table can be asserted against captured
 * wire traces (see codexMultiAgentWire.json) rather than only read.
 *
 * - "agent-event": map to a synthetic collabAgent/* event (Agents surface).
 * - "parent": pass through to the parent path — it carries state the parent
 *   still owns (approval correlation cleanup).
 * - "drop": genuine child chatter with no parent meaning (deltas, name and
 *   plan updates).
 *
 * Default is "drop" ONLY for the enumerated chatter; anything unrecognized
 * routes to "parent" so new wire methods surface instead of vanishing.
 */
export type CodexChildNotificationRoute = "agent-event" | "parent" | "drop";

const CHILD_AGENT_EVENT_METHODS: ReadonlySet<string> = new Set([
  "turn/started",
  "turn/completed",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "item/started",
  "item/completed",
  "thread/closed",
  "error",
]);

const CHILD_CHATTER_METHODS: ReadonlySet<string> = new Set([
  "item/agentMessage/delta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/plan/delta",
  "turn/plan/updated",
  "turn/diff/updated",
  "thread/name/updated",
  "thread/settings/updated",
  "rawResponseItem/completed",
  // Child-owned thread lifecycle: the parent adapter maps these onto the
  // PARENT thread (archived/compacted state), so a child compacting would
  // rewrite the parent. Mirrors the v1 suppressor list — dropping them is
  // the pre-existing behavior for collab children.
  "thread/archived",
  "thread/unarchived",
  "thread/compacted",
  // Registration path 1 handles a child's first thread/started; a repeat
  // must not reach the parent (it would restart the parent's thread state).
  "thread/started",
]);

export function routeCodexChildNotification(method: string): CodexChildNotificationRoute {
  if (CHILD_AGENT_EVENT_METHODS.has(method)) {
    return "agent-event";
  }
  if (CHILD_CHATTER_METHODS.has(method)) {
    return "drop";
  }
  // Unknown or parent-owned (serverRequest/resolved, approvals, …).
  return "parent";
}

function toCodexUserInputAnswer(
  questionId: string,
  value: ProviderUserInputAnswers[string],
): Effect.Effect<
  EffectCodexSchema.ToolRequestUserInputResponse__ToolRequestUserInputAnswer,
  CodexSessionRuntimeInvalidUserInputAnswersError
> {
  if (typeof value === "string") {
    return Effect.succeed({ answers: [value] });
  }
  if (Array.isArray(value)) {
    const answers = value.filter((entry): entry is string => typeof entry === "string");
    return Effect.succeed({ answers });
  }
  if (Schema.is(CodexUserInputAnswerObject)(value)) {
    return Effect.succeed({ answers: value.answers });
  }
  return Effect.fail(new CodexSessionRuntimeInvalidUserInputAnswersError({ questionId }));
}

function toCodexUserInputAnswers(
  answers: ProviderUserInputAnswers,
): Effect.Effect<
  EffectCodexSchema.ToolRequestUserInputResponse["answers"],
  CodexSessionRuntimeInvalidUserInputAnswersError
> {
  return Effect.forEach(
    Object.entries(answers),
    ([questionId, value]) =>
      toCodexUserInputAnswer(questionId, value).pipe(
        Effect.map((answer) => [questionId, answer] as const),
      ),
    { concurrency: 1 },
  ).pipe(Effect.map((entries) => Object.fromEntries(entries)));
}

const CodexThreadSampleResponse = Schema.Struct({
  text: Schema.optional(Schema.NullOr(Schema.String)),
});

function toProtocolParseError(
  detail: string,
  cause: Schema.SchemaError,
): CodexErrors.CodexAppServerProtocolParseError {
  return new CodexErrors.CodexAppServerProtocolParseError({
    detail: `${detail}: ${formatSchemaIssue(cause.issue)}`,
    cause,
  });
}

function currentProviderThreadId(session: ProviderSession): string | undefined {
  return readResumeCursorThreadId(session.resumeCursor);
}

function updateSession(
  sessionRef: Ref.Ref<ProviderSession>,
  updates: Partial<ProviderSession> | ((session: ProviderSession) => Partial<ProviderSession>),
): Effect.Effect<void> {
  return Ref.update(sessionRef, (session) => ({
    ...session,
    ...(typeof updates === "function" ? updates(session) : updates),
    updatedAt: new Date().toISOString(),
  }));
}

function parseThreadSnapshot(
  response: EffectCodexSchema.V2ThreadReadResponse | EffectCodexSchema.V2ThreadRollbackResponse,
): CodexThreadSnapshot {
  return {
    threadId: response.thread.id,
    turns: response.thread.turns.map((turn) => ({
      id: TurnId.make(turn.id),
      items: turn.items,
      status: turn.status,
      ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
    })),
  };
}

/** Reads a stored thread, with every turn, over an initialized app-server client. */
export const requestStoredCodexThread = (
  client: CodexClient.CodexAppServerClientShape,
  providerThreadId: string,
) =>
  client
    .request("thread/read", { threadId: providerThreadId, includeTurns: true })
    .pipe(Effect.map(parseThreadSnapshot));

export const makeCodexSessionRuntime = (
  options: CodexSessionRuntimeOptions,
): Effect.Effect<
  CodexSessionRuntimeShape,
  CodexErrors.CodexAppServerError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const runtimeScope = yield* Scope.Scope;
    let deviceTurnActive = false;
    const isProjectBot = options.role === "project-bot";
    const projectBotPermissions = isProjectBot ? makeCodexProjectBotPermissions() : undefined;
    const deviceToolBinding = isProjectBot
      ? null
      : createProcessDeviceToolBinding({
          threadId: options.threadId,
          isTurnActive: () => deviceTurnActive,
        });
    if (deviceToolBinding) {
      yield* Scope.addFinalizer(
        runtimeScope,
        Effect.sync(() => deviceToolBinding.dispose()),
      );
    }
    const events = yield* Queue.bounded<ProviderEvent>(2_048);
    const pendingApprovalsRef = yield* Ref.make(new Map<ApprovalRequestId, PendingApproval>());
    const approvalCorrelationsRef = yield* Ref.make(new Map<string, ApprovalCorrelation>());
    const optionalQuestions = new CodexOptionalQuestions();
    const pendingUserInputsRef = yield* Ref.make(new Map<ApprovalRequestId, PendingUserInput>());
    const pendingElicitationsRef = yield* Ref.make(
      new Map<ApprovalRequestId, PendingElicitation>(),
    );
    const collabReceiverTurnsRef = yield* Ref.make(new Map<string, TurnId>());
    const collabChildAgentsRef = yield* Ref.make(new Map<string, CollabChildAgentState>());
    /** Child provider-thread id → its currently running provider turn id. */
    const collabChildLiveTurnsRef = yield* Ref.make(new Map<string, string>());
    // Only potentially active children need polling. Revisions fence reads against
    // newer notifications, including a follow-up that starts while a read is pending.
    const childRevisions = new Map<string, number>();
    const unsettledChildren = new Set<string>();
    /**
     * The polling loop sleeps while no child is unsettled and wakes when one becomes so. A child
     * whose notifications moved its revision since the last tick is still talking: only silent
     * ones are read (a missed settlement is what the poll is for).
     */
    const unsettledChildWake = yield* Queue.sliding<void>(1);
    const polledChildRevisions = new Map<string, number>();
    const reconciledChildStatuses = new Map<string, string>();
    const closedRef = yield* Ref.make(false);

    // `~` is not shell-expanded when env vars are set via
    // `child_process.spawn`; `expandHomePath` lets a configured
    // `CODEX_HOME=~/.codex_work` reach codex as an absolute path.
    const resolvedHomePath = options.homePath ? expandHomePath(options.homePath) : undefined;
    // Codex and every command it runs carry the thread's id, so the servers it leaves running
    // stay listed under this thread (`localServers/threadAttributionEnv.ts`).
    const env = {
      ...withTokenSavingEnvironment(
        withThreadAttribution(options.environment, options.threadId),
        options.tokenSaving,
      ),
      ...(resolvedHomePath ? { CODEX_HOME: resolvedHomePath } : {}),
    };
    const child = yield* spawnAgentProcess(
      spawner,
      options.processPriority,
      ChildProcess.make(options.binaryPath, codexAppServerArgs(options.environment), {
        cwd: options.cwd,
        env,
        shell: process.platform === "win32",
      }),
    ).pipe(
      Effect.provideService(Scope.Scope, runtimeScope),
      Effect.mapError(
        (cause) =>
          new CodexErrors.CodexAppServerSpawnError({
            command: `${options.binaryPath} app-server`,
            cause,
          }),
      ),
    );

    const transportFailure = yield* Deferred.make<CodexErrors.CodexAppServerError>();
    const clientContext = yield* CodexClient.layerChildProcess(child, {
      onTermination: (error) => Deferred.succeed(transportFailure, error).pipe(Effect.asVoid),
      timeoutOrElse: timeoutWhileResponsiveOrElse,
    }).pipe(Layer.build, Effect.provideService(Scope.Scope, runtimeScope));
    const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
      Effect.provide(clientContext),
    );
    const serverNotifications = yield* Queue.bounded<CodexServerNotification>(512);

    const initialSession = {
      provider: PROVIDER,
      ...(options.providerInstanceId ? { providerInstanceId: options.providerInstanceId } : {}),
      runtimeSessionId: options.runtimeSessionId,
      status: "connecting",
      runtimeMode: options.runtimeMode,
      tokenMode: options.tokenMode,
      ...(options.role !== undefined ? { role: options.role } : {}),
      cwd: options.cwd,
      ...(options.model ? { model: options.model } : {}),
      threadId: options.threadId,
      ...(options.resumeCursor !== undefined ? { resumeCursor: options.resumeCursor } : {}),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } satisfies ProviderSession;
    const sessionRef = yield* Ref.make<ProviderSession>(initialSession);
    const compaction = makeCodexCompactionStarter(client, {
      turnRunning: () => Ref.getUnsafe(sessionRef).activeTurnId !== undefined,
    });
    const offerEvent = (event: ProviderEvent) => Queue.offer(events, event).pipe(Effect.asVoid);

    const emitEvent = (event: Omit<ProviderEvent, "id" | "provider" | "createdAt">) =>
      Effect.flatMap(
        Effect.sync(() => crypto.randomUUID()),
        (id) =>
          offerEvent({
            id: EventId.make(id),
            provider: PROVIDER,
            ...(options.providerInstanceId
              ? { providerInstanceId: options.providerInstanceId }
              : {}),
            createdAt: new Date().toISOString(),
            ...event,
          }),
      );
    const emitSessionEvent = (method: string, message: string) =>
      emitEvent({
        kind: "session",
        threadId: options.threadId,
        method,
        message,
      });

    yield* Deferred.await(transportFailure).pipe(
      Effect.flatMap((error) =>
        Ref.get(closedRef).pipe(
          Effect.flatMap((closed) =>
            closed
              ? Effect.void
              : Effect.gen(function* () {
                  deviceTurnActive = false;
                  yield* updateSession(sessionRef, {
                    status: "error",
                    activeTurnId: undefined,
                    lastError: "Codex connection was lost. Reopen the chat to recover its history.",
                  });
                  yield* emitSessionEvent(
                    "session/exited",
                    `Codex connection lost (${error._tag}).`,
                  );
                  // Only the child owned by this runtime is retired. Keep the resume
                  // cursor so recovery cannot accidentally switch to a new thread.
                  yield* child.kill().pipe(Effect.ignore);
                }),
          ),
        ),
      ),
      Effect.forkIn(runtimeScope),
    );

    const settlePendingApprovals = (decision: ProviderApprovalDecision) =>
      Ref.get(pendingApprovalsRef).pipe(
        Effect.flatMap((pendingApprovals) =>
          Effect.forEach(
            Array.from(pendingApprovals.values()),
            (pendingApproval) =>
              Deferred.succeed(pendingApproval.decision, decision).pipe(Effect.ignore),
            { discard: true },
          ),
        ),
      );

    const settlePendingUserInputs = (answers: ProviderUserInputAnswers) =>
      Ref.get(pendingUserInputsRef).pipe(
        Effect.flatMap((pendingUserInputs) =>
          Effect.forEach(
            Array.from(pendingUserInputs.values()),
            (pendingUserInput) =>
              Deferred.succeed(pendingUserInput.answers, answers).pipe(Effect.ignore),
            { discard: true },
          ),
        ),
      );

    /**
     * Ends one open elicitation exactly once: answers Codex and closes the question. Returns false
     * when another path (answer, timeout, close, Codex resolving it) already ended it.
     */
    const finishElicitation = (
      requestId: ApprovalRequestId,
      response: CodexElicitationResponse,
      answers: ProviderUserInputAnswers,
    ) =>
      Effect.gen(function* () {
        const pending = yield* Ref.modify(pendingElicitationsRef, (current) => {
          const found = current.get(requestId);
          if (!found) return [undefined, current] as const;
          const next = new Map(current);
          next.delete(requestId);
          return [found, next] as const;
        });
        if (!pending) return false;
        yield* Deferred.succeed(pending.response, response);
        yield* emitEvent({
          kind: "notification",
          threadId: options.threadId,
          method: "mcpServer/elicitation/request/answered",
          requestId: pending.requestId,
          ...(pending.turnId ? { turnId: pending.turnId } : {}),
          payload: {
            answers,
            action: response.action,
            // Cancel is never a user's answer: timeout, close, turn end or Codex giving up.
            ...(response.action === "cancel" ? { cancelled: true } : {}),
          },
        });
        return true;
      });

    const settlePendingElicitations = Ref.get(pendingElicitationsRef).pipe(
      Effect.flatMap((pending) =>
        Effect.forEach(
          Array.from(pending.keys()),
          (requestId) => finishElicitation(requestId, CODEX_ELICITATION_CANCEL, {}),
          { discard: true },
        ),
      ),
    );

    /**
     * Registers v2 collab children and re-emits their notifications as
     * synthetic `collabAgent/*` events for the adapter's task.* synthesis.
     * Returns true when the notification was fully handled (must not reach
     * parent-timeline mapping).
     */
    const interceptCollabChildNotification = (notification: CodexServerNotification) =>
      Effect.gen(function* () {
        // Registration path 1: child thread announces itself with a
        // subAgent thread_spawn source.
        if (notification.method === "thread/started") {
          const thread = notification.params.thread;
          const spawn = readThreadSpawnSource(thread);
          if (!spawn) {
            return false;
          }
          // Merge with any subAgentActivity registration that got here
          // first. spawnTurnId is REGISTRATION-time-only on both paths: for
          // an already-known child we keep its value (set or unset) — a
          // later thread/started during an unrelated parent turn must not
          // backfill that turn as the spawn batch, which would stamp an old
          // child onto a new fleet's CTA. Only a genuinely new registration
          // captures the current turn.
          const existingChild = (yield* Ref.get(collabChildAgentsRef)).get(thread.id);
          const spawnTurnId = existingChild
            ? existingChild.spawnTurnId
            : ((yield* Ref.get(sessionRef)).activeTurnId ?? undefined);
          const state: CollabChildAgentState = {
            agentThreadId: thread.id,
            nickname: spawn.nickname ?? thread.agentNickname ?? existingChild?.nickname,
            role: spawn.role ?? thread.agentRole ?? existingChild?.role,
            agentPath: spawn.agentPath ?? existingChild?.agentPath,
            depth: spawn.depth ?? existingChild?.depth,
            parentThreadId:
              spawn.parentThreadId ?? thread.parentThreadId ?? existingChild?.parentThreadId,
            spawnTurnId,
          };
          yield* Ref.update(collabChildAgentsRef, (current) => {
            const next = new Map(current);
            next.set(thread.id, state);
            return next;
          });
          yield* emitEvent({
            kind: "notification",
            threadId: options.threadId,
            method: "collabAgent/started",
            ...(state.spawnTurnId ? { turnId: state.spawnTurnId } : {}),
            payload: {
              agentThreadId: state.agentThreadId,
              ...(state.nickname ? { nickname: state.nickname } : {}),
              ...(state.role ? { role: state.role } : {}),
              ...(state.agentPath ? { agentPath: state.agentPath } : {}),
              ...(state.depth !== undefined ? { depth: state.depth } : {}),
              ...(state.parentThreadId ? { parentThreadId: state.parentThreadId } : {}),
            },
          });
          return true;
        }

        // Registration path 2: parent-side subAgentActivity item names the
        // child thread (may arrive before or after thread/started).
        if (
          (notification.method === "item/started" || notification.method === "item/completed") &&
          notification.params.item.type === "subAgentActivity"
        ) {
          const item = notification.params.item;
          // Never register the session's ROOT thread as its own child. The
          // wire emits subAgentActivity {agentPath: "/root", interacted}
          // about the root during collab runs; registering it intercepted
          // every subsequent root notification — including the final
          // assistant message and turn/completed — so the thread hung
          // "working" after all subagents finished.
          const rootProviderThreadId = currentProviderThreadId(yield* Ref.get(sessionRef));
          if (
            item.agentThreadId === rootProviderThreadId ||
            item.agentPath === "/root" ||
            item.agentPath === "/"
          ) {
            return false;
          }
          const activitySpawnTurnId = (yield* Ref.get(sessionRef)).activeTurnId ?? undefined;
          yield* Ref.update(collabChildAgentsRef, (current) => {
            const existing = current.get(item.agentThreadId);
            const next = new Map(current);
            // Merge-late semantics: when thread/started registered first, a
            // later subAgentActivity still carries the real agentPath (and a
            // derived nickname) — fill missing fields, never clobber known
            // ones. spawnTurnId is registration-time-only: for an already
            // registered child, a later activity during an UNRELATED turn
            // must not backfill that turn as the spawn batch; an unset spawn
            // turn stays unset.
            next.set(item.agentThreadId, {
              agentThreadId: item.agentThreadId,
              nickname:
                existing?.nickname ??
                item.agentPath.split("/").findLast((segment) => segment.length > 0),
              role: existing?.role,
              agentPath: existing?.agentPath ?? item.agentPath,
              depth: existing?.depth,
              parentThreadId: existing?.parentThreadId,
              spawnTurnId: existing ? existing.spawnTurnId : activitySpawnTurnId,
            });
            return next;
          });
          const registeredChild = (yield* Ref.get(collabChildAgentsRef)).get(item.agentThreadId);
          yield* emitEvent({
            kind: "notification",
            threadId: options.threadId,
            method: "collabAgent/activity",
            ...(registeredChild?.spawnTurnId ? { turnId: registeredChild.spawnTurnId } : {}),
            payload: {
              agentThreadId: item.agentThreadId,
              agentPath: item.agentPath,
              activityKind: item.kind,
            },
          });
          return true;
        }

        // Interception: notifications addressed to a registered child thread
        // become agent-scoped synthetic events instead of parent chatter.
        const providerConversationId = readNotificationThreadId(notification);
        if (!providerConversationId) {
          return false;
        }
        // Belt-and-braces: the root thread's traffic must never be
        // intercepted, whatever the registry says.
        const interceptRootId = currentProviderThreadId(yield* Ref.get(sessionRef));
        if (providerConversationId === interceptRootId) {
          return false;
        }
        const children = yield* Ref.get(collabChildAgentsRef);
        const child = children.get(providerConversationId);
        if (!child) {
          return false;
        }
        const childIdentity = {
          agentThreadId: child.agentThreadId,
          ...(child.nickname ? { nickname: child.nickname } : {}),
          ...(child.role ? { role: child.role } : {}),
          ...(child.agentPath ? { agentPath: child.agentPath } : {}),
        };
        switch (notification.method) {
          case "turn/started": {
            const childTurnId =
              typeof (notification.params as { turn?: { id?: unknown } }).turn?.id === "string"
                ? ((notification.params as { turn: { id: string } }).turn.id as string)
                : undefined;
            if (childTurnId) {
              yield* Ref.update(collabChildLiveTurnsRef, (current) => {
                const next = new Map(current);
                next.set(child.agentThreadId, childTurnId);
                return next;
              });
            }
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/turnStarted",
              payload: childIdentity,
            });
            return true;
          }
          case "turn/completed":
            yield* Ref.update(collabChildLiveTurnsRef, (current) => {
              const next = new Map(current);
              next.delete(child.agentThreadId);
              return next;
            });
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/turnCompleted",
              payload: {
                ...childIdentity,
                turn: notification.params.turn,
              },
            });
            return true;
          case "thread/status/changed":
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/statusChanged",
              payload: {
                ...childIdentity,
                status: notification.params.status,
              },
            });
            return true;
          case "thread/tokenUsage/updated":
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/tokenUsage",
              payload: {
                ...childIdentity,
                tokenUsage: notification.params.tokenUsage,
              },
            });
            return true;
          case "item/started":
          case "item/completed":
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/item",
              payload: {
                ...childIdentity,
                item: notification.params.item,
                lifecycle: notification.method,
              },
            });
            return true;
          case "thread/closed":
            // The child is gone: drop its live-turn entry so a later Stop
            // doesn't waste a turn/interrupt RPC on a closed thread before
            // reaching the parent.
            yield* Ref.update(collabChildLiveTurnsRef, (current) => {
              const next = new Map(current);
              next.delete(child.agentThreadId);
              return next;
            });
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/closed",
              payload: childIdentity,
            });
            return true;
          case "error": {
            // A child error must surface as a failed agent, not vanish into
            // the default swallow. Retryable errors (willRetry) keep the
            // child RUNNING and interruptible — mirroring the root error
            // handler; settling it would orphan a still-live child from
            // Stop. Terminal errors clean up the live turn like
            // thread/closed and reuse the statusChanged systemError path.
            const willRetry = (notification.params as { willRetry?: boolean }).willRetry === true;
            if (willRetry) {
              return true;
            }
            yield* Ref.update(collabChildLiveTurnsRef, (current) => {
              const next = new Map(current);
              next.delete(child.agentThreadId);
              return next;
            });
            yield* emitEvent({
              kind: "notification",
              threadId: options.threadId,
              ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
              method: "collabAgent/statusChanged",
              payload: {
                ...childIdentity,
                status: { type: "systemError" },
              },
            });
            return true;
          }
          default:
            // Routing table decides (single source of truth, asserted
            // against captured wire traces): enumerated chatter is dropped,
            // everything else — including methods this build has never seen
            // — falls through to the parent path rather than vanishing.
            return routeCodexChildNotification(notification.method) === "drop";
        }
      });

    const reconcileChild = (childThreadId: string, includeTurns = false) =>
      Effect.gen(function* () {
        const revision = childRevisions.get(childThreadId);
        const response = yield* client.request("thread/read", {
          threadId: childThreadId,
          includeTurns,
        });
        if (childRevisions.get(childThreadId) !== revision) return;
        const child = (yield* Ref.get(collabChildAgentsRef)).get(childThreadId);
        if (!child || response.thread.id !== childThreadId) return;
        const status = response.thread.status;
        const activeTurn = response.thread.turns.findLast((turn) => turn.status === "inProgress");
        const live = status.type === "active";
        yield* Ref.update(collabChildLiveTurnsRef, (current) => {
          const next = new Map(current);
          if (live && activeTurn) next.set(childThreadId, activeTurn.id);
          else if (!live) next.delete(childThreadId);
          return next;
        });
        if (!live) unsettledChildren.delete(childThreadId);
        const signature = JSON.stringify([revision, status]);
        if (reconciledChildStatuses.get(childThreadId) === signature) return;
        reconciledChildStatuses.set(childThreadId, signature);
        yield* emitEvent({
          kind: "notification",
          threadId: options.threadId,
          ...(child.spawnTurnId ? { turnId: child.spawnTurnId } : {}),
          method: "collabAgent/statusChanged",
          payload: {
            agentThreadId: childThreadId,
            ...(child.nickname ? { nickname: child.nickname } : {}),
            ...(child.role ? { role: child.role } : {}),
            ...(child.agentPath ? { agentPath: child.agentPath } : {}),
            status,
          },
        });
      }).pipe(Effect.timeout("3 seconds"));

    const handleRawNotification = (notification: CodexServerNotification) =>
      Effect.gen(function* () {
        const payload = notification.params;
        const rootId = currentProviderThreadId(yield* Ref.get(sessionRef));
        const activity =
          (notification.method === "item/started" || notification.method === "item/completed") &&
          notification.params.item.type === "subAgentActivity"
            ? notification.params.item
            : undefined;
        const childId = activity?.agentThreadId ?? readNotificationThreadId(notification);
        if (childId && rootId && childId !== rootId) {
          childRevisions.set(childId, (childRevisions.get(childId) ?? 0) + 1);
          if (
            activity ||
            notification.method === "thread/started" ||
            notification.method === "turn/started" ||
            (notification.method === "thread/status/changed" &&
              notification.params.status.type === "active")
          ) {
            if (!unsettledChildren.has(childId)) {
              unsettledChildren.add(childId);
              yield* Queue.offer(unsettledChildWake, undefined);
            }
          }
          if (
            notification.method === "thread/closed" ||
            notification.method === "turn/completed" ||
            (notification.method === "thread/status/changed" &&
              notification.params.status.type !== "active")
          ) {
            unsettledChildren.delete(childId);
          }
        }
        const route = readRouteFields(notification);
        const collabReceiverTurns = yield* Ref.get(collabReceiverTurnsRef);
        const childParentTurnId = (() => {
          const providerConversationId = readNotificationThreadId(notification);
          return providerConversationId
            ? collabReceiverTurns.get(providerConversationId)
            : undefined;
        })();

        rememberCollabReceiverTurns(collabReceiverTurns, notification, route.turnId);
        // Interception FIRST: a registered v2 child is usually also in the
        // receiver-turn map (collabAgentToolCall.receiverThreadIds), and the
        // legacy suppressor below would drop its lifecycle before it could
        // become synthetic collabAgent events. The suppressor still covers
        // UNREGISTERED children.
        if (yield* interceptCollabChildNotification(notification)) {
          yield* Ref.set(collabReceiverTurnsRef, collabReceiverTurns);
          return;
        }

        // Suppression applies to receiver-map children (v1) AND to any
        // conversation that is not the root thread. The live capture
        // (codexMultiAgentWire.json) shows a child's thread/status/changed
        // arriving BEFORE anything registers the child — pre-registration
        // lifecycle must not reach the parent path, where the adapter maps
        // thread/* onto parent session state. Root-id-known guard keeps the
        // root's own early notifications flowing during session open.
        const suppressRootId = currentProviderThreadId(yield* Ref.get(sessionRef));
        const foreignConversation = (() => {
          const providerConversationId = readNotificationThreadId(notification);
          return (
            providerConversationId !== undefined &&
            suppressRootId !== undefined &&
            providerConversationId !== suppressRootId
          );
        })();
        if (
          (childParentTurnId !== undefined || foreignConversation) &&
          shouldSuppressChildConversationNotification(notification.method)
        ) {
          // Stop-everything must not depend on registration timing: a
          // child's turn/started can arrive before the subAgentActivity that
          // registers it (captured ordering), and suppressing it without
          // remembering the live turn would leave that child running after
          // Stop. Track live turns for ANY foreign conversation; interrupts
          // are best-effort per child, so a false-positive entry costs one
          // ignored RPC at worst.
          const foreignThreadId = readNotificationThreadId(notification);
          if (foreignThreadId !== undefined) {
            if (notification.method === "turn/started") {
              const foreignTurnId =
                typeof (notification.params as { turn?: { id?: unknown } }).turn?.id === "string"
                  ? (notification.params as { turn: { id: string } }).turn.id
                  : undefined;
              if (foreignTurnId) {
                yield* Ref.update(collabChildLiveTurnsRef, (current) => {
                  const next = new Map(current);
                  next.set(foreignThreadId, foreignTurnId);
                  return next;
                });
              }
            } else if (
              notification.method === "turn/completed" ||
              notification.method === "thread/closed"
            ) {
              yield* Ref.update(collabChildLiveTurnsRef, (current) => {
                const next = new Map(current);
                next.delete(foreignThreadId);
                return next;
              });
            }
          }
          yield* Ref.set(collabReceiverTurnsRef, collabReceiverTurns);
          return;
        }

        if (
          notification.method === "turn/started" &&
          rootId &&
          !foreignConversation &&
          (yield* Ref.get(sessionRef)).activeTurnId === notification.params.turn.id
        ) {
          optionalQuestions.startTurn(rootId, notification.params.turn.id);
        }
        if (notification.method === "turn/completed")
          optionalQuestions.invalidateTurn(notification.params.turn.id);
        if (
          (notification.method === "item/started" || notification.method === "item/completed") &&
          !foreignConversation &&
          !childParentTurnId
        ) {
          const questions = readCodexOptionalQuestions(notification.params.item);
          if (questions) {
            if (
              notification.method === "item/completed" &&
              rootId &&
              (yield* Ref.get(sessionRef)).activeTurnId === notification.params.turnId
            ) {
              const question = optionalQuestions.register({
                providerThreadId: rootId,
                turnId: notification.params.turnId,
                itemId: notification.params.item.id,
                questions,
              });
              if (question)
                yield* emitEvent({
                  kind: "notification",
                  threadId: options.threadId,
                  method: "item/agentMessage/optionalQuestions",
                  requestId: question.requestId,
                  turnId: TurnId.make(question.turnId),
                  itemId: ProviderItemId.make(question.itemId),
                  payload: { questions, nonBlocking: true, threadId: rootId },
                });
            }
            return;
          }
        }

        let requestId: ApprovalRequestId | undefined;
        let requestKind: ProviderRequestKind | undefined;
        let turnId = childParentTurnId ?? route.turnId;
        let itemId = route.itemId;

        if (notification.method === "serverRequest/resolved") {
          const rawRequestId =
            typeof notification.params.requestId === "string"
              ? notification.params.requestId
              : String(notification.params.requestId);
          const correlation = rawRequestId
            ? (yield* Ref.get(approvalCorrelationsRef)).get(rawRequestId)
            : undefined;
          if (correlation) {
            requestId = correlation.requestId;
            requestKind = correlation.requestKind;
            turnId = correlation.turnId ?? turnId;
            itemId = correlation.itemId ?? itemId;
            yield* Ref.update(approvalCorrelationsRef, (current) => {
              const next = new Map(current);
              next.delete(rawRequestId);
              return next;
            });
          }
          // Codex gave up on an elicitation still on screen (turn interrupted, the MCP server
          // stopped waiting): close the question. One Ryco already answered is no longer listed.
          const openElicitation = Array.from(
            (yield* Ref.get(pendingElicitationsRef)).values(),
          ).find((pending) => pending.jsonRpcId === rawRequestId);
          if (openElicitation) {
            yield* finishElicitation(openElicitation.requestId, CODEX_ELICITATION_CANCEL, {});
            yield* Ref.set(collabReceiverTurnsRef, collabReceiverTurns);
            return;
          }
        }

        // A finished turn waits for nothing: close its elicitations even if Codex sent no
        // `serverRequest/resolved` for them.
        if (notification.method === "turn/completed" && !foreignConversation) {
          const completedTurnId = notification.params.turn.id;
          const stale = Array.from((yield* Ref.get(pendingElicitationsRef)).values()).filter(
            (pending) => pending.turnId === completedTurnId,
          );
          yield* Effect.forEach(
            stale,
            (pending) => finishElicitation(pending.requestId, CODEX_ELICITATION_CANCEL, {}),
            { discard: true },
          );
        }

        yield* Ref.set(collabReceiverTurnsRef, collabReceiverTurns);
        yield* emitEvent({
          kind: "notification",
          threadId: options.threadId,
          method: notification.method,
          ...(turnId ? { turnId } : {}),
          ...(itemId ? { itemId } : {}),
          ...(requestId ? { requestId } : {}),
          ...(requestKind ? { requestKind } : {}),
          // A raw (undecodable) delta may carry no string.
          ...(notification.method === "item/agentMessage/delta" &&
          typeof notification.params.delta === "string"
            ? { textDelta: notification.params.delta }
            : {}),
          ...(payload !== undefined ? { payload } : {}),
        });
      });

    const currentSessionProviderThreadId = Effect.map(Ref.get(sessionRef), currentProviderThreadId);

    yield* client.handleServerNotification("thread/started", (payload) =>
      currentSessionProviderThreadId.pipe(
        Effect.flatMap((providerThreadId) => {
          if (providerThreadId && payload.thread.id !== providerThreadId) {
            return Effect.void;
          }
          return updateSession(sessionRef, {
            resumeCursor: { threadId: payload.thread.id },
          });
        }),
      ),
    );

    yield* client.handleServerNotification("turn/started", (payload) =>
      currentSessionProviderThreadId.pipe(
        Effect.flatMap((providerThreadId) => {
          if (providerThreadId && payload.threadId !== providerThreadId) {
            return Effect.void;
          }
          deviceTurnActive = true;
          const turnId = TurnId.make(payload.turn.id);
          return updateSession(sessionRef, { status: "running", activeTurnId: turnId }).pipe(
            // After the update: a compaction waiting for this turn returns with it running.
            Effect.andThen(compaction.turnStarted(payload.threadId, turnId)),
          );
        }),
      ),
    );

    const applyTurnCompleted = (completed: {
      readonly threadId: string | undefined;
      readonly failed: boolean;
      readonly errorMessage: string | undefined;
    }) =>
      currentSessionProviderThreadId.pipe(
        Effect.flatMap((providerThreadId) => {
          if (providerThreadId && completed.threadId !== providerThreadId) {
            return Effect.void;
          }
          deviceTurnActive = false;
          const lastError = completed.failed ? completed.errorMessage : undefined;
          return updateSession(sessionRef, {
            status: completed.failed ? "error" : "ready",
            activeTurnId: undefined,
            ...(lastError ? { lastError } : {}),
          });
        }),
      );

    const applyError = (error: {
      readonly threadId: string | undefined;
      readonly message: string | undefined;
      readonly willRetry: boolean;
    }) =>
      currentSessionProviderThreadId.pipe(
        Effect.flatMap((providerThreadId) => {
          if (providerThreadId && error.threadId && error.threadId !== providerThreadId) {
            return Effect.void;
          }
          return updateSession(sessionRef, {
            status: error.willRetry ? "running" : "error",
            ...(error.message ? { lastError: error.message } : {}),
          });
        }),
      );

    yield* client.handleServerNotification("turn/completed", (payload) =>
      applyTurnCompleted({
        threadId: payload.threadId,
        failed: payload.turn.status === "failed",
        errorMessage:
          "error" in payload.turn && payload.turn.error ? payload.turn.error.message : undefined,
      }),
    );

    yield* client.handleServerNotification("error", (payload) =>
      applyError({
        threadId: payload.threadId,
        message: payload.error.message,
        willRetry: payload.willRetry,
      }),
    );

    yield* client.handleServerRequest("item/commandExecution/requestApproval", (payload, context) =>
      Effect.gen(function* () {
        const requestId = ApprovalRequestId.make(yield* Effect.sync(() => crypto.randomUUID()));
        // `serverRequest/resolved` names the request by its JSON-RPC id, not by item or approval id.
        const jsonRpcId = String(context.requestId);
        const turnId = TurnId.make(payload.turnId);
        const itemId = ProviderItemId.make(payload.itemId);
        const decision = yield* Deferred.make<ProviderApprovalDecision>();

        yield* Ref.update(pendingApprovalsRef, (current) => {
          const next = new Map(current);
          next.set(requestId, {
            requestId,
            requestKind: "command",
            turnId,
            itemId,
            decision,
          });
          return next;
        });
        yield* Ref.update(approvalCorrelationsRef, (current) => {
          const next = new Map(current);
          next.set(jsonRpcId, {
            requestId,
            requestKind: "command",
            turnId,
            itemId,
          });
          return next;
        });

        yield* emitEvent({
          kind: "request",
          threadId: options.threadId,
          method: "item/commandExecution/requestApproval",
          requestId,
          requestKind: "command",
          ...(turnId ? { turnId } : {}),
          ...(itemId ? { itemId } : {}),
          payload,
        });

        const resolved = yield* Deferred.await(decision).pipe(
          Effect.ensuring(
            Ref.update(pendingApprovalsRef, (current) => {
              const next = new Map(current);
              next.delete(requestId);
              return next;
            }),
          ),
        );
        return {
          decision: resolved,
        } satisfies EffectCodexSchema.CommandExecutionRequestApprovalResponse;
      }),
    );

    yield* client.handleServerRequest("item/fileChange/requestApproval", (payload, context) =>
      Effect.gen(function* () {
        const requestId = ApprovalRequestId.make(yield* Effect.sync(() => crypto.randomUUID()));
        const jsonRpcId = String(context.requestId);
        const turnId = TurnId.make(payload.turnId);
        const itemId = ProviderItemId.make(payload.itemId);
        const decision = yield* Deferred.make<ProviderApprovalDecision>();

        yield* Ref.update(pendingApprovalsRef, (current) => {
          const next = new Map(current);
          next.set(requestId, {
            requestId,
            requestKind: "file-change",
            turnId,
            itemId,
            decision,
          });
          return next;
        });
        yield* Ref.update(approvalCorrelationsRef, (current) => {
          const next = new Map(current);
          next.set(jsonRpcId, {
            requestId,
            requestKind: "file-change",
            turnId,
            itemId,
          });
          return next;
        });

        yield* emitEvent({
          kind: "request",
          threadId: options.threadId,
          method: "item/fileChange/requestApproval",
          requestId,
          requestKind: "file-change",
          ...(turnId ? { turnId } : {}),
          ...(itemId ? { itemId } : {}),
          payload,
        });

        const resolved = yield* Deferred.await(decision).pipe(
          Effect.ensuring(
            Ref.update(pendingApprovalsRef, (current) => {
              const next = new Map(current);
              next.delete(requestId);
              return next;
            }),
          ),
        );
        return {
          decision: resolved,
        } satisfies EffectCodexSchema.FileChangeRequestApprovalResponse;
      }),
    );

    yield* client.handleServerRequest("item/tool/requestUserInput", (payload) =>
      Effect.gen(function* () {
        const requestId = ApprovalRequestId.make(yield* Effect.sync(() => crypto.randomUUID()));
        const turnId = TurnId.make(payload.turnId);
        const itemId = ProviderItemId.make(payload.itemId);
        const answers = yield* Deferred.make<ProviderUserInputAnswers>();

        yield* Ref.update(pendingUserInputsRef, (current) => {
          const next = new Map(current);
          next.set(requestId, {
            requestId,
            turnId,
            itemId,
            answers,
          });
          return next;
        });

        yield* emitEvent({
          kind: "request",
          threadId: options.threadId,
          method: "item/tool/requestUserInput",
          requestId,
          ...(turnId ? { turnId } : {}),
          ...(itemId ? { itemId } : {}),
          payload,
        });

        const resolvedAnswers = yield* Deferred.await(answers).pipe(
          Effect.ensuring(
            Ref.update(pendingUserInputsRef, (current) => {
              const next = new Map(current);
              next.delete(requestId);
              return next;
            }),
          ),
        );

        return {
          answers: yield* toCodexUserInputAnswers(resolvedAnswers).pipe(
            Effect.mapError((error) =>
              CodexErrors.CodexAppServerRequestError.invalidParams(error.message, {
                questionId: error.questionId,
              }),
            ),
          ),
        } satisfies EffectCodexSchema.ToolRequestUserInputResponse;
      }),
    );

    yield* client.handleServerRequest("mcpServer/elicitation/request", (payload, context) =>
      Effect.gen(function* () {
        // No other server should run for a bot. One that does anyway gets no approval.
        if (isProjectBot && payload.serverName !== CODEX_AGENT_CONTROL_SERVER_NAME) {
          yield* Effect.logWarning("codex.elicitation.declined-for-bot", {
            serverName: payload.serverName,
          });
          return { action: "decline" } satisfies CodexElicitationResponse;
        }
        const plan = planCodexElicitation(payload);
        if (plan.kind === "unsupported") {
          yield* Effect.logWarning("codex.elicitation.unsupported", {
            serverName: payload.serverName,
            mode: payload.mode,
            reason: plan.reason,
          });
          return CODEX_ELICITATION_CANCEL;
        }
        const autoAnswer = autoAcceptInRuntimeMode(plan, options.runtimeMode);
        if (autoAnswer) {
          yield* Effect.logInfo("codex.elicitation.auto-accepted", {
            serverName: payload.serverName,
            runtimeMode: options.runtimeMode,
          });
          return autoAnswer;
        }
        if (yield* Ref.get(closedRef)) return CODEX_ELICITATION_CANCEL;

        const requestId = ApprovalRequestId.make(yield* Effect.sync(() => crypto.randomUUID()));
        const turnId = payload.turnId
          ? TurnId.make(payload.turnId)
          : (yield* Ref.get(sessionRef)).activeTurnId;
        const response = yield* Deferred.make<CodexElicitationResponse>();
        yield* Ref.update(pendingElicitationsRef, (current) => {
          const next = new Map(current);
          next.set(requestId, {
            requestId,
            jsonRpcId: String(context.requestId),
            turnId,
            plan,
            response,
          });
          return next;
        });

        // A close that ran between the check above and the registration found nothing to settle.
        if (yield* Ref.get(closedRef)) {
          yield* finishElicitation(requestId, CODEX_ELICITATION_CANCEL, {});
          return CODEX_ELICITATION_CANCEL;
        }

        yield* emitEvent({
          kind: "request",
          threadId: options.threadId,
          method: "mcpServer/elicitation/request",
          requestId,
          ...(turnId ? { turnId } : {}),
          payload: {
            questions: plan.questions,
            serverName: payload.serverName,
            mode: payload.mode,
          },
        });

        // Never hold the Codex turn forever: no answer in time answers `cancel`.
        yield* finishElicitation(requestId, CODEX_ELICITATION_CANCEL, {}).pipe(
          Effect.delay(options.elicitationTimeout ?? Duration.millis(CODEX_ELICITATION_TIMEOUT_MS)),
          Effect.forkIn(runtimeScope),
        );
        return yield* Deferred.await(response).pipe(
          Effect.onInterrupt(() => finishElicitation(requestId, CODEX_ELICITATION_CANCEL, {})),
        );
      }),
    );

    yield* client.handleUnknownServerRequest((method) =>
      Effect.fail(CodexErrors.CodexAppServerRequestError.methodNotFound(method)),
    );

    const registerServerNotification = <M extends CodexRpc.ServerNotificationMethod>(method: M) =>
      client.handleServerNotification(method, (params) =>
        Queue.offer(serverNotifications, makeCodexServerNotification(method, params)).pipe(
          Effect.asVoid,
        ),
      );

    yield* Effect.forEach(
      Object.values(
        CodexRpc.SERVER_NOTIFICATION_METHODS,
      ) as ReadonlyArray<CodexRpc.ServerNotificationMethod>,
      registerServerNotification,
      { concurrency: 1, discard: true },
    );

    // A CLI newer than the pinned schema (a new `codexErrorInfo` kind, a new enum value) sends
    // notifications strict decoding rejects. Dropping them would leave a turn running forever, so
    // the session state reads the ones it depends on structurally, and every one still reaches
    // the event stream raw: the adapter's mappers decode leniently with structural fallbacks.
    yield* client.handleUndecodableServerNotification((method, params) =>
      Effect.gen(function* () {
        if (params === null || typeof params !== "object") return;
        const record = params as Readonly<Record<string, unknown>>;
        const threadId = typeof record.threadId === "string" ? record.threadId : undefined;
        if (method === "turn/completed") {
          const completed = readTurnCompletedStructurally(params);
          if (!completed) return;
          yield* applyTurnCompleted({
            threadId,
            failed: completed.status === "failed",
            errorMessage: completed.errorMessage,
          });
        }
        if (method === "error") {
          const error = record.error;
          const message =
            error !== null && typeof error === "object"
              ? (error as { readonly message?: unknown }).message
              : undefined;
          yield* applyError({
            threadId,
            message: typeof message === "string" ? message : undefined,
            willRetry: record.willRetry === true,
          });
        }
        yield* Queue.offer(
          serverNotifications,
          makeCodexServerNotification(method, params as never),
        ).pipe(Effect.asVoid);
      }),
    );

    yield* Stream.fromQueue(serverNotifications).pipe(
      Stream.runForEach((notification) =>
        handleRawNotification(notification).pipe(
          // Raw payloads (above) can lack a field the handling reads: lose that one
          // notification, not every later one.
          Effect.catchDefect((defect) =>
            Effect.logWarning("codex.notification.handling-failed", {
              method: notification.method,
              defect: defect instanceof Error ? defect.message : String(defect),
            }),
          ),
        ),
      ),
      Effect.forkIn(runtimeScope),
    );

    const collabReconcileInterval = options.collabReconcileInterval ?? "5 seconds";
    yield* Effect.forever(
      Effect.gen(function* () {
        if (unsettledChildren.size === 0) {
          polledChildRevisions.clear();
          yield* Queue.take(unsettledChildWake);
        }
        yield* Effect.sleep(collabReconcileInterval);
        const silent = Array.from(unsettledChildren).filter((id) => {
          const revision = childRevisions.get(id) ?? 0;
          const quiet = polledChildRevisions.get(id) === revision;
          polledChildRevisions.set(id, revision);
          return quiet;
        });
        yield* Effect.forEach(silent, (id) => reconcileChild(id).pipe(Effect.ignore), {
          concurrency: 4,
          discard: true,
        });
      }),
    ).pipe(Effect.forkIn(runtimeScope));

    const stderrRemainderRef = yield* Ref.make("");
    // A broken grant fails every refresh: one server-log line per server and app-server.
    const loggedMcpOAuthServers = new Set<string>();
    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Ref.modify(stderrRemainderRef, (current) => {
          const combined = current + chunk;
          const lines = combined.split("\n");
          const remainder = lines.pop() ?? "";
          return [lines.map((line) => line.replace(/\r$/, "")), remainder] as const;
        }).pipe(
          Effect.flatMap((lines) =>
            Effect.forEach(
              lines,
              (line) => {
                const classified = classifyCodexStderrLine(line);
                if (!classified) {
                  return Effect.void;
                }
                if (classified.route === "server-log") {
                  const server = classified.mcpServer ?? "";
                  if (loggedMcpOAuthServers.has(server)) return Effect.void;
                  loggedMcpOAuthServers.add(server);
                  return Effect.logWarning("codex.mcp-oauth.failed", {
                    threadId: options.threadId,
                    ...(classified.mcpServer !== undefined
                      ? { mcpServer: classified.mcpServer }
                      : {}),
                    message: classified.message.slice(0, 500),
                  });
                }
                return emitEvent({
                  kind: "notification",
                  threadId: options.threadId,
                  method: "process/stderr",
                  message: classified.message,
                });
              },
              { discard: true },
            ),
          ),
        ),
      ),
      Effect.forkIn(runtimeScope),
    );

    yield* child.exitCode.pipe(
      Effect.flatMap((exitCode) =>
        Ref.get(closedRef).pipe(
          Effect.flatMap((closed) => {
            if (closed) {
              return Effect.void;
            }
            const nextStatus = exitCode === 0 ? "closed" : "error";
            return updateSession(sessionRef, {
              status: nextStatus,
              activeTurnId: undefined,
            }).pipe(
              Effect.andThen(
                emitSessionEvent(
                  "session/exited",
                  exitCode === 0
                    ? "Codex App Server exited."
                    : `Codex App Server exited with code ${exitCode}.`,
                ),
              ),
            );
          }),
        ),
      ),
      Effect.forkIn(runtimeScope),
    );

    const startupDeadline = (phase: CodexStartupPhase) => ({
      command: options.binaryPath,
      phase,
      timeouts: options.startupPhaseTimeouts,
    });
    const start = Effect.fn("CodexSessionRuntime.start")(function* () {
      yield* emitSessionEvent("session/connecting", "Starting Codex App Server session.");
      const { userAgent } = yield* withCodexStartupPhaseDeadline(
        startupDeadline("initialize"),
        client.request("initialize", buildCodexInitializeParams()),
      );
      const versionIssue = isProjectBot ? codexProjectBotVersionIssue(userAgent) : undefined;
      if (versionIssue !== undefined) {
        return yield* new CodexErrors.CodexAppServerRequestError({
          code: -32600,
          errorMessage: versionIssue,
        });
      }
      yield* client.notify("initialized", undefined);

      const requestedModel = normalizeCodexModelSlug(options.model);
      const resumeThreadId = readResumeCursorThreadId(options.resumeCursor);

      const opened = yield* withCodexStartupPhaseDeadline(
        startupDeadline(resumeThreadId === undefined ? "thread/start" : "thread/resume"),
        Effect.gen(function* () {
          const projectBot = projectBotPermissions
            ? {
                permissions: projectBotPermissions,
                configuredMcpServers: readConfiguredMcpServers(
                  yield* client.request("config/read", { cwd: options.cwd }),
                ),
                loginFile: NodePath.join(
                  env.CODEX_HOME ||
                    NodePath.join(options.environment?.HOME || NodeOS.homedir(), ".codex"),
                  "auth.json",
                ),
              }
            : undefined;
          return yield* openCodexThread({
            client,
            threadId: options.threadId,
            runtimeMode: options.runtimeMode,
            projectBot,
            cwd: options.cwd,
            requestedModel,
            serviceTier: options.serviceTier,
            resumeThreadId,
            apiEndpoint: hasCodexApiEndpoint(options.environment),
            deviceToolBinding,
            ...(options.agentControl ? { agentControl: options.agentControl } : {}),
            ...(options.agentTools ? { agentTools: options.agentTools } : {}),
          });
        }),
      );

      const providerThreadId = opened.thread.id;
      const activeTurn = opened.thread.turns.findLast((turn) => turn.status === "inProgress");
      deviceTurnActive = activeTurn !== undefined;
      const session = {
        ...(yield* Ref.get(sessionRef)),
        status: activeTurn ? "running" : "ready",
        activeTurnId: activeTurn ? TurnId.make(activeTurn.id) : undefined,
        cwd: opened.cwd,
        model: opened.model,
        resumeCursor: { threadId: providerThreadId },
        updatedAt: new Date().toISOString(),
      } satisfies ProviderSession;
      yield* Ref.set(sessionRef, session);
      yield* emitSessionEvent("session/ready", "Codex App Server session ready.");
      return session;
    });

    const readProviderThreadId = Effect.gen(function* () {
      const providerThreadId = currentProviderThreadId(yield* Ref.get(sessionRef));
      if (!providerThreadId) {
        return yield* new CodexSessionRuntimeThreadIdMissingError({
          threadId: options.threadId,
        });
      }
      return providerThreadId;
    });

    const turnStartResult = (turnId: TurnId) =>
      Effect.map(Ref.get(sessionRef), (session) => {
        const providerThreadId = currentProviderThreadId(session);
        return {
          threadId: options.threadId,
          turnId,
          ...(providerThreadId ? { resumeCursor: { threadId: providerThreadId } } : {}),
        } satisfies ProviderTurnStartResult;
      });

    const close = Effect.gen(function* () {
      const alreadyClosed = yield* Ref.getAndSet(closedRef, true);
      if (alreadyClosed) {
        return;
      }
      deviceTurnActive = false;
      yield* settlePendingApprovals("cancel");
      yield* settlePendingUserInputs({});
      yield* settlePendingElicitations;
      yield* updateSession(sessionRef, {
        status: "closed",
        activeTurnId: undefined,
      });
      yield* emitSessionEvent("session/closed", "Session stopped");
      // Callers hand this runtime a scope they created for it alone (the
      // adapter's per-session `Scope.make`), so closing it is the runtime's job.
      yield* Scope.close(runtimeScope as Scope.Closeable, Exit.void);
      yield* Queue.shutdown(serverNotifications);
      yield* Queue.shutdown(events);
    });

    return {
      start,
      getSession: Ref.get(sessionRef),
      sendTurn: (input) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const normalizedModel = normalizeCodexModelSlug(
            input.model ?? (yield* Ref.get(sessionRef)).model,
          );
          const params = yield* buildTurnStartParams({
            threadId: providerThreadId,
            runtimeMode: options.runtimeMode,
            projectBotPermissions,
            ...(input.input ? { prompt: input.input } : {}),
            ...(input.attachments ? { attachments: input.attachments } : {}),
            ...(normalizedModel ? { model: normalizedModel } : {}),
            ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
            ...(input.customSystemPrompt ? { customSystemPrompt: input.customSystemPrompt } : {}),
            ...(options.tokenReductionInstructions
              ? { tokenReductionInstructions: options.tokenReductionInstructions }
              : {}),
            ...(options.agentControl
              ? { hostContextInstructions: options.agentControl.instructions }
              : {}),
            // The device routing rules ride the same developer channel while this session
            // has the device tools.
            attachmentInstructions: deviceToolBinding
              ? `${ASSISTANT_ATTACHMENT_INSTRUCTIONS}\n\n${DEVICE_ROUTING_INSTRUCTIONS}`
              : ASSISTANT_ATTACHMENT_INSTRUCTIONS,
          });
          // A compaction waiting for its turn would take this turn's `turn/started` as its own.
          const turnId = yield* compaction.sendingTurn(
            Effect.gen(function* () {
              const rawResponse = yield* client.raw.request("turn/start", params);
              const response = yield* Schema.decodeUnknownEffect(
                EffectCodexSchema.V2TurnStartResponse,
              )(rawResponse).pipe(
                Effect.mapError((error) =>
                  toProtocolParseError("Invalid turn/start response payload", error),
                ),
              );
              const turnId = TurnId.make(response.turn.id);
              deviceTurnActive = true;
              yield* updateSession(sessionRef, (session) => ({
                status: "running",
                // A follow-up can be accepted while another turn is active. The
                // returned id is queued, but interrupt must still target the turn
                // that is actually running now.
                activeTurnId: session.activeTurnId ?? turnId,
                ...(normalizedModel ? { model: normalizedModel } : {}),
              }));
              return turnId;
            }),
          );
          return yield* turnStartResult(turnId);
        }),
      compactThread: () =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const turnId = yield* compaction.start({ threadId: options.threadId, providerThreadId });
          // The `turn/started` that named this turn already set the session running on it.
          // Setting it again here could mark a compaction that already finished as running.
          return yield* turnStartResult(turnId);
        }),
      sampleThread: (input) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const rawResponse = yield* client.raw.request("thread/sample", {
            threadId: providerThreadId,
            expectedTurnId: input.turnId,
            prompt: input.prompt,
            effort: "low",
          });
          const response = yield* Schema.decodeUnknownEffect(CodexThreadSampleResponse)(
            rawResponse,
          ).pipe(
            Effect.mapError((error) =>
              toProtocolParseError("Invalid thread/sample response payload", error),
            ),
          );
          return response.text ?? null;
        }),
      steerTurn: (input) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const params = yield* buildTurnSteerParams({
            threadId: providerThreadId,
            expectedTurnId: input.expectedTurnId,
            messageId: input.messageId,
            ...(input.input ? { prompt: input.input } : {}),
            ...(input.attachments ? { attachments: input.attachments } : {}),
          });
          const rawResponse = yield* client.raw.request("turn/steer", params);
          const response = yield* Schema.decodeUnknownEffect(EffectCodexSchema.V2TurnSteerResponse)(
            rawResponse,
          ).pipe(
            Effect.mapError((error) =>
              toProtocolParseError("Invalid turn/steer response payload", error),
            ),
          );
          const turnId = TurnId.make(response.turnId);
          return {
            threadId: options.threadId,
            turnId,
          } satisfies ProviderTurnSteerResult;
        }),
      interruptTurn: (turnId) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const session = yield* Ref.get(sessionRef);
          // Stop-everything: children are full threads with their own turns;
          // interrupting only the parent leaves the fleet running. Interrupt
          // each live child turn first, best-effort per child, BOUNDED: the
          // transport awaits an unbounded Deferred per request, so a wedged
          // child would otherwise block the parent interrupt forever —
          // exactly during the runaway fleet where Stop matters most.
          // Per-child and overall deadlines guarantee the parent interrupt
          // below always runs.
          // Recover missing turn/started notifications and retire stale entries
          // before deciding which child turns to interrupt.
          yield* Effect.forEach(
            Array.from((yield* Ref.get(collabChildAgentsRef)).keys()),
            (id) => reconcileChild(id, true).pipe(Effect.ignore),
            { concurrency: 8, discard: true },
          ).pipe(Effect.timeoutOption("5 seconds"));
          const liveChildTurns = yield* Ref.get(collabChildLiveTurnsRef);
          const registeredChildren = yield* Ref.get(collabChildAgentsRef);
          // A failed/raced read must not turn an unknown live child into a
          // successful no-op. The adapter will stop the owned session instead.
          let childInterruptFailed = Array.from(unsettledChildren).some(
            (id) => registeredChildren.has(id) && !liveChildTurns.has(id),
          );
          yield* Effect.forEach(
            Array.from(liveChildTurns.entries()),
            ([childThreadId, childTurnId]) =>
              client
                .request("turn/interrupt", {
                  threadId: childThreadId,
                  turnId: childTurnId,
                })
                .pipe(
                  Effect.timeout(options.collabChildInterruptTimeout ?? "3 seconds"),
                  Effect.catchCause(() =>
                    Effect.sync(() => {
                      childInterruptFailed = true;
                    }),
                  ),
                ),
            { concurrency: 8, discard: true },
          ).pipe(
            Effect.timeout("10 seconds"),
            Effect.catchCause(() =>
              Effect.sync(() => {
                childInterruptFailed = true;
              }),
            ),
          );
          const effectiveTurnId = turnId ?? session.activeTurnId;
          if (effectiveTurnId) {
            optionalQuestions.invalidateTurn(effectiveTurnId);
            yield* client.request("turn/interrupt", {
              threadId: providerThreadId,
              turnId: effectiveTurnId,
            });
          }
          if (childInterruptFailed) {
            return yield* Effect.fail(
              new CodexErrors.CodexAppServerTransportError({
                detail: "Could not interrupt all Codex child turns",
                cause: new Error("Child interrupt failed or timed out"),
              }),
            );
          }
          yield* Effect.forEach(
            Array.from((yield* Ref.get(collabChildAgentsRef)).keys()),
            (id) => reconcileChild(id, true).pipe(Effect.ignore),
            { concurrency: 8, discard: true },
          ).pipe(Effect.timeoutOption("5 seconds"));
        }),
      readThread: Effect.gen(function* () {
        const providerThreadId = yield* readProviderThreadId;
        const response = yield* client.request("thread/read", {
          threadId: providerThreadId,
          includeTurns: true,
        });
        const session = yield* Ref.get(sessionRef);
        if (
          session.activeTurnId &&
          response.thread.turns.some(
            (turn) => turn.id === session.activeTurnId && turn.status !== "inProgress",
          )
        ) {
          deviceTurnActive = false;
          yield* updateSession(sessionRef, { status: "ready", activeTurnId: undefined });
        }
        return parseThreadSnapshot(response);
      }),
      rollbackThread: (input) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          const snapshot = yield* revertCodexThread(client, {
            threadId: providerThreadId,
            numTurns: input.numTurns,
            beforeTurnId: input.beforeTurnId,
          });
          yield* updateSession(sessionRef, {
            status: "ready",
            activeTurnId: undefined,
          });
          return snapshot;
        }),
      setGoal: (input) =>
        Effect.gen(function* () {
          const providerThreadId = yield* readProviderThreadId;
          return yield* client.request("thread/goal/set", {
            threadId: providerThreadId,
            ...input,
          });
        }),
      getGoal: Effect.gen(function* () {
        const providerThreadId = yield* readProviderThreadId;
        return yield* client.request("thread/goal/get", { threadId: providerThreadId });
      }),
      clearGoal: Effect.gen(function* () {
        const providerThreadId = yield* readProviderThreadId;
        return yield* client.request("thread/goal/clear", { threadId: providerThreadId });
      }),
      respondToRequest: (requestId, decision) =>
        Effect.gen(function* () {
          const pending = (yield* Ref.get(pendingApprovalsRef)).get(requestId);
          if (!pending) {
            return yield* new CodexSessionRuntimePendingApprovalNotFoundError({
              requestId,
            });
          }
          yield* Ref.update(pendingApprovalsRef, (current) => {
            const next = new Map(current);
            next.delete(requestId);
            return next;
          });
          yield* Deferred.succeed(pending.decision, decision);
          yield* emitEvent({
            kind: "notification",
            threadId: options.threadId,
            method: "item/requestApproval/decision",
            requestId: pending.requestId,
            requestKind: pending.requestKind,
            ...(pending.turnId ? { turnId: pending.turnId } : {}),
            ...(pending.itemId ? { itemId: pending.itemId } : {}),
            payload: {
              requestId: pending.requestId,
              requestKind: pending.requestKind,
              decision,
            },
          });
        }),
      respondToUserInput: (requestId, answers) =>
        Effect.gen(function* () {
          if (requestId.startsWith("optional:")) {
            const session = yield* Ref.get(sessionRef);
            const providerThreadId = yield* readProviderThreadId;
            const claim = yield* Effect.try({
              try: () =>
                optionalQuestions.claim(requestId, providerThreadId, session.activeTurnId, answers),
              catch: () =>
                new CodexSessionRuntimeInvalidUserInputAnswersError({ questionId: "optional" }),
            });
            if (!claim)
              return yield* new CodexSessionRuntimePendingUserInputNotFoundError({ requestId });
            const { question, prompt } = claim;
            if (prompt !== undefined) {
              const params = yield* buildTurnSteerParams({
                threadId: providerThreadId,
                expectedTurnId: TurnId.make(question.turnId),
                messageId: MessageId.make(requestId),
                prompt,
              });
              const rawResponse = yield* client.raw.request("turn/steer", params);
              const response = yield* Schema.decodeUnknownEffect(
                EffectCodexSchema.V2TurnSteerResponse,
              )(rawResponse).pipe(
                Effect.mapError((error) =>
                  toProtocolParseError("Invalid optional answer response", error),
                ),
              );
              if (response.turnId !== question.turnId)
                return yield* new CodexErrors.CodexAppServerProtocolParseError({
                  detail: "Optional answer returned a different turn",
                });
            }
            return;
          }
          const elicitation = (yield* Ref.get(pendingElicitationsRef)).get(requestId);
          if (elicitation) {
            const answer = answerCodexElicitation(elicitation.plan, answers);
            if (!answer.ok) {
              return yield* new CodexSessionRuntimeInvalidUserInputAnswersError({
                questionId: answer.questionId,
              });
            }
            const finished = yield* finishElicitation(requestId, answer.response, answers);
            if (!finished) {
              return yield* new CodexSessionRuntimePendingUserInputNotFoundError({ requestId });
            }
            return;
          }
          const pending = (yield* Ref.get(pendingUserInputsRef)).get(requestId);
          if (!pending) {
            return yield* new CodexSessionRuntimePendingUserInputNotFoundError({
              requestId,
            });
          }
          const codexAnswers = yield* toCodexUserInputAnswers(answers);
          yield* Ref.update(pendingUserInputsRef, (current) => {
            const next = new Map(current);
            next.delete(requestId);
            return next;
          });
          yield* Deferred.succeed(pending.answers, answers);
          yield* emitEvent({
            kind: "notification",
            threadId: options.threadId,
            method: "item/tool/requestUserInput/answered",
            requestId: pending.requestId,
            ...(pending.turnId ? { turnId: pending.turnId } : {}),
            ...(pending.itemId ? { itemId: pending.itemId } : {}),
            payload: {
              answers: codexAnswers,
            },
          });
        }),
      events: Stream.fromQueue(events),
      close,
    } satisfies CodexSessionRuntimeShape;
  });
