import type {
  AgentOptions,
  ToolApprovalHandler,
  ModelSelection,
  SDKModel,
  McpServerConfig,
  InteractionUpdate,
  Run,
} from "@cursor/sdk";
import { Effect } from "effect";
import { AcpRequestError } from "effect-acp/errors";
import { AcpAgent, type AcpAgentShape } from "effect-acp/agent";
import type * as Acp from "effect-acp/schema";

type Sdk = typeof import("@cursor/sdk");
type AgentHandle = Pick<Awaited<ReturnType<Sdk["Agent"]["create"]>>, "agentId" | "send" | "close">;
export interface GrokBuildSdk {
  readonly models: () => Promise<SDKModel[]>;
  readonly create: (options: AgentOptions) => Promise<AgentHandle>;
  readonly resume: (id: string, options: AgentOptions) => Promise<AgentHandle>;
}

export function modelOptions(model: SDKModel | undefined): Acp.SessionConfigOption[] {
  const defaults = model?.variants?.find((variant) => variant.isDefault)?.params;
  return (model?.parameters ?? []).flatMap(({ id, displayName, values }) => {
    const currentValue =
      (id === "fast" ? values.find((v) => v.value === "false") : undefined)?.value ??
      defaults?.find((parameter) => parameter.id === id)?.value ??
      values[0]?.value;
    if (currentValue === undefined) return [];
    return [
      {
        id,
        type: "select",
        name: displayName || id,
        category: "model_config",
        currentValue,
        options: values.map(({ value, displayName: name }) => ({ value, name: name || value })),
      },
    ];
  });
}

export const sdkCatalog = (models: SDKModel[]) => ({
  models: models.map((model) => ({
    value: model.id,
    name: model.displayName || model.id,
    configOptions: modelOptions(model),
  })),
});

function mcpServers(servers: readonly Acp.McpServer[]): Record<string, McpServerConfig> {
  const record = (items: readonly { name: string; value: string }[]) =>
    Object.fromEntries(items.map(({ name, value }) => [name, value]));
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      "command" in server
        ? { command: server.command, args: [...server.args], env: record(server.env) }
        : { type: server.type, url: server.url, headers: record(server.headers) },
    ]),
  );
}

type ToolCall = Extract<InteractionUpdate, { type: "tool-call-completed" }>["toolCall"];

function describeTool(call: ToolCall): { title: string; kind: Acp.ToolKind } {
  switch (call.type) {
    case "shell":
      return { title: call.args.command, kind: "execute" };
    case "mcp":
      return { title: call.args.toolName || "MCP", kind: "other" };
    case "edit":
    case "write":
    case "read":
    case "delete":
      return { title: call.args.path, kind: call.type === "write" ? "edit" : call.type };
    case "grep":
    case "glob":
    case "semSearch":
      return { title: call.type, kind: "search" };
    default:
      return { title: call.type, kind: "other" };
  }
}

// A successful SDK invocation can still report a failed command or MCP request.
function toolFailed(call: ToolCall): boolean {
  if (!call.result) return false;
  if (call.result.status !== "success") return true;
  if (call.type === "shell") return call.result.value.exitCode !== 0;
  return call.type === "mcp" && call.result.value.isError;
}

