/**
 * A Ryco node of its own for tests: fresh data, one project with chats, and an
 * agent that answers without a model. It never reads or writes `~/.ryco`.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../../..");
const cli = path.join(repo, "apps/server/src/bin.ts");
const homes = path.join(os.homedir(), "Library/Caches/ryco-native/homes");

/** How the reply of {@link agentScript} starts, and the last of what it streams. */
export const AGENT_REPLY = "Hello from the test agent.";
const STREAMED_CHUNKS = 40;
export const AGENT_REPLY_END = `chunk ${STREAMED_CHUNKS - 1}`;

/** How a chat's agent takes its prompt, by the provider instance the chat runs on. */
const AGENTS = {
  /** Answers with {@link AGENT_REPLY}. */
  replies: { id: "cursor", environment: {} },
  /** Asks a question and waits for the answer. */
  asks: { id: "cursor_asks", environment: { RYCO_ACP_EMIT_ASK_QUESTION: "1" } },
  /** Works without an end. */
  works: { id: "cursor_works", environment: { RYCO_ACP_HANG_PROMPT: "1" } },
  /** Refuses the prompt. */
  fails: { id: "cursor_fails", environment: { RYCO_ACP_FAIL_PROMPT: "1" } },
} as const;
export type AgentBehavior = keyof typeof AGENTS;

export interface ScratchNode {
  readonly environmentId: string;
  /** A fresh one-time link; each one pairs one device. */
  readonly pairingUrl: () => Promise<string>;
  /**
   * Starts a chat, and waits for the agent's reply if it is one that replies.
   * Resolves to the thread's id.
   */
  readonly startThread: (title: string, prompt: string, agent?: AgentBehavior) => Promise<string>;
  /** Sends to a chat without waiting for the reply. */
  readonly sendMessage: (threadId: string, prompt: string) => Promise<void>;
  /** Stops the server and keeps its data. */
  readonly pause: () => Promise<void>;
  /** Starts it again where it was. */
  readonly resume: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

/** An orange square with a white dot, to be told from the folder that stands in for no icon. */
const PROJECT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f97316"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>`;

/** Without the variables of the Ryco this may itself run in, which would point the CLI at it. */
function cleanEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith("RYCO_") && !name.startsWith("VITE_"),
    ),
  );
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Cursor's CLI as the server's own tests fake it. */
function agentScript(environment: Readonly<Record<string, string>>): string {
  return `#!/bin/sh
if [ "$1" = about ]; then
  echo "CLI Version 2026.04.08"
  echo "User Email test@example.com"
  exit 0
fi
export RYCO_ACP_PROMPT_RESPONSE_TEXT=${JSON.stringify(AGENT_REPLY)}
export RYCO_ACP_PROMPT_EXTRA_CONTENT_CHUNKS=${STREAMED_CHUNKS}
${Object.entries(environment)
  .map(([name, value]) => `export ${name}=${value}`)
  .join("\n")}
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(repo, "apps/server/scripts/acp-mock-agent.ts"))} "$@"
`;
}

/** `binaryOf` names the script that plays each agent. */
function settings(binaryOf: (id: string) => string) {
  const off = (driver: string) => [driver, { driver, enabled: false, config: {} }] as const;
  return {
    providerInstances: {
      ...Object.fromEntries(["codex", "claudeAgent", "copilot", "opencode", "grok"].map(off)),
      ...Object.fromEntries(
        Object.values(AGENTS).map(({ id }) => [
          id,
          { driver: "cursor", enabled: true, config: { binaryPath: binaryOf(id) } },
        ]),
      ),
    },
  };
}

/** The environment's id, once this server and not another one on the same port answers. */
async function waitUntilReady(
  origin: string,
  server: ChildProcess,
  home: string,
  log: string,
): Promise<string> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) break;
    try {
      const state = await fs.promises.readFile(
        path.join(home, "userdata/server-runtime.json"),
        "utf8",
      );
      const response = await fetch(`${origin}/.well-known/ryco/environment`);
      if (response.ok && (JSON.parse(state) as { pid: number }).pid === server.pid) {
        return ((await response.json()) as { environmentId: string }).environmentId;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`The scratch node did not start:\n${fs.readFileSync(log, "utf8").slice(-4000)}`);
}

