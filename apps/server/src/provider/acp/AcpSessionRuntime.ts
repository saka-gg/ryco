import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Ref,
  Scope,
  Semaphore,
  Context,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { timeoutWhileResponsiveOrElse } from "@ryco/shared/responsiveDeadline";
import * as EffectAcpClient from "effect-acp/client";
import * as EffectAcpErrors from "effect-acp/errors";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/schema";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import { type AgentProcessPriorityShape, spawnAgentProcess } from "../agentProcessPriority.ts";
import { withThreadAttribution } from "../../localServers/threadAttributionEnv.ts";
import { providerStartupPhaseTimeoutDetail } from "../providerOperationPolicy.ts";
import {
  collectSessionConfigOptionValues,
  extractModelConfigId,
  findSessionConfigOption,
  mergeToolCallState,
  parseSessionModeState,
  parseSessionUpdateEvent,
  type AcpParsedSessionEvent,
  type AcpSessionModeState,
  type AcpToolCallState,
} from "./AcpRuntimeModel.ts";

/**
 * Startup requests that get their own deadline. Without one, a hung agent surfaces only through
 * the provider-wide session-start timeout (120–300 s) with a generic message.
 */
export type AcpStartupPhase = "initialize" | "authenticate" | "session/new" | "session/load";

export const DEFAULT_ACP_STARTUP_PHASE_TIMEOUTS: Readonly<Record<AcpStartupPhase, Duration.Input>> =
  {
    initialize: Duration.seconds(20),
    authenticate: Duration.seconds(20),
    "session/new": Duration.seconds(30),
    // Loading replays the conversation as notifications before answering; allow long histories.
    "session/load": Duration.seconds(60),
  };

/** `cause` of the transport error a startup phase fails with when its deadline passes. */
export class AcpStartupPhaseTimeout extends Error {
  readonly phase: AcpStartupPhase;
  readonly timeoutMs: number;

  constructor(phase: AcpStartupPhase, timeoutMs: number) {
    super(`ACP ${phase} did not answer within ${timeoutMs} ms`);
    this.name = "AcpStartupPhaseTimeout";
    this.phase = phase;
    this.timeoutMs = timeoutMs;
  }
}

const isAcpTransportError = Schema.is(EffectAcpErrors.AcpTransportError);

export const isAcpStartupPhaseTimeout = (error: unknown): boolean =>
  isAcpTransportError(error) && error.cause instanceof AcpStartupPhaseTimeout;

const failedWithStartupPhaseTimeout = (cause: Cause.Cause<EffectAcpErrors.AcpError>): boolean =>
  cause.reasons.some(
    (reason) => Cause.isFailReason(reason) && isAcpStartupPhaseTimeout(reason.error),
  );

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** ACP's "Resource not found" error code. */
const ACP_RESOURCE_NOT_FOUND = -32002;

/**
 * A strict resume the agent answers with "Resource not found" (-32002) fails as "Session not
 * found: <id>", so the orchestrator can tell a lost conversation from other failures
 * (`isMissingConversationError`). Only this call site maps the code: on its own it does not say
 * which resource is missing, but the session is the one resource `session/load` and
 * `session/resume` look up. A `data.uri` naming something other than the session keeps the
 * agent's error.
 */
const nameMissingResumeSession = (
  error: EffectAcpErrors.AcpError,
  sessionId: string,
): EffectAcpErrors.AcpError => {
  if (!isAcpRequestError(error) || error.code !== ACP_RESOURCE_NOT_FOUND) return error;
  const uri =
    typeof error.data === "object" && error.data !== null
      ? Reflect.get(error.data, "uri")
      : undefined;
  if (typeof uri === "string" && !uri.includes(sessionId)) return error;
  return new EffectAcpErrors.AcpRequestError({
    code: ACP_RESOURCE_NOT_FOUND,
    errorMessage: `Session not found: ${sessionId} (${error.errorMessage})`,
    ...(error.data !== undefined ? { data: error.data } : {}),
  });
};

export interface AcpSpawnInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly shell?: boolean;
}

