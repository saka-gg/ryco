/**
 * Measures what a phone pays to catch a long thread up after a reconnect: a replay of the
 * events it missed (`resumeFromSequence`) against a fresh bounded window (no resume point), on
 * the real WebSocket path, through a throttled link. Run with Node (server runtime):
 *
 *   node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir <dir> \
 *     [--direct-port 39240] [--connect-port 39140] [--turns 150] [--large-bytes 40000] \
 *     [--scenarios all|name,name] [--follow-ms 30000] [--deflate off|on] [--json <file>]
 *
 * `--connect-port` is where the client connects: put the lab's bandwidth-capped proxy there,
 * pointed at `--direct-port` (`bun scripts/perf/cli.ts delay-proxy --listen-port 39140
 * --target-port 39240 --delay-ms 100 --down-kbps 500 --up-kbps 200`). Without it the client
 * connects straight to the node: bytes stay exact, times are loopback times.
 *
 * Each scenario runs twice from an identical home, once per arm. The node is a real
 * `ryco serve` process on a fixture home written through the real engine (`fixtureEngine.ts`).
 * A phone-shaped client (the mobile app's window limits, preview payloads, slim live events)
 * subscribes to the long thread and keeps the last sequence it applied. It disconnects; the
 * node stops; events are appended through the engine (no provider runs, so the node cannot
 * produce them itself); the node starts again; the client reconnects:
 *
 * - `replay`: with `resumeFromSequence`, as the app does. The node replays the missed events
 *   (its admission compares event counts) or falls back to a window.
 * - `window`: without it. The node sends a bounded window, and 750 ms later the client reads
 *   the rest of its usual window as history pages, as the app's backfill does.
 *
 * Recorded per reconnect, split at the moment the thread is current again (first view) and the
 * follow window after it: TCP bytes read and written by the client (framing and compression
 * included), decoded payload bytes, stream chunks and the acknowledged round trips between them
 * with the server's ack waits, history page requests and their latency, and the time from the
 * subscribe call to the head item and to current. The ws-token HTTP request and the socket's
 * upgrade happen before the subscribe call, the same for both arms, and are not counted.
 *
 * Scenarios: `quick-reconnect` (socket drop, no node restart, nothing missed), `small-5`
 * (positive control), `small-40` / `large-messages-40` / `large-activities-40` (equal counts,
 * different sizes), `large-messages-120` (expensive replay), `repeated-disconnect` (three cycles
 * of two turns), `children-50` (a parent with 50 delegated children: every child and the parent
 * run a turn while the app is in the background; the foreground switch resumes the shell alongside
 * the parent's window, as the app does on a direct connection, in both arms).
 *
 * @module measure-reconnect-catch-up
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { parseArgs } from "node:util";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  CheckpointRef,
  EventId,
  MessageId,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  type OrchestrationThreadHistoryLimits,
} from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import { Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import * as Socket from "effect/socket/Socket";

import { connectCliRemote, type CliRemoteRpcClient } from "../src/cliRemote/remotes.ts";
import { openFixtureEngine, type FixtureEngine } from "./fixtureEngine.ts";
import {
  type CatchUpArm,
  type ReconnectMeasurement,
  type WireFrame,
  compareArms,
  formatComparisonTable,
  formatMeasurementsTable,
  intervalCost,
  rpcEnvelopes,
} from "./reconnectCatchUpModel.ts";

const execFileAsync = promisify(execFile);
const serverEntry = resolve(import.meta.dirname, "../src/bin.ts");

// ── What the phone asks for (apps/mobile environmentDriver, client-runtime supervision) ──

const PHONE_INITIAL_LIMITS: OrchestrationThreadHistoryLimits = {
  messages: 30,
  proposedPlans: 30,
  activities: 60,
  checkpoints: 30,
};
const USUAL_WINDOW_LIMITS = { messages: 150, activities: 150 } as const;
const BACKFILL_DELAY_MS = 750;
const PHONE_WINDOW_REQUEST = {
  limits: PHONE_INITIAL_LIMITS,
  historyRecovery: "active",
  activityPayloads: "preview",
  messageText: "preview",
  liveActivityPayloads: "preview",
  liveEventForm: "slim",
} as const;

// ── Fixture content ─────────────────────────────────────────────────────

const PROJECT_ID = ProjectId.make("bench-project");
const LONG_THREAD_ID = ThreadId.make("bench-long-thread");
const WORDS =
  "replay the missed events after a reconnect or send a bounded window measure bytes on a throttled link check acknowledgements per chunk keep the cached thread visible while the node catches up compare small compressible updates with large assistant replies".split(
    " ",
  );

function makeRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof makeRandom>;

/** Prose of about `bytes` characters: compressible like real replies, not a repeated string. */
function prose(random: Random, bytes: number): string {
  const words: string[] = [];
  let length = 0;
  while (length < bytes) {
    const word = random.pick(WORDS);
    words.push(word);
    length += word.length + 1;
  }
  return words.join(" ").slice(0, bytes);
}