/** Another process can take the free port before the server does; then the next one is tried. */
export async function startScratchNode(attempts = 3): Promise<ScratchNode> {
  try {
    return await startOnFreePort();
  } catch (error) {
    if (attempts > 1 && String(error).includes("EADDRINUSE")) return startScratchNode(attempts - 1);
    throw error;
  }
}

async function startOnFreePort(): Promise<ScratchNode> {
  fs.mkdirSync(homes, { recursive: true });
  const root = fs.mkdtempSync(path.join(homes, "e2e-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const binaryOf = (id: string) => path.join(root, id);
  const log = path.join(root, "server.log");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Demo\n");
  fs.writeFileSync(path.join(project, "favicon.svg"), PROJECT_ICON);
  for (const { id, environment } of Object.values(AGENTS)) {
    fs.writeFileSync(binaryOf(id), agentScript(environment), { mode: 0o755 });
  }
  fs.writeFileSync(path.join(home, "userdata/settings.json"), JSON.stringify(settings(binaryOf)));

  const env = cleanEnvironment();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const serve = () => {
    const output = fs.openSync(log, "a");
    const server = spawn(
      process.execPath,
      [cli, "serve", "--base-dir", home, "--host", "127.0.0.1", "--port", String(port)].concat(
        "--no-browser",
        "--no-keep-awake-while-working",
      ),
      { env, stdio: ["ignore", output, output] },
    );
    fs.closeSync(output);
    return { server, exited: new Promise<void>((resolve) => server.once("exit", () => resolve())) };
  };
  let running = serve();

  const pause = async () => {
    const { server, exited } = running;
    // This process and no other: more nodes may run on this Mac.
    server.kill("SIGTERM");
    const force = setTimeout(() => server.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(force);
  };
  const resume = async () => {
    running = serve();
    await waitUntilReady(origin, running.server, home, log);
  };
  const stop = async () => {
    await pause();
    fs.rmSync(root, { recursive: true, force: true });
  };
  const command = async (...args: ReadonlyArray<string>) => {
    const { stdout } = await run(process.execPath, [cli, ...args, "--base-dir", home], { env });
    return stdout;
  };

  let environmentId: string;
  try {
    environmentId = await waitUntilReady(origin, running.server, home, log);
    await command("project", "add", project, "--title", "Demo project");
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    environmentId,
    pairingUrl: async () => {
      const issued = await command(
        ...["auth", "pairing", "create", "--role", "owner", "--base-url", origin, "--json"],
      );
      return (JSON.parse(issued) as { pairUrl: string }).pairUrl;
    },
    startThread: async (title, prompt, agent = "replies") => {
      const started = await command(
        ...["thread", "start", prompt, "--project", project, "--title", title],
        ...["--model", `${AGENTS[agent].id}/default`, "--json"],
        ...(agent === "replies" ? ["--wait", "--timeout", "60s"] : []),
      ).catch((error: { readonly stdout?: string }) => {
        // The CLI exits as failed when it sees the chat ask or fail, which these agents are for.
        if (agent !== "replies" && error.stdout) return error.stdout;
        throw error;
      });
      return (JSON.parse(started) as { threadId: string }).threadId;
    },
    sendMessage: async (threadId, prompt) => {
      await command("thread", "send", threadId, prompt);
    },
    pause,
    resume,
    stop,
  };
}

/** `node apps/ios/scripts/scratchNode.ts`: a node to develop against until Ctrl-C. */
if (import.meta.main) {
  const node = await startScratchNode();
  await node.startThread("First chat", "Say hello");
  console.log(`Pairing link (works once):\n${await node.pairingUrl()}\n\nCtrl-C stops the node.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void node.stop().finally(() => process.exit(0)));
  }
}
