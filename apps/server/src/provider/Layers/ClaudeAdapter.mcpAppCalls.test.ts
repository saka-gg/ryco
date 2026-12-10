import type { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import { Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  callClaudeMcpAppTool,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_CHECK_PERMISSIONS,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_RESULT_NOT_FOR_MODEL,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_SOFT_ERROR_RESULT,
  CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE,
  CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META,
  claudeMcpAppCallFailure,
  claudeMcpAppCallInputKey,
  claudeMcpAppReadPolicy,
  findClaudeMcpAppCallForApproval,
  readClaudeMcpAppResource,
  readClaudeMcpCallResponse,
  resolveClaudeMcpAppTool,
} from "./ClaudeAdapter.mcpApps.ts";
import type {
  ClaudeMcpAppCall,
  ClaudeMcpServerStatus,
  ClaudeQueryRuntime,
  ClaudeSessionContext,
} from "./ClaudeAdapter.types.ts";

const CAPABILITIES = new Set([
  CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META,
  CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_CHECK_PERMISSIONS,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_RESULT_NOT_FOR_MODEL,
  CLAUDE_CLI_CAPABILITY_MCP_CALL_SOFT_ERROR_RESULT,
]);

const weather: ClaudeMcpServerStatus = {
  name: "weather",
  status: "connected",
  tools: [
    { name: "show_weather", _meta: { ui: { resourceUri: "ui://weather/card.html" } } },
    { name: "refresh", _meta: { ui: { visibility: ["app"] } } },
    { name: "model_only", _meta: { ui: { visibility: ["model"] } } },
    { name: "plain" },
  ],
};
const mail: ClaudeMcpServerStatus = {
  name: "mail",
  status: "connected",
  tools: [{ name: "send_mail" }],
};

/** The SDK Query's control channel as the call path uses it; it reads `this`, like the SDK's. */
class FakeQuery implements Pick<
  ClaudeQueryRuntime,
  "mcpServerStatus" | "readMcpResource" | "request"
> {
  readonly requests: Array<Record<string, unknown>> = [];
  readonly reads: Array<[string, string]> = [];
  private readonly answer: (request: Record<string, unknown>) => Promise<unknown>;

  constructor(answer?: (request: Record<string, unknown>) => Promise<unknown>) {
    this.answer = answer ?? (async () => ({ content: [{ type: "text", text: "ok" }] }));
  }

  async mcpServerStatus() {
    return [weather, mail];
  }

  async readMcpResource(server: string, uri: string) {
    this.reads.push([server, uri]);
    return { contents: [{ uri, mimeType: "text/html", text: "<p>x</p>" }] };
  }

  async request(request: Record<string, unknown>) {
    this.requests.push(request);
    return { response: await this.answer(request) };
  }
}

const newCall = (args: Record<string, unknown> = {}): ClaudeMcpAppCall => ({
  callId: "call-1",
  origin: { server: "weather", tool: "show_weather" },
  toolName: undefined,
  inputKey: claudeMcpAppCallInputKey(args),
  approvals: new Set(),
  cancelled: false,
});

const callTool = (
  query: FakeQuery,
  input: {
    readonly name: string;
    readonly server?: string;
    readonly capabilities?: ReadonlySet<string>;
    readonly hostServers?: ReadonlyArray<string>;
    readonly calls?: Set<ClaudeMcpAppCall>;
    readonly call?: ClaudeMcpAppCall;
  },
) =>
  callClaudeMcpAppTool({
    query,
    capabilities: input.capabilities ?? CAPABILITIES,
    hostServers: input.hostServers ?? [],
    server: input.server ?? "weather",
    name: input.name,
    arguments: { city: "Oslo" },
    call: input.call ?? newCall({ city: "Oslo" }),
    calls: input.calls ?? new Set(),
  });

const failure = async (effect: Effect.Effect<unknown, McpAppCallError>) => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) throw new Error("expected a failure");
  const error = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (error === undefined || error._tag !== "Fail") throw new Error("expected a typed failure");
  return error.error;
};

describe("resolveClaudeMcpAppTool", () => {
  const statuses = [weather, mail];

  it("resolves a tool of the app's own server that apps may call", () => {
    expect(
      resolveClaudeMcpAppTool({ statuses, hostServers: [], server: "weather", name: "refresh" }),
    ).toEqual({ toolName: "mcp__weather__refresh" });
    expect(
      resolveClaudeMcpAppTool({ statuses, hostServers: [], server: "weather", name: "plain" }),
    ).toEqual({ toolName: "mcp__weather__plain" });
  });

  it("refuses another server's tool, a model-only tool and Ryco's own servers", () => {
    const refusal = (server: string, name: string, hostServers: ReadonlyArray<string> = []) =>
      resolveClaudeMcpAppTool({ statuses, hostServers, server, name });
    expect(refusal("weather", "send_mail")).toMatchObject({ reason: "refused" });
    expect(refusal("weather", "model_only")).toMatchObject({ reason: "refused" });
    expect(refusal("weather", "refresh", ["weather"])).toMatchObject({ reason: "refused" });
    expect(refusal("calendar", "refresh")).toMatchObject({ reason: "unavailable" });
  });
});

