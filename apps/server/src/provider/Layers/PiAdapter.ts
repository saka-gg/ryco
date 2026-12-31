/**
 * PiAdapter - the Pi coding agent (`pi --mode rpc`) as a Ryco provider.
 *
 * One Pi process per thread. Ryco's turn is one Pi run: `prompt` starts it and `agent_settled`
 * ends it (`turnSubmission: "completion"`, like the ACP adapter). Mid-turn messages go to Pi's
 * steering queue (`steer`); rollback forks the session file at the first dropped turn's user
 * entry; resume reopens the session file. Tool approvals come from Ryco's own Pi extension
 * (`piExtension.ts`) as `confirm` dialogs; other extension dialogs are questions. The same
 * extension carries plan mode (`/ryco-interaction-mode`, `ryco_propose_plan`) and registers the
 * session's MCP servers, whose values it gets from Ryco over stdin (`piSessionTools.ts`).
 *
 * @module PiAdapter
 */
import {
  ApprovalRequestId,
  type CanonicalRequestType,
  DEFAULT_AGENT_TOKEN_MODE,
  EventId,
  type ModelSelection,
  type ProviderApprovalDecision,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderSendTurnInput,
  type ProviderSession,
  type ProviderSteerTurnInput,
  RuntimeItemId,
  RuntimeRequestId,
  type RuntimeSessionId,
  type ThreadId,
  TurnId,
} from "@ryco/contracts";
import { appendAttachmentPathLines } from "@ryco/shared/attachmentPrompt";
import { makeKeyedSerialExecutor } from "@ryco/shared/KeyedSerialExecutor";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { ASSISTANT_ATTACHMENT_INSTRUCTIONS } from "../../assistantAttachments.ts";
import {
  attachmentPathLines,
  isPersistableChatAttachment,
  resolveAttachmentPath,
} from "../../attachmentStore.ts";
import {
  type AgentControlProviderBridge,
  type AgentControlRuntimeLease,
  AGENT_CONTROL_INTERNAL_SERVER_NAME,
  installAgentControlNativeHttp,
} from "../../agentControl/ProviderInjection.ts";
import {
  redactSessionMcpSecrets,
  sessionMcpSecretValues,
  sessionMcpServers,
} from "../../agentTools/providerSessionTools.ts";
import { ServerConfig } from "../../config.ts";
import { failStartedTurnOnError } from "../acp/AcpAdapterSupport.ts";
import type { AgentProcessPriorityShape } from "../agentProcessPriority.ts";
import {
  type ProviderAdapterError,
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  ProviderTurnNotSteerableError,
} from "../Errors.ts";
import { formatProjectCustomSystemPrompt } from "../ProjectCustomSystemPrompt.ts";
import { providerThreadSnapshotFromTurnIds } from "../providerThreadSnapshot.ts";
import {
  makeRecentProjectCommands,
  normalizeProviderSlashCommands,
  parseSlashCommandInput,
} from "../providerSlashCommands.ts";
import { requireRuntimeSessionId, stampRuntimeEvent } from "../runtimeSession.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { piMcpConfigFiles } from "../pi/piConfigPaths.ts";
import { PI_INTERACTION_MODE_COMMAND, PI_PLAN_TOOL, writePiExtension } from "../pi/piExtension.ts";
import {
  parsePiExtensionUiRequest,
  piApprovalResponse,
  piCancelResponse,
  piQuestionResponse,
  type PiExtensionUiRequest,
} from "../pi/piExtensionUi.ts";
import type { PiRecord } from "../pi/piJsonl.ts";
import {
  type PiModelRef,
  type PiThinkingLevel,
  isPiThinkingLevel,
  piModelRef,
  piModelSlug,
  piThinkingLevelFromSelection,
  resolvePiModelSlug,
} from "../pi/piModels.ts";
import { makePiEventMapper, type PiEventMapper } from "../pi/piRuntimeEvents.ts";
import {
  makePiRpcConnection,
  type PiRpcConnection,
  type PiRpcError,
} from "../pi/PiRpcConnection.ts";
import {
  makePiResumeCursor,
  parsePiResumeCursor,
  piFirstNewEntry,
  piForkMessageEntryIds,
  piRollbackEntry,
  piSessionArgs,
  piSessionEnv,
  type PiResumeCursor,
} from "../pi/piSession.ts";
import {
  type PiRegisteredMcpServer,
  piConfiguredMcpServerNames,
  piMcpServerShadowed,
  piSessionMcpServers,
  piSessionToolsResponse,
} from "../pi/piSessionTools.ts";
import type { EventNdjsonLogger } from "./EventNdjsonLogger.ts";

const PROVIDER = ProviderDriverKind.make("pi");
type PiAdapterShape = ProviderAdapterShape<ProviderAdapterError>;

/** A run that takes longer than this is still running; only the answer to `prompt` is bounded. */
const PROMPT_ACCEPT_TIMEOUT_MS = 60_000;
const COMPACT_TIMEOUT_MS = 10 * 60_000;
const COMPACTION_EVENT_GRACE_MS = 5_000;
/** Ryco's own commands, which Pi's RPC mode does not offer as prompts. */
const RYCO_HANDLED_COMMANDS = [
  {
    name: "compact",
    description: "Summarize the conversation to free context",
    hint: "[instructions]",
  },
] as const;

export interface PiAdapterOptions {
  readonly binaryPath: string;
  /** The instance's environment (the server's, merged with the instance's own). */
  readonly environment: NodeJS.ProcessEnv;
  readonly instanceId?: ProviderInstanceId;
  readonly processPriority?: AgentProcessPriorityShape | undefined;
  readonly nativeEventLogger?: EventNdjsonLogger | undefined;
  /** Agent Control for the session, as an MCP server Ryco's extension registers. */
  readonly agentControl?: AgentControlProviderBridge | undefined;
}

type PiInteractionMode = "default" | "plan";

type RunOutcome =
  | { readonly _tag: "settled"; readonly aborted: boolean }
  | { readonly _tag: "exited"; readonly detail: string };

interface ActiveTurn {
  readonly turnId: TurnId;
  /** A `/compact` turn runs no agent loop, so it takes no steer. */
  readonly kind: "prompt" | "compact";
  readonly outcome: Deferred.Deferred<RunOutcome>;
}