/** Writes history into a home through the engine, with its own clock and ids. */
class HistoryWriter {
  private clockMs: number;
  private serial = 0;
  private readonly engine: FixtureEngine;
  private readonly random: Random;
  constructor(engine: FixtureEngine, random: Random, clockOffsetMs = 0) {
    this.engine = engine;
    this.random = random;
    this.clockMs = Date.parse("2026-11-01T09:00:00.000Z") + clockOffsetMs;
  }

  private tick(ms = 1_000) {
    this.clockMs += ms;
    return new Date(this.clockMs).toISOString();
  }

  private nextId(kind: string) {
    this.serial += 1;
    return `bench-${kind}-${this.clockMs}-${this.serial}`;
  }

  async createProject(workspaceRoot: string) {
    await this.engine.dispatch({
      type: "project.create",
      projectId: PROJECT_ID,
      title: "Reconnect bench",
      workspaceRoot,
      createdAt: this.tick(),
    });
  }

  async createThread(threadId: ThreadId, title: string, parentThreadId?: ThreadId) {
    await this.engine.dispatch({
      ...(parentThreadId === undefined
        ? { type: "thread.create" }
        : { type: "thread.delegated.create", parentThreadId }),
      threadId,
      projectId: PROJECT_ID,
      title,
      modelSelection: { instanceId: "codex", model: "gpt-5.5-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: this.tick(),
    });
  }

  private session(threadId: ThreadId, status: "running" | "ready", activeTurnId: TurnId | null) {
    return {
      threadId,
      status,
      providerName: "codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      runtimeSessionId: RuntimeSessionId.make(`bench-runtime-${threadId}`),
      runtimeMode: "full-access",
      activeTurnId,
      lastError: null,
      updatedAt: new Date(this.clockMs).toISOString(),
    };
  }

  /**
   * One ordinary turn, about 12–20 thread events: the prompt, a few tools, two usage reports,
   * an assistant reply of `replyBytes`, the turn's diff and the session's states.
   */
  async turn(threadId: ThreadId, replyBytes = this.random.int(1_500, 6_000)) {
    const turnId = TurnId.make(this.nextId("turn"));
    await this.engine.dispatch({
      type: "thread.turn.start",
      threadId,
      message: {
        messageId: MessageId.make(this.nextId("user")),
        role: "user",
        text: prose(this.random, this.random.int(80, 600)),
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: this.tick(),
    });
    await this.engine.dispatch({
      type: "thread.session.set",
      threadId,
      session: this.session(threadId, "running", turnId),
      createdAt: this.tick(),
    });
    const tools = this.random.int(2, 5);
    for (let tool = 0; tool < tools; tool += 1) {
      for (const kind of ["tool.started", "tool.completed"] as const) {
        await this.activity(threadId, turnId, kind, this.random.int(60, 400));
      }
    }
    for (let report = 0; report < 2; report += 1) {
      const createdAt = this.tick(200);
      await this.engine.dispatch({
        type: "thread.activity.append",
        threadId,
        activity: {
          id: EventId.make(this.nextId("usage")),
          tone: "info",
          kind: "context-window.updated",
          summary: "Context window updated",
          payload: { usedTokens: 40_000 + report, maxTokens: 400_000 },
          turnId,
          createdAt,
        },
        createdAt,
      });
    }
    const assistantMessageId = MessageId.make(this.nextId("assistant"));
    await this.assistantMessage(threadId, turnId, replyBytes, assistantMessageId);
    const completedAt = this.tick();
    await this.engine.dispatch({
      type: "thread.turn.diff.complete",
      threadId,
      turnId,
      completedAt,
      checkpointRef: CheckpointRef.make(`refs/ryco/checkpoints/${threadId}/${turnId}`),
      status: "ready",
      files: [{ path: "src/replay.ts", kind: "modified", additions: 12, deletions: 3 }],
      assistantMessageId,
      checkpointTurnCount: 1,
      createdAt: completedAt,
    });
    await this.engine.dispatch({
      type: "thread.session.set",
      threadId,
      session: this.session(threadId, "ready", null),
      createdAt: this.tick(),
    });
  }

  async activity(
    threadId: ThreadId,
    turnId: TurnId | null,
    kind: "tool.started" | "tool.completed",
    detailBytes: number,
  ) {
    const createdAt = this.tick(300);
    await this.engine.dispatch({
      type: "thread.activity.append",
      threadId,
      activity: {
        id: EventId.make(this.nextId("activity")),
        tone: "tool",
        kind,
        summary: `Bash ${this.random.pick(WORDS)}`,
        payload: {
          itemType: "command_execution",
          title: "Bash",
          ...(kind === "tool.completed" ? { detail: prose(this.random, detailBytes) } : {}),
        },
        turnId,
        createdAt,
      },
      createdAt,
    });
  }

  async assistantMessage(
    threadId: ThreadId,
    turnId: TurnId | null,
    bytes: number,
    messageId = MessageId.make(this.nextId("assistant")),
  ) {
    await this.engine.dispatch({
      type: "thread.message.assistant.complete",
      threadId,
      messageId,
      text: prose(this.random, bytes),
      turnId,
      createdAt: this.tick(),
    });
  }
}

// ── Scenarios ───────────────────────────────────────────────────────────

type AppendSpec =
  | { readonly kind: "none" }
  | { readonly kind: "small"; readonly count: number }
  | { readonly kind: "large-messages"; readonly count: number }
  | { readonly kind: "large-activities"; readonly count: number }
  | { readonly kind: "turns"; readonly count: number }
  | { readonly kind: "children-turns" };

interface Scenario {
  readonly name: string;
  readonly children: number;
  /** Each cycle: what happens while the client is away, and whether the node restarts. */
  readonly cycles: ReadonlyArray<AppendSpec>;
}

const SCENARIOS: ReadonlyArray<Scenario> = [
  { name: "quick-reconnect", children: 0, cycles: [{ kind: "none" }] },
  { name: "small-5", children: 0, cycles: [{ kind: "small", count: 5 }] },
  { name: "small-40", children: 0, cycles: [{ kind: "small", count: 40 }] },
  { name: "large-messages-40", children: 0, cycles: [{ kind: "large-messages", count: 40 }] },
  { name: "large-activities-40", children: 0, cycles: [{ kind: "large-activities", count: 40 }] },
  { name: "large-messages-120", children: 0, cycles: [{ kind: "large-messages", count: 120 }] },
  {
    name: "repeated-disconnect",
    children: 0,
    cycles: [
      { kind: "turns", count: 2 },
      { kind: "turns", count: 2 },
      { kind: "turns", count: 2 },
    ],
  },
  { name: "children-50", children: 50, cycles: [{ kind: "children-turns" }] },
];

interface BenchOptions {
  readonly workDir: string;
  readonly directPort: number;
  readonly connectPort: number;
  readonly turns: number;
  readonly largeBytes: number;
  readonly followMs: number;
  readonly quietMs: number;
  readonly deflate: boolean;
}

const childThreadId = (index: number) => ThreadId.make(`bench-child-${index + 1}`);

async function buildHome(home: string, scenario: Scenario, options: BenchOptions) {
  rmSync(home, { recursive: true, force: true });
  const workspace = join(home, "workspaces", "project-1");
  mkdirSync(workspace, { recursive: true });
  const engine = await openFixtureEngine(home, { commandIdPrefix: "bench-base", quiet: true });
  try {
    const writer = new HistoryWriter(engine, makeRandom(1));
    await writer.createProject(workspace);
    await writer.createThread(LONG_THREAD_ID, "Long mobile thread");
    for (let turn = 0; turn < options.turns; turn += 1) await writer.turn(LONG_THREAD_ID);
    for (let child = 0; child < scenario.children; child += 1) {
      await writer.createThread(childThreadId(child), `Child ${child + 1}`, LONG_THREAD_ID);
      await writer.turn(childThreadId(child), 1_000);
    }
  } finally {
    await engine.close();
  }
  return workspace;
}

/** Appends one cycle's history while the node is stopped; returns the thread's target sequence. */
async function appendWhileAway(
  home: string,
  spec: AppendSpec,
  cycle: number,
  options: BenchOptions,
): Promise<{ readonly target: number; readonly events: number; readonly payloadBytes: number }> {
  const engine = await openFixtureEngine(home, {
    commandIdPrefix: `bench-cycle-${cycle}`,
    quiet: true,
  });
  try {
    const before = await threadLogState(engine);
    const writer = new HistoryWriter(engine, makeRandom(100 + cycle), (cycle + 1) * 86_400_000);
    switch (spec.kind) {
      case "none":
        break;
      case "small":
        for (let index = 0; index < spec.count; index += 1) {
          await writer.activity(LONG_THREAD_ID, null, "tool.completed", 120);
        }
        break;
      case "large-messages":
        for (let index = 0; index < spec.count; index += 1) {
          await writer.assistantMessage(LONG_THREAD_ID, null, options.largeBytes);
        }
        break;
      case "large-activities":
        for (let index = 0; index < spec.count; index += 1) {
          await writer.activity(LONG_THREAD_ID, null, "tool.completed", options.largeBytes);
        }
        break;
      case "turns":
        for (let index = 0; index < spec.count; index += 1) await writer.turn(LONG_THREAD_ID);
        break;
      case "children-turns":
        for (let child = 0; child < 50; child += 1) await writer.turn(childThreadId(child), 1_000);
        await writer.turn(LONG_THREAD_ID);
        break;
    }
    const after = await threadLogState(engine);
    return {
      target: after.lastSequence,
      events: after.events - before.events,
      payloadBytes: after.payloadBytes - before.payloadBytes,
    };
  } finally {
    await engine.close();
  }
}

async function threadLogState(engine: FixtureEngine) {
  const [row] = await engine.query(
    (sql) =>
      sql<{
        readonly lastSequence: number | null;
        readonly events: number;
        readonly payloadBytes: number | null;
      }>`SELECT MAX(sequence) AS lastSequence, COUNT(*) AS events, SUM(LENGTH(payload_json)) AS payloadBytes
         FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ${LONG_THREAD_ID}`,
  );
  return {
    lastSequence: row?.lastSequence ?? 0,
    events: row?.events ?? 0,
    payloadBytes: row?.payloadBytes ?? 0,
  };
}

// ── The node ────────────────────────────────────────────────────────────

async function startNode(home: string, workspace: string, port: number): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      serverEntry,
      "serve",
      "--base-dir",
      home,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--no-browser",
      workspace,
    ],
    {
      env: { ...process.env, RYCO_HOME: home, RYCO_HUB_CONNECTOR_ENABLED: "false" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4_000);
  });
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The node exited during startup:\n${stderr}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/.well-known/ryco/environment`);
      if (response.ok) return child;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  child.kill("SIGKILL");
  throw new Error(`The node did not start within 60 s:\n${stderr}`);
}

async function stopNode(child: ChildProcess) {
  if (child.exitCode !== null) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
  await exited;
  clearTimeout(timer);
}

async function issueToken(home: string) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      serverEntry,
      "auth",
      "session",
      "issue",
      "--base-dir",
      home,
      "--role",
      "client",
      "--ttl",
      "2h",
      "--token-only",
    ],
    { env: { ...process.env, RYCO_HOME: home } },
  );
  const token = stdout.trim().split("\n").at(-1)?.trim();
  if (!token) throw new Error("`ryco auth session issue` printed no token");
  return token;
}

// ── The measuring client ────────────────────────────────────────────────

/** A `ws` socket that records every message and its TCP byte counters. */
class WireMeter {
  readonly frames: WireFrame[] = [];
  private socket: { readonly bytesRead: number; readonly bytesWritten: number } | null = null;
  private readonly deflate: boolean;
  private markOpen: () => void = () => {};
  /** Settles once the socket's upgrade completed. */
  readonly opened = new Promise<void>((resolve) => {
    this.markOpen = resolve;
  });

  constructor(deflate: boolean) {
    this.deflate = deflate;
  }

  bytes() {
    return { read: this.socket?.bytesRead ?? 0, written: this.socket?.bytesWritten ?? 0 };
  }

  readonly layer = Layer.succeed(Socket.WebSocketConstructor)(((
    url: string,
    options?: string | ReadonlyArray<string> | { readonly protocols?: string | string[] },
  ) => {
    const protocols =
      typeof options === "string" || Array.isArray(options)
        ? (options as string | string[])
        : (options as { readonly protocols?: string | string[] } | undefined)?.protocols;
    const ws = new NodeWS.WebSocket(url, protocols, { perMessageDeflate: this.deflate });
    ws.on("upgrade", (response) => {
      this.socket = response.socket;
    });
    ws.on("open", () => this.markOpen());
    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Buffer.isBuffer(data)
        ? data.toString("utf8")
        : Array.isArray(data)
          ? Buffer.concat(data).toString("utf8")
          : Buffer.from(data).toString("utf8");
      this.frames.push({
        atMs: performance.now(),
        direction: "down",
        payloadBytes: Buffer.byteLength(text),
        envelopes: rpcEnvelopes(text),
      });
    });
    const send = ws.send.bind(ws);
    ws.send = ((data: unknown, ...rest: unknown[]) => {
      const text = typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString();
      this.frames.push({
        atMs: performance.now(),
        direction: "up",
        payloadBytes: Buffer.byteLength(text),
        envelopes: rpcEnvelopes(text),
      });
      return (send as (...args: unknown[]) => void)(data, ...rest);
    }) as typeof ws.send;
    return ws as unknown as globalThis.WebSocket;
  }) as unknown as Socket.WebSocketConstructor["Service"]);
}

interface Connection {
  readonly client: CliRemoteRpcClient;
  readonly meter: WireMeter;
  readonly close: () => Promise<void>;
}

async function connect(port: number, token: string, deflate: boolean): Promise<Connection> {
  const meter = new WireMeter(deflate);
  const scope = Effect.runSync(Scope.make());
  const client = await Effect.runPromise(
    connectCliRemote(
      {
        httpBaseUrl: `http://127.0.0.1:${port}`,
        wsBaseUrl: `ws://127.0.0.1:${port}`,
        token,
      },
      { webSocketConstructor: meter.layer },
    ).pipe(Scope.provide(scope)),
  );
  // The client opens its socket in the background. Measurements start on an open socket, so
  // the upgrade's round trip and 101 response count in neither arm.
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    meter.opened,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The WebSocket did not open within 30 s")), 30_000);
    }),
  ]).finally(() => clearTimeout(timer));
  return {
    client,
    meter,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

/** The thread client's state across reconnects: the last sequence it applied. */
interface PhoneThreadState {
  appliedSequence: number;
}

const subscriptionIdOf = (frames: ReadonlyArray<WireFrame>, fromIndex: number, method: string) => {
  for (let index = fromIndex; index < frames.length; index += 1) {
    const frame = frames[index]!;
    if (frame.direction !== "up") continue;
    for (const envelope of frame.envelopes) {
      if (envelope.tag === "Request" && envelope.method === method) return envelope.requestId;
    }
  }
  return null;
};

/**
 * Subscribes like the app and measures until the follow window ends. Returns `null` for the
 * initial (warm-up) subscription's numbers when `measure` is false.
 */
async function subscribeLikePhone(input: {
  readonly connection: Connection;
  readonly state: PhoneThreadState;
  readonly arm: CatchUpArm | "initial";
  readonly target: number;
  readonly options: BenchOptions;
}) {
  const { connection, state } = input;
  const { client, meter } = connection;
  const frameStart = meter.frames.length;
  const startBytes = meter.bytes();
  const startedAt = performance.now();
  let headAt: number | null = null;
  let head: "resumed" | "snapshot" | null = null;
  let currentAt: number | null = null;
  let currentBytes = startBytes;
  let replayedEvents = 0;
  let backfill: Promise<void> | null = null;
  let backfillFailure: unknown = null;
  let lastActivityAt = startedAt;
  const markCurrent = () => {
    if (currentAt !== null) return;
    currentAt = performance.now();
    currentBytes = meter.bytes();
  };
  const resume = input.arm === "replay" ? { resumeFromSequence: state.appliedSequence } : {};
  const fiber = Effect.runFork(
    client[ORCHESTRATION_WS_METHODS.subscribeThreadWindow]({
      threadId: LONG_THREAD_ID,
      ...PHONE_WINDOW_REQUEST,
      ...resume,
    }).pipe(
      Stream.runForEach((item) =>
        Effect.sync(() => {
          lastActivityAt = performance.now();
          if (isUnknownUnionMember(item)) return;
          if (item.kind === "snapshot") {
            headAt ??= performance.now();
            head ??= "snapshot";
            state.appliedSequence = item.snapshot.snapshotSequence;
            if (state.appliedSequence >= input.target) markCurrent();
            const pages = (["messages", "activities"] as const).flatMap((collection) => {
              const page = item.snapshot.history[collection];
              const limit = USUAL_WINDOW_LIMITS[collection] - PHONE_INITIAL_LIMITS[collection];
              return page.hasMoreBefore && page.oldestCursor !== null
                ? [{ collection, cursor: page.oldestCursor, limit }]
                : [];
            });
            if (pages.length > 0) {
              backfill = new Promise<void>((done) => setTimeout(done, BACKFILL_DELAY_MS))
                .then(async () => {
                  await Promise.all(
                    pages.map(({ collection, cursor, limit }) =>
                      Effect.runPromise(
                        client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage]({
                          threadId: LONG_THREAD_ID,
                          collection,
                          mode: { kind: "before", cursor },
                          limit,
                          activityPayloads: "preview",
                          ...(collection === "messages" ? { messageText: "preview" } : {}),
                        }),
                      ),
                    ),
                  );
                  lastActivityAt = performance.now();
                })
                .catch((cause: unknown) => {
                  backfillFailure = cause;
                });
            }
            return;
          }
          if (item.kind === "resumed") {
            headAt ??= performance.now();
            head ??= "resumed";
            if (state.appliedSequence >= input.target) markCurrent();
            return;
          }
          if (item.kind === "event" || item.kind === "slim-event") {
            replayedEvents += 1;
            state.appliedSequence = Math.max(state.appliedSequence, item.event.sequence);
            if (state.appliedSequence >= input.target) markCurrent();
          }
        }),
      ),
    ),
  );
  // Until current (or a generous ceiling for a slow replay), then the follow window: it ends
  // at `followMs`, or earlier once the backfill finished and the socket was quiet `quietMs`.
  const deadline = startedAt + 600_000;
  // `currentAt` is set by the stream's callback.
  const isCurrent = () => currentAt !== null;
  while (!isCurrent() && performance.now() < deadline) {
    await new Promise((done) => setTimeout(done, 20));
  }
  if (currentAt === null) throw new Error(`${input.arm}: the thread never became current`);
  const followEnd = (currentAt as number) + input.options.followMs;
  while (performance.now() < followEnd) {
    if (backfill !== null) await backfill;
    const lastFrameAt = meter.frames.at(-1)?.atMs ?? 0;
    if (performance.now() - Math.max(lastActivityAt, lastFrameAt) >= input.options.quietMs) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  // The warm-up's backfill belongs to the state the app had before it lost the connection.
  if (input.arm === "initial" && backfill !== null) await backfill;
  // A failed backfill is a result (a large page can outlast the RPC ping timeout on a slow link),
  // except in the warm-up, whose state every measured reconnect starts from.
  if (backfillFailure !== null && input.arm === "initial") {
    throw new Error("initial: the history backfill failed", { cause: backfillFailure });
  }
  const endAt = performance.now();
  const endBytes = meter.bytes();
  await Effect.runPromise(Fiber.interrupt(fiber));
  const frames = meter.frames.slice(frameStart);
  const subscriptionId = subscriptionIdOf(
    meter.frames,
    frameStart,
    ORCHESTRATION_WS_METHODS.subscribeThreadWindow,
  );
  const current = currentAt as number;
  return {
    head: head as "resumed" | "snapshot" | null,
    replayedEvents,
    headMs: (headAt ?? current) - startedAt,
    currentMs: current - startedAt,
    followWindowMs: endAt - current,
    followError: backfillFailure === null ? null : describeFailure(backfillFailure),
    firstView: intervalCost({
      frames,
      fromMs: startedAt,
      toMs: current + 0.001,
      subscriptionId,
      downWireBytes: currentBytes.read - startBytes.read,
      upWireBytes: currentBytes.written - startBytes.written,
    }),
    follow: intervalCost({
      frames,
      fromMs: current + 0.001,
      toMs: endAt + 1,
      subscriptionId,
      downWireBytes: endBytes.read - currentBytes.read,
      upWireBytes: endBytes.written - currentBytes.written,
    }),
  };
}

/** The innermost message of a failure chain, e.g. `ping timeout`. */
function describeFailure(failure: unknown): string {
  let current: unknown = failure;
  let message = String(failure);
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    message = current.message;
    current =
      (current as { readonly cause?: unknown }).cause ??
      (current as { readonly reason?: unknown }).reason;
  }
  return message;
}