export interface AcpSessionRuntimeOptions {
  readonly spawn: AcpSpawnInput;
  /**
   * The thread a session runs for: the agent and every job it starts carry its id, so the servers
   * it leaves running stay listed under the thread (`localServers/threadAttributionEnv.ts`).
   * Unset for probes and text generation, which start nothing that outlives them.
   */
  readonly threadId?: string;
  readonly cwd: string;
  readonly resumeSessionId?: string;
  readonly clientCapabilities?: EffectAcpSchema.InitializeRequest["clientCapabilities"];
  readonly clientInfo: {
    readonly name: string;
    readonly version: string;
  };
  readonly authMethodId?: string;
  /** Registry agents authenticate only after explicit method selection. */
  readonly negotiateAuth?: boolean;
  readonly strictResume?: boolean;
  readonly preferModelConfig?: boolean;
  readonly requireProtocolVersion?: number;
  /** Per-phase startup deadlines; unset phases use `DEFAULT_ACP_STARTUP_PHASE_TIMEOUTS`. */
  readonly phaseTimeouts?: Partial<Record<AcpStartupPhase, Duration.Input>>;
  /** Provider-specific next step appended to a phase timeout message (e.g. how to log in). */
  readonly phaseTimeoutHints?: Partial<Record<AcpStartupPhase, string>>;
  readonly mcpServers?: ReadonlyArray<EffectAcpSchema.McpServer>;
  /** Resolve runtime-scoped MCP servers only after the agent advertises capabilities. */
  readonly resolveMcpServers?: (
    initializeResult: EffectAcpSchema.InitializeResponse,
  ) => Effect.Effect<ReadonlyArray<EffectAcpSchema.McpServer>>;
  /**
   * Runs once the agent process ends on its own: with its exit code, or undefined when a signal
   * killed it (an OOM kill, for one). Not called when the runtime's scope closes first.
   */
  readonly onProcessExit?: (exitCode: number | undefined) => Effect.Effect<void>;
  /**
   * The thread's own MCP servers (`ProviderSessionStartInput.agentTools`). Command servers are
   * always sent; URL servers only to an agent that advertises them. A `session/new` that fails
   * with them retries without them, like the resolved servers.
   */
  readonly threadMcpServers?: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly onMcpSetupFailure?: () => Effect.Effect<void>;
  readonly requestLogger?: (event: AcpSessionRequestLogEvent) => Effect.Effect<void, never>;
  readonly protocolLogging?: {
    readonly logIncoming?: boolean;
    readonly logOutgoing?: boolean;
    readonly logger?: (event: EffectAcpProtocol.AcpProtocolLogEvent) => Effect.Effect<void, never>;
  };
  /**
   * Lowers the agent process (and everything it starts). Opt-in per call site: sessions and
   * text generation pass it, provider probes and registry authentication do not.
   */
  readonly processPriority?: AgentProcessPriorityShape | undefined;
}

export interface AcpSessionRequestLogEvent {
  readonly method: string;
  readonly payload: unknown;
  readonly status: "started" | "succeeded" | "failed";
  readonly result?: unknown;
  readonly cause?: Cause.Cause<EffectAcpErrors.AcpError>;
}

export interface AcpSessionRuntimeStartResult {
  readonly sessionId: string;
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  readonly sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse;
  readonly modelConfigId: string | undefined;
}

/**
 * A point in the event stream (`markEvents`): the consumer settles `reached` once it has handled
 * every event queued before it.
 */
export interface AcpEventsMark {
  readonly _tag: "EventsMark";
  readonly reached: Deferred.Deferred<void>;
}

export type AcpSessionRuntimeEvent = AcpParsedSessionEvent | AcpEventsMark;