// ACP consumers read stdout, stderr, exitCode and MCP content directly from rawOutput.
function toolOutput(call: ToolCall): unknown {
  if (!call.result) return undefined;
  if (call.result.status === "error") {
    const error: unknown = call.result.error;
    if (typeof error === "string") return { message: error };
    if (
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string"
    ) {
      return { message: error.message };
    }
    return { message: "Grok Build could not complete this tool call." };
  }
  if (call.type !== "mcp") return call.result.value;
  const content = [];
  for (const { text, image } of call.result.value.content) {
    if (text) content.push({ type: "text", text: text.text });
    if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  return { isError: call.result.value.isError, content };
}

function emitDelta(client: AcpAgentShape["client"], sessionId: string, update: InteractionUpdate) {
  switch (update.type) {
    case "text-delta":
    case "thinking-delta":
      return client.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate:
            update.type === "text-delta" ? "agent_message_chunk" : "agent_thought_chunk",
          content: { type: "text", text: update.text },
        },
      });
    case "tool-call-started":
    case "tool-call-completed": {
      const completed = update.type === "tool-call-completed";
      const call = update.toolCall;
      const toolCallId = update.callId;
      if (completed && call.type === "createPlan" && call.result?.status === "success") {
        return client
          .extRequest("cursor/create_plan", { toolCallId, plan: call.args.plan, todos: [] })
          .pipe(Effect.asVoid);
      }
      if (completed && call.type === "updateTodos") {
        return client.extNotification("cursor/update_todos", {
          toolCallId,
          todos: call.result?.status === "success" ? call.result.value.todos : call.args.todos,
          merge: false,
        });
      }
      if (call.type === "createPlan" || call.type === "updateTodos") return Effect.void;
      const details = { toolCallId, ...describeTool(call), rawInput: call.args };
      return client.sessionUpdate({
        sessionId,
        update: completed
          ? {
              ...details,
              sessionUpdate: "tool_call_update",
              rawOutput: toolOutput(call),
              status: toolFailed(call) ? "failed" : "completed",
            }
          : { ...details, sessionUpdate: "tool_call", status: "in_progress" },
      });
    }
    default:
      return Effect.void;
  }
}

function requestApproval(
  client: AcpAgentShape["client"],
  getSessionId: () => string,
): ToolApprovalHandler {
  return async (tool, { signal }) => {
    const outcome = await Effect.runPromise(
      client.requestPermission({
        sessionId: getSessionId(),
        toolCall: {
          toolCallId: tool.toolCallId ?? crypto.randomUUID(),
          title: tool.kind === "shell" ? tool.command : "path" in tool ? tool.path : tool.toolName,
          rawInput: tool,
          kind:
            tool.kind === "shell"
              ? "execute"
              : tool.kind === "write"
                ? "edit"
                : tool.kind === "mcp"
                  ? "other"
                  : tool.kind,
        },
        options: [
          { kind: "allow_once", optionId: "allow-once", name: "Allow once" },
          { kind: "reject_once", optionId: "reject-once", name: "Decline" },
        ],
      }),
      { signal },
    );
    return outcome.outcome.outcome === "selected" &&
      ["allow-once", "allow-always"].includes(outcome.outcome.optionId)
      ? { kind: "approved" }
      : { kind: "rejected", reason: "The user declined." };
  };
}

