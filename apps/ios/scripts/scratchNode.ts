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
    },
  ) => Promise<string>;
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

/** One that ends by itself and one that has to be stopped. */
const PROJECT_SCRIPTS = [
  { name: "Check", command: "echo checking the project && sleep 2 && echo all good", icon: "test" },
  { name: "Serve", command: "echo listening on port 4000 && sleep 600", icon: "play" },
].map((script) => ({ id: script.name.toLowerCase(), runOnWorktreeCreate: false, ...script }));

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

/** The command line has no words for a project's scripts. */
async function addScripts(origin: string, token: string): Promise<void> {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const snapshot = (await (
    await fetch(`${origin}/api/orchestration/snapshot`, { headers })
  ).json()) as { readonly projects: ReadonlyArray<{ readonly id: string }> };
  const response = await fetch(`${origin}/api/orchestration/dispatch`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      type: "project.meta.update",
      commandId: `scratch-${randomBytes(8).toString("hex")}`,
      projectId: snapshot.projects[0]?.id,
      scripts: PROJECT_SCRIPTS,
    }),
  });
  if (!response.ok) throw new Error(`No scripts: ${await response.text()}`);
}

export interface ScratchNodeOptions {
  readonly hub?: ScratchNodeHub;
  /** It has no project, for one to be copied to it. */
  readonly isEmpty?: boolean;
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

async function startOnFreePort({ hub, isEmpty }: ScratchNodeOptions): Promise<ScratchNode> {
  fs.mkdirSync(homes, { recursive: true });
  const root = fs.mkdtempSync(path.join(homes, "e2e-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const agent = path.join(root, "cursor");
  const log = path.join(root, "server.log");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Demo\n");
  // Without one zsh greets a new person with questions, and a terminal runs nothing. The server
  // takes its PATH from this shell too, and must find the same Git as everybody else on this Mac.
  fs.writeFileSync(
    path.join(root, ".zshrc"),
    `PS1='$ '\nexport PATH=${JSON.stringify(process.env["PATH"] ?? "")}\n`,
  );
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
  // A worktree needs a commit to start from.
  await run("git", ["-C", project, "add", "--all"], { env: cleanEnvironment() });
  const author = ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid"];
  const commit = ["commit", "--quiet", "--no-gpg-sign", "--no-verify", "--message", "Demo"];
  await run("git", ["-C", project, ...author, ...commit], { env: cleanEnvironment() });
  fs.writeFileSync(agent, agentScript(), { mode: 0o755 });
  fs.writeFileSync(path.join(home, "userdata/settings.json"), JSON.stringify(settings(agent)));
  if (hub !== undefined) writeHubIdentity(path.join(home, "userdata/hub-identity.json"));

  // The server also reads what the person at this Mac set up for the agents' own CLIs.
  const env = {
    ...cleanEnvironment(),
    HOME: root,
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

  let environmentId: string;
  try {
    environmentId = await waitUntilReady(origin, running.server, home, log);
    if (isEmpty === true) {
      fs.rmSync(project, { recursive: true });
      fs.mkdirSync(path.join(root, "copies"));
    } else {
      await command("project", "add", project, "--title", "Demo project");
      await addScripts(origin, (await command("auth", "session", "issue", "--token-only")).trim());
    }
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
    startThread: async (title, prompt, options = {}) => {
      const started = await command(
        ...["thread", "start", prompt, "--project", project, "--title", title],
        ...["--model", "cursor/default", "--json"],
        ...(options.asksFirst === true ? ["--runtime-mode", "approval-required"] : []),
        ...(options.detached === true ? [] : ["--wait", "--timeout", "60s"]),
      );
      return (JSON.parse(started) as { threadId: string }).threadId;
    },
    sendMessage: async (threadId, prompt) => {
      await command("thread", "send", threadId, prompt);
    },
    pendingApproval: async (threadId) => {
      const database = new DatabaseSync(path.join(home, "userdata/state.sqlite"), {
        readOnly: true,
      });
      try {
        const row = database
          .prepare(
            "SELECT request_id FROM projection_pending_approvals WHERE thread_id = ? AND status = 'pending'",
          )
          .get(threadId);
        if (row === undefined) throw new Error("The chat waits for no approval.");
        return String(row["request_id"]);
      } finally {
        database.close();
      }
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