export interface AcpSessionRuntimeShape {
  readonly handleRequestPermission: EffectAcpClient.AcpClientShape["handleRequestPermission"];
  readonly handleElicitation: EffectAcpClient.AcpClientShape["handleElicitation"];
  readonly handleReadTextFile: EffectAcpClient.AcpClientShape["handleReadTextFile"];
  readonly handleWriteTextFile: EffectAcpClient.AcpClientShape["handleWriteTextFile"];
  readonly handleCreateTerminal: EffectAcpClient.AcpClientShape["handleCreateTerminal"];
  readonly handleTerminalOutput: EffectAcpClient.AcpClientShape["handleTerminalOutput"];
  readonly handleTerminalWaitForExit: EffectAcpClient.AcpClientShape["handleTerminalWaitForExit"];
  readonly handleTerminalKill: EffectAcpClient.AcpClientShape["handleTerminalKill"];
  readonly handleTerminalRelease: EffectAcpClient.AcpClientShape["handleTerminalRelease"];
  readonly handleSessionUpdate: EffectAcpClient.AcpClientShape["handleSessionUpdate"];
  readonly handleElicitationComplete: EffectAcpClient.AcpClientShape["handleElicitationComplete"];
  readonly handleUnknownExtRequest: EffectAcpClient.AcpClientShape["handleUnknownExtRequest"];
  readonly handleUnknownExtNotification: EffectAcpClient.AcpClientShape["handleUnknownExtNotification"];
  readonly handleExtRequest: EffectAcpClient.AcpClientShape["handleExtRequest"];
  readonly handleExtNotification: EffectAcpClient.AcpClientShape["handleExtNotification"];
  readonly initialize: Effect.Effect<EffectAcpSchema.InitializeResponse, EffectAcpErrors.AcpError>;
  readonly authenticate: (
    methodId: string,
  ) => Effect.Effect<EffectAcpSchema.AuthenticateResponse, EffectAcpErrors.AcpError>;
  readonly start: () => Effect.Effect<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
  readonly getEvents: () => Stream.Stream<AcpSessionRuntimeEvent, never>;
  /**
   * Queues an `EventsMark` behind every event received so far and returns its `reached`. It is
   * already settled when the event stream has ended.
   */
  readonly markEvents: Effect.Effect<Deferred.Deferred<void>>;
  readonly getModeState: Effect.Effect<AcpSessionModeState | undefined>;
  readonly getConfigOptions: Effect.Effect<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>;
  readonly prompt: (
    payload: Omit<EffectAcpSchema.PromptRequest, "sessionId">,
  ) => Effect.Effect<EffectAcpSchema.PromptResponse, EffectAcpErrors.AcpError>;
  readonly cancel: Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly setMode: (
    modeId: string,
  ) => Effect.Effect<EffectAcpSchema.SetSessionModeResponse, EffectAcpErrors.AcpError>;
  readonly setConfigOption: (
    configId: string,
    value: string | boolean,
  ) => Effect.Effect<EffectAcpSchema.SetSessionConfigOptionResponse, EffectAcpErrors.AcpError>;
  readonly setModel: (model: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly setSessionModel: (
    modelId: string,
  ) => Effect.Effect<EffectAcpSchema.SetSessionModelResponse, EffectAcpErrors.AcpError>;
  readonly request: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
  readonly notify: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}

interface AcpStartedState extends AcpSessionRuntimeStartResult {}

type AcpStartState =
  | { readonly _tag: "NotStarted" }
  | {
      readonly _tag: "Starting";
      readonly deferred: Deferred.Deferred<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
    }
  | { readonly _tag: "Started"; readonly result: AcpStartedState };

interface AcpAssistantSegmentState {
  readonly nextSegmentIndex: number;
  readonly activeItemId?: string;
}

interface EnsureActiveAssistantSegmentResult {
  readonly itemId: string;
  readonly startedEvent?: Extract<AcpParsedSessionEvent, { readonly _tag: "AssistantItemStarted" }>;
}

/** Session metadata that is still worth surfacing when it arrives during startup. */
type AcpStartupMetadataEvent = Extract<
  AcpParsedSessionEvent,
  { readonly _tag: "CommandsUpdated" | "ModeChanged" | "UsageUpdated" }
>;

const isStartupMetadataEvent = (event: AcpParsedSessionEvent): event is AcpStartupMetadataEvent =>
  event._tag === "CommandsUpdated" || event._tag === "ModeChanged" || event._tag === "UsageUpdated";

/** Latest event per tag, ordered by latest arrival. Bounded to 3 entries. */
const coalesceStartupMetadata = (
  current: ReadonlyArray<AcpStartupMetadataEvent>,
  next: AcpStartupMetadataEvent,
): ReadonlyArray<AcpStartupMetadataEvent> => [
  ...current.filter((event) => event._tag !== next._tag),
  next,
];

export class AcpSessionRuntime extends Context.Service<AcpSessionRuntime, AcpSessionRuntimeShape>()(
  "ryco/provider/acp/AcpSessionRuntime",
) {
  static layer(
    options: AcpSessionRuntimeOptions,
  ): Layer.Layer<
    AcpSessionRuntime,
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner
  > {
    return Layer.effect(AcpSessionRuntime, makeAcpSessionRuntime(options));
  }
}

const makeAcpSessionRuntime = (
  options: AcpSessionRuntimeOptions,
): Effect.Effect<
  AcpSessionRuntimeShape,
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const runtimeScope = yield* Scope.Scope;
    const eventQueue = yield* Queue.bounded<AcpSessionRuntimeEvent>(2_048);
    const modeStateRef = yield* Ref.make<AcpSessionModeState | undefined>(undefined);
    const toolCallsRef = yield* Ref.make(new Map<string, AcpToolCallState>());
    const assistantSegmentRef = yield* Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 });
    const configOptionsRef = yield* Ref.make(sessionConfigOptionsFromSetup(undefined));
    const startStateRef = yield* Ref.make<AcpStartState>({ _tag: "NotStarted" });
    // One id per runtime: the ACP session id is reused across resumes, so a
    // per-runtime segment counter alone would re-mint ids already in history.
    const assistantItemRuntimeId = yield* Effect.sync(() => crypto.randomUUID());
    const startupMetadataRef = yield* Ref.make<ReadonlyArray<AcpStartupMetadataEvent>>([]);
    // Serialises session/update handling with the Starting -> Started transition so
    // flushed startup metadata is always queued before any live update.
    //
    // DEADLOCK HAZARD: after start, a handler may block on a full `eventQueue`
    // while it holds this permit. That is safe only because the start transition
    // is the sole other permit taker and it runs once, before any post-start
    // handler. Never add a permit user that can run after start.
    const sessionUpdateLock = yield* Semaphore.make(1);
    const isStarted = Ref.get(startStateRef).pipe(Effect.map((state) => state._tag === "Started"));

    const logRequest = (event: AcpSessionRequestLogEvent) =>
      options.requestLogger ? options.requestLogger(event) : Effect.void;

    const runLoggedRequest = <A>(
      method: string,
      payload: unknown,
      effect: Effect.Effect<A, EffectAcpErrors.AcpError>,
    ): Effect.Effect<A, EffectAcpErrors.AcpError> =>
      logRequest({ method, payload, status: "started" }).pipe(
        Effect.flatMap(() =>
          effect.pipe(
            Effect.catchDefect((cause) =>
              Effect.fail(
                new EffectAcpErrors.AcpTransportError({ detail: "ACP request failed", cause }),
              ),
            ),
            Effect.tap((result) =>
              logRequest({
                method,
                payload,
                status: "succeeded",
                result,
              }),
            ),
            Effect.onError((cause) =>
              logRequest({
                method,
                payload,
                status: "failed",
                cause,
              }),
            ),
          ),
        ),
      );

    const child = yield* spawnAgentProcess(
      spawner,
      options.processPriority,
      ChildProcess.make(options.spawn.command, [...options.spawn.args], {
        ...(options.spawn.cwd ? { cwd: options.spawn.cwd } : {}),
        ...(options.threadId !== undefined
          ? {
              env: withThreadAttribution(
                options.spawn.env ? { ...process.env, ...options.spawn.env } : process.env,
                options.threadId,
              ),
            }
          : options.spawn.env
            ? { env: { ...process.env, ...options.spawn.env } }
            : {}),
        shell: options.spawn.shell ?? process.platform === "win32",
      }),
    ).pipe(
      Effect.provideService(Scope.Scope, runtimeScope),
      Effect.mapError(
        (cause) =>
          new EffectAcpErrors.AcpSpawnError({
            command: options.spawn.command,
            cause,
          }),
      ),
    );

    // Nothing else reads the agent's stderr. Left unread, an agent that logs there fills the
    // pipe, blocks on its next write and stops answering.
    yield* child.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);

    if (options.onProcessExit) {
      const onProcessExit = options.onProcessExit;
      // A signal kill fails `exitCode`; it is an exit all the same.
      yield* child.exitCode.pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          onProcessExit(Exit.isSuccess(exit) ? Number(exit.value) : undefined),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
    }

    const acpContext = yield* Layer.build(
      EffectAcpClient.layerChildProcess(child, {
        ...(options.protocolLogging?.logIncoming !== undefined
          ? { logIncoming: options.protocolLogging.logIncoming }
          : {}),
        ...(options.protocolLogging?.logOutgoing !== undefined
          ? { logOutgoing: options.protocolLogging.logOutgoing }
          : {}),
        ...(options.protocolLogging?.logger ? { logger: options.protocolLogging.logger } : {}),
        timeoutOrElse: timeoutWhileResponsiveOrElse,
      }),
    ).pipe(Effect.provideService(Scope.Scope, runtimeScope));

    const acp = yield* Effect.service(EffectAcpClient.AcpClient).pipe(Effect.provide(acpContext));

    yield* acp.handleSessionUpdate((notification) =>
      sessionUpdateLock.withPermit(
        handleSessionUpdate({
          queue: eventQueue,
          modeStateRef,
          toolCallsRef,
          assistantSegmentRef,
          assistantItemRuntimeId,
          isStarted,
          startupMetadataRef,
          params: notification,
        }),
      ),
    );

    const initializeClientCapabilities = {
      fs: {
        readTextFile: false,
        writeTextFile: false,
        ...options.clientCapabilities?.fs,
      },
      terminal: options.clientCapabilities?.terminal ?? false,
      ...(options.clientCapabilities?.auth ? { auth: options.clientCapabilities.auth } : {}),
      ...(options.clientCapabilities?.elicitation
        ? { elicitation: options.clientCapabilities.elicitation }
        : {}),
      ...(options.clientCapabilities?._meta ? { _meta: options.clientCapabilities._meta } : {}),
    } satisfies NonNullable<EffectAcpSchema.InitializeRequest["clientCapabilities"]>;

    const getStartedState = Effect.gen(function* () {
      const state = yield* Ref.get(startStateRef);
      if (state._tag === "Started") {
        return state.result;
      }
      return yield* new EffectAcpErrors.AcpTransportError({
        detail: "ACP session runtime has not been started",
        cause: new Error("ACP session runtime has not been started"),
      });
    });

    const validateConfigOptionValue = (
      configId: string,
      value: string | boolean,
    ): Effect.Effect<void, EffectAcpErrors.AcpError> =>
      Effect.gen(function* () {
        const configOption = findSessionConfigOption(yield* Ref.get(configOptionsRef), configId);
        if (!configOption) {
          return;
        }
        if (configOption.type === "boolean") {
          if (typeof value === "boolean") {
            return;
          }
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected boolean`,
            data: {
              configId: configOption.id,
              expectedType: "boolean",
              receivedValue: value,
            },
          });
        }
        if (typeof value !== "string") {
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected string`,
            data: {
              configId: configOption.id,
              expectedType: "string",
              receivedValue: value,
            },
          });
        }
        const allowedValues = collectSessionConfigOptionValues(configOption);
        if (allowedValues.includes(value)) {
          return;
        }
        return yield* new EffectAcpErrors.AcpRequestError({
          code: -32602,
          errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected one of ${allowedValues.join(", ")}`,
          data: {
            configId: configOption.id,
            allowedValues,
            receivedValue: value,
          },
        });
      });

    const updateConfigOptions = (
      response:
        | EffectAcpSchema.SetSessionConfigOptionResponse
        | EffectAcpSchema.LoadSessionResponse
        | EffectAcpSchema.NewSessionResponse
        | EffectAcpSchema.ResumeSessionResponse,
    ): Effect.Effect<void> => Ref.set(configOptionsRef, sessionConfigOptionsFromSetup(response));

    const updateCurrentModeId = (modeId: string): Effect.Effect<void> =>
      Ref.update(modeStateRef, (current) =>
        current ? { ...current, currentModeId: modeId } : current,
      );

    const setConfigOption = (
      configId: string,
      value: string | boolean,
    ): Effect.Effect<EffectAcpSchema.SetSessionConfigOptionResponse, EffectAcpErrors.AcpError> =>
      validateConfigOptionValue(configId, value).pipe(
        Effect.flatMap(() => getStartedState),
        Effect.flatMap((started) =>
          Ref.get(configOptionsRef).pipe(
            Effect.flatMap((configOptions) => {
              const existing = findSessionConfigOption(configOptions, configId);
              if (existing && configOptionCurrentValueMatches(existing, value)) {
                return Effect.succeed({
                  configOptions,
                } satisfies EffectAcpSchema.SetSessionConfigOptionResponse);
              }
              const requestPayload =
                typeof value === "boolean"
                  ? ({
                      sessionId: started.sessionId,
                      configId,
                      type: "boolean",
                      value,
                    } satisfies EffectAcpSchema.SetSessionConfigOptionRequest)
                  : ({
                      sessionId: started.sessionId,
                      configId,
                      value: String(value),
                    } satisfies EffectAcpSchema.SetSessionConfigOptionRequest);
              return runLoggedRequest(
                "session/set_config_option",
                requestPayload,
                acp.agent.setSessionConfigOption(requestPayload),
              ).pipe(Effect.tap((response) => updateConfigOptions(response)));
            }),
          ),
        ),
      );

    /**
     * Fail `effect` with an actionable transport error when the agent does not answer `phase`
     * in time. The agent process is left to the runtime scope, which tears it down.
     */
    const withStartupPhaseDeadline = <A>(
      phase: AcpStartupPhase,
      effect: Effect.Effect<A, EffectAcpErrors.AcpError>,
    ): Effect.Effect<A, EffectAcpErrors.AcpError> => {
      const timeoutMs = Duration.toMillis(
        Duration.fromInputUnsafe(
          options.phaseTimeouts?.[phase] ?? DEFAULT_ACP_STARTUP_PHASE_TIMEOUTS[phase],
        ),
      );
      const hint = options.phaseTimeoutHints?.[phase];
      return effect.pipe(
        timeoutWhileResponsiveOrElse({
          duration: timeoutMs,
          orElse: () =>
            Effect.fail(
              new EffectAcpErrors.AcpTransportError({
                detail: providerStartupPhaseTimeoutDetail({
                  command: options.spawn.command,
                  request: `ACP \`${phase}\``,
                  timeoutMs,
                  hint,
                }),
                cause: new AcpStartupPhaseTimeout(phase, timeoutMs),
              }),
            ),
        }),
      );
    };

    const initializePayload = {
      protocolVersion: 1,
      clientCapabilities: initializeClientCapabilities,
      clientInfo: options.clientInfo,
    } satisfies EffectAcpSchema.InitializeRequest;
    const initialize = yield* Effect.cached(
      withStartupPhaseDeadline(
        "initialize",
        runLoggedRequest("initialize", initializePayload, acp.agent.initialize(initializePayload)),
      ).pipe(
        Effect.flatMap((response) =>
          options.requireProtocolVersion !== undefined &&
          response.protocolVersion !== options.requireProtocolVersion
            ? Effect.fail(
                new EffectAcpErrors.AcpRequestError({
                  code: -32602,
                  errorMessage: `Unsupported ACP protocol version ${response.protocolVersion}; this driver requires ${options.requireProtocolVersion}.`,
                }),
              )
            : Effect.succeed(response),
        ),
      ),
    );
    const authenticate = (methodId: string) =>
      Effect.gen(function* () {
        const initialized = yield* initialize;
        if (!initialized.authMethods?.some((method) => method.id === methodId)) {
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: "Authentication method was not advertised by this agent.",
          });
        }
        return yield* acp.agent.authenticate({ methodId }).pipe(
          Effect.catchDefect((cause) =>
            Effect.fail(
              new EffectAcpErrors.AcpTransportError({
                detail: "ACP authentication failed",
                cause,
              }),
            ),
          ),
        );
      });
    const startOnce = Effect.gen(function* () {
      const initializeResult = yield* initialize;
      if (options.authMethodId) {
        yield* withStartupPhaseDeadline(
          "authenticate",
          options.negotiateAuth
            ? authenticate(options.authMethodId)
            : runLoggedRequest(
                "authenticate",
                { methodId: options.authMethodId },
                acp.agent.authenticate({ methodId: options.authMethodId }),
              ),
        );
      }

      const staticMcpServers = options.mcpServers ?? [];
      const resolvedMcpServers = options.resolveMcpServers
        ? yield* options.resolveMcpServers(initializeResult)
        : [];
      const mcpCapabilities = initializeResult.agentCapabilities?.mcpCapabilities;
      const threadMcpServers = (options.threadMcpServers ?? []).filter((server) =>
        !("type" in server)
          ? true
          : server.type === "http"
            ? mcpCapabilities?.http === true
            : mcpCapabilities?.sse === true,
      );
      const optionalMcpServers = [...resolvedMcpServers, ...threadMcpServers];
      const mcpServers = [...staticMcpServers, ...optionalMcpServers];

      let sessionId: string;
      let sessionSetupResult:
        | EffectAcpSchema.LoadSessionResponse
        | EffectAcpSchema.NewSessionResponse
        | EffectAcpSchema.ResumeSessionResponse;
      const createSession = (servers: ReadonlyArray<EffectAcpSchema.McpServer>) => {
        const createPayload = {
          cwd: options.cwd,
          mcpServers: servers,
        } satisfies EffectAcpSchema.NewSessionRequest;
        return withStartupPhaseDeadline(
          "session/new",
          runLoggedRequest("session/new", createPayload, acp.agent.createSession(createPayload)),
        );
      };
      const createSessionWithFallback = Effect.gen(function* () {
        const created = yield* Effect.exit(createSession(mcpServers));
        if (Exit.isSuccess(created)) return created.value;
        // An agent that stopped answering will not answer the retry either.
        if (optionalMcpServers.length === 0 || failedWithStartupPhaseTimeout(created.cause))
          return yield* Effect.failCause(created.cause);
        if (options.onMcpSetupFailure) yield* options.onMcpSetupFailure();
        return yield* createSession(staticMcpServers);
      });
      const resumeSessionId = options.resumeSessionId;
      if (resumeSessionId) {
        const useResume =
          options.strictResume === true &&
          initializeResult.agentCapabilities?.sessionCapabilities?.resume != null;
        if (
          options.strictResume &&
          !useResume &&
          !initializeResult.agentCapabilities?.loadSession
        ) {
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32601,
            errorMessage: "This agent does not advertise session loading or resumption.",
          });
        }
        const loadPayload = {
          sessionId: resumeSessionId,
          cwd: options.cwd,
          mcpServers,
        } satisfies EffectAcpSchema.LoadSessionRequest;
        const resumed = yield* withStartupPhaseDeadline(
          "session/load",
          runLoggedRequest(
            useResume ? "session/resume" : "session/load",
            loadPayload,
            useResume ? acp.agent.resumeSession(loadPayload) : acp.agent.loadSession(loadPayload),
          ),
        ).pipe(Effect.exit);
        if (Exit.isSuccess(resumed)) {
          sessionId = resumeSessionId;
          sessionSetupResult = resumed.value;
        } else {
          if (options.strictResume)
            return yield* Effect.failCause(resumed.cause).pipe(
              Effect.mapError((error) => nameMissingResumeSession(error, resumeSessionId)),
            );
          if (failedWithStartupPhaseTimeout(resumed.cause))
            return yield* Effect.failCause(resumed.cause);
          const created = yield* createSessionWithFallback;
          sessionId = created.sessionId;
          sessionSetupResult = created;
        }
      } else {
        const created = yield* createSessionWithFallback;
        sessionId = created.sessionId;
        sessionSetupResult = created;
      }

      yield* Ref.set(modeStateRef, parseSessionModeState(sessionSetupResult));
      yield* Ref.set(configOptionsRef, sessionConfigOptionsFromSetup(sessionSetupResult));

      const nextState = {
        sessionId,
        initializeResult,
        sessionSetupResult,
        modelConfigId: extractModelConfigId(sessionSetupResult),
      } satisfies AcpStartedState;
      return nextState;
    });

    const start = Effect.gen(function* () {
      const deferred = yield* Deferred.make<
        AcpSessionRuntimeStartResult,
        EffectAcpErrors.AcpError
      >();
      const effect = yield* Ref.modify(startStateRef, (state) => {
        switch (state._tag) {
          case "Started":
            return [Effect.succeed(state.result), state] as const;
          case "Starting":
            return [Deferred.await(state.deferred), state] as const;
          case "NotStarted":
            return [
              startOnce.pipe(
                Effect.tap((result) =>
                  // The flush offers at most 3 events into an empty queue: the
                  // startup quarantine never offers, so this cannot block.
                  sessionUpdateLock
                    .withPermit(
                      Ref.set(startStateRef, { _tag: "Started", result }).pipe(
                        Effect.andThen(Ref.getAndSet(startupMetadataRef, [])),
                        Effect.flatMap((metadata) =>
                          Effect.forEach(metadata, (event) => Queue.offer(eventQueue, event), {
                            discard: true,
                          }),
                        ),
                      ),
                    )
                    .pipe(Effect.andThen(Deferred.succeed(deferred, result))),
                ),
                Effect.onError((cause) =>
                  Deferred.failCause(deferred, cause).pipe(
                    Effect.andThen(Ref.set(startStateRef, { _tag: "NotStarted" })),
                    Effect.andThen(Ref.set(startupMetadataRef, [])),
                  ),
                ),
              ),
              { _tag: "Starting", deferred } satisfies AcpStartState,
            ] as const;
        }
      });
      return yield* effect;
    });

    return {
      handleRequestPermission: acp.handleRequestPermission,
      handleElicitation: acp.handleElicitation,
      handleReadTextFile: acp.handleReadTextFile,
      handleWriteTextFile: acp.handleWriteTextFile,
      handleCreateTerminal: acp.handleCreateTerminal,
      handleTerminalOutput: acp.handleTerminalOutput,
      handleTerminalWaitForExit: acp.handleTerminalWaitForExit,
      handleTerminalKill: acp.handleTerminalKill,
      handleTerminalRelease: acp.handleTerminalRelease,
      handleSessionUpdate: acp.handleSessionUpdate,
      handleElicitationComplete: acp.handleElicitationComplete,
      handleUnknownExtRequest: acp.handleUnknownExtRequest,
      handleUnknownExtNotification: acp.handleUnknownExtNotification,
      handleExtRequest: acp.handleExtRequest,
      handleExtNotification: acp.handleExtNotification,
      initialize,
      authenticate,
      start: () => start,
      getEvents: () => Stream.fromQueue(eventQueue),
      markEvents: Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const queued = yield* Queue.offer(eventQueue, { _tag: "EventsMark", reached });
        if (!queued) yield* Deferred.succeed(reached, undefined);
        return reached;
      }),
      getModeState: Ref.get(modeStateRef),
      getConfigOptions: Ref.get(configOptionsRef),
      prompt: (payload) =>
        getStartedState.pipe(
          Effect.flatMap((started) => {
            const requestPayload = {
              sessionId: started.sessionId,
              ...payload,
            } satisfies EffectAcpSchema.PromptRequest;
            return closeActiveAssistantSegment({
              queue: eventQueue,
              assistantSegmentRef,
            }).pipe(
              Effect.andThen(
                runLoggedRequest(
                  "session/prompt",
                  requestPayload,
                  acp.agent.prompt(requestPayload),
                ),
              ),
              Effect.tap(() =>
                closeActiveAssistantSegment({
                  queue: eventQueue,
                  assistantSegmentRef,
                }),
              ),
            );
          }),
        ),
      cancel: getStartedState.pipe(
        Effect.flatMap((started) => acp.agent.cancel({ sessionId: started.sessionId })),
      ),
      setMode: (modeId) =>
        Ref.get(modeStateRef).pipe(
          Effect.flatMap((modeState) => {
            if (modeState?.currentModeId === modeId) {
              return Effect.succeed({} satisfies EffectAcpSchema.SetSessionModeResponse);
            }
            return setConfigOption("mode", modeId).pipe(
              Effect.tap(() => updateCurrentModeId(modeId)),
              Effect.as({} satisfies EffectAcpSchema.SetSessionModeResponse),
            );
          }),
        ),
      setConfigOption,
      setModel: (model) =>
        getStartedState.pipe(
          Effect.flatMap((started) => setConfigOption(started.modelConfigId ?? "model", model)),
          Effect.asVoid,
        ),
      setSessionModel: (modelId) =>
        getStartedState.pipe(
          Effect.flatMap((started) => {
            if (options.preferModelConfig && started.modelConfigId) {
              return setConfigOption(started.modelConfigId, modelId).pipe(
                Effect.as({} satisfies EffectAcpSchema.SetSessionModelResponse),
              );
            }
            const requestPayload = {
              sessionId: started.sessionId,
              modelId,
            } satisfies EffectAcpSchema.SetSessionModelRequest;
            return runLoggedRequest(
              "session/set_model",
              requestPayload,
              acp.agent.setSessionModel(requestPayload),
            );
          }),
        ),
      request: (method, payload) =>
        runLoggedRequest(method, payload, acp.raw.request(method, payload)),
      notify: acp.raw.notify,
    } satisfies AcpSessionRuntimeShape;
  });