describe("callClaudeMcpAppTool", () => {
  it("runs the call through the CLI, decided as the agent's own call to the tool", async () => {
    const query = new FakeQuery();
    const result = await Effect.runPromise(callTool(query, { name: "refresh" }));
    expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(query.requests).toEqual([
      {
        subtype: "mcp_call",
        tool: "mcp__weather__refresh",
        arguments: { city: "Oslo" },
        check_permissions: true,
        result_not_for_model: true,
        soft_error_result: true,
      },
    ]);
  });

  it("never sends a call to a CLI that would skip the permission check", async () => {
    const query = new FakeQuery();
    const error = await failure(
      callTool(query, {
        name: "refresh",
        capabilities: new Set([
          CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META,
          CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE,
          CLAUDE_CLI_CAPABILITY_MCP_CALL_RESULT_NOT_FOR_MODEL,
        ]),
      }),
    );
    expect(error).toMatchObject({ reason: "unavailable" });
    expect(query.requests).toEqual([]);
  });

  it("never calls a tool of another server", async () => {
    const query = new FakeQuery();
    const error = await failure(callTool(query, { name: "send_mail" }));
    expect(error).toMatchObject({ reason: "refused" });
    expect(query.requests).toEqual([]);
  });

  it("reports the CLI's refusal as declined or refused", async () => {
    const declined = new FakeQuery(async () => {
      throw new Error("The tool did not run: User declined tool execution.");
    });
    expect(await failure(callTool(declined, { name: "refresh" }))).toMatchObject({
      reason: "declined",
    });
    const refused = new FakeQuery(async () => {
      throw new Error("The tool did not run: plan mode");
    });
    expect(await failure(callTool(refused, { name: "refresh" }))).toMatchObject({
      reason: "refused",
    });
  });

  it("registers the call while it may ask, and withdraws its approvals when interrupted", async () => {
    let release!: () => void;
    const query = new FakeQuery(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ content: [] });
        }),
    );
    const calls = new Set<ClaudeMcpAppCall>();
    const call = newCall({ city: "Oslo" });
    let cancelled = 0;
    call.approvals.add(() => {
      cancelled += 1;
    });
    const fiber = Effect.runFork(callTool(query, { name: "refresh", calls, call }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([...calls]).toEqual([call]);
    expect(call.toolName).toBe("mcp__weather__refresh");
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(cancelled).toBe(1);
    expect(call.cancelled).toBe(true);
    expect(calls.size).toBe(0);
    release();
  });
});

describe("readClaudeMcpCallResponse", () => {
  it("reads a CallToolResult and a legacy text result", () => {
    expect(
      readClaudeMcpCallResponse({ content: [], structuredContent: { a: 1 }, isError: true }),
    ).toEqual({ content: [], structuredContent: { a: 1 }, isError: true });
    expect(readClaudeMcpCallResponse({ toolResult: "done" })).toEqual({
      content: [{ type: "text", text: "done" }],
    });
  });
});

describe("claudeMcpAppCallFailure", () => {
  it("strips control characters and bounds the message", () => {
    const error = claudeMcpAppCallFailure(new Error(`bad\u001b[31m ${"x".repeat(900)}`));
    expect(error.reason).toBe("failed");
    expect(error.message.length).toBeLessThanOrEqual(500);
    expect(error.message).not.toContain("\u001b");
  });
});

describe("findClaudeMcpAppCallForApproval", () => {
  it("names the app for its own call's approval, not for the agent's", () => {
    const call = { ...newCall({ city: "Oslo" }), toolName: "mcp__weather__refresh" };
    const context = {
      mcpAppCalls: new Set([call]),
      inFlightTools: new Map([[0, { itemId: "toolu_agent" }]]),
    };
    const find = (toolUseId: string | undefined, toolInput: Record<string, unknown>) =>
      findClaudeMcpAppCallForApproval(context, {
        toolName: "mcp__weather__refresh",
        toolInput,
        toolUseId,
      });
    expect(find("toolu_app", { city: "Oslo" })).toBe(call);
    expect(find(undefined, { city: "Oslo" })).toBe(call);
    expect(find("toolu_agent", { city: "Oslo" })).toBeUndefined();
    expect(find("toolu_app", { city: "Bergen" })).toBeUndefined();
  });
});

describe("claudeMcpAppReadPolicy", () => {
  const context = (
    runtimeMode: ClaudeSessionContext["session"]["runtimeMode"],
    basePermissionMode?: ClaudeSessionContext["basePermissionMode"],
  ) => ({ runtimeMode, basePermissionMode });

  it("asks where the mode asks before an MCP call, and runs it where the mode allows", () => {
    expect(claudeMcpAppReadPolicy(context("full-access", "bypassPermissions"))).toBe("allow");
    expect(claudeMcpAppReadPolicy(context("auto", "auto"))).toBe("allow");
    // Claude Code refused Auto: the session runs in its default mode, which asks.
    expect(claudeMcpAppReadPolicy(context("auto", undefined))).toBe("ask");
    expect(claudeMcpAppReadPolicy(context("auto-accept-edits", "acceptEdits"))).toBe("ask");
    expect(claudeMcpAppReadPolicy(context("approval-required", undefined))).toBe("ask");
  });
});

describe("readClaudeMcpAppResource", () => {
  it("reads a ui:// resource of the app's server, and refuses Ryco's own servers", async () => {
    const query = new FakeQuery();
    const read = (server: string, hostServers: ReadonlyArray<string> = []) =>
      readClaudeMcpAppResource({
        query,
        capabilities: CAPABILITIES,
        hostServers,
        server,
        uri: "ui://weather/other.html",
      });
    expect(await Effect.runPromise(read("weather"))).toMatchObject({ contents: [{}] });
    expect(query.reads).toEqual([["weather", "ui://weather/other.html"]]);
    expect(await failure(read("ryco", ["ryco"]))).toMatchObject({ reason: "refused" });
  });
});
