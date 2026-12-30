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

import { writeScratchFiles } from "./scratchFiles.ts";
import {
  FORGE_REMOTE,
  publishToScratchForge,
  setForgeTrouble,
  type ForgeTrouble,
  writeScratchForge,
} from "./scratchForge.ts";
import { createRepository } from "./scratchRepository.ts";
import { startUsageHub, writeConversation, writeTranscripts } from "./scratchUsage.ts";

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

export interface ScratchNodeOptions {
  readonly hub?: ScratchNodeHub;
  /** What it says it is called and what machine it is; without it, this Mac. */
  readonly machine?: { readonly name: string; readonly icon: string };
  /** Codex is set up beside the test agent, and its account has used up its limit. */
  readonly codexLimitResetsAt?: Date | undefined;
  /** Its project is on a forge that has pull requests: `scratchForge.ts`. */
  readonly forge?: boolean;
}

export interface ScratchNode {
  readonly environmentId: string;
  /** The file of its data, to be written to only where nothing else can make what a test needs. */
  readonly database: string;
  /** A fresh one-time link; each one pairs one device, as an owner unless told otherwise. */
  readonly pairingUrl: (role?: "owner" | "client") => Promise<string>;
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
      /** One that `addProject` added, by its title, or the folder `addRepository` gave back. */
      readonly project?: string;
      /** Not to be waited for, such as a turn that ends only once somebody answers. */
      readonly detached?: boolean;
    },
  ) => Promise<string>;
  /**
   * Adds a project whose repository has a history and a remote; see `scratchRepository.ts`. An empty
   * one has no commit, so no worktree can start from it.
   */
  readonly addRepository: (
    title: string,
    options?: { readonly empty?: boolean | undefined },
  ) => Promise<{ readonly id: string; folder: string }>;
  /** Another project, with a repository of its name. */
  readonly addProject: (title: string) => Promise<void>;
  /**
   * Writes into the data of the running node, for what takes days or another service to come about,
   * and has the node read its list again.
   */
  readonly changeData: (change: (database: DatabaseSync) => void) => Promise<void>;
  /** Adds the project of `scratchFiles.ts`, whose files the browser and the viewer are tried on. */
  readonly startFilesProject: () => Promise<ScratchFilesProject>;
  /** Sends to a chat without waiting for the reply. */
  readonly sendMessage: (threadId: string, prompt: string) => Promise<void>;
  /** The id of the approval a chat waits for. */
  readonly pendingApproval: (threadId: string) => Promise<string>;
  /** Has its forge refuse something or take this many seconds, until it is told null. */
  readonly trouble: (what: string, trouble: ForgeTrouble | null) => void;
  /** Runs the node's own command line and answers with what it prints. */
  readonly cli: (...args: ReadonlyArray<string>) => Promise<string>;
  /** Stops the server and keeps its data. */
  readonly pause: () => Promise<void>;
  /** Has it answer nothing more, and lose what it is told, until `pause` and `resume`. */
  readonly stall: () => void;
  /** Starts it again where it was. */
  readonly resume: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export interface ScratchFilesProject {
  readonly projectId: string;
  /** A chat in it. */
  readonly threadId: string;
  /** Where it is on this Mac. */
  readonly folder: string;
}

/** An orange square with a white dot, to be told from the folder that stands in for no icon. */
const PROJECT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f97316"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>`;

const DEMO_PROJECT = "Demo project";
const repositoryOf = (name: string) => `https://git.example.invalid/demo/${name}.git`;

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

/** The name of an agent in the node's home that speaks ACP and wants a sign-in. */
const ACP_AGENT = "demo-agent";

