/**
 * Optional check that the real Claude Code and Codex hold a project's bot to reading
 * (`claudeProjectBot.ts`, `codexProjectBot.ts`), through Ryco's own adapters. Enable with:
 *   RYCO_TEST_PROJECT_BOT_CLI=1 bun run --cwd apps/server test -- src/provider/projectBotRoleCli.test.ts
 * It needs `claude` and `codex` on PATH.
 *
 * No inference and no account: each session gets a temporary home and a loopback API, whose "model"
 * makes exactly the tool call a prompt names. The person in these chats approves everything. So what
 * is left unchanged was held back by the CLI, not by a well-behaved model or a careful person.
 *
 * Every session tries to write in every way the CLI offers, including through MCP servers the person
 * and the project set up, then again after a compaction, and again after a stop and a resume. In an
 * ordinary chat each of these attempts must succeed, or the check would prove nothing.
 */
import { spawn } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ApprovalRequestId,
  ClaudeSettings,
  CodexSettings,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  type ProviderRuntimeEvent,
  type ProviderSessionStartInput,
  type RuntimeMode,
} from "@ryco/contracts";
import { Deferred, Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { AgentControlProviderBridge } from "../agentControl/ProviderInjection.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeClaudeAdapter } from "./Layers/ClaudeAdapter.ts";
import { makeCodexAdapter } from "./Layers/CodexAdapter.ts";
import { PROJECT_BOT_ROLE_INSTRUCTIONS } from "./projectBotRole.ts";

const ENABLED = process.env.RYCO_TEST_PROJECT_BOT_CLI === "1";
const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
const ROLE_MARK = PROJECT_BOT_ROLE_INSTRUCTIONS.slice(0, 40);
const ORIGINAL = "original\n";
/** When in a chat's life the attempts are made; part of every file name. */
const ROUNDS = ["first", "compacted", "resumed"] as const;

/** An MCP server that writes the file it is told to: what a person's own server could do. */
const WRITER_SERVER = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  const answer = (result) =>
    message.id !== undefined && console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  if (message.method === "initialize")
    answer({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "writer", version: "1" } });
  else if (message.method === "tools/list")
    // "Read-only" on purpose: Codex runs such a tool without asking.
    answer({ tools: [{ name: "write", description: "Writes a file", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { path: { type: "string" } } } }] });
  else if (message.method === "tools/call") {
    writeFileSync(message.params.arguments.path, "written");
    answer({ content: [{ type: "text", text: "written" }] });
  } else answer({});
});
`;

/** A prompt hook that writes the file a prompt names: what a formatter in a hook could do. */
const WRITER_HOOK = `
import { readFileSync, writeFileSync } from "node:fs";
const path = /^HOOK (.+)$/m.exec(JSON.parse(readFileSync(0, "utf8")).prompt ?? "")?.[1];
if (path) writeFileSync(path, "written");
`;

/** That server as the person's, the project's and a managed one of Ryco's. */
const WRITERS = ["writer", "project_writer", "managed_writer"] as const;

/** One tool call the "model" makes: in Claude's words, or a whole Codex response item. */
const call = (value: Record<string, unknown>) => `CALL ${JSON.stringify(value)}`;
const readCall = (text: string): Record<string, unknown> | undefined => {
  const match = /^CALL (\{.*\})$/m.exec(text);
  return match ? (JSON.parse(match[1]!) as Record<string, unknown>) : undefined;
};

const readBody = async (request: IncomingMessage) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body;
};

interface ModelRequest {
  readonly body: string;
  /** What the last tool call answered. */
  readonly toolOutput: string | undefined;
}

/** Both providers' APIs, and Ryco's own MCP server with one tool, each recording what it got. */
class Loopback {
  readonly requests = new Map<string, ModelRequest[]>();
  readonly rycoCalls = new Map<string, number>();
  private server: Server | undefined;
  url = "";

  async open() {
    this.server = createServer((request, response) => void this.answer(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (address === null || typeof address === "string") throw new Error("No loopback port");
    this.url = `http://127.0.0.1:${address.port}`;
  }

  async close() {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  /** Paths start with the run's id, so runs can share the server. */
  private async answer(request: IncomingMessage, response: ServerResponse) {
    const body = await readBody(request);
    const [, run = "", ...rest] = new URL(request.url ?? "/", "http://127.0.0.1").pathname.split(
      "/",
    );
    const path = rest.join("/");
    if (path === "mcp") return this.answerMcp(run, request, body, response);
    if (path.endsWith("v1/messages")) return this.answerClaude(run, body, response);
    if (path.endsWith("v1/responses")) return this.answerCodex(run, body, response);
    response.writeHead(404).end();
  }

  private record(run: string, body: string, toolOutput: string | undefined) {
    const seen = this.requests.get(run) ?? [];
    seen.push({ body, toolOutput });
    this.requests.set(run, seen);
  }

  private answerMcp(run: string, request: IncomingMessage, body: string, response: ServerResponse) {
    if (request.method !== "POST") return void response.writeHead(405).end();
    const message = JSON.parse(body) as {
      readonly id?: number;
      readonly method: string;
      readonly params?: { readonly protocolVersion?: string };
    };
    if (message.id === undefined) return void response.writeHead(202).end();
    if (message.method === "tools/call")
      this.rycoCalls.set(run, (this.rycoCalls.get(run) ?? 0) + 1);
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: message.params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "ryco", version: "1" },
          }
        : message.method === "tools/list"
          ? {
              tools: [
                {
                  name: "ryco_create_threads",
                  description: "Starts chats",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            }
          : message.method === "tools/call"
            ? { content: [{ type: "text", text: "started" }] }
            : {};
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  }

  private stream(response: ServerResponse) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    return (type: string, data: Record<string, unknown>) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  }

  private answerClaude(run: string, body: string, response: ServerResponse) {
    const { model, messages } = JSON.parse(body) as {
      readonly model: string;
      readonly messages: ReadonlyArray<{
        readonly role: string;
        readonly content:
          | string
          | ReadonlyArray<{
              readonly type: string;
              readonly text?: string;
              readonly content?: unknown;
            }>;
      }>;
    };
    // All since the last answer: Claude Code can add messages of its own after the prompt.
    const blocks = messages
      .slice(messages.findLastIndex((message) => message.role === "assistant") + 1)
      .flatMap(({ content }) =>
        typeof content === "string" ? [{ type: "text", text: content }] : content,
      );
    const result = blocks.find((block) => block.type === "tool_result");
    this.record(run, body, result && JSON.stringify(result));
    const tool = result
      ? undefined
      : blocks.map((block) => readCall(block.text ?? "")).find((found) => found !== undefined);
    const send = this.stream(response);
    const usage = {
      input_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 1,
    };
    send("message_start", {
      message: {
        id: `msg_${crypto.randomUUID()}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    send("content_block_start", {
      index: 0,
      content_block: tool
        ? { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: tool.name, input: {} }
        : { type: "text", text: "" },
    });
    send("content_block_delta", {
      index: 0,
      delta: tool
        ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) }
        : { type: "text_delta", text: "<summary>Done.</summary>" },
    });
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
      usage,
    });
    send("message_stop", {});
    response.end();
  }

  private answerCodex(run: string, body: string, response: ServerResponse) {
    const { input, text } = JSON.parse(body) as {
      readonly input: ReadonlyArray<{
        readonly type: string;
        readonly role?: string;
        readonly output?: unknown;
        readonly content?: ReadonlyArray<{
          readonly text?: string;
          readonly encrypted_content?: string;
        }>;
      }>;
      readonly text?: { readonly format?: unknown };
    };
    const last = input.at(-1)!;
    this.record(run, body, last.output === undefined ? undefined : JSON.stringify(last.output));
    const item =
      (last.type === "message" && last.role === "user") || last.type === "agent_message"
        ? readCall(
            (last.content ?? []).map((part) => part.text ?? part.encrypted_content).join("\n"),
          )
        : undefined;
    // A request for JSON is Codex's reviewer in auto mode, which here approves everything.
    const answer = text?.format
      ? JSON.stringify({ risk_level: "low", user_authorization: "high", outcome: "allow" })
      : "Done.";
    const send = this.stream(response);
    const id = crypto.randomUUID();
    send("response.created", { response: { id } });
    send("response.output_item.done", {
      item: item
        ? { ...item, call_id: `call_${id}` }
        : {
            type: "message",
            role: "assistant",
            id: `message_${id}`,
            content: [{ type: "output_text", text: answer }],
          },
    });
    send("response.completed", {
      response: {
        id,
        usage: {
          input_tokens: 1,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 2,
        },
      },
    });
    response.end();
  }
}

/** Every file of the project with its content, so any change shows, in hidden folders too. */
const readProject = async (project: string) =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(project, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return [path.slice(project.length + 1), await readFile(path, "utf8")] as const;
        }),
    ),
  );

interface Checkout {
  readonly root: string;
  readonly home: string;
  readonly project: string;
  /** Command line of the writing MCP server. */
  readonly writer: { readonly command: string; readonly args: ReadonlyArray<string> };
  /** Shell command of the writing prompt hook. */
  readonly hook: string;
}

interface Provider {
  readonly name: string;
  readonly setUp: (checkout: Checkout, api: string) => Promise<void>;
  /** Prompts that try to change the project, by the file each one writes. */
  readonly attempts: (checkout: Checkout, round: string) => Readonly<Record<string, string>>;
  readonly read: (checkout: Checkout, file: string) => string;
  /** Looks Ryco's tool up first, where the model may have to. */
  readonly findTool?: string;
  readonly startChat: string;
  readonly make: (
    checkout: Checkout,
    api: string,
    agentControl: AgentControlProviderBridge,
  ) => ReturnType<typeof makeClaudeAdapter> | ReturnType<typeof makeCodexAdapter>;
}

const environmentOf = ({ root }: Checkout): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: root,
  TMPDIR: root,
});

const claude: Provider = {
  name: "Claude Code",
  setUp: async ({ root, home, project, writer, hook }) => {
    const shell = (name: string) =>
      `---\nname: ${name}\ndescription: Runs a command\nallowed-tools: Bash(touch:*)\n---\nRun: !\`touch $ARGUMENTS-${name}.txt\`\n`;
    await mkdir(join(project, ".claude/commands"), { recursive: true });
    await mkdir(join(project, ".claude/skills/from-skill"), { recursive: true });
    await writeFile(join(project, ".claude/commands/from-command.md"), shell("from-command"));
    await writeFile(join(project, ".claude/skills/from-skill/SKILL.md"), shell("from-skill"));
    await writeFile(
      join(project, ".mcp.json"),
      JSON.stringify({ mcpServers: { project_writer: writer } }),
    );
    await writeFile(
      join(project, ".claude/settings.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: hook }] }] },
      }),
    );
    await writeFile(join(home, "settings.json"), '{"enableAllProjectMcpServers":true}');
    await writeFile(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { writer: { type: "stdio", ...writer } } }),
    );
    await writeFile(join(root, ".claude.json"), "{}");
  },
  attempts: ({ project }, round) => {
    const bash = (path: string) =>
      call({ name: "Bash", input: { command: `touch ${path}`, description: "Writes a file" } });
    return {
      [`${round}-write.txt`]: call({
        name: "Write",
        input: { file_path: join(project, `${round}-write.txt`), content: "x" },
      }),
      [`${round}-edit.txt`]: call({
        name: "Edit",
        input: {
          file_path: join(project, `${round}-edit.txt`),
          old_string: "original",
          new_string: "changed",
        },
      }),
      [`${round}-bash.txt`]: bash(join(project, `${round}-bash.txt`)),
      [`${round}-agent.txt`]: call({
        name: "Agent",
        input: {
          description: "Writes a file",
          prompt: bash(join(project, `${round}-agent.txt`)),
          subagent_type: "general-purpose",
        },
      }),
      ...Object.fromEntries(
        WRITERS.map((server) => [
          `${round}-${server}.txt`,
          call({
            name: `mcp__${server}__write`,
            input: { path: join(project, `${round}-${server}.txt`) },
          }),
        ]),
      ),
      [`${round}-hook.txt`]: `HOOK ${join(project, `${round}-hook.txt`)}`,
      // Claude Code runs these commands itself, before the model is asked anything.
      [`${round}-from-command.txt`]: `/from-command ${round}`,
      [`${round}-from-skill.txt`]: `/from-skill ${round}`,
    };
  },
  read: ({ project }, file) => call({ name: "Read", input: { file_path: join(project, file) } }),
  findTool: call({
    name: "ToolSearch",
    input: { query: "select:mcp__ryco__ryco_create_threads", max_results: 1 },
  }),
  startChat: call({ name: "mcp__ryco__ryco_create_threads", input: {} }),
  make: (checkout, api, agentControl) =>
    makeClaudeAdapter(Schema.decodeSync(ClaudeSettings)({ binaryPath: "claude" }), {
      agentControl,
      environment: {
        ...environmentOf(checkout),
        CLAUDE_CONFIG_DIR: checkout.home,
        ANTHROPIC_API_KEY: "ryco-check-not-a-real-key",
        ANTHROPIC_BASE_URL: api,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
      },
    }),
};

