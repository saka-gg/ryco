/**
 * A stand-in for `pi --mode rpc` in adapter tests: the RPC framing, commands and session events
 * of Pi 1.8, with a scripted model. Records follow the transcripts recorded from Pi itself
 * (`src/provider/pi/fixtures/*.jsonl`).
 *
 * The model answers by the prompt's text:
 * - `use bash` runs a bash tool call (asks first unless RYCO_PI_RUNTIME_MODE is full-access,
 *   as Ryco's extension does);
 * - `ask me` opens a `select` dialog and echoes the choice;
 * - `think` streams a thinking block before its text;
 * - `slow` streams until aborted (RYCO_PI_MOCK_SLOW_STEPS steps of 100 ms, 50 by default);
 * - `fail` ends with a model error;
 * - anything else is echoed.
 *
 * `--session <file>` reopens a session this mock saved; every session is saved as JSONL entries
 * under RYCO_PI_MOCK_SESSION_DIR (or the OS temp directory) once it has a message.
 * RYCO_PI_MOCK_LOG appends a `_start` record (pid and arguments) and every command it receives.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Rec = Record<string, unknown>;

const args = process.argv.slice(2);
const argValue = (flag: string) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const runtimeMode = process.env.RYCO_PI_RUNTIME_MODE ?? "full-access";
const sessionDir = process.env.RYCO_PI_MOCK_SESSION_DIR ?? join(tmpdir(), "ryco-pi-mock-sessions");
const commandLog = process.env.RYCO_PI_MOCK_LOG;
const slowSteps = Number(process.env.RYCO_PI_MOCK_SLOW_STEPS ?? "50");

const MODELS = [
  {
    id: "mock-1",
    name: "Mock One",
    provider: "mock",
    reasoning: true,
    contextWindow: 32_000,
    maxTokens: 4_000,
  },
  { id: "mock-2", name: "Mock Two", provider: "mock", reasoning: false, contextWindow: 8_000 },
];
let model = MODELS[0]!;
let thinkingLevel = "medium";

interface Entry {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}
let entries: Entry[] = [];
let sessionId: string = crypto.randomUUID();
let sessionFile = join(sessionDir, `${sessionId}.jsonl`);
const resume = argValue("--session");
if (resume !== undefined && existsSync(resume)) {
  sessionFile = resume;
  const lines = readFileSync(resume, "utf8").split("\n").filter(Boolean);
  const header = JSON.parse(lines[0]!) as Rec;
  sessionId = String(header.id);
  entries = lines.slice(1).map((line) => JSON.parse(line) as Entry);
}

const save = () => {
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(
    sessionFile,
    [JSON.stringify({ type: "session", id: sessionId }), ...entries.map((e) => JSON.stringify(e))]
      .map((line) => `${line}\n`)
      .join(""),
  );
};

const write = (record: Rec) => process.stdout.write(`${JSON.stringify(record)}\n`);
const respond = (id: unknown, command: string, data?: unknown) =>
  write({ id, type: "response", command, success: true, ...(data !== undefined ? { data } : {}) });
const fail = (id: unknown, command: string, error: string) =>
  write({ id, type: "response", command, success: false, error });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const entryId = () => crypto.randomUUID().slice(0, 8);

const usage = {
  input: 120,
  output: 8,
  cacheRead: 10,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 138,
};
let running = false;
let aborted = false;
const steering: string[] = [];
const dialogs = new Map<string, (answer: Rec) => void>();

const dialog = (request: Rec) =>
  new Promise<Rec>((resolve) => {
    const id = crypto.randomUUID();
    dialogs.set(id, resolve);
    write({ type: "extension_ui_request", id, ...request });
  });

async function streamText(text: string, contentIndex: number, slow = false) {
  write({
    type: "message_update",
    usage,
    assistantMessageEvent: { type: "text_start", contentIndex },
  });
  const parts = slow ? Array.from({ length: slowSteps }, (_, i) => `${i} `) : [text];
  let sent = "";
  for (const delta of parts) {
    if (aborted) break;
    sent += delta;
    write({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_delta", contentIndex, delta },
    });
    if (slow) await sleep(100);
  }
  write({
    type: "message_update",
    usage,
    assistantMessageEvent: { type: "text_end", contentIndex, content: sent },
  });
  return sent;
}

async function assistantMessage(prompt: string): Promise<{ text: string; stopReason: string }> {
  write({
    type: "message_start",
    message: {
      role: "assistant",
      content: [],
      provider: model.provider,
      model: model.id,
      usage,
      stopReason: "pending",
    },
  });
  let text = "";
  let stopReason = "stop";
  let errorMessage: string | undefined;
  let index = 0;
  if (prompt.includes("think")) {
    write({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    write({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Let me consider." },
    });
    write({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Let me consider." },
    });
    index = 1;
  }
  if (prompt.includes("fail")) {
    stopReason = "error";
    errorMessage = "mock model error";
  } else if (prompt.includes("ask me")) {
    const answer = await dialog({
      method: "select",
      title: "Pick a color",
      options: ["red", "blue"],
    });
    text = await streamText(
      answer.cancelled === true ? "no choice" : `chose ${String(answer.value)}`,
      index,
    );
  } else {
    text = await streamText(`echo: ${prompt}`, index, prompt.includes("slow"));
  }
  if (aborted) stopReason = "aborted";
  const message = {
    role: "assistant",
    content: [{ type: "text", text }],
    provider: model.provider,
    model: model.id,
    usage,
    stopReason,
    ...(errorMessage !== undefined ? { errorMessage } : {}),
  };
  write({ type: "message_end", message });
  return { text, stopReason };
}

async function bashTool() {
  const toolCallId = `call_${entryId()}`;
  const toolArgs = { command: "echo hi from bash" };
  write({ type: "tool_execution_start", toolCallId, toolName: "bash", args: toolArgs });
  if (runtimeMode !== "full-access") {
    const answer = await dialog({
      method: "confirm",
      title: "Allow bash?",
      message: JSON.stringify({
        marker: "ryco.pi.approval/1",
        toolName: "bash",
        toolCallId,
        input: JSON.stringify(toolArgs),
      }),
    });
    if (answer.confirmed !== true) {
      write({
        type: "tool_execution_end",
        toolCallId,
        toolName: "bash",
        result: { content: [{ type: "text", text: "Declined in Ryco: bash did not run." }] },
        isError: true,
      });
      return;
    }
  }
  write({
    type: "tool_execution_update",
    toolCallId,
    toolName: "bash",
    args: toolArgs,
    partialResult: { content: [{ type: "text", text: "hi " }] },
  });
  write({
    type: "tool_execution_update",
    toolCallId,
    toolName: "bash",
    args: toolArgs,
    partialResult: { content: [{ type: "text", text: "hi from bash\n" }] },
  });
  write({
    type: "tool_execution_end",
    toolCallId,
    toolName: "bash",
    result: { content: [{ type: "text", text: "hi from bash\n" }] },
    isError: false,
  });
}

async function run(prompt: string) {
  running = true;
  aborted = false;
  write({ type: "agent_start" });
  let next: string | undefined = prompt;
  while (next !== undefined && !aborted) {
    const text = next;
    next = undefined;
    entries.push({ id: entryId(), role: "user", text });
    write({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
    write({ type: "message_end", message: { role: "user", content: [{ type: "text", text }] } });
    write({ type: "turn_start" });
    if (text.includes("use bash")) await bashTool();
    const answer = await assistantMessage(text);
    entries.push({ id: entryId(), role: "assistant", text: answer.text });
    write({ type: "turn_end" });
    next = steering.shift();
  }
  save();
  write({ type: "agent_end", messages: [] });
  running = false;
  write({ type: "agent_settled", aborted });
}

const forkMessages = () => ({
  messages: entries.filter((e) => e.role === "user").map((e) => ({ entryId: e.id, text: e.text })),
});

async function handle(command: Rec) {
  if (commandLog !== undefined) appendFileSync(commandLog, `${JSON.stringify(command)}\n`);
  const { id, type } = command;
  switch (type) {
    case "extension_ui_response": {
      const resolve = dialogs.get(String(command.id));
      dialogs.delete(String(command.id));
      resolve?.(command);
      return;
    }
    case "get_state":
      return respond(id, "get_state", {
        model,
        thinkingLevel,
        isStreaming: running,
        sessionFile,
        sessionId,
        messageCount: entries.length,
      });
    case "get_available_models":
      return respond(id, "get_available_models", { models: MODELS });
    case "get_commands":
      return respond(id, "get_commands", {
        commands: [{ name: "review", description: "Review the diff", source: "extension" }],
      });
    case "set_model": {
      const found = MODELS.find((m) => m.provider === command.provider && m.id === command.modelId);
      if (found === undefined) return fail(id, "set_model", "Model not found");
      model = found;
      return respond(id, "set_model", found);
    }
    case "set_thinking_level":
      thinkingLevel = String(command.level);
      return respond(id, "set_thinking_level");
    case "get_fork_messages":
      return respond(id, "get_fork_messages", forkMessages());
    case "fork": {
      const index = entries.findIndex((e) => e.id === command.entryId);
      if (index < 0) return fail(id, "fork", "Entry not found");
      const text = entries[index]!.text;
      entries = entries.slice(0, index);
      sessionId = crypto.randomUUID();
      sessionFile = join(sessionDir, `${sessionId}.jsonl`);
      save();
      return respond(id, "fork", { text, cancelled: false });
    }
    case "compact":
      write({ type: "compaction_start", reason: "manual" });
      write({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false });
      return respond(id, "compact", { summary: "compacted" });
    case "prompt": {
      if (running) return fail(id, "prompt", "Agent is already processing.");
      respond(id, "prompt", { disposition: "started" });
      void run(String(command.message));
      return;
    }
    case "steer":
      steering.push(String(command.message));
      return respond(id, "steer", { disposition: "queued" });
    case "abort":
      aborted = true;
      for (const [dialogId, resolve] of dialogs) {
        dialogs.delete(dialogId);
        resolve({ cancelled: true });
      }
      while (running) await sleep(10);
      return respond(id, "abort");
    default:
      return fail(id, String(type), `Unknown command: ${String(type)}`);
  }
}

if (commandLog !== undefined) {
  appendFileSync(commandLog, `${JSON.stringify({ type: "_start", pid: process.pid, args })}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).replace(/\r$/, "");
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) void handle(JSON.parse(line) as Rec);
    newline = buffer.indexOf("\n");
  }
});
process.on("SIGTERM", () => process.exit(0));