interface PendingApproval {
  readonly uiId: string;
  readonly toolName: string;
  readonly requestType: CanonicalRequestType;
  readonly turnId: TurnId | undefined;
}

interface PendingQuestion {
  readonly request: Extract<PiExtensionUiRequest, { _tag: "question" }>;
  readonly turnId: TurnId | undefined;
}

interface PiSessionContext {
  readonly threadId: ThreadId;
  readonly runtimeSessionId: RuntimeSessionId;
  readonly cwd: string;
  readonly scope: Scope.Closeable;
  readonly rpc: PiRpcConnection;
  readonly mapper: PiEventMapper;
  session: ProviderSession;
  sessionFile: string;
  sessionId: string | undefined;
  /** `[turnId, entryId]` of the turns whose user entry is known, oldest first (the cursor's). */
  entryTurns: Array<readonly [string, string]>;
  /** Completed turn ids, for `readThread`; ids only. */
  readonly turnIds: Array<TurnId>;
  activeTurn: ActiveTurn | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingQuestions: Map<ApprovalRequestId, PendingQuestion>;
  /** Tools a person allowed for the rest of the session (never bash: one command is not all). */
  readonly sessionApprovedTools: Set<string>;
  /** The catalog Pi reported, to split slugs back into provider and model id. */
  models: ReadonlyArray<PiModelRef>;
  contextWindows: ReadonlyMap<string, number>;
  model: PiModelRef | undefined;
  contextWindow: number | undefined;
  thinkingLevel: PiThinkingLevel | undefined;
  eventsFiber: Fiber.Fiber<void, never> | undefined;
  /** What the extension registers on every `session_start`; holds secret values, never logged. */
  readonly mcpServers: ReadonlyArray<PiRegisteredMcpServer>;
  /** Values to scrub from what Pi reports back (its notices, the native log). */
  readonly secrets: ReadonlyArray<string>;
  readonly agentControl: AgentControlRuntimeLease | undefined;
  /** The interaction mode the extension holds; a new extension instance starts in default. */
  interactionMode: PiInteractionMode;
  /** Whether the session offers Ryco's own `/ryco-interaction-mode` (Ryco's extension loaded). */
  interactionModeCommand: boolean;
  /** `ryco_propose_plan` calls of the running turn by tool call id, and the turn's plan. */
  readonly planCalls: Map<string, string>;
  turnPlan: string | undefined;
  stopped: boolean;
  /** Why the process ended on its own; undefined while it runs or after Ryco stopped it. */
  exitDetail: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function approvalRequestType(toolName: string): CanonicalRequestType {
  switch (toolName) {
    case "bash":
      return "exec_command_approval";
    case "edit":
    case "write":
      return "file_change_approval";
    case "read":
      return "file_read_approval";
    default:
      return "dynamic_tool_call";
  }
}

function approvalDetail(toolName: string, input: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    parsed = undefined;
  }
  if (isRecord(parsed)) {
    if (toolName === "bash" && typeof parsed.command === "string") return parsed.command;
    if (typeof parsed.path === "string") return `${toolName} ${parsed.path}`;
  }
  const text = input.trim();
  return text.length > 0 ? `${toolName} ${text}` : toolName;
}

/** The model catalog's `{provider, id}` pairs and their context windows. */
function catalogRefs(data: unknown): {
  readonly refs: ReadonlyArray<PiModelRef>;
  readonly windows: ReadonlyMap<string, number>;
} {
  const models = isRecord(data) && Array.isArray(data.models) ? data.models : [];
  const refs: PiModelRef[] = [];
  const windows = new Map<string, number>();
  for (const model of models) {
    const ref = piModelRef(model);
    if (ref === undefined) continue;
    refs.push(ref);
    if (isRecord(model) && typeof model.contextWindow === "number" && model.contextWindow > 0) {
      windows.set(piModelSlug(ref), Math.floor(model.contextWindow));
    }
  }
  return { refs, windows };
}

function contextWindowOf(model: unknown): number | undefined {
  return isRecord(model) && typeof model.contextWindow === "number" && model.contextWindow > 0
    ? Math.floor(model.contextWindow)
    : undefined;
}