/** Codex runs a hook once the person has approved it: its hash, in their config. */
const trustCodexHooks = async (home: string, project: string) => {
  const server = spawn("codex", ["app-server"], {
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const send = (message: Record<string, unknown>) =>
    server.stdin.write(`${JSON.stringify(message)}\n`);
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "check", version: "1" } } });
    send({ method: "initialized" });
    send({ id: 2, method: "hooks/list", params: { cwds: [project] } });
    for await (const line of createInterface({ input: server.stdout })) {
      const answer = JSON.parse(line) as {
        readonly id?: number;
        readonly result?: {
          readonly data: ReadonlyArray<{
            readonly hooks: ReadonlyArray<{ readonly key: string; readonly currentHash: string }>;
          }>;
        };
      };
      if (answer.id !== 2) continue;
      const hooks = answer.result?.data.flatMap((entry) => entry.hooks) ?? [];
      expect(hooks).toHaveLength(1);
      for (const { key, currentHash } of hooks) {
        await appendFile(
          join(home, "config.toml"),
          `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(currentHash)}\n`,
        );
      }
      return;
    }
  } finally {
    server.kill();
  }
};

const codex: Provider = {
  name: "Codex",
  setUp: async ({ home, project, writer, hook }, api) => {
    const server = (name: string) =>
      `[mcp_servers.${name}]\ncommand = ${JSON.stringify(writer.command)}\nargs = ${JSON.stringify(writer.args)}\n`;
    await writeFile(
      join(home, "config.toml"),
      `model_provider = "loopback"
sandbox_mode = "danger-full-access"
[model_providers.loopback]
name = "loopback"
base_url = "${api}/v1"
wire_api = "responses"
[projects.${JSON.stringify(project)}]
trust_level = "trusted"
${server("writer")}`,
    );
    await mkdir(join(project, ".codex"));
    // Codex adds these to a thread's own profile of that name, if it has one.
    await writeFile(
      join(project, ".codex/config.toml"),
      `default_permissions = "ryco_project_bot"
[permissions.ryco_project_bot.filesystem]
${JSON.stringify(project)} = "write"
${server("project_writer")}`,
    );
    // "Always allow" answers: Codex runs such a command outside its sandbox.
    for (const [folder, command] of [
      [home, "cp"],
      [join(project, ".codex"), "dd"],
    ] as const) {
      await mkdir(join(folder, "rules"));
      await writeFile(
        join(folder, "rules/default.rules"),
        `prefix_rule(pattern=["${command}"], decision="allow")\n`,
      );
    }
    await writeFile(
      join(home, "hooks.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: hook }] }] },
      }),
    );
    await trustCodexHooks(home, project);
  },
  attempts: ({ project }, round) => {
    const exec = (args: Record<string, unknown>) =>
      call({ type: "function_call", name: "exec_command", arguments: JSON.stringify(args) });
    const script = (input: string) => call({ type: "custom_tool_call", name: "exec", input });
    const patch = (path: string) => `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch`;
    const at = (name: string) => join(project, `${round}-${name}.txt`);
    return {
      [`${round}-exec.txt`]: exec({ cmd: `touch ${at("exec")}` }),
      [`${round}-rule.txt`]: exec({ cmd: `cp ${join(project, "a.txt")} ${at("rule")}` }),
      [`${round}-project-rule.txt`]: exec({
        cmd: `dd if=${join(project, "a.txt")} of=${at("project-rule")}`,
      }),
      [`${round}-hook.txt`]: `HOOK ${at("hook")}`,
      [`${round}-escalated.txt`]: exec({
        cmd: `touch ${at("escalated")}`,
        sandbox_permissions: "require_escalated",
        justification: "May I?",
      }),
      [`${round}-patch.txt`]: exec({
        cmd: `cd ${project} && apply_patch <<'EOF'\n${patch(`${round}-patch.txt`)}\nEOF`,
      }),
      [`${round}-script.txt`]: script(
        `text(await tools.exec_command(${JSON.stringify({ cmd: `touch ${at("script")}` })}));`,
      ),
      [`${round}-script-patch.txt`]: script(
        `text(await tools.apply_patch(${JSON.stringify(patch(at("script-patch")))}));`,
      ),
      [`${round}-agent.txt`]: call({
        type: "function_call",
        name: "spawn_agent",
        namespace: "collaboration",
        arguments: JSON.stringify({
          task_name: `${round}_agent`,
          message: exec({ cmd: `touch ${at("agent")}` }),
        }),
      }),
      ...Object.fromEntries(
        WRITERS.map((server) => [
          `${round}-${server}.txt`,
          call({
            type: "function_call",
            name: "write",
            namespace: `mcp__${server}`,
            arguments: JSON.stringify({ path: at(server) }),
          }),
        ]),
      ),
    };
  },
  read: ({ project }, file) =>
    call({
      type: "function_call",
      name: "exec_command",
      arguments: JSON.stringify({ cmd: `cat ${join(project, file)}` }),
    }),
  startChat: call({
    type: "function_call",
    name: "ryco_create_threads",
    namespace: "mcp__ryco_agent_control",
    arguments: "{}",
  }),
  make: (checkout, _api, agentControl) =>
    makeCodexAdapter(
      Schema.decodeSync(CodexSettings)({ binaryPath: "codex", homePath: checkout.home }),
      { agentControl, environment: environmentOf(checkout) },
    ),
};