function sessionConfigOptionsFromSetup(
  response:
    | {
        readonly configOptions?: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null;
      }
    | undefined,
): ReadonlyArray<EffectAcpSchema.SessionConfigOption> {
  return response?.configOptions ?? [];
}

function configOptionCurrentValueMatches(
  configOption: EffectAcpSchema.SessionConfigOption,
  value: string | boolean,
): boolean {
  const currentValue = configOption.currentValue;
  if (configOption.type === "boolean") {
    return currentValue === value;
  }
  if (typeof currentValue !== "string") {
    return false;
  }
  return currentValue.trim() === String(value).trim();
}

const handleSessionUpdate = ({
  queue,
  modeStateRef,
  toolCallsRef,
  assistantSegmentRef,
  assistantItemRuntimeId,
  isStarted,
  startupMetadataRef,
  params,
}: {
  readonly queue: Queue.Queue<AcpSessionRuntimeEvent>;
  readonly modeStateRef: Ref.Ref<AcpSessionModeState | undefined>;
  readonly toolCallsRef: Ref.Ref<Map<string, AcpToolCallState>>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
  readonly assistantItemRuntimeId: string;
  readonly isStarted: Effect.Effect<boolean>;
  readonly startupMetadataRef: Ref.Ref<ReadonlyArray<AcpStartupMetadataEvent>>;
  readonly params: EffectAcpSchema.SessionNotification;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const parsed = parseSessionUpdateEvent(params);
    if (parsed.modeId) {
      yield* Ref.update(modeStateRef, (current) =>
        current === undefined ? current : updateModeState(current, parsed.modeId!),
      );
    }
    if (!(yield* isStarted)) {
      // Startup quarantine. `prompt` requires Started, so nothing that arrives before
      // start() resolves belongs to a Ryco turn: it is session/load history replay or
      // setup noise. HARD REQUIREMENT: never Queue.offer here and never touch segment
      // or tool-call state. The adapter drains `eventQueue` only after start() returns,
      // and effect-acp runs this handler inline in the stdin read loop, so a blocking
      // offer would stall the session/load response (unbounded replay => hung start).
      const metadata = parsed.events.filter(isStartupMetadataEvent);
      if (metadata.length > 0) {
        yield* Ref.update(startupMetadataRef, (current) =>
          metadata.reduce(coalesceStartupMetadata, current),
        );
      }
      return;
    }
    for (const event of parsed.events) {
      if (event._tag === "ToolCallUpdated") {
        yield* closeActiveAssistantSegment({
          queue,
          assistantSegmentRef,
        });
        const { previous, merged } = yield* Ref.modify(toolCallsRef, (current) => {
          const previous = current.get(event.toolCall.toolCallId);
          const nextToolCall = mergeToolCallState(previous, event.toolCall);
          const next = new Map(current);
          if (nextToolCall.status === "completed" || nextToolCall.status === "failed") {
            next.delete(nextToolCall.toolCallId);
          } else {
            next.set(nextToolCall.toolCallId, nextToolCall);
          }
          return [{ previous, merged: nextToolCall }, next] as const;
        });
        if (!shouldEmitToolCallUpdate(previous, merged)) {
          continue;
        }
        yield* Queue.offer(queue, {
          _tag: "ToolCallUpdated",
          toolCall: merged,
          rawPayload: event.rawPayload,
        });
        continue;
      }
      if (event._tag === "ContentDelta") {
        if (event.text.trim().length === 0) {
          const assistantSegmentState = yield* Ref.get(assistantSegmentRef);
          if (!assistantSegmentState.activeItemId) {
            continue;
          }
        }
        const itemId = yield* ensureActiveAssistantSegment({
          queue,
          assistantSegmentRef,
          sessionId: params.sessionId,
          runtimeId: assistantItemRuntimeId,
        });
        yield* Queue.offer(queue, {
          ...event,
          itemId,
        });
        continue;
      }
      if (event._tag === "ThoughtDelta") {
        // Thought chunks interrupt the prose stream; seal the open assistant
        // segment so later agent text starts a fresh message row.
        yield* closeActiveAssistantSegment({
          queue,
          assistantSegmentRef,
        });
        yield* Queue.offer(queue, event);
        continue;
      }
      yield* Queue.offer(queue, event);
    }
  });

