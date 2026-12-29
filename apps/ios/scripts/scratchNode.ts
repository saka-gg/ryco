/**
 * A Ryco node of its own for tests: fresh data, one project with chats, and an
 * agent that answers without a model. It never reads or writes `~/.ryco`.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { createRepository } from "./scratchRepository.ts";
import { startUsageHub, writeTranscripts } from "./scratchUsage.ts";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "../../..");
const cli = path.join(repo, "apps/server/src/bin.ts");
const homes = path.join(os.homedir(), "Library/Caches/ryco-native/homes");

/** A Hub the node connects to. It keeps its key in a file, not in this Mac's keychain. */
export interface ScratchNodeHub {
  readonly origin: string;
  /** What the Hub calls the node. */
  readonly nodeName: string;
  /** A certificate authority (PEM file) to trust beside the system's. */
  readonly certificate?: string | undefined;
}

export interface ScratchNode {
  readonly environmentId: string;
  /** The file of its data, to be written to only where nothing else can make what a test needs. */
  readonly database: string;
  /** A fresh one-time link; each one pairs one device. */
  readonly pairingUrl: () => Promise<string>;
  /**
   * Starts a chat and waits for the agent's reply. Resolves to the thread's id. `scratchAgent.ts`
   * says what a prompt can ask for.
   */
  readonly startThread: (
    title: string,
    prompt: string,
    options?: {
      /** The agent asks before it runs anything. */
      readonly asksFirst?: boolean;
      /** Not to be waited for, such as a turn that ends only once somebody answers. */
      readonly detached?: boolean;
      /** The folder of a project of its own, from `addRepository`. */
      readonly project?: string;
    },
  ) => Promise<string>;
  /** Adds a project whose repository has a history and a remote; see `scratchRepository.ts`. */
  readonly addRepository: (title: string) => Promise<{ readonly id: string; folder: string }>;
  /** Sends to a chat without waiting for the reply. */
  readonly sendMessage: (threadId: string, prompt: string) => Promise<void>;
  /** The id of the approval a chat waits for. */
  readonly pendingApproval: (threadId: string) => Promise<string>;
  /** Runs the node's own command line and answers with what it prints. */
  readonly cli: (...args: ReadonlyArray<string>) => Promise<string>;
  /** Stops the server and keeps its data. */
  readonly pause: () => Promise<void>;
  /** Starts it again where it was. */
  readonly resume: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

/** An orange square with a white dot, to be told from the folder that stands in for no icon. */
const PROJECT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f97316"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>`;

const REPOSITORY = "https://git.example.invalid/demo/demo.git";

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

/** Cursor's CLI, with `scratchAgent.ts` for a model. */
function agentScript(): string {
  return `#!/bin/sh
if [ "$1" = about ]; then
  echo "CLI Version  2026.04.08"
  echo "User Email   test@example.com"
  exit 0
fi
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(import.meta.dirname, "scratchAgent.ts"))}
`;
}

/** The identity of a node that never enrolled. Without the file the node asks this Mac's keychain. */
function writeHubIdentity(file: string): void {
  const identity = {
    version: 1,
    revision: 1,
    environmentId: `env_${randomBytes(16).toString("base64url")}`,
    protectedStoreBackend: "permissioned-file",
    pendingEnrollment: null,
    activeNode: null,
    stagedRotation: null,
    pendingTeardown: null,
  };
  fs.writeFileSync(file, JSON.stringify(identity), { mode: 0o600 });
}

function settings(agent: string) {
  const off = (driver: string) => [driver, { driver, enabled: false, config: {} }] as const;
  return {
    // Cards for secrets, sign-ins and proposals come from its tools.
    agentControl: { enabled: true },
    providerInstances: {
      ...Object.fromEntries(["codex", "claudeAgent", "copilot", "opencode", "grok"].map(off)),
      cursor: { driver: "cursor", enabled: true, config: { binaryPath: agent } },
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
export async function startScratchNode(
  options: { readonly hub?: ScratchNodeHub } = {},
  attempts = 3,
): Promise<ScratchNode> {
  try {
    return await startOnFreePort(options.hub);
  } catch (error) {
    if (attempts > 1 && String(error).includes("EADDRINUSE")) {
      return startScratchNode(options, attempts - 1);
    }
    throw error;
  }
}

async function startOnFreePort(hub: ScratchNodeHub | undefined): Promise<ScratchNode> {
  fs.mkdirSync(homes, { recursive: true });
  const root = fs.mkdtempSync(path.join(homes, "e2e-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const agent = path.join(root, "cursor");
  const log = path.join(root, "server.log");
  const database = path.join(home, "userdata/state.sqlite");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Demo\n");
  // A secret is only written into a file Git ignores.
  await run("git", ["init", "--quiet", project], { env: cleanEnvironment() });
  // Never contacted: the projects of two nodes are the same repository by it.
  await run("git", ["-C", project, "remote", "add", "origin", REPOSITORY], {
    env: cleanEnvironment(),
  });
  fs.writeFileSync(path.join(project, ".gitignore"), ".env\n");
  fs.writeFileSync(path.join(project, "favicon.svg"), PROJECT_ICON);
  // Whoever commits on this node; the person at this Mac has no part in it.
  fs.writeFileSync(
    path.join(root, ".gitconfig"),
    "[user]\n\tname = Test\n\temail = test@example.com\n",
  );
  fs.writeFileSync(agent, agentScript(), { mode: 0o755 });
  const usageHub = await startUsageHub();
  fs.writeFileSync(
    path.join(home, "userdata/settings.json"),
    JSON.stringify({ ...settings(agent), ...usageHub.settings }),
  );
  writeTranscripts(path.join(root, ".claude"));
  if (hub !== undefined) writeHubIdentity(path.join(home, "userdata/hub-identity.json"));

  // The server also reads what the person at this Mac set up for the agents' own CLIs.
  const env = {
    ...cleanEnvironment(),
    HOME: root,
    // These would win over it.
    CLAUDE_CONFIG_DIR: undefined,
    CODEX_HOME: undefined,
    ...(hub?.certificate === undefined ? {} : { NODE_EXTRA_CA_CERTS: hub.certificate }),
  };
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const serve = () => {
    const output = fs.openSync(log, "a");
    const server = spawn(
      process.execPath,
      [cli, "serve", "--base-dir", home, "--host", "127.0.0.1", "--port", String(port)].concat(
        "--no-browser",
        "--no-keep-awake-while-working",
        ...(hub === undefined
          ? []
          : [
              ...["--hub-connector-enabled", "--hub-allow-file-secret-store"],
              ...["--hub-origin", hub.origin, "--hub-node-name", hub.nodeName],
            ]),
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
    // A test brings it back and so does its teardown: a second server would outlive this one.
    const { exitCode, signalCode } = running.server;
    if (exitCode === null && signalCode === null) return;
    running = serve();
    await waitUntilReady(origin, running.server, home, log);
  };
  const stop = async () => {
    await pause();
    usageHub.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  const command = async (...args: ReadonlyArray<string>) => {
    try {
      return (await run(process.execPath, [cli, ...args, "--base-dir", home], { env })).stdout;
    } catch (error) {
      // The agent asked for something before the command was done with the chat, which it prints.
      const { code, stdout } = error as { readonly code?: number; readonly stdout?: string };
      if (code === 2 && stdout !== undefined && stdout !== "") return stdout;
      throw error;
    }
  };

  /** The `value` of the first row in the node's own database. */
  const read = (query: string, parameter: string): string | undefined => {
    const data = new DatabaseSync(database, { readOnly: true });
    try {
      const row = data.prepare(query).get(parameter);
      return row === undefined ? undefined : String(row["value"]);
    } finally {
      data.close();
    }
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
    database,
    pairingUrl: async () => {
      const issued = await command(
        ...["auth", "pairing", "create", "--role", "owner", "--base-url", origin, "--json"],
      );
      return (JSON.parse(issued) as { pairUrl: string }).pairUrl;
    },
    startThread: async (title, prompt, options = {}) => {
      const started = await command(
        ...["thread", "start", prompt, "--project", options.project ?? project, "--title", title],
        ...["--model", "cursor/default", "--json"],
        ...(options.asksFirst === true ? ["--runtime-mode", "approval-required"] : []),
        ...(options.detached === true ? [] : ["--wait", "--timeout", "60s"]),
      );
      return (JSON.parse(started) as { threadId: string }).threadId;
    },
    addRepository: async (title) => {
      const folder = path.join(root, `repository-${randomBytes(4).toString("hex")}`);
      createRepository(folder, env);
      await command("project", "add", folder, "--title", title);
      const row = read(
        "SELECT project_id AS value FROM projection_projects WHERE workspace_root = ?",
        // The node keeps the path without links.
        fs.realpathSync(folder),
      );
      if (row === undefined) throw new Error("The node did not add the project.");
      return { id: row, folder };
    },
    sendMessage: async (threadId, prompt) => {
      await command("thread", "send", threadId, prompt);
    },
    pendingApproval: async (threadId) => {
      const request = read(
        "SELECT request_id AS value FROM projection_pending_approvals WHERE thread_id = ? AND status = 'pending'",
        threadId,
      );
      if (request === undefined) throw new Error("The chat waits for no approval.");
      return request;
    },
    cli: command,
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
