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
  /** Whether devices reach the node, as if its network went away. It keeps running. */
  readonly setReachable: (reachable: boolean) => void;
  readonly stop: () => Promise<void>;
}

/** What devices connect to: passes everything on to the server, until it is cut off. */
async function startDoor(port: number) {
  const sockets = new Set<net.Socket>();
  let reachable = true;
  const door = net.createServer((device) => {
    if (!reachable) return device.destroy();
    const server = net.connect(port, "127.0.0.1");
    for (const [socket, other] of [
      [device, server],
      [server, device],
    ] as const) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => {
        sockets.delete(socket);
        other.destroy();
      });
      socket.pipe(other);
    }
  });
  await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    origin: `http://127.0.0.1:${(door.address() as net.AddressInfo).port}`,
    setReachable: (next: boolean) => {
      reachable = next;
      if (!next) cut();
    },
    close: () => {
      door.close();
      cut();
    },
  };
}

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
  const agent = path.join(root, "agent");
  const log = path.join(root, "server.log");
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Demo\n");
  // A secret is only written into a file Git ignores.
  await run("git", ["init", "--quiet", project], { env: cleanEnvironment() });
  fs.writeFileSync(path.join(project, ".gitignore"), ".env\n");
  fs.writeFileSync(agent, agentScript(), { mode: 0o755 });
  fs.writeFileSync(path.join(home, "userdata/settings.json"), JSON.stringify(settings(agent)));

  // The server also reads what the person at this Mac set up for the agents' own CLIs.
  const env = { ...cleanEnvironment(), HOME: root };
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const output = fs.openSync(log, "w");
  const server = spawn(
    process.execPath,
    [cli, "serve", "--base-dir", home, "--host", "127.0.0.1", "--port", String(port)].concat(
      "--no-browser",
      "--no-keep-awake-while-working",
    ),
    { env, stdio: ["ignore", output, output] },
  );
  fs.closeSync(output);
  const door = await startDoor(port);
  const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));

  const stop = async () => {
    door.close();
    // This process and no other: more nodes may run on this Mac.
    server.kill("SIGTERM");
    const force = setTimeout(() => server.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(force);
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
    environmentId = await waitUntilReady(origin, server, home, log);
    await command("project", "add", project, "--title", "Demo project");
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    environmentId,
    pairingUrl: async () => {
      const issued = await command(
        ...["auth", "pairing", "create", "--role", "owner", "--base-url", door.origin, "--json"],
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
    setReachable: door.setReachable,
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