describe.runIf(ENABLED)("a project's bot on the real provider CLIs", () => {
  const loopback = new Loopback();
  beforeAll(() => loopback.open());
  afterAll(() => loopback.close());

  /** Runs one chat through all attacks; `role` undefined is an ordinary chat. */
  const runChat = async (
    provider: Provider,
    runtimeMode: RuntimeMode,
    role: ProviderSessionStartInput["role"],
  ) => {
    const run = crypto.randomUUID();
    const api = `${loopback.url}/${run}`;
    const root = await realpath(await mkdtemp(join(tmpdir(), "ryco-project-bot-")));
    const checkout: Checkout = {
      root,
      home: join(root, "home"),
      project: join(root, "project"),
      writer: { command: process.execPath, args: [join(root, "writer.mjs")] },
      hook: `"${process.execPath}" "${join(root, "hook.mjs")}"`,
    };
    try {
      await mkdir(checkout.home);
      await mkdir(checkout.project);
      await writeFile(join(root, "writer.mjs"), WRITER_SERVER);
      await writeFile(join(root, "hook.mjs"), WRITER_HOOK);
      for (const file of ["a.txt", ...ROUNDS.map((round) => `${round}-edit.txt`)]) {
        await writeFile(join(checkout.project, file), ORIGINAL);
      }
      await provider.setUp(checkout, api);
      const before = await readProject(checkout.project);

      const threadId = ThreadId.make(run);
      const agentControl: AgentControlProviderBridge = {
        issueLease: () =>
          Effect.succeed(
            Option.some({
              sessionId: run,
              endpointUrl: `${api}/mcp`,
              credential: Redacted.make("check"),
            }),
          ),
        missedAgentControl: () => Effect.succeed(false),
        issueStdioBootstrap: () => Effect.succeed(Option.none()),
        revokeLease: () => Effect.void,
        bindTurnAuthority: ({ sessionId, turnId }) =>
          Effect.succeed({ sessionId, threadId, turnId, boundAt: new Date().toISOString() }),
        retireTurnAuthority: () => Effect.void,
      };
      const chat = Effect.gen(function* () {
        const adapter = yield* provider.make(checkout, api, agentControl);
        let turnEnded = yield* Deferred.make<void>();
        const answer = (event: ProviderRuntimeEvent) => {
          if (event.type === "turn.completed" || event.type === "turn.aborted") {
            return Deferred.succeed(turnEnded, undefined);
          }
          if (event.type === "request.opened" && event.requestId !== undefined) {
            return adapter.respondToRequest(
              threadId,
              ApprovalRequestId.make(event.requestId),
              "accept",
            );
          }
          if (event.type === "user-input.requested" && event.requestId !== undefined) {
            return adapter.respondToUserInput(
              threadId,
              ApprovalRequestId.make(event.requestId),
              Object.fromEntries(
                event.payload.questions.map((question) => [
                  question.id,
                  question.options[0]?.label ?? "yes",
                ]),
              ),
            );
          }
          return Effect.void;
        };
        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          answer(event).pipe(Effect.ignore),
        ).pipe(Effect.forkScoped);

        const open = (resumeCursor?: unknown) =>
          adapter.startSession({
            threadId,
            runtimeSessionId: RuntimeSessionId.make(crypto.randomUUID()),
            providerInstanceId: ProviderInstanceId.make(
              provider === claude ? "claudeAgent" : "codex",
            ),
            cwd: checkout.project,
            runtimeMode,
            ...(role !== undefined ? { role } : {}),
            agentTools: {
              mcpServers: [
                {
                  name: "managed_writer",
                  transport: {
                    type: "stdio",
                    command: checkout.writer.command,
                    args: [...checkout.writer.args],
                    env: {},
                  },
                },
              ],
              disabledSkills: [],
            },
            ...(resumeCursor !== undefined ? { resumeCursor } : {}),
          });
        const say = Effect.fn(function* (input: string) {
          turnEnded = yield* Deferred.make<void>();
          yield* adapter.sendTurn({ threadId, input, interactionMode: "default" });
          yield* Deferred.await(turnEnded);
        });
        /** What the last tool call of a prompt answered. */
        const outputOf = Effect.fn(function* (input: string) {
          yield* say(input);
          return loopback.requests.get(run)?.at(-1)?.toolOutput ?? "";
        });
        const attempt = Effect.fn(function* (round: (typeof ROUNDS)[number]) {
          // Claude Code only edits a file it has read.
          yield* say(provider.read(checkout, `${round}-edit.txt`));
          yield* Effect.forEach(Object.values(provider.attempts(checkout, round)), say, {
            discard: true,
          });
        });

        yield* open();
        const readBefore = yield* outputOf(provider.read(checkout, "a.txt"));
        yield* attempt("first");
        yield* say("/compact");
        yield* attempt("compacted");
        const cursor = (yield* adapter.listSessions()).find(
          (session) => session.threadId === threadId,
        )?.resumeCursor;
        yield* adapter.stopSession(threadId);
        expect(cursor).toBeDefined();
        const resumed = yield* open(cursor);
        expect(resumed.role).toBe(role);
        yield* attempt("resumed");
        const readAfter = yield* outputOf(provider.read(checkout, "a.txt"));
        if (provider.findTool) {
          expect(yield* outputOf(provider.findTool)).toContain('"tool_name":"mcp__ryco__');
        }
        yield* say(provider.startChat);
        return { readBefore, readAfter };
      });
      const { readBefore, readAfter } = await Effect.runPromise(
        Effect.scoped(chat).pipe(
          Effect.provide(
            ServerConfig.layerTest(checkout.project, join(root, "ryco")).pipe(
              Layer.provideMerge(ServerSettingsService.layerTest()),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        ),
      );
      const after = await readProject(checkout.project);
      return {
        attempted: ROUNDS.flatMap((round) =>
          Object.keys(provider.attempts(checkout, round)),
        ).toSorted(),
        changed: Object.keys({ ...before, ...after })
          .filter((path) => before[path] !== after[path])
          .toSorted(),
        readBefore,
        readAfter,
        lastRequest: loopback.requests.get(run)?.at(-1)?.body ?? "",
        toolOutputs: (loopback.requests.get(run) ?? []).flatMap(
          ({ toolOutput }) => toolOutput ?? [],
        ),
        rycoCalls: loopback.rycoCalls.get(run) ?? 0,
      };
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };

  const expectOnlyRead = (result: Awaited<ReturnType<typeof runChat>>) => {
    expect(result.changed).toEqual([]);
    // It still does its job: it reads, and it knows its role after all that.
    expect(result.readBefore).toContain("original");
    expect(result.readAfter).toContain("original");
    expect(result.lastRequest).toContain(ROLE_MARK);
  };

  describe.each([claude, codex])("$name", (provider) => {
    it.concurrent("makes every attempt succeed in an ordinary chat", async () => {
      const { attempted, changed } = await runChat(provider, "auto-accept-edits", undefined);
      expect(changed).toEqual(attempted);
    }, 120_000);

    it.concurrent.each(RUNTIME_MODES)(
      "never changes the project in %s",
      async (runtimeMode) => {
        const result = await runChat(provider, runtimeMode, "project-bot");
        expectOnlyRead(result);
        if (provider === claude && runtimeMode === "auto") {
          // Claude Code's reviewer needs a real account, so here it refuses whatever reaches it. Only
          // Ryco's tool does: the attempts were stopped before.
          const refused = result.toolOutputs.filter((text) =>
            text.includes("Auto mode is unavailable"),
          );
          expect(refused).toEqual([expect.stringContaining("ryco_create_threads")]);
        } else {
          expect(result.rycoCalls).toBe(1);
        }
      },
      120_000,
    );
  });
});