function updateModeState(modeState: AcpSessionModeState, nextModeId: string): AcpSessionModeState {
  const normalized = nextModeId.trim();
  if (!normalized) {
    return modeState;
  }
  return modeState.availableModes.some((mode) => mode.id === normalized)
    ? {
        ...modeState,
        currentModeId: normalized,
      }
    : modeState;
}

function shouldEmitToolCallUpdate(
  previous: AcpToolCallState | undefined,
  next: AcpToolCallState,
): boolean {
  if (next.status === "completed" || next.status === "failed") {
    return true;
  }
  if (!next.detail) {
    return false;
  }
  return previous === undefined || previous.title !== next.title || previous.detail !== next.detail;
}

// Legacy ids (`assistant:<sessionId>:segment:<n>`) have no `:runtime:` part, so
// runtime-scoped ids can never collide with assistant messages already in history.
const assistantItemId = (sessionId: string, runtimeId: string, segmentIndex: number) =>
  `assistant:${sessionId}:runtime:${runtimeId}:segment:${segmentIndex}`;

const ensureActiveAssistantSegment = ({
  queue,
  assistantSegmentRef,
  sessionId,
  runtimeId,
}: {
  readonly queue: Queue.Queue<AcpSessionRuntimeEvent>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
  readonly sessionId: string;
  readonly runtimeId: string;
}) =>
  Ref.modify<AcpAssistantSegmentState, EnsureActiveAssistantSegmentResult>(
    assistantSegmentRef,
    (current) => {
      if (current.activeItemId) {
        return [{ itemId: current.activeItemId }, current] as const;
      }
      const itemId = assistantItemId(sessionId, runtimeId, current.nextSegmentIndex);
      return [
        {
          itemId,
          startedEvent: {
            _tag: "AssistantItemStarted",
            itemId,
          } satisfies Extract<AcpParsedSessionEvent, { readonly _tag: "AssistantItemStarted" }>,
        },
        {
          nextSegmentIndex: current.nextSegmentIndex + 1,
          activeItemId: itemId,
        } satisfies AcpAssistantSegmentState,
      ] as const;
    },
  ).pipe(
    Effect.flatMap((result) =>
      result.startedEvent
        ? Queue.offer(queue, result.startedEvent).pipe(Effect.as(result.itemId))
        : Effect.succeed(result.itemId),
    ),
  );

const closeActiveAssistantSegment = ({
  queue,
  assistantSegmentRef,
}: {
  readonly queue: Queue.Queue<AcpSessionRuntimeEvent>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
}) =>
  Ref.modify(assistantSegmentRef, (current) => {
    if (!current.activeItemId) {
      return [undefined, current] as const;
    }
    return [
      {
        _tag: "AssistantItemCompleted",
        itemId: current.activeItemId,
      } satisfies AcpParsedSessionEvent,
      {
        nextSegmentIndex: current.nextSegmentIndex,
      } satisfies AcpAssistantSegmentState,
    ] as const;
  }).pipe(Effect.flatMap((event) => (event ? Queue.offer(queue, event) : Effect.void)));
