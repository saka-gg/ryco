/**
 * As much of Claude Code as the tests need, for what only its provider can do: stop one of a
 * chat's agents, and hand one a message. It speaks the Agent SDK's line protocol, signs in
 * nowhere and reads nothing but what it is sent.
 *
 * What a prompt asks for:
 *
 *   [agents]     two agents that work until they are stopped; the turn ends with the last one
 *   [cache]      its tokens come from the prompt cache
 *
 * Anything else gets a short reply.
 */
export const CLAUDE_AGENTS = ["Read the logs", "Look for the old cache"] as const;

export function claudeScript(): string {
  return `#!${process.execPath}
const { randomUUID } = require("node:crypto");
if (process.argv.includes("--version")) {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const option = (name) =>
  process.argv.find((argument) => argument.startsWith("--" + name + "="))?.split("=")[1];
const session_id = option("session-id") ?? option("resume") ?? randomUUID();
const model = option("model") ?? "claude-sonnet";
const say = (message) => console.log(JSON.stringify(message));
const system = (subtype, fields) =>
  say({ type: "system", subtype, uuid: randomUUID(), session_id, ...fields });
const usage = (prompt) => ({
  input_tokens: 1200,
  output_tokens: 80,
  cache_creation_input_tokens: prompt.includes("[cache]") ? 4000 : 0,
  cache_read_input_tokens: prompt.includes("[cache]") ? 38000 : 0,
});
const assistant = (content, prompt) =>
  say({
    type: "assistant", uuid: randomUUID(), session_id, parent_tool_use_id: null,
    message: {
      id: "msg_" + randomUUID(), type: "message", role: "assistant", model, content,
      stop_reason: "end_turn", stop_sequence: null, usage: usage(prompt),
    },
  });
const finish = (text, prompt) => {
  assistant([{ type: "text", text }], prompt);
  say({
    type: "result", subtype: "success", uuid: randomUUID(), session_id, is_error: false,
    duration_ms: 900, duration_api_ms: 800, num_turns: 1, result: text, stop_reason: "end_turn",
    total_cost_usd: 0.01, usage: usage(prompt), modelUsage: {}, permission_denials: [],
  });
};

/** The agents at work, by task. */
const working = new Map();
let prompt = "";
function startAgents() {
  ${JSON.stringify(CLAUDE_AGENTS)}.forEach((description, index) => {
    const task_id = "task-" + randomUUID();
    const tool_use_id = "toolu_" + randomUUID();
    assistant(
      [{
        type: "tool_use", id: tool_use_id, name: "Agent",
        input: { description, prompt: description, subagent_type: "Explore" },
      }],
      prompt);
    const fields = {
      task_id, tool_use_id, description, subagent_type: "Explore", task_type: "local_agent",
    };
    system("task_started", fields);
    let steps = 0;
    const step = () => system("task_progress", {
      ...fields, last_tool_name: "Read", summary: "Reads file " + (steps += 1),
      usage: { total_tokens: 900 * steps, tool_uses: steps, duration_ms: 2000 * steps },
    });
    step();
    working.set(task_id, { fields, timer: setInterval(step, 2000 + 300 * index) });
  });
}
function stopAgent(task_id) {
  const agent = working.get(task_id);
  if (agent === undefined) return;
  working.delete(task_id);
  clearInterval(agent.timer);
  system("task_updated", { task_id, patch: { status: "killed", end_time: Date.now() } });
  system("task_notification", {
    ...agent.fields, status: "stopped", summary: "Stopped before it was done.", output_file: "",
  });
  if (working.size === 0) finish("Both agents were stopped.", prompt);
}

let mcpServers = {};
const answers = {
  initialize: (request) => ({
    ...void (mcpServers = request.mcpServers ?? {}),
    // The SDK ends the session of a command that does not say these.
    hooks_applied: true, plugins_applied: true, managed_settings_applied: true,
    settings_applied: true, disallowed_tools_applied: true, additional_directories_applied: true,
    mcp_servers_applied: true, code_running_mcp_tools_applied: true,
    commands: [], agents: [], output_style: "default", available_output_styles: ["default"],
    models: [], account: { email: "test@example.com", tokenSource: "none", apiKeySource: "user" },
  }),
  mcp_status: () => ({
    mcpServers: [
      ...Object.keys(mcpServers).map((name) => ({ name, status: "connected", tools: [] })),
    ],
  }),
  stop_task: ({ task_id }) => {
    setTimeout(stopAgent, 1500, task_id);
    return {};
  },
  interrupt: () => {
    for (const { timer } of working.values()) clearInterval(timer);
    working.clear();
    return {};
  },
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const { request_id, request } = message;
    const response = answers[request.subtype]?.(request) ?? {};
    say({ type: "control_response", response: { subtype: "success", request_id, response } });
    return;
  }
  if (message.type !== "user") return;
  const { content } = message.message;
  prompt = typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("\\n");
  system("init", {
    cwd: process.cwd(), tools: ["Agent", "Read"], mcp_servers: [], model,
    permissionMode: "default", slash_commands: [], apiKeySource: "user", claude_code_version: "9.9.9",
    output_style: "default", skills: [], plugins: [], agents: [],
  });
  if (prompt.includes("[agents]")) startAgents();
  else finish("Hello from the other test agent.", prompt);
}).on("close", () => process.exit(0));
`;
}