/**
 * The phone's shell subscription on a foreground switch (the same in both arms). It runs
 * alongside the thread's, as on a direct connection, so its bytes count in the thread's
 * intervals too; `settleShell` reports its own decoded bytes and when its last chunk arrived.
 */
function startShell(connection: Connection, fromSequence: number | null) {
  const frameStart = connection.meter.frames.length;
  const state = {
    startedAt: performance.now(),
    head: null as string | null,
    lastSequence: fromSequence ?? 0,
  };
  const fiber = Effect.runFork(
    connection.client[ORCHESTRATION_WS_METHODS.subscribeShell]({
      snapshotDelivery: "paged",
      archivedThreads: "stub",
      ...(fromSequence === null ? {} : { resumeFromSequence: fromSequence }),
    }).pipe(
      Stream.runForEach((item) =>
        Effect.sync(() => {
          const record = item as {
            readonly kind: string;
            readonly sequence?: number;
            readonly snapshotSequence?: number;
          };
          state.head ??= record.kind;
          state.lastSequence = Math.max(
            state.lastSequence,
            record.sequence ?? 0,
            record.snapshotSequence ?? 0,
          );
        }),
      ),
    ),
  );
  return { connection, fiber, frameStart, state };
}

/** Waits for a quiet socket (the shell has no "current" marker on resume) and stops the shell. */
async function settleShell(shell: ReturnType<typeof startShell>) {
  const { meter } = shell.connection;
  let lastFrames = -1;
  let quietSince = performance.now();
  while (performance.now() - quietSince < 1_500) {
    if (meter.frames.length !== lastFrames) {
      lastFrames = meter.frames.length;
      quietSince = performance.now();
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  await Effect.runPromise(Fiber.interrupt(shell.fiber));
  const requestId = subscriptionIdOf(
    meter.frames,
    shell.frameStart,
    ORCHESTRATION_WS_METHODS.subscribeShell,
  );
  let payloadBytes = 0;
  let lastChunkAt = shell.state.startedAt;
  for (const frame of meter.frames.slice(shell.frameStart)) {
    if (frame.direction !== "down") continue;
    if (frame.envelopes.some((envelope) => envelope.requestId === requestId)) {
      payloadBytes += frame.payloadBytes;
      lastChunkAt = frame.atMs;
    }
  }
  return {
    head: shell.state.head,
    lastSequence: shell.state.lastSequence,
    payloadBytes,
    settledMs: lastChunkAt - shell.state.startedAt,
  };
}

// ── Running ─────────────────────────────────────────────────────────────

async function runScenarioArm(
  scenario: Scenario,
  arm: CatchUpArm,
  options: BenchOptions,
  log: (line: string) => void,
): Promise<ReconnectMeasurement[]> {
  const home = join(options.workDir, `${scenario.name}-${arm}`);
  const workspace = await buildHome(home, scenario, options);
  // Issued before the node starts: a running node does not see sessions another process adds.
  const token = await issueToken(home);
  let node = await startNode(home, workspace, options.directPort);
  const results: ReconnectMeasurement[] = [];
  try {
    const state: PhoneThreadState = { appliedSequence: 0 };
    let connection = await connect(options.connectPort, token, options.deflate);
    let shellSequence: number | null = null;
    if (scenario.children > 0) {
      shellSequence = (await settleShell(startShell(connection, null))).lastSequence;
    }
    // Warm-up: the app opened the thread before it lost the connection.
    await subscribeLikePhone({
      connection,
      state,
      arm: "initial",
      target: 0,
      options: { ...options, followMs: 0 },
    });
    for (const [cycle, spec] of scenario.cycles.entries()) {
      await connection.close();
      let appended = { target: state.appliedSequence, events: 0, payloadBytes: 0 };
      if (spec.kind !== "none") {
        await stopNode(node);
        appended = await appendWhileAway(home, spec, cycle, options);
        node = await startNode(home, workspace, options.directPort);
      }
      connection = await connect(options.connectPort, token, options.deflate);
      const shell = scenario.children > 0 ? startShell(connection, shellSequence) : null;
      const measured = await subscribeLikePhone({
        connection,
        state,
        arm,
        target: appended.target,
        options,
      });
      let shellNote = "";
      if (shell !== null) {
        const settled = await settleShell(shell);
        shellSequence = settled.lastSequence;
        shellNote = ` (alongside: shell ${settled.head}, ${(settled.payloadBytes / 1024).toFixed(1)} KiB decoded, last chunk at ${Math.round(settled.settledMs)} ms)`;
      }
      const row: ReconnectMeasurement = {
        scenario: scenario.name,
        arm,
        cycle: cycle + 1,
        appendedEvents: appended.events,
        appendedPayloadBytes: appended.payloadBytes,
        head: measured.head ?? "resumed",
        replayedEvents: measured.replayedEvents,
        headMs: measured.headMs,
        currentMs: measured.currentMs,
        firstView: measured.firstView,
        follow: measured.follow,
        followWindowMs: measured.followWindowMs,
        followError: measured.followError,
      };
      results.push(row);
      log(
        `${scenario.name} ${arm} cycle ${cycle + 1}: ${row.head}, ${row.replayedEvents} events, current ${Math.round(row.currentMs)} ms, first view ${(row.firstView.downWireBytes / 1024).toFixed(1)} KiB / ${row.firstView.chunks} chunks, follow ${(row.follow.downWireBytes / 1024).toFixed(1)} KiB / ${row.follow.historyRequests} pages${row.followError === null ? "" : ` (failed: ${row.followError})`}${shellNote}`,
      );
    }
    await connection.close();
  } finally {
    await stopNode(node);
  }
  return results;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename;
if (isMain) {
  const { values } = parseArgs({
    options: {
      "work-dir": { type: "string" },
      "direct-port": { type: "string", default: "39240" },
      "connect-port": { type: "string" },
      turns: { type: "string", default: "150" },
      "large-bytes": { type: "string", default: "40000" },
      scenarios: { type: "string", default: "all" },
      "follow-ms": { type: "string", default: "30000" },
      "quiet-ms": { type: "string", default: "3000" },
      deflate: { type: "string", default: "off" },
      json: { type: "string" },
    },
  });
  if (!values["work-dir"]) {
    console.error(
      "Usage: node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir <dir> [...]",
    );
    process.exit(2);
  }
  const directPort = Number(values["direct-port"]);
  const options: BenchOptions = {
    workDir: resolve(values["work-dir"]),
    directPort,
    connectPort: values["connect-port"] === undefined ? directPort : Number(values["connect-port"]),
    turns: Number(values.turns),
    largeBytes: Number(values["large-bytes"]),
    followMs: Number(values["follow-ms"]),
    quietMs: Number(values["quiet-ms"]),
    deflate: values.deflate === "on",
  };
  const selected =
    values.scenarios === "all"
      ? SCENARIOS
      : SCENARIOS.filter((scenario) => values.scenarios!.split(",").includes(scenario.name));
  mkdirSync(options.workDir, { recursive: true });
  const rows: ReconnectMeasurement[] = [];
  for (const scenario of selected) {
    for (const arm of ["replay", "window"] as const) {
      rows.push(...(await runScenarioArm(scenario, arm, options, (line) => console.log(line))));
    }
  }
  console.log(`\n${formatMeasurementsTable(rows)}\n\n${formatComparisonTable(compareArms(rows))}`);
  if (values.json !== undefined) {
    writeFileSync(values.json, `${JSON.stringify({ options, rows }, null, 2)}\n`);
  }
}