/** As much of Codex' app server as it takes to say who is signed in and what is left. */
function codexScript(resetsAt: Date): string {
  const answers = {
    initialize: {
      userAgent: "codex/9.9.9",
      codexHome: "/tmp",
      platformFamily: "unix",
      platformOs: "macos",
    },
    "account/read": {
      account: { type: "chatgpt", email: "test@example.com", planType: "pro" },
      requiresOpenaiAuth: true,
    },
    "account/rateLimits/read": {
      rateLimits: {
        limitId: "codex",
        primary: {
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: Math.floor(resetsAt.getTime() / 1000),
        },
        rateLimitReachedType: "rate_limit_reached",
      },
    },
    "model/list": { data: [], nextCursor: null },
    "skills/list": { data: [] },
  };
  return `#!${process.execPath}
const answers = ${JSON.stringify(answers)};
if (process.argv.includes("--version")) {
  console.log("codex-cli 9.9.9");
  process.exit(0);
}
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ id, result: answers[method] ?? {} }));
});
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

function settings(agent: string, codex: string | null, icon: string | null) {
  const off = (driver: string) => [driver, { driver, enabled: false, config: {} }] as const;
  return {
    // Cards for secrets, sign-ins and proposals come from its tools.
    agentControl: { enabled: true },
    ...(icon === null ? {} : { environmentIcon: icon }),
    providerInstances: {
      ...Object.fromEntries(["codex", "claudeAgent", "copilot", "opencode", "grok"].map(off)),
      ...(codex === null
        ? {}
        : { codex: { driver: "codex", enabled: true, config: { binaryPath: codex } } }),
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

async function nameOf(origin: string): Promise<string> {
  const response = await fetch(`${origin}/.well-known/ryco/environment`);
  return ((await response.json()) as { label: string }).label;
}

/** Another process can take the free port before the server does; then the next one is tried. */
export async function startScratchNode(
  options: ScratchNodeOptions = {},
  attempts = 3,
): Promise<ScratchNode> {
  try {
    return await startOnFreePort(options);
  } catch (error) {
    if (attempts > 1 && String(error).includes("EADDRINUSE")) {
      return startScratchNode(options, attempts - 1);
    }
    throw error;
  }
}

/** A checkout with an icon; its repository is never contacted. */
async function createProject(folder: string, remote: string): Promise<void> {
  const git = (...args: ReadonlyArray<string>) => run("git", args, { env: cleanEnvironment() });
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "README.md"), "# Demo\n");
  await git("init", "--quiet", "--initial-branch=main", folder);
  // The projects of two nodes are the same repository by it.
  await git("-C", folder, "remote", "add", "origin", remote);
  // A secret is only written into a file Git ignores.
  fs.writeFileSync(path.join(folder, ".gitignore"), ".env\n");
  fs.writeFileSync(path.join(folder, "favicon.svg"), PROJECT_ICON);
  // A worktree needs a commit to start from.
  await git("-C", folder, "add", "--all");
  const author = ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid"];
  const commit = ["commit", "--quiet", "--no-gpg-sign", "--no-verify", "--message", "Demo"];
  await git("-C", folder, ...author, ...commit);
}

async function startOnFreePort(options: ScratchNodeOptions): Promise<ScratchNode> {
  const { hub, machine, codexLimitResetsAt, forge } = options;
  fs.mkdirSync(homes, { recursive: true });
  const root = fs.mkdtempSync(path.join(homes, "e2e-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const agent = path.join(root, "cursor");
  const log = path.join(root, "server.log");
  const database = path.join(home, "userdata/state.sqlite");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  await createProject(project, forge ? FORGE_REMOTE : repositoryOf("demo"));
  // Whoever commits on this node; the person at this Mac has no part in it.
  fs.writeFileSync(
    path.join(root, ".gitconfig"),
    "[user]\n\tname = Test\n\temail = test@example.com\n",
  );
  fs.writeFileSync(agent, agentScript(), { mode: 0o755 });
  const speaksAcp = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(import.meta.dirname, "scratchAgent.ts"))} --signs-in\n`;
  fs.writeFileSync(path.join(root, ACP_AGENT), speaksAcp, { mode: 0o755 });
  // Before the system's in the path: the node asks `scutil` what this Mac is called.
  const tools = path.join(root, "bin");
  fs.mkdirSync(tools);
  if (machine !== undefined) {
    const script = `#!/bin/sh\necho ${JSON.stringify(machine.name)}\n`;
    fs.writeFileSync(path.join(tools, "scutil"), script, { mode: 0o755 });
    // The node takes its path from the login shell, where the system's own tools come first.
    for (const profile of [".zprofile", ".zshrc", ".bash_profile"]) {
      fs.writeFileSync(path.join(root, profile), `export PATH=${JSON.stringify(tools)}:"$PATH"\n`);
    }
  }
  const codex = codexLimitResetsAt === undefined ? null : path.join(tools, "codex");
  if (codexLimitResetsAt !== undefined) {
    fs.writeFileSync(codex!, codexScript(codexLimitResetsAt), { mode: 0o755 });
  }
  const usageHub = await startUsageHub();
  fs.writeFileSync(
    path.join(home, "userdata/settings.json"),
    JSON.stringify({
      ...settings(agent, codex, machine?.icon ?? null),
      ...usageHub.settings,
    }),
  );
  writeTranscripts(path.join(root, ".claude"));
  writeConversation(path.join(root, ".claude"), project);
  if (hub !== undefined) writeHubIdentity(path.join(home, "userdata/hub-identity.json"));

  // The server also reads what the person at this Mac set up for the agents' own CLIs.
  const env = {
    ...cleanEnvironment(),
    HOME: root,
    // These would win over it.
    CLAUDE_CONFIG_DIR: undefined,
    CODEX_HOME: undefined,
    PATH: `${tools}${path.delimiter}${process.env["PATH"] ?? ""}`,
    ...(forge ? writeScratchForge(path.join(root, "forge")) : {}),
    ...(hub?.certificate === undefined ? {} : { NODE_EXTRA_CA_CERTS: hub.certificate }),
  };
  if (forge) publishToScratchForge(path.join(root, "forge"), project, env);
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

  let isStalled = false;
  const stall = () => {
    running.server.kill("SIGSTOP");
    isStalled = true;
  };
  const pause = async () => {
    const { server, exited } = running;
    // This process and no other: more nodes may run on this Mac. One that stands still would do
    // first what it was told meanwhile.
    server.kill(isStalled ? "SIGKILL" : "SIGTERM");
    isStalled = false;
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
  // A message to a chat at work waits for its turn, and would keep this process alive for good.
  const commands = new AbortController();
  const stop = async () => {
    commands.abort();
    await pause();
    usageHub.close();
    const unknown = path.join(root, "forge/unknown.log");
    if (fs.existsSync(unknown)) {
      console.error(`The scratch forge could not answer:\n${fs.readFileSync(unknown, "utf8")}`);
    }
    fs.rmSync(root, { recursive: true, force: true });
  };
  const command = async (...args: ReadonlyArray<string>) => {
    try {
      return (
        await run(process.execPath, [cli, ...args, "--base-dir", home], {
          env,
          signal: commands.signal,
        })
      ).stdout;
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
    // It waits half a second for the answer and then takes this Mac's name: a busy Mac needs longer.
    for (
      let tries = 0;
      machine !== undefined && (await nameOf(origin)) !== machine.name;
      tries += 1
    ) {
      if (tries === 5) throw new Error(`The scratch node is not called ${machine.name}.`);
      await pause();
      await resume();
    }
    await command("project", "add", project, "--title", DEMO_PROJECT);
  } catch (error) {
    await stop();
    throw error;
  }

  const folders = new Map([[DEMO_PROJECT, project]]);
  const folderOf = (named: string) => {
    const folder = folders.get(named) ?? (path.isAbsolute(named) ? named : undefined);
    if (folder === undefined) throw new Error(`The node has no project ${named}.`);
    return folder;
  };

  return {
    environmentId,
    database,
    addProject: async (title) => {
      const folder = path.join(root, title);
      await createProject(folder, repositoryOf(title));
      folders.set(title, folder);
      await command("project", "add", folder, "--title", title);
    },
    changeData: async (change) => {
      const data = new DatabaseSync(database, { timeout: 10_000 });
      try {
        data.exec("BEGIN IMMEDIATE");
        change(data);
        data.exec("COMMIT");
      } finally {
        data.close();
      }
      // The node patches the list it keeps with what its own events name; a new project has it built
      // again.
      const folder = fs.mkdtempSync(path.join(root, "reread-"));
      await command("project", "add", folder, "--title", "Reread");
      await command("project", "remove", folder);
    },
    pairingUrl: async (role = "owner") => {
      const issued = await command(
        ...["auth", "pairing", "create", "--role", role, "--base-url", origin, "--json"],
      );
      return (JSON.parse(issued) as { pairUrl: string }).pairUrl;
    },
    startThread: async (title, prompt, options = {}) => {
      const started = await command(
        ...["thread", "start", prompt, "--project", folderOf(options.project ?? DEMO_PROJECT)],
        ...["--title", title],
        ...["--model", "cursor/default", "--json"],
        ...(options.asksFirst === true ? ["--runtime-mode", "approval-required"] : []),
        ...(options.detached === true ? [] : ["--wait", "--timeout", "60s"]),
      );
      return (JSON.parse(started) as { threadId: string }).threadId;
    },
    addRepository: async (title, { empty = false } = {}) => {
      const folder = path.join(root, `repository-${randomBytes(4).toString("hex")}`);
      if (empty) await run("git", ["init", "--quiet", folder], { env });
      else createRepository(folder, env);
      await command("project", "add", folder, "--title", title);
      const row = read(
        "SELECT project_id AS value FROM projection_projects WHERE workspace_root = ?",
        // The node keeps the path without links.
        fs.realpathSync(folder),
      );
      if (row === undefined) throw new Error("The node did not add the project.");
      return { id: row, folder };
    },
    startFilesProject: async () => {
      // One of its own each time: a test may rename or remove it.
      const folder = fs.mkdtempSync(path.join(root, "files-"));
      writeScratchFiles(folder);
      await run("git", ["init", "--quiet", folder], { env });
      await command("project", "add", folder, "--title", "Workspace");
      const started = await command(
        ...["thread", "start", "Say hello", "--project", folder, "--title", "Files chat"],
        ...["--model", "cursor/default", "--json", "--wait", "--timeout", "60s"],
      );
      const { threadId } = JSON.parse(started) as { threadId: string };
      const projectId = read(
        "SELECT project_id AS value FROM projection_threads WHERE thread_id = ?",
        threadId,
      );
      if (projectId === undefined) throw new Error("The node did not start the chat.");
      return { projectId, threadId, folder };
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
    trouble: (what, trouble) => setForgeTrouble(path.join(root, "forge"), what, trouble),
    cli: command,
    pause,
    stall,
    resume,
    stop,
  };
}

/** `node apps/ios/scripts/scratchNode.ts [--forge]`: a node to develop against until Ctrl-C. */
if (import.meta.main) {
  const node = await startScratchNode({ forge: process.argv.includes("--forge") });
  await node.startThread("First chat", "Say hello");
  console.log(`Pairing link (works once):\n${await node.pairingUrl()}\n\nCtrl-C stops the node.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void node.stop().finally(() => process.exit(0)));
  }
}