// One worker owns exactly one SDK agent. The prefix separates SDK checkpoints from old CLI ids.
const prefix = "grok-build:";
export const serveGrokBuild = (sdk: GrokBuildSdk, access: "full" | "restricted" | "text") =>
  Effect.gen(function* () {
    const acp = yield* AcpAgent;
    let agent: AgentHandle | undefined;
    let sessionId = "";
    let run: Run | undefined;
    let cancelled = false;
    let planning = false;
    let models: SDKModel[] = [];
    let model: ModelSelection = { id: "default" };
    let configOptions: Acp.SessionConfigOption[] = [];
    yield* Effect.addFinalizer(() => Effect.sync(() => agent?.close()));
    yield* acp.handleInitialize(() =>
      Effect.succeed({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true },
        },
      }),
    );
    const open = (request: Acp.NewSessionRequest, resume?: string) =>
      Effect.tryPromise({
        try: async () => {
          if (resume && !resume.startsWith(prefix)) throw new Error("legacy");
          models = await sdk.models();
          const options: AgentOptions = {
            ...(access === "text" ? { tools: [] } : { mcpServers: mcpServers(request.mcpServers) }),
            local: {
              cwd: request.cwd,
              settingSources:
                access === "text"
                  ? []
                  : access === "full"
                    ? ["user", "project", "team", "plugins", "mdm"]
                    : ["user", "team", "plugins", "mdm"],
              sandboxOptions: { enabled: access !== "full" },
              autoReview: false,
              ...(access === "full"
                ? {}
                : {
                    onToolApproval: requestApproval(acp.client, () => sessionId),
                  }),
            },
          };
          agent = resume
            ? await sdk.resume(resume.slice(prefix.length), options)
            : await sdk.create(options);
          sessionId = prefix + agent.agentId;
          return {
            sessionId,
            modes: {
              currentModeId: "agent",
              availableModes: [
                { id: "agent", name: "Agent" },
                { id: "plan", name: "Plan" },
              ],
            },
          };
        },
        catch: (cause) =>
          resume &&
          (!resume.startsWith(prefix) ||
            (cause instanceof Error && cause.name === "AgentNotFoundError"))
            ? new AcpRequestError({
                code: -32002,
                errorMessage: "This conversation needs a new Grok Build session.",
              })
            : AcpRequestError.internalError(
                "Could not open Grok Build. Check sign-in, model access and local sandbox support.",
              ),
      });
    yield* acp.handleCreateSession((request) => open(request));
    yield* acp.handleLoadSession((request) => open(request, request.sessionId));
    yield* acp.handleSetSessionConfigOption(({ configId, value }) =>
      Effect.sync(() => {
        if (configId === "mode") planning = value === "plan";
        else if (configId === "model") {
          const selected = models.find((m) => m.id === value || m.aliases?.includes(String(value)));
          configOptions = modelOptions(selected);
          model = { id: value === "auto" ? "default" : (selected?.id ?? String(value)) };
        } else {
          configOptions = configOptions.map((option) =>
            option.id === configId && option.type === "select"
              ? { ...option, currentValue: String(value) }
              : option,
          );
        }
        const params = configOptions.map(({ id, currentValue }) => ({
          id,
          value: String(currentValue),
        }));
        const variants = models
          .find((m) => m.id === model.id)
          ?.variants?.filter((v) =>
            params.every((p) => v.params.some((q) => q.id === p.id && q.value === p.value)),
          );
        model = {
          id: model.id,
          ...(params.length ? { params } : {}),
          ...(params.length && variants?.length && variants.every((v) => v.isMaxMode)
            ? { maxMode: true }
            : {}),
        };
        return { configOptions };
      }),
    );
    yield* acp.handleCancel(() =>
      Effect.promise(async () => {
        cancelled = true;
        await run?.cancel();
      }),
    );
    yield* acp.handlePrompt(({ prompt }) =>
      Effect.tryPromise({
        try: async (): Promise<Acp.PromptResponse> => {
          if (!agent) throw new Error("Missing session");
          cancelled = false;
          const text = prompt
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join("\n");
          const images = prompt.flatMap((part) =>
            part.type === "image" ? [{ data: part.data, mimeType: part.mimeType }] : [],
          );
          let sentText = false;
          try {
            run = await agent.send(
              { text, ...(images.length ? { images } : {}) },
              {
                model,
                mode: planning ? "plan" : "agent",
                onDelta: async ({ update }) => {
                  if (update.type === "text-delta") sentText = true;
                  await Effect.runPromise(emitDelta(acp.client, sessionId, update));
                },
              },
            );
            if (cancelled) await run.cancel();
            const result = await run.wait();
            if (cancelled || result.status === "cancelled") return { stopReason: "cancelled" };
            if (result.status === "error") throw new Error(result.error?.message);
            if (!sentText && result.result)
              await Effect.runPromise(
                acp.client.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: result.result },
                  },
                }),
              );
            const usage = result.usage;
            if (usage)
              await Effect.runPromise(
                acp.client.sessionUpdate({
                  sessionId,
                  update: { sessionUpdate: "usage_update", used: usage.totalTokens, size: 0 },
                }),
              );
            return {
              stopReason: "end_turn",
              ...(usage
                ? {
                    usage: {
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens,
                      totalTokens: usage.totalTokens,
                      cachedReadTokens: usage.cacheReadTokens,
                      cachedWriteTokens: usage.cacheWriteTokens,
                      ...(usage.reasoningTokens !== undefined
                        ? { thoughtTokens: usage.reasoningTokens }
                        : {}),
                    },
                  }
                : {}),
            };
          } catch (error) {
            if (cancelled) return { stopReason: "cancelled" };
            throw error;
          } finally {
            run = undefined;
          }
        },
        catch: () =>
          AcpRequestError.internalError(
            "Grok Build could not complete this turn. Check the selected model, plan limits and sandbox support.",
          ),
      }),
    );
    return yield* Effect.never;
  });
