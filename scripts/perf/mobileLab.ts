import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import path from "node:path";

import { startDelayProxy, type DelayProxy } from "./delayProxy.ts";
import { nodeBinary, nodeCli, pollUntil, runCommand, spawned } from "./hostedFixture.ts";
import { stopProcess } from "./serverLifecycle.ts";

/**
 * Local, provider-free test lab for the phone app and other clients.
 *
 * For each variant (a number of delegated child threads) it generates a
 * sanitized node home with one long parent thread, starts `ryco serve` on
 * loopback with the Hub connector off, puts a bandwidth- and delay-shaped
 * proxy in front of it, and issues a one-time pairing link that points at
 * the shaped port. Variants share every other parameter, so the parent thread
 * is byte-identical across them and only the fan-out differs.
 *
 * Nothing here enrolls a node with a Hub, touches a real Ryco home, or starts
 * a provider. Every invocation creates a private run directory, so an old or
 * partially generated home can never be mistaken for a matched fixture.
 */

const START_TIMEOUT_MS = 60_000;
const GENERATE_TIMEOUT_MS = 30 * 60_000;

export interface MobileLabOptions {
  readonly repoRoot: string;
  readonly baseDir: string;
  /** Delegated child counts, one node per entry. */
  readonly children: readonly number[];
  /** Turns of the parent thread (two messages each). */
  readonly turns: number;
  /** Shaped ports are portBase, portBase+1, ...; nodes listen on portBase+100+i. */
  readonly portBase: number;
  readonly delayMs: number;
  readonly downKbps: number | null;
  readonly upKbps: number | null;
  readonly pairRole: "client" | "owner";
}

export interface MobileLabNode {
  readonly label: string;
  readonly children: number;
  readonly home: string;
  readonly nodePort: number;
  readonly shapedPort: number;
  readonly pid: number;
  readonly pairUrl: string | null;
  readonly qrUrl: string | null;
}

export function createMobileLabRunDirectory(baseDir: string): string {
  mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  return mkdtempSync(path.join(baseDir, "run-"));
}

export function variantHome(runDir: string, children: number): string {
  return path.join(runDir, `children-${children}`);
}

export function parseChildCounts(raw: string): number[] {
  const counts = raw.split(",").map((part) => Number(part.trim()));
  if (counts.length === 0 || counts.some((count) => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error("--children must be a comma-separated list of non-negative integers.");
  }
  if (new Set(counts).size !== counts.length) throw new Error("--children has a duplicate count.");
  return counts;
}

async function generateHome(
  options: MobileLabOptions,
  runDir: string,
  children: number,
  signal: AbortSignal,
) {
  const home = variantHome(runDir, children);
  await runCommand(
    "Fixture home generation",
    nodeBinary(),
    [
      path.join(options.repoRoot, "apps/server/scripts/generate-fixture-home.ts"),
      "--out",
      home,
      "--projects",
      "1",
      "--threads",
      "1",
      "--turns",
      String(options.turns),
      "--archived",
      "0",
      "--usage-per-turn",
      "0",
      "--seed",
      "7",
      "--delegated-children",
      String(children),
    ],
    { cwd: options.repoRoot, timeoutMs: GENERATE_TIMEOUT_MS, signal },
  );
  return home;
}

function startNode(repoRoot: string, home: string, port: number, logFile: string): ChildProcess {
  const cwd = path.join(home, "workspaces", "project-1");
  mkdirSync(cwd, { recursive: true });
  const log = openSync(logFile, "wx", 0o600);
  try {
    return spawn(
      nodeBinary(),
      [
        path.join(repoRoot, "apps/server/src/bin.ts"),
        "serve",
        "--base-dir",
        home,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--no-browser",
        cwd,
      ],
      {
        cwd,
        env: {
          ...process.env,
          RYCO_TELEMETRY_ENABLED: "false",
          RYCO_HUB_CONNECTOR_ENABLED: "false",
        },
        stdio: ["ignore", log, log],
        detached: process.platform !== "win32",
      },
    );
  } finally {
    closeSync(log);
  }
}

async function waitForHttp(port: number, signal: AbortSignal): Promise<void> {
  await pollUntil(`the node on port ${port} to answer`, START_TIMEOUT_MS, signal, async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/session`, { signal });
    return response.status < 500 ? true : null;
  });
}

async function issuePairing(
  options: MobileLabOptions,
  home: string,
  shapedPort: number,
  signal: AbortSignal,
): Promise<{ pairUrl: string | null; qrUrl: string | null }> {
  const output = await nodeCli(
    options.repoRoot,
    [
      "auth",
      "pairing",
      "create",
      "--base-dir",
      home,
      "--role",
      options.pairRole,
      "--label",
      "mobile-lab",
      // Owner links are capped by the node; client links last long enough to pair by hand.
      ...(options.pairRole === "client" ? ["--ttl", "1h"] : []),
      "--base-url",
      `http://127.0.0.1:${shapedPort}`,
      "--json",
    ],
    signal,
  );
  const parsed = JSON.parse(output) as { pairUrl?: unknown; qrUrl?: unknown };
  return {
    pairUrl: typeof parsed.pairUrl === "string" ? parsed.pairUrl : null,
    qrUrl: typeof parsed.qrUrl === "string" ? parsed.qrUrl : null,
  };
}