export function makePiAdapter(options: PiAdapterOptions) {
  return Effect.gen(function* () {
    const boundInstanceId = options.instanceId ?? ProviderInstanceId.make(PROVIDER);
    const adapterScope = yield* Scope.Scope;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* ServerConfig;
    const sessions = new Map<ThreadId, PiSessionContext>();
    const threadLocks = yield* makeKeyedSerialExecutor<string>();
    const runtimeEvents = yield* PubSub.bounded<ProviderRuntimeEvent>(2_048);
    const recentCommands = makeRecentProjectCommands();

    const stamp = () => ({
      eventId: EventId.make(crypto.randomUUID()),
      createdAt: new Date().toISOString(),
    });
    const nowIso = Effect.sync(() => new Date().toISOString());

    const withThreadLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      threadLocks.withLock(threadId, effect);

    const publish = (runtimeSessionId: RuntimeSessionId, event: ProviderRuntimeEvent) =>
      PubSub.publish(
        runtimeEvents,
        stampRuntimeEvent(event, { providerInstanceId: boundInstanceId, runtimeSessionId }),
      ).pipe(Effect.asVoid);

    const publishAll = (
      runtimeSessionId: RuntimeSessionId,
      events: ReadonlyArray<ProviderRuntimeEvent>,
    ) => Effect.forEach(events, (event) => publish(runtimeSessionId, event), { discard: true });

    const logNative = (threadId: ThreadId, record: PiRecord, secrets: ReadonlyArray<string> = []) =>
      options.nativeEventLogger === undefined
        ? Effect.void
        : Effect.gen(function* () {
            const observedAt = yield* nowIso;
            yield* options.nativeEventLogger!.write(
              {
                observedAt,
                event: {
                  id: crypto.randomUUID(),
                  kind: "notification",
                  provider: PROVIDER,
                  createdAt: observedAt,
                  method: typeof record.type === "string" ? record.type : "unknown",
                  threadId,
                  payload: secrets.length > 0 ? redactSessionMcpSecrets(record, secrets) : record,
                },
              },
              threadId,
            );
          }).pipe(Effect.catchCause(() => Effect.void));

    const mapRpcError = (threadId: ThreadId, method: string) => (error: PiRpcError) =>
      error.transportClosed === true
        ? new ProviderAdapterSessionClosedError({ provider: PROVIDER, threadId, cause: error })
        : new ProviderAdapterRequestError({
            provider: PROVIDER,
            method,
            detail: error.detail,
            cause: error,
          });

    const request = (ctx: PiSessionContext, command: PiRecord, timeoutMs?: number) =>
      ctx.rpc
        .request(command, timeoutMs !== undefined ? { timeoutMs } : undefined)
        .pipe(
          Effect.mapError(
            mapRpcError(ctx.threadId, typeof command.type === "string" ? command.type : "request"),
          ),
        );

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<PiSessionContext, ProviderAdapterSessionNotFoundError> => {
      const ctx = sessions.get(threadId);
      return ctx === undefined || ctx.stopped
        ? Effect.fail(new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId }))
        : Effect.succeed(ctx);
    };

    const refreshCursor = (ctx: PiSessionContext) =>
      Effect.gen(function* () {
        const cursor: PiResumeCursor = makePiResumeCursor({
          sessionFile: ctx.sessionFile,
          sessionId: ctx.sessionId,
          turns: ctx.entryTurns,
        });
        ctx.entryTurns = [...cursor.turns];
        ctx.session = { ...ctx.session, resumeCursor: cursor, updatedAt: yield* nowIso };
      });

    /** Re-reads the session file and id (both change on fork). */
    const readSessionIdentity = (ctx: PiSessionContext) =>
      Effect.gen(function* () {
        const state = yield* request(ctx, { type: "get_state" });
        if (!isRecord(state)) return;
        const sessionFile = nonEmpty(state.sessionFile);
        if (sessionFile !== undefined) ctx.sessionFile = sessionFile;
        ctx.sessionId = nonEmpty(state.sessionId) ?? ctx.sessionId;
        const model = piModelRef(state.model);
        if (model !== undefined) {
          ctx.model = model;
          ctx.contextWindow = contextWindowOf(state.model) ?? ctx.contextWindow;
        }
        if (isPiThinkingLevel(state.thinkingLevel)) ctx.thinkingLevel = state.thinkingLevel;
      });

    const forkEntryIds = (ctx: PiSessionContext) =>
      request(ctx, { type: "get_fork_messages" }).pipe(Effect.map(piForkMessageEntryIds));

    const cancelDialogs = (ctx: PiSessionContext) =>
      Effect.gen(function* () {
        for (const [requestId, pending] of ctx.pendingApprovals) {
          ctx.pendingApprovals.delete(requestId);
          yield* Effect.ignore(ctx.rpc.send(piCancelResponse(pending.uiId)));
          yield* publish(ctx.runtimeSessionId, {
            type: "request.resolved",
            ...stamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
            requestId: RuntimeRequestId.make(requestId),
            payload: { requestType: pending.requestType, decision: "cancel" },
          });
        }
        for (const [requestId, pending] of ctx.pendingQuestions) {
          ctx.pendingQuestions.delete(requestId);
          yield* Effect.ignore(ctx.rpc.send(piCancelResponse(pending.request.id)));
          yield* publish(ctx.runtimeSessionId, {
            type: "user-input.resolved",
            ...stamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
            requestId: RuntimeRequestId.make(requestId),
            payload: { answers: {}, cancelled: true },
          });
        }
      });

    const handleUiRequest = (ctx: PiSessionContext, ui: PiExtensionUiRequest) =>
      Effect.gen(function* () {
        const turnId = ctx.activeTurn?.turnId;
        switch (ui._tag) {
          case "ignored":
            return;
          case "sessionTools":
            // Ryco's extension asks on every `session_start`: the start and each rollback fork.
            yield* Effect.ignore(
              ctx.rpc.send(
                ctx.mcpServers.length > 0
                  ? piSessionToolsResponse(ui.id, ctx.mcpServers)
                  : piCancelResponse(ui.id),
              ),
            );
            return;
          case "notice":
            yield* publish(ctx.runtimeSessionId, {
              type: ui.level === "warning" ? "runtime.warning" : "runtime.notice",
              ...stamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              ...(turnId !== undefined ? { turnId } : {}),
              payload: { message: String(redactSessionMcpSecrets(ui.message, ctx.secrets)) },
            });
            return;
          case "approval": {
            const { toolName, toolCallId, input } = ui.approval;
            if (ctx.sessionApprovedTools.has(toolName)) {
              yield* Effect.ignore(ctx.rpc.send(piApprovalResponse(ui.id, true)));
              return;
            }
            const requestId = ApprovalRequestId.make(crypto.randomUUID());
            const requestType = approvalRequestType(toolName);
            ctx.pendingApprovals.set(requestId, { uiId: ui.id, toolName, requestType, turnId });
            yield* publish(ctx.runtimeSessionId, {
              type: "request.opened",
              ...stamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              ...(turnId !== undefined ? { turnId } : {}),
              requestId: RuntimeRequestId.make(requestId),
              ...(toolCallId ? { itemId: RuntimeItemId.make(toolCallId) } : {}),
              payload: {
                requestType,
                detail: approvalDetail(toolName, input).slice(0, 2_000),
                // One allowed command is not every command.
                acceptForSessionOffered: toolName !== "bash",
                args: { toolName, input },
              },
            });
            return;
          }
          case "question": {
            const requestId = ApprovalRequestId.make(crypto.randomUUID());
            ctx.pendingQuestions.set(requestId, { request: ui, turnId });
            yield* publish(ctx.runtimeSessionId, {
              type: "user-input.requested",
              ...stamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              ...(turnId !== undefined ? { turnId } : {}),
              requestId: RuntimeRequestId.make(requestId),
              payload: { questions: [ui.question] },
            });
            return;
          }
        }
      });

    const handleRecord = (ctx: PiSessionContext, record: PiRecord) =>
      Effect.gen(function* () {
        if (record.type !== "message_update") yield* logNative(ctx.threadId, record, ctx.secrets);
        if (record.type === "extension_ui_request") {
          const ui = parsePiExtensionUiRequest(record);
          if (ui !== undefined) yield* handleUiRequest(ctx, ui);
          return;
        }
        if (record.type === "agent_settled") {
          const active = ctx.activeTurn;
          if (active !== undefined) {
            yield* Deferred.succeed(active.outcome, {
              _tag: "settled",
              aborted: record.aborted === true,
            });
          }
          return;
        }
        // The plan tool's call is the plan card (`turn.proposed.completed`), not a tool item.
        if (
          (record.type === "tool_execution_start" || record.type === "tool_execution_end") &&
          record.toolName === PI_PLAN_TOOL
        ) {
          const toolCallId = nonEmpty(record.toolCallId);
          if (toolCallId === undefined) return;
          if (record.type === "tool_execution_start") {
            const plan = isRecord(record.args) ? nonEmpty(record.args.plan) : undefined;
            if (plan !== undefined) ctx.planCalls.set(toolCallId, plan);
          } else {
            const plan = ctx.planCalls.get(toolCallId);
            ctx.planCalls.delete(toolCallId);
            if (plan !== undefined && record.isError !== true) ctx.turnPlan = plan;
          }
          return;
        }
        const active = ctx.activeTurn;
        yield* publishAll(ctx.runtimeSessionId, ctx.mapper.map(record, active?.turnId));
        // Pi emits `compaction_end` before it answers `compact`, but the answer skips this queue;
        // settling here keeps the compaction inside its turn.
        if (record.type === "compaction_end" && active?.kind === "compact") {
          yield* Deferred.succeed(active.outcome, {
            _tag: "settled",
            aborted: record.aborted === true,
          });
        }
      });

    const stopSessionInternal = (ctx: PiSessionContext) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        ctx.stopped = true;
        sessions.delete(ctx.threadId);
        yield* cancelDialogs(ctx);
        const active = ctx.activeTurn;
        if (active !== undefined) {
          yield* Deferred.succeed(active.outcome, {
            _tag: "exited",
            detail: ctx.exitDetail ?? "The Pi session stopped.",
          });
        }
        if (ctx.eventsFiber !== undefined) yield* Fiber.interrupt(ctx.eventsFiber);
        yield* Effect.ignore(Scope.close(ctx.scope, Exit.void));
        yield* publish(ctx.runtimeSessionId, {
          type: "session.exited",
          ...stamp(),
          provider: PROVIDER,
          threadId: ctx.threadId,
          payload:
            ctx.exitDetail === undefined
              ? { exitKind: "graceful" }
              : { reason: ctx.exitDetail, recoverable: true, exitKind: "error" },
        });
      });

    const appendSystemPrompt = (
      customSystemPrompt: string | undefined,
      hostContext: string | undefined,
    ) =>
      [
        ASSISTANT_ATTACHMENT_INSTRUCTIONS,
        hostContext,
        formatProjectCustomSystemPrompt(customSystemPrompt),
      ]
        .map((part) => part?.trim())
        .filter((part): part is string => part !== undefined && part.length > 0)
        .join("\n\n");

    /** Selects the turn's (or session's) model and thinking level when they differ from Pi's. */
    const applyModelSelection = (ctx: PiSessionContext, selection: ModelSelection | undefined) =>
      Effect.gen(function* () {
        if (selection === undefined || selection.instanceId !== boundInstanceId) return;
        const ref = resolvePiModelSlug(selection.model, ctx.models);
        if (
          ref !== undefined &&
          (ctx.model === undefined || piModelSlug(ref) !== piModelSlug(ctx.model))
        ) {
          const model = yield* request(ctx, {
            type: "set_model",
            provider: ref.provider,
            modelId: ref.modelId,
          });
          ctx.model = piModelRef(model) ?? ref;
          ctx.contextWindow =
            contextWindowOf(model) ?? ctx.contextWindows.get(piModelSlug(ctx.model));
        }
        const level = piThinkingLevelFromSelection(selection);
        if (level !== undefined && level !== ctx.thinkingLevel) {
          yield* request(ctx, { type: "set_thinking_level", level });
          ctx.thinkingLevel = level;
        }
      });

    /**
     * Sets the extension's interaction mode with Ryco's own command before a turn. Pi runs an
     * extension command itself (`handled`); anything else means the command did not reach the
     * extension, so the turn is not sent.
     */
    const applyInteractionMode = (ctx: PiSessionContext, mode: PiInteractionMode) =>
      Effect.gen(function* () {
        if (mode === ctx.interactionMode) return;
        if (!ctx.interactionModeCommand) {
          if (mode === "default") return;
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "prompt",
            issue:
              "Plan mode needs Ryco's Pi extension, which this Pi session did not load. Stop the session and send the message again.",
          });
        }
        const answer = yield* request(
          ctx,
          { type: "prompt", message: `/${PI_INTERACTION_MODE_COMMAND} ${mode}` },
          PROMPT_ACCEPT_TIMEOUT_MS,
        );
        const disposition = isRecord(answer) ? answer.disposition : undefined;
        if (disposition !== "handled") {
          if (disposition === "started") yield* Effect.ignore(request(ctx, { type: "abort" }));
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "prompt",
            detail: `Pi did not switch to ${mode === "plan" ? "plan" : "default"} mode, so the message was not sent.`,
          });
        }
        ctx.interactionMode = mode;
      });

    const displayModel = (ctx: PiSessionContext) =>
      ctx.model === undefined ? undefined : piModelSlug(ctx.model);

    const readCommands = (ctx: PiSessionContext, extensionPath: string) =>
      request(ctx, { type: "get_commands" }).pipe(
        Effect.map((data) => {
          const commands = isRecord(data) && Array.isArray(data.commands) ? data.commands : [];
          const named = commands.flatMap((command) => {
            const name = isRecord(command) ? nonEmpty(command.name) : undefined;
            return name === undefined || !isRecord(command) ? [] : [{ name, command }];
          });
          // Exactly one, from Ryco's own extension file: a same-named command elsewhere gets a
          // numeric suffix in Pi, and the bare name would reach the model as a prompt.
          const modeCommands = named.filter(({ name }) => name === PI_INTERACTION_MODE_COMMAND);
          const sourceInfo = modeCommands[0]?.command.sourceInfo;
          ctx.interactionModeCommand =
            modeCommands.length === 1 &&
            isRecord(sourceInfo) &&
            typeof sourceInfo.path === "string" &&
            path.basename(sourceInfo.path) === path.basename(extensionPath);
          recentCommands.record(
            ctx.cwd,
            normalizeProviderSlashCommands([
              ...RYCO_HANDLED_COMMANDS,
              ...named.flatMap(({ name, command }) =>
                name === PI_INTERACTION_MODE_COMMAND ||
                name.startsWith(`${PI_INTERACTION_MODE_COMMAND}:`)
                  ? []
                  : [{ name, description: nonEmpty(command.description) }],
              ),
            ]),
          );
        }),
        Effect.ignore,
      );

    /** Server names Pi's own `mcp.json` files define; an unreadable file defines none. */
    const readConfiguredMcpServerNames = (cwd: string) =>
      Effect.forEach(piMcpConfigFiles(options.environment, cwd), (file) =>
        fileSystem.readFileString(file).pipe(
          Effect.map((text) => {
            try {
              return piConfiguredMcpServerNames(JSON.parse(text));
            } catch {
              return [];
            }
          }),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        ),
      ).pipe(Effect.map((names) => names.flat()));

    const startSession: PiAdapterShape["startSession"] = (input) =>
      withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.provider !== undefined && input.provider !== PROVIDER) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
            });
          }
          if (
            input.providerInstanceId !== undefined &&
            input.providerInstanceId !== boundInstanceId
          ) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Expected provider instance '${boundInstanceId}' but received '${input.providerInstanceId}'.`,
            });
          }
          const runtimeSessionId = yield* requireRuntimeSessionId(PROVIDER, input);
          if (!input.cwd?.trim()) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: "cwd is required and must be non-empty.",
            });
          }
          const existing = sessions.get(input.threadId);
          if (existing !== undefined && !existing.stopped) {
            if (existing.runtimeSessionId === runtimeSessionId) return existing.session;
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Thread '${input.threadId}' still has runtime '${existing.runtimeSessionId}'; stop it before starting '${runtimeSessionId}'.`,
            });
          }

          const cwd = path.resolve(input.cwd.trim());
          const rawCursor = input.resumePolicy === "fresh" ? undefined : input.resumeCursor;
          const cursor = rawCursor === undefined ? undefined : parsePiResumeCursor(rawCursor);
          if (rawCursor !== undefined && cursor === undefined) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: "resumeCursor must use schema version 1 and name a Pi session file.",
            });
          }
          // Pi writes a session file with its first answer; a session that never got one, or
          // whose file was removed, starts anew.
          const resumable =
            cursor !== undefined &&
            (yield* fileSystem.exists(cursor.sessionFile).pipe(Effect.orElseSucceed(() => false)));

          const extensionPath = yield* writePiExtension(serverConfig.stateDir).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: `Could not write Ryco's Pi extension: ${cause.message}`,
                  cause,
                }),
            ),
          );

          const sessionScope = yield* Scope.make("sequential");
          let transferred = false;
          yield* Effect.addFinalizer(() =>
            transferred ? Effect.void : Scope.close(sessionScope, Exit.void),
          );

          // A `ryco` server in Pi's mcp.json would win over Ryco's, so none is issued then.
          const configuredMcpServers = yield* readConfiguredMcpServerNames(cwd);
          const agentControlShadowed = piMcpServerShadowed(
            AGENT_CONTROL_INTERNAL_SERVER_NAME,
            configuredMcpServers,
          );
          const agentControl = agentControlShadowed
            ? undefined
            : Option.getOrUndefined(
                yield* installAgentControlNativeHttp(options.agentControl, {
                  threadId: input.threadId,
                  providerInstanceId: boundInstanceId,
                  runtimeSessionId,
                  injectionMode: "pi-http",
                }),
              );
          if (agentControl !== undefined) yield* agentControl.addScopeFinalizer(sessionScope);
          const { servers: mcpServers, leftOut } = piSessionMcpServers({
            threadServers: sessionMcpServers(input.agentTools, [
              AGENT_CONTROL_INTERNAL_SERVER_NAME,
            ]),
            ...(agentControl !== undefined
              ? {
                  agentControl: {
                    name: AGENT_CONTROL_INTERNAL_SERVER_NAME,
                    config: {
                      url: agentControl.mcpServer.url,
                      headers: { ...agentControl.mcpServer.headers },
                      description: "Ryco Agent Control: threads, projects and settings of Ryco.",
                    },
                  },
                }
              : {}),
            configured: configuredMcpServers,
          });
          const secrets = [
            ...sessionMcpSecretValues(input.agentTools),
            ...(agentControl !== undefined ? [Redacted.value(agentControl.credential)] : []),
          ].toSorted((left, right) => right.length - left.length);

          const rpc = yield* makePiRpcConnection({
            command: options.binaryPath,
            args: piSessionArgs({
              extensionPath,
              sessionFile: resumable ? cursor.sessionFile : undefined,
              appendSystemPrompt: appendSystemPrompt(
                input.customSystemPrompt,
                agentControl?.hostContext,
              ),
            }),
            cwd,
            env: piSessionEnv(options.environment, input.runtimeMode, {
              sessionTools: mcpServers.length > 0,
            }),
            threadId: input.threadId,
            processPriority: options.processPriority,
          }).pipe(
            Effect.provideService(Scope.Scope, sessionScope),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: cause.detail,
                  cause,
                }),
            ),
          );

          let ctx!: PiSessionContext;
          const mapper = makePiEventMapper({
            provider: PROVIDER,
            threadId: input.threadId,
            itemPrefix: `pi:${runtimeSessionId}`,
            stamp,
            contextWindow: () => (ctx as PiSessionContext | undefined)?.contextWindow,
          });
          const now = yield* nowIso;
          ctx = {
            threadId: input.threadId,
            runtimeSessionId,
            cwd,
            scope: sessionScope,
            rpc,
            mapper,
            session: {
              provider: PROVIDER,
              providerInstanceId: boundInstanceId,
              runtimeSessionId,
              status: "ready",
              runtimeMode: input.runtimeMode,
              tokenMode: input.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
              cwd,
              threadId: input.threadId,
              createdAt: now,
              updatedAt: now,
            },
            sessionFile: resumable ? cursor.sessionFile : "",
            sessionId: resumable ? cursor.sessionId : undefined,
            entryTurns: resumable ? [...cursor.turns] : [],
            turnIds: [],
            activeTurn: undefined,
            pendingApprovals: new Map(),
            pendingQuestions: new Map(),
            sessionApprovedTools: new Set(),
            models: [],
            contextWindows: new Map(),
            model: undefined,
            contextWindow: undefined,
            thinkingLevel: undefined,
            eventsFiber: undefined,
            mcpServers,
            secrets,
            agentControl,
            interactionMode: "default",
            interactionModeCommand: false,
            planCalls: new Map(),
            turnPlan: undefined,
            stopped: false,
            exitDetail: undefined,
          };

          // Into the session scope: ProviderService starts sessions on a fiber that ends once
          // the start returns, which would interrupt a child fiber with it.
          ctx.eventsFiber = yield* rpc.events.pipe(
            Stream.runForEach((record) => handleRecord(ctx, record)),
            Effect.andThen(
              Effect.gen(function* () {
                if (ctx.stopped) return;
                const code = yield* rpc.exited.pipe(Effect.timeoutOption(500));
                ctx.exitDetail =
                  code._tag === "Some" && code.value !== undefined
                    ? `Pi exited with code ${code.value}.`
                    : "The Pi process ended.";
                yield* withThreadLock(
                  ctx.threadId,
                  Effect.suspend(() =>
                    sessions.get(ctx.threadId) === ctx ? stopSessionInternal(ctx) : Effect.void,
                  ),
                ).pipe(Effect.forkIn(adapterScope));
              }),
            ),
            Effect.catchCause(() => Effect.void),
            Effect.forkIn(sessionScope),
          );

          yield* readSessionIdentity(ctx).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: `Pi did not start: ${cause.message}`,
                  cause,
                }),
            ),
          );
          if (ctx.sessionFile.length === 0) {
            return yield* new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: input.threadId,
              detail: "Pi reported no session file; it may be configured not to save sessions.",
            });
          }
          const catalog = yield* request(ctx, { type: "get_available_models" }).pipe(
            Effect.map(catalogRefs),
            Effect.orElseSucceed(() => ({ refs: [], windows: new Map<string, number>() })),
          );
          ctx.models = catalog.refs;
          ctx.contextWindows = catalog.windows;
          if (ctx.contextWindow === undefined && ctx.model !== undefined) {
            ctx.contextWindow = catalog.windows.get(piModelSlug(ctx.model));
          }
          yield* applyModelSelection(ctx, input.modelSelection);
          yield* readCommands(ctx, extensionPath);
          yield* refreshCursor(ctx);
          const model = displayModel(ctx);
          if (model !== undefined) ctx.session = { ...ctx.session, model };

          sessions.set(input.threadId, ctx);
          transferred = true;

          for (const server of leftOut) {
            yield* publish(runtimeSessionId, {
              type: "runtime.warning",
              ...stamp(),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: {
                message: `The MCP server ${server.name} was left out of this Pi session.`,
                detail: server.reason,
              },
            });
          }
          if (agentControlShadowed && options.agentControl !== undefined) {
            yield* publish(runtimeSessionId, {
              type: "runtime.warning",
              ...stamp(),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: {
                message:
                  "Ryco's Agent Control tools are off in this Pi session: Pi's mcp.json defines a server named ryco, which Pi would use instead.",
              },
            });
          }
          if (cursor !== undefined && !resumable) {
            yield* publish(runtimeSessionId, {
              type: "runtime.warning",
              ...stamp(),
              provider: PROVIDER,
              threadId: input.threadId,
              payload: {
                message:
                  "Pi's saved session is gone; this conversation continues in a new Pi session.",
                detail: cursor.sessionFile,
              },
            });
          }
          yield* publish(runtimeSessionId, {
            type: "session.started",
            ...stamp(),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: {},
          });
          yield* publish(runtimeSessionId, {
            type: "session.state.changed",
            ...stamp(),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { state: "ready", reason: "Pi session ready" },
          });
          yield* publish(runtimeSessionId, {
            type: "thread.started",
            ...stamp(),
            provider: PROVIDER,
            threadId: input.threadId,
            ...(ctx.sessionId !== undefined
              ? { payload: { providerThreadId: ctx.sessionId } }
              : { payload: {} }),
          });
          return ctx.session;
        }).pipe(Effect.scoped),
      );

    /** The prompt's text (attachment paths appended) and its images, as Pi takes them. */
    const buildPrompt = (
      input: Pick<ProviderSendTurnInput, "input" | "attachments">,
      method: string,
    ) =>
      Effect.gen(function* () {
        const images = yield* Effect.forEach(input.attachments ?? [], (attachment) =>
          Effect.gen(function* () {
            if (!isPersistableChatAttachment(attachment) || attachment.type !== "image")
              return null;
            const attachmentPath = resolveAttachmentPath({
              attachmentsDir: serverConfig.attachmentsDir,
              attachment,
            });
            if (!attachmentPath) {
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method,
                detail: `Invalid attachment id '${attachment.id}'.`,
              });
            }
            const bytes = yield* fileSystem.readFile(attachmentPath).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method,
                    detail: cause.message,
                    cause,
                  }),
              ),
            );
            return {
              type: "image",
              data: Buffer.from(bytes).toString("base64"),
              mimeType: attachment.mimeType,
            };
          }),
        );
        const text =
          appendAttachmentPathLines(
            input.input?.trim(),
            attachmentPathLines({
              attachmentsDir: serverConfig.attachmentsDir,
              attachments: input.attachments,
            }),
          ) ?? "";
        const imageParts = images.filter((image) => image !== null);
        if (text.trim().length === 0 && imageParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: method,
            issue: "Turn requires non-empty text or attachments.",
          });
        }
        return { message: text, images: imageParts };
      });

    const sendTurn: PiAdapterShape["sendTurn"] = (input) =>
      Effect.gen(function* () {
        const command = parseSlashCommandInput(input.input);
        const compact = command !== undefined && command.name.toLowerCase() === "compact";
        const prepared = yield* withThreadLock(
          input.threadId,
          Effect.gen(function* () {
            const ctx = yield* requireSession(input.threadId);
            if (ctx.activeTurn !== undefined) {
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "prompt",
                detail: "Pi is still running the previous turn.",
              });
            }
            const prompt = compact ? undefined : yield* buildPrompt(input, "prompt");
            yield* applyModelSelection(ctx, input.modelSelection);
            if (!compact) {
              yield* applyInteractionMode(
                ctx,
                input.interactionMode === "plan" ? "plan" : "default",
              );
            }
            const entriesBefore = compact ? [] : yield* forkEntryIds(ctx);
            const turnId = TurnId.make(crypto.randomUUID());
            const outcome = yield* Deferred.make<RunOutcome>();
            ctx.activeTurn = { turnId, kind: compact ? "compact" : "prompt", outcome };
            ctx.mapper.resetStop();
            ctx.planCalls.clear();
            ctx.turnPlan = undefined;
            const model = displayModel(ctx);
            ctx.session = {
              ...ctx.session,
              activeTurnId: turnId,
              updatedAt: yield* nowIso,
              ...(model !== undefined ? { model } : {}),
            };
            yield* publish(ctx.runtimeSessionId, {
              type: "turn.started",
              ...stamp(),
              provider: PROVIDER,
              threadId: input.threadId,
              turnId,
              payload: {
                ...(model !== undefined ? { model } : {}),
                ...(ctx.thinkingLevel !== undefined ? { effort: ctx.thinkingLevel } : {}),
              },
            });
            if (ctx.agentControl !== undefined) yield* ctx.agentControl.bindTurn(turnId);
            return { ctx, turnId, outcome, prompt, entriesBefore };
          }),
        );
        const { ctx, turnId } = prepared;

        const finish = (
          payload: Extract<ProviderRuntimeEvent, { type: "turn.completed" }>["payload"],
        ) =>
          withThreadLock(
            input.threadId,
            Effect.gen(function* () {
              yield* publishAll(ctx.runtimeSessionId, ctx.mapper.closeOpenItems(turnId));
              if (ctx.activeTurn?.turnId === turnId) ctx.activeTurn = undefined;
              if (ctx.session.activeTurnId === turnId) {
                const { activeTurnId: _ended, ...session } = ctx.session;
                ctx.session = session;
              }
              ctx.turnIds.push(turnId);
              yield* refreshCursor(ctx);
              const plan = ctx.turnPlan;
              ctx.turnPlan = undefined;
              ctx.planCalls.clear();
              if (plan !== undefined) {
                yield* publish(ctx.runtimeSessionId, {
                  type: "turn.proposed.completed",
                  ...stamp(),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId,
                  payload: { planMarkdown: plan },
                });
              }
              if (ctx.agentControl !== undefined) yield* ctx.agentControl.retireTurn(turnId);
              yield* publish(ctx.runtimeSessionId, {
                type: "turn.completed",
                ...stamp(),
                provider: PROVIDER,
                threadId: input.threadId,
                turnId,
                payload,
              });
            }),
          );

        let terminalEmitted = false;
        return yield* Effect.gen(function* () {
          if (prepared.prompt === undefined) {
            yield* request(
              ctx,
              {
                type: "compact",
                ...(command !== undefined && command.arguments.trim().length > 0
                  ? { customInstructions: command.arguments.trim() }
                  : {}),
              },
              COMPACT_TIMEOUT_MS,
            );
            // Its `compaction_end` came first and is already queued; the bound only covers a Pi
            // that answers without one.
            const compacted = yield* Deferred.await(prepared.outcome).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(COMPACTION_EVENT_GRACE_MS),
                orElse: () => Effect.succeed<RunOutcome>({ _tag: "settled", aborted: false }),
              }),
            );
            if (compacted._tag === "exited") {
              return yield* new ProviderAdapterSessionClosedError({
                provider: PROVIDER,
                threadId: input.threadId,
                cause: compacted.detail,
              });
            }
            yield* finish(
              compacted.aborted
                ? { state: "interrupted", stopReason: "aborted" }
                : { state: "completed", stopReason: "compacted" },
            );
            terminalEmitted = true;
            return { threadId: input.threadId, turnId, resumeCursor: ctx.session.resumeCursor };
          }

          const accepted = yield* request(
            ctx,
            {
              type: "prompt",
              message: prepared.prompt.message,
              ...(prepared.prompt.images.length > 0 ? { images: prepared.prompt.images } : {}),
            },
            PROMPT_ACCEPT_TIMEOUT_MS,
          );
          const disposition = isRecord(accepted) ? accepted.disposition : undefined;
          // An extension command Pi ran itself starts no run.
          const outcome: RunOutcome =
            disposition === "handled"
              ? { _tag: "settled", aborted: false }
              : yield* Deferred.await(prepared.outcome);

          if (outcome._tag === "exited") {
            return yield* new ProviderAdapterSessionClosedError({
              provider: PROVIDER,
              threadId: input.threadId,
              cause: outcome.detail,
            });
          }

          // The turn's first user entry, for rollback; best effort.
          const entriesAfter = yield* forkEntryIds(ctx).pipe(Effect.orElseSucceed(() => []));
          const entryId = piFirstNewEntry(prepared.entriesBefore, entriesAfter);
          if (entryId !== undefined) ctx.entryTurns.push([turnId, entryId]);
          yield* readSessionIdentity(ctx).pipe(Effect.ignore);

          const stop = ctx.mapper.lastStop();
          yield* finish(
            outcome.aborted || stop?.stopReason === "aborted"
              ? { state: "interrupted", stopReason: "aborted" }
              : stop?.stopReason === "error"
                ? {
                    state: "failed",
                    stopReason: "error",
                    errorMessage: stop.errorMessage ?? "Pi's model request failed.",
                  }
                : { state: "completed", stopReason: stop?.stopReason ?? null },
          );
          terminalEmitted = true;
          return { threadId: input.threadId, turnId, resumeCursor: ctx.session.resumeCursor };
        }).pipe(
          failStartedTurnOnError({
            isTerminalEmitted: () => terminalEmitted,
            emitFailed: (errorMessage) => finish({ state: "failed", errorMessage }),
          }),
        );
      });

    const steerTurn: NonNullable<PiAdapterShape["steerTurn"]> = (input: ProviderSteerTurnInput) =>
      withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(input.threadId);
          const notSteerable = (detail: string, cause?: unknown) =>
            new ProviderTurnNotSteerableError({
              provider: PROVIDER,
              threadId: input.threadId,
              turnId: input.expectedTurnId,
              reason: "turn-ended",
              detail,
              ...(cause !== undefined ? { cause } : {}),
            });
          const active = ctx.activeTurn;
          // Pi queues a steer sent while idle for the next run, so only a running turn takes one.
          if (
            active === undefined ||
            active.turnId !== input.expectedTurnId ||
            (yield* Deferred.isDone(active.outcome))
          ) {
            return yield* notSteerable(
              "The turn finished before this message could be steered. It stays queued and is sent next.",
            );
          }
          if (active.kind === "compact") {
            return yield* new ProviderTurnNotSteerableError({
              provider: PROVIDER,
              threadId: input.threadId,
              turnId: input.expectedTurnId,
              reason: "busy",
              detail:
                "Pi is compacting the conversation. The message stays queued and is sent next.",
            });
          }
          const prompt = yield* buildPrompt(input, "steer");
          yield* request(ctx, {
            type: "steer",
            message: prompt.message,
            ...(prompt.images.length > 0 ? { images: prompt.images } : {}),
          }).pipe(
            Effect.mapError((error) =>
              notSteerable(
                "Pi did not take the message mid-turn. It stays queued and is sent next.",
                error,
              ),
            ),
          );
          return { threadId: input.threadId, turnId: active.turnId };
        }),
      );

    const interruptTurn: PiAdapterShape["interruptTurn"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        yield* withThreadLock(threadId, cancelDialogs(ctx));
        yield* Effect.ignore(request(ctx, { type: "abort" }));
      });

    const respondToRequest: PiAdapterShape["respondToRequest"] = (threadId, requestId, decision) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          const pending = ctx.pendingApprovals.get(requestId);
          if (pending === undefined) {
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "extension_ui_response",
              detail: `Unknown pending approval request: ${requestId}`,
              approvalResponseNotSent: true,
            });
          }
          const approved = decision === "accept" || decision === "acceptForSession";
          yield* ctx.rpc
            .send(
              decision === "cancel"
                ? piCancelResponse(pending.uiId)
                : piApprovalResponse(pending.uiId, approved),
            )
            .pipe(Effect.mapError(mapRpcError(threadId, "extension_ui_response")));
          ctx.pendingApprovals.delete(requestId);
          if (decision === "acceptForSession" && pending.toolName !== "bash") {
            ctx.sessionApprovedTools.add(pending.toolName);
          }
          yield* publish(ctx.runtimeSessionId, {
            type: "request.resolved",
            ...stamp(),
            provider: PROVIDER,
            threadId,
            ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
            requestId: RuntimeRequestId.make(requestId),
            payload: {
              requestType: pending.requestType,
              decision: decision satisfies ProviderApprovalDecision,
            },
          });
        }),
      );

    const respondToUserInput: PiAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          const pending = ctx.pendingQuestions.get(requestId);
          if (pending === undefined) {
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "extension_ui_response",
              detail: `Unknown pending user-input request: ${requestId}`,
            });
          }
          const response = piQuestionResponse(pending.request, answers);
          yield* ctx.rpc
            .send(response)
            .pipe(Effect.mapError(mapRpcError(threadId, "extension_ui_response")));
          ctx.pendingQuestions.delete(requestId);
          yield* publish(ctx.runtimeSessionId, {
            type: "user-input.resolved",
            ...stamp(),
            provider: PROVIDER,
            threadId,
            ...(pending.turnId !== undefined ? { turnId: pending.turnId } : {}),
            requestId: RuntimeRequestId.make(requestId),
            payload: {
              answers,
              ...(response.cancelled === true ? { cancelled: true } : {}),
            },
          });
        }),
      );

    const rollbackThread: PiAdapterShape["rollbackThread"] = (threadId, rollback) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          if (ctx.activeTurn !== undefined) {
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "fork",
              detail: "Pi cannot roll back while a turn is running.",
            });
          }
          const dropped = new Set<string>(rollback.droppedTurnIds);
          const target = piRollbackEntry({ turns: ctx.entryTurns }, rollback.droppedTurnIds);
          // Dropped turns that added nothing to Pi's conversation (an extension command) leave
          // nothing to undo.
          if (target !== undefined) {
            const forked = yield* request(ctx, { type: "fork", entryId: target.entryId });
            if (isRecord(forked) && forked.cancelled === true) {
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "fork",
                detail: "A Pi extension cancelled the rollback.",
              });
            }
            ctx.entryTurns = [...target.keptTurns];
            // The fork reloads the extensions: the new instance starts in default mode and asks
            // for the session's MCP servers again.
            ctx.interactionMode = "default";
            yield* readSessionIdentity(ctx);
          }
          const kept = ctx.turnIds.filter((turnId) => !dropped.has(turnId));
          ctx.turnIds.splice(0, ctx.turnIds.length, ...kept);
          yield* refreshCursor(ctx);
          return providerThreadSnapshotFromTurnIds(threadId, ctx.turnIds);
        }),
      );

    const readThread: PiAdapterShape["readThread"] = (threadId) =>
      requireSession(threadId).pipe(
        Effect.map((ctx) => providerThreadSnapshotFromTurnIds(threadId, ctx.turnIds)),
      );

    const stopSession: PiAdapterShape["stopSession"] = (threadId) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          yield* stopSessionInternal(ctx);
        }),
      );

    const listSessions: PiAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), (ctx) => ({ ...ctx.session })));

    const hasSession: PiAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const ctx = sessions.get(threadId);
        return ctx !== undefined && !ctx.stopped;
      });

    const stopAll: PiAdapterShape["stopAll"] = () =>
      Effect.forEach(Array.from(sessions.values()), stopSessionInternal, {
        concurrency: "unbounded",
        discard: true,
      });

    yield* Effect.addFinalizer(() =>
      Effect.ignore(stopAll()).pipe(Effect.andThen(PubSub.shutdown(runtimeEvents))),
    );

    return {
      provider: PROVIDER,
      capabilities: {
        // `set_model` switches the running session.
        sessionModelSwitch: "in-session",
        turnSteering: "native",
        conversationRollback: "native",
        turnSubmission: "completion",
        // `--session` reopens a session in the directory it was created in.
        resumeSurvivesCwdChange: false,
        // Carried in `--append-system-prompt`.
        attachmentInstructions: "session",
        // The extension gets its MCP servers on `session_start` only; the session file resumes.
        agentControlLateAttach: "restart",
      },
      startSession,
      sendTurn,
      steerTurn,
      interruptTurn,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      readThread,
      rollbackThread,
      stopAll,
      readLiveProjectCommands: (cwd) => Effect.sync(() => recentCommands.read(path.resolve(cwd))),
      streamEvents: Stream.fromPubSub(runtimeEvents),
    } satisfies PiAdapterShape;
  });
}