export function describeShape(options: Pick<MobileLabOptions, "delayMs" | "downKbps" | "upKbps">) {
  const rate = (kbps: number | null) => (kbps === null ? "uncapped" : `${kbps} kb/s`);
  return `down ${rate(options.downKbps)}, up ${rate(options.upKbps)}, +${options.delayMs * 2} ms RTT per connection`;
}

/** Pairing links are credentials. Never append to, truncate, or follow an existing file. */
export function writeMobileLabManifest(
  runDir: string,
  options: Pick<MobileLabOptions, "delayMs" | "downKbps" | "upKbps" | "pairRole">,
  nodes: readonly MobileLabNode[],
): string {
  const labFile = path.join(runDir, "lab.json");
  writeFileSync(
    labFile,
    `${JSON.stringify({ shape: describeShape(options), pairRole: options.pairRole, nodes }, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return labFile;
}

/** Starts the lab and resolves after an interrupt has stopped every node and proxy. */
export async function runMobileLab(options: MobileLabOptions): Promise<void> {
  const runDir = createMobileLabRunDirectory(options.baseDir);
  console.log(`Run directory: ${runDir}`);
  const abort = new AbortController();
  const { signal } = abort;
  const children: ChildProcess[] = [];
  const proxies: DelayProxy[] = [];
  const nodes: MobileLabNode[] = [];
  const failures: Error[] = [];
  let stopping = false;
  const interrupt = () => abort.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  try {
    for (const [index, childCount] of options.children.entries()) {
      const label = `children-${childCount}`;
      console.log(`${label}: preparing home (parent with ${options.turns} turns)`);
      const home = await generateHome(options, runDir, childCount, signal);
      const nodePort = options.portBase + 100 + index;
      const shapedPort = options.portBase + index;
      const child = startNode(options.repoRoot, home, nodePort, path.join(runDir, `${label}.log`));
      children.push(child);
      child.once("exit", (code, exitSignal) => {
        if (stopping) return;
        failures.push(
          new Error(`${label} exited (${exitSignal ?? `code ${String(code)}`}); see ${label}.log.`),
        );
        abort.abort();
      });
      await spawned(child);
      if (child.pid === undefined) throw new Error(`${label}: the server did not start.`);
      await waitForHttp(nodePort, signal);
      proxies.push(
        await startDelayProxy({
          listenPort: shapedPort,
          targetPort: nodePort,
          delayMs: options.delayMs,
          downKbps: options.downKbps,
          upKbps: options.upKbps,
        }),
      );
      const pairing = await issuePairing(options, home, shapedPort, signal);
      nodes.push({
        label,
        children: childCount,
        home,
        nodePort,
        shapedPort,
        pid: child.pid,
        ...pairing,
      });
    }

    const labFile = writeMobileLabManifest(runDir, options, nodes);
    console.log(`\nMobile lab ready: ${describeShape(options)}`);
    for (const node of nodes) {
      console.log(
        `  ${node.label}: shaped http://127.0.0.1:${node.shapedPort}  direct http://127.0.0.1:${node.nodePort}`,
      );
    }
    console.log(`One-time ${options.pairRole} pairing links: ${labFile}`);
    console.log(
      "A fresh link: node apps/server/src/bin.ts auth pairing create --base-dir <home> --base-url http://127.0.0.1:<shaped port> --ttl 1h",
    );
    console.log("Press Ctrl+C to stop.");
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stopping = true;
    console.log("Stopping the lab...");
    try {
      await Promise.all(proxies.map((proxy) => proxy.close()));
      await Promise.all(
        children
          .filter((child) => child.pid !== undefined)
          .map((child) => stopProcess(child, { ownsProcessGroup: process.platform !== "win32" })),
      );
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  }
  const [failure] = failures;
  if (failure) throw failure;
}
