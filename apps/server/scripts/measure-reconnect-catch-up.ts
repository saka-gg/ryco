/**
 * Measures what a phone pays to catch a long thread up after a reconnect: a replay of the
 * events it missed (`resumeFromSequence`) against a fresh bounded window, over a throttled link.
 * Harness numbers from a Node client, never native-device ones. Run with Node 24:
 *
 *   node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir <new dir> \
 *     [--scenarios all|name,name] [--transports direct,relay,direct-deflate] \
 *     [--repetitions 3] [--jobs 4] [--delay-ms 100] [--down-kbps 500] [--up-kbps 200] \
 *     [--window-ms 30000] [--cut-ms 4000] [--turns 150] [--json <file>]
 *
 * Each job (scenario, transport, arm, repetition) is a process of its own with its own copy of
 * a fixture home, a real `ryco serve` node and a shaped loopback link (`scripts/perf/delayProxy`:
 * one-way delay and a bandwidth cap per direction). A phone-shaped client keeps the last
 * sequence it applied and disconnects; the node stops; events are appended through the engine
 * (no provider runs, so the node cannot produce them itself); the node starts again; the client
 * reconnects. It asks for what the app asks for: the phone's first-window limits, preview
 * payloads, checkpoint summaries, slim live events, the thread list's own resume, and the app's
 * history backfill (its real `createThreadHistoryPaginationController`). The arms differ in one
 * field of one request:
 *
 * - `replay`: with `resumeFromSequence`, as the app does. The node replays the missed events.
 * - `window`: without it. The node sends a bounded window, as it does past 1,000 events.
 *
 * Scenario names say what the client missed:
 *
 * - `messages-<count>x<bytes>`: finished assistant replies, one event each;
 * - `activities-<count>x<bytes>`: tool results, one event each;
 * - `work-<minutes>`: what an agent at work writes in that time, mostly tool calls, in a thread
 *   that already holds hours of it (`reconnectWorkHistory.ts`); `twice-work-` and `cut-work-` as
 *   below;
 * - `turns-<count>`: ordinary turns; `children-50`: a turn in the thread and its 50 children;
 * - `quick-reconnect`: nothing, and the node did not restart;
 * - `twice-<count>x<bytes>`: like `messages`, then a second disconnect that misses as much again;
 * - `cut-<count>x<bytes>`: like `messages`, but the second disconnect comes `--cut-ms` into the
 *   first catch-up. The client reconnects at once, from what it had applied by then.
 *
 * Everything is measured from the reconnect's first subscribe call, up to four moments: the
 * first usable (missed) content applied, everything missed applied, a fixed 30 s, and the
 * backfill done.
 * The ws-token request and the socket's upgrade come before it, the same in both arms.
 *
 * @module measure-reconnect-catch-up
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { constants, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket as TcpSocket } from "node:net";
import { arch, cpus, loadavg, platform } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs, promisify } from "node:util";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { createThreadHistoryPaginationController } from "@ryco/client-runtime/connection";
import {
  EnvironmentId,
  ORCHESTRATION_WS_METHODS,
  type OrchestrationThreadHistoryLimits,
  type OrchestrationThreadHistoryState,
} from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import { Cause, Effect, Exit, Layer, Scope, Stream } from "effect";
import * as Socket from "effect/socket/Socket";

import { startDelayProxy } from "../../../scripts/perf/delayProxy.ts";
import { connectCliRemote, type CliRemoteRpcClient } from "../src/cliRemote/remotes.ts";
import {
  type AppendSpec,
  LONG_THREAD_ID,
  appendWhileAway,
  buildFixtureHome,
  readFixtureCorpus,
} from "./reconnectCatchUpFixture.ts";
import { WORK_GAPS, workGap } from "./reconnectWorkHistory.ts";
import {
  type CatchUpArm,
  type CatchUpTransport,
  type ReconnectMeasurement,
  type Sweep,
  type WireFrame,
  type WireSample,
  classifyReconnectOutcome,
  costUntil,
  countFailedReconnects,
  formatCrossoverTable,
  formatSummaryTable,
  rpcEnvelopes,
  summarize,
  sweepCrossovers,
} from "./reconnectCatchUpModel.ts";
import { makePrivateWorkDir, withPrivateJobFile } from "./reconnectCatchUpJobFile.ts";
import { RelayCarrierSocket, startRelayCarrier } from "./reconnectRelayCarrier.ts";

const execFileAsync = promisify(execFile);
const serverEntry = resolve(import.meta.dirname, "../src/bin.ts");

// ── What the phone asks for (apps/mobile environmentDriver, client-runtime supervision) ──

const PHONE_INITIAL_LIMITS: OrchestrationThreadHistoryLimits = {
  messages: 30,
  proposedPlans: 30,
  activities: 60,
  checkpoints: 30,
};
const USUAL_WINDOW_LIMITS: OrchestrationThreadHistoryLimits = {
  messages: 150,
  proposedPlans: 30,
  activities: 150,
  checkpoints: 30,
};
const BACKFILL_COLLECTIONS = ["messages", "activities", "checkpoints", "proposedPlans"] as const;
const BACKFILL_DELAY_MS = 750;
const PHONE_WINDOW_REQUEST = {
  limits: PHONE_INITIAL_LIMITS,
  historyRecovery: "active",
  activityPayloads: "preview",
  messageText: "preview",
  checkpointFiles: "summary",
  liveActivityPayloads: "preview",
  liveEventForm: "slim",
} as const;
/** A replay that has not caught up by then is reported as it stands. */
const CATCH_UP_CEILING_MS = 300_000;

// ── Scenarios ───────────────────────────────────────────────────────────

interface Scenario {
  readonly name: string;
  readonly children: number;
  /** Hours of work the thread holds before the first disconnect. */
  readonly workHours: number;
  /** What the client misses on each disconnect. */
  readonly cycles: ReadonlyArray<AppendSpec>;
  /** The second disconnect comes during the first catch-up instead of after it. */
  readonly cut: boolean;
}

/** Equal event counts, growing payloads: the first is the small-replay control. */
const SIZE_SWEEP = [
  120, 500, 1_000, 2_000, 3_000, 4_000, 6_000, 8_000, 12_000, 16_000, 24_000, 31_000, 33_000,
  40_000,
];
/** Equal payloads, growing event counts: once with the control's size, once with ordinary replies. */
const COUNT_SWEEP = [5, 10, 20, 40, 80];
const COUNT_SWEEP_SIZES = [120, 4_000];
const DEFAULT_SCENARIOS = [
  "quick-reconnect",
  ...SIZE_SWEEP.map((bytes) => `messages-40x${bytes}`),
  ...COUNT_SWEEP_SIZES.flatMap((bytes) => COUNT_SWEEP.map((count) => `messages-${count}x${bytes}`)),
  // Longer than the fixed window on the default link.
  "messages-120x40000",
  "activities-40x40000",
  "turns-2",
  "children-50",
  "twice-40x120",
  "twice-40x40000",
  "cut-40x120",
  "cut-40x40000",
  ...WORK_GAPS.map(({ minutes }) => `work-${minutes}`),
  "twice-work-15",
  "cut-work-60",
];
/** Enough that a window and the pages after it hold work, not the turns before it. */
const WORK_HISTORY_HOURS = 8;

function parseScenario(name: string): Scenario {
  if (name === "quick-reconnect") {
    return { name, children: 0, workHours: 0, cycles: [{ kind: "none" }], cut: false };
  }
  if (name === "children-50") {
    return {
      name,
      children: 50,
      workHours: 0,
      cycles: [{ kind: "children-turns", children: 50 }],
      cut: false,
    };
  }
  const work = /^(?:(twice|cut)-)?work-(\d+)$/u.exec(name);
  if (work !== null) {
    const spec: AppendSpec = { kind: "work", minutes: workGap(Number(work[2])).minutes };
    return { name, children: 0, workHours: WORK_HISTORY_HOURS, ...disconnects(work[1], spec) };
  }
  const match = /^(messages|activities|twice|cut|turns)-(\d+)(?:x(\d+))?$/u.exec(name);
  const [, kind, count, bytes] = match ?? [];
  if (kind === "turns" && bytes === undefined) {
    return {
      name,
      children: 0,
      workHours: 0,
      ...disconnects(kind, { kind, count: Number(count) }),
    };
  }
  if (kind === undefined || kind === "turns" || bytes === undefined) {
    throw new Error(`Unknown scenario "${name}"`);
  }
  const spec: AppendSpec = {
    kind: kind === "activities" ? kind : "messages",
    count: Number(count),
    bytes: Number(bytes),
  };
  return { name, children: 0, workHours: 0, ...disconnects(kind, spec) };
}

/** `twice` misses as much again after the first catch-up; `cut` breaks the first one off. */
function disconnects(kind: string | undefined, spec: AppendSpec): Pick<Scenario, "cycles" | "cut"> {
  if (kind === "cut") return { cycles: [spec, { kind: "none" }], cut: true };
  return { cycles: kind === "twice" ? [spec, spec] : [spec], cut: false };
}

/** The size sweeps (one count) and count sweeps (one size) among the measured scenarios. */
function sweepsOf(names: ReadonlyArray<string>): ReadonlyArray<Sweep> {
  const cells = names.flatMap((name) => {
    const match = /^messages-(\d+)x(\d+)$/u.exec(name);
    return match === null ? [] : [{ name, count: Number(match[1]), bytes: Number(match[2]) }];
  });
  const sweeps = [
    ...[...new Set(cells.map((cell) => cell.count))].map((count) => ({
      name: `${count} missed replies, size varies`,
      unit: "characters each",
      points: cells
        .filter((cell) => cell.count === count)
        .map((cell) => ({ scenario: cell.name, x: cell.bytes })),
    })),
    ...[...new Set(cells.map((cell) => cell.bytes))].map((bytes) => ({
      name: `${bytes}-character replies, count varies`,
      unit: "missed replies",
      points: cells
        .filter((cell) => cell.bytes === bytes)
        .map((cell) => ({ scenario: cell.name, x: cell.count })),
    })),
    {
      name: "An agent at work, time away varies",
      unit: "minutes away",
      points: WORK_GAPS.map(({ minutes }) => ({ scenario: `work-${minutes}`, x: minutes })).filter(
        ({ scenario }) => names.includes(scenario),
      ),
    },
  ];
  return sweeps.filter((sweep) => sweep.points.length >= 3);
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

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (address === null || typeof address === "string") throw new Error("No free port");
  return address.port;
}

// ── The measuring client ────────────────────────────────────────────────

/** Records every RPC message of one socket and samples its TCP byte counters as bytes arrive. */
class WireMeter {
  readonly frames: WireFrame[] = [];
  readonly samples: WireSample[] = [];
  private tcp: TcpSocket | null = null;
  private terminate: () => void = () => {};
  private readonly transport: CatchUpTransport;
  private markOpen: () => void = () => {};
  /** Settles once the socket's upgrade completed. */
  readonly opened = new Promise<void>((done) => {
    this.markOpen = done;
  });

  constructor(transport: CatchUpTransport) {
    this.transport = transport;
  }

  sample() {
    if (this.tcp === null) return;
    this.samples.push({
      atMs: performance.now(),
      read: this.tcp.bytesRead,
      written: this.tcp.bytesWritten,
    });
  }

  /** Drops the connection without a closing handshake, as a lost radio does. */
  drop() {
    this.terminate();
  }

  private record(direction: WireFrame["direction"], data: unknown) {
    const text = typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString();
    this.frames.push({
      atMs: performance.now(),
      direction,
      payloadBytes: Buffer.byteLength(text),
      envelopes: rpcEnvelopes(text),
    });
  }

  readonly layer = Layer.succeed(Socket.WebSocketConstructor)(((url: string) => {
    const relay = this.transport === "relay" ? new RelayCarrierSocket(url) : null;
    const wire =
      relay?.wire ??
      new NodeWS.WebSocket(url, { perMessageDeflate: this.transport === "direct-deflate" });
    this.terminate = () => wire.terminate();
    let tcp: TcpSocket | null = null;
    wire.on("upgrade", (response) => {
      tcp = response.socket;
    });
    wire.on("open", () => {
      this.tcp = tcp;
      // Ahead of the WebSocket's own listener: a message's bytes are counted before it is.
      tcp?.prependListener("data", () => this.sample());
      this.markOpen();
    });
    const socket = relay ?? wire;
    (socket as Pick<EventTarget, "addEventListener">).addEventListener("message", (event) =>
      this.record("down", (event as MessageEvent).data),
    );
    const send = socket.send.bind(socket);
    socket.send = (data: string | Uint8Array) => {
      this.record("up", data);
      send(data);
    };
    return socket as unknown as globalThis.WebSocket;
  }) as unknown as Socket.WebSocketConstructor["Service"]);
}

interface Connection {
  readonly client: CliRemoteRpcClient;
  readonly meter: WireMeter;
  readonly close: () => Promise<void>;
}

async function connect(input: {
  readonly httpPort: number;
  readonly wsPort: number;
  readonly token: string;
  readonly transport: CatchUpTransport;
}): Promise<Connection> {
  const meter = new WireMeter(input.transport);
  const scope = Effect.runSync(Scope.make());
  const client = await Effect.runPromise(
    connectCliRemote(
      {
        httpBaseUrl: `http://127.0.0.1:${input.httpPort}`,
        wsBaseUrl: `ws://127.0.0.1:${input.wsPort}`,
        token: input.token,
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
  return { client, meter, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

/** What the app holds across reconnects: the last sequences it applied. */
interface PhoneState {
  thread: number;
  shell: number;
}

const requestIdOf = (frames: ReadonlyArray<WireFrame>, method: string) =>
  frames
    .flatMap((frame) => (frame.direction === "up" ? frame.envelopes : []))
    .find((envelope) => envelope.tag === "Request" && envelope.method === method)?.requestId ??
  null;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The innermost message of a failure, e.g. `ping timeout`. */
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

/** One stream run until `stop`; `failure` is why it ended by itself, if it did. */
function follow<A, E>(stream: Stream.Stream<A, E>, onItem: (item: A) => void) {
  const controller = new AbortController();
  const state = { failure: null as string | null };
  const done = Effect.runPromiseExit(
    stream.pipe(Stream.runForEach((item) => Effect.sync(() => onItem(item)))),
    { signal: controller.signal },
  ).then((exit) => {
    if (controller.signal.aborted) return;
    state.failure = Exit.isFailure(exit) ? describeFailure(Cause.squash(exit.cause)) : "ended";
  });
  return {
    state,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}

/** The app's thread list subscription, resumed after the last sequence it saw. */
function followShell(connection: Connection, state: PhoneState) {
  let accept: () => void = () => {};
  const accepted = new Promise<void>((done) => {
    accept = done;
  });
  const stream = follow(
    connection.client[ORCHESTRATION_WS_METHODS.subscribeShell]({
      snapshotDelivery: "paged",
      archivedThreads: "stub",
      ...(state.shell === 0 ? {} : { resumeFromSequence: state.shell }),
    }),
    (item) => {
      const sequences = item as { readonly sequence?: number; readonly snapshotSequence?: number };
      state.shell = Math.max(state.shell, sequences.sequence ?? 0, sequences.snapshotSequence ?? 0);
      accept();
    },
  );
  return { ...stream, accepted };
}

/** The app's backfill of the usual window after a smaller first one, with its own controller. */
function makeBackfill(client: CliRemoteRpcClient, onFailure: (message: string) => void) {
  const scope = { environmentId: EnvironmentId.make("bench"), threadId: LONG_THREAD_ID };
  const pagination = createThreadHistoryPaginationController({
    request: (_environmentId, request) =>
      Effect.runPromise(
        client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage]({
          ...request,
          ...(request.collection === "activities" ? { activityPayloads: "preview" } : {}),
          ...(request.collection === "messages" ? { messageText: "preview" } : {}),
          ...(request.collection === "checkpoints" ? { checkpointFiles: "summary" } : {}),
        }),
      ),
    apply: () => {},
    // The controller swallows a failed background read; its state is where the app sees it.
    setRequestState: ({ error }) => {
      if (error !== null) onFailure(error);
    },
  });
  return {
    run: async (history: OrchestrationThreadHistoryState) => {
      pagination.beginSnapshot(scope, history);
      await sleep(BACKFILL_DELAY_MS);
      await Promise.all(
        BACKFILL_COLLECTIONS.map((collection) => {
          const limit = USUAL_WINDOW_LIMITS[collection] - PHONE_INITIAL_LIMITS[collection];
          return limit > 0
            ? pagination.loadBefore({
                scope,
                collection,
                page: history[collection],
                limit,
                priority: "speculative",
              })
            : null;
        }),
      );
    },
    cancel: () => pagination.invalidate(scope),
  };
}

/** One reconnect, from the first subscribe call to the end of the window or the cut. */
async function measureCatchUp(input: {
  readonly connection: Connection;
  readonly state: PhoneState;
  /** Ask for a fresh window instead of a resume. */
  readonly fresh: boolean;
  readonly transport: CatchUpTransport;
  readonly target: number;
  readonly windowMs: number;
  readonly cutAfterMs: number | null;
}) {
  const { connection, state, cutAfterMs } = input;
  const { client, meter } = connection;
  const appliedBefore = state.thread;
  let head: "resumed" | "snapshot" | null = null;
  let replayedEvents = 0;
  let firstContentAt: number | null = null;
  let currentAt: number | null = null;
  let settledAt: number | null = null;
  let backfillFailure: string | null = null;
  let over = false;
  const backfill = makeBackfill(client, (message) => {
    backfillFailure ??= message;
  });
  const applied = (sequence: number, backfilling: boolean) => {
    state.thread = Math.max(state.thread, sequence);
    const now = performance.now();
    if (state.thread > appliedBefore || input.target <= appliedBefore) firstContentAt ??= now;
    if (state.thread < input.target || currentAt !== null) return;
    currentAt = now;
    if (!backfilling) settledAt = now;
  };

  meter.sample();
  const startedAt = performance.now();
  const shell = followShell(connection, state);
  // On a relay the app resumes a thread only once its thread list was accepted.
  if (input.transport === "relay") {
    await Promise.race([shell.accepted, sleep(cutAfterMs ?? input.windowMs)]);
  }
  const thread = follow(
    client[ORCHESTRATION_WS_METHODS.subscribeThreadWindow]({
      threadId: LONG_THREAD_ID,
      ...PHONE_WINDOW_REQUEST,
      ...(input.fresh ? {} : { resumeFromSequence: state.thread }),
    }),
    (item) => {
      if (isUnknownUnionMember(item)) return;
      if (item.kind === "snapshot") {
        head ??= "snapshot";
        applied(item.snapshot.snapshotSequence, true);
        void backfill.run(item.snapshot.history).then(() => {
          if (!over && backfillFailure === null) settledAt = performance.now();
        });
      } else if (item.kind === "resumed") {
        head ??= "resumed";
        applied(state.thread, false);
      } else {
        replayedEvents += 1;
        applied(item.event.sequence, false);
      }
    },
  );
  const elapsed = () => performance.now() - startedAt;
  const isOver = () => {
    if (thread.state.failure !== null) return true;
    if (cutAfterMs !== null) return elapsed() >= cutAfterMs;
    if (elapsed() < input.windowMs) return false;
    return settledAt !== null || backfillFailure !== null || elapsed() >= CATCH_UP_CEILING_MS;
  };
  while (!isOver()) await sleep(10);
  over = true;
  meter.sample();
  const endedAt = performance.now();
  // Capture unexpected failures before deliberately stopping either subscription.
  const observedError = thread.state.failure ?? shell.state.failure ?? backfillFailure;
  const cutReached = cutAfterMs !== null && endedAt - startedAt >= cutAfterMs;
  if (cutAfterMs !== null) meter.drop();
  backfill.cancel();
  await Promise.all([thread.stop(), shell.stop()]);

  const { frames, samples } = meter;
  const subscriptionId = requestIdOf(frames, ORCHESTRATION_WS_METHODS.subscribeThreadWindow);
  const shellId = requestIdOf(frames, ORCHESTRATION_WS_METHODS.subscribeShell);
  const costAt = (untilMs: number) =>
    costUntil({ frames, samples, startedAt, untilMs, subscriptionId });
  // The callbacks above set these; the compiler cannot see it.
  const moments = { firstContentAt, currentAt, settledAt, head } as {
    readonly firstContentAt: number | null;
    readonly currentAt: number | null;
    readonly settledAt: number | null;
    readonly head: "resumed" | "snapshot" | null;
  };
  const since = (moment: number | null) => (moment === null ? null : moment - startedAt);
  const costOf = (moment: number | null) => (moment === null ? null : costAt(moment));
  return {
    head: moments.head,
    replayedEvents,
    firstContentMs: since(moments.firstContentAt),
    currentMs: since(moments.currentAt),
    settledMs: since(moments.settledAt),
    firstContent: costOf(moments.firstContentAt),
    current: costOf(moments.currentAt),
    throughWindow: costAt(Math.min(endedAt, startedAt + input.windowMs)),
    settled: costOf(moments.settledAt),
    shellPayloadBytes: frames
      .filter(
        (frame) =>
          frame.direction === "down" &&
          frame.atMs <= startedAt + input.windowMs &&
          frame.envelopes.some((envelope) => envelope.requestId === shellId),
      )
      .reduce((sum, frame) => sum + frame.payloadBytes, 0),
    cutAfterMs,
    ...classifyReconnectOutcome({
      error: observedError,
      intentionallyInterrupted: cutReached,
      currentMs: since(moments.currentAt),
      settledMs: since(moments.settledAt),
    }),
  };
}

// ── Running ─────────────────────────────────────────────────────────────

interface BenchOptions {
  readonly turns: number;
  readonly delayMs: number;
  readonly downKbps: number;
  readonly upKbps: number;
  readonly windowMs: number;
  readonly cutMs: number;
}

interface Job {
  readonly scenario: string;
  readonly transport: CatchUpTransport;
  readonly arm: CatchUpArm;
  readonly repetition: number;
  readonly template: string;
  readonly workspace: string;
  readonly token: string;
  readonly home: string;
  readonly options: BenchOptions;
}

/** Runs in a process of its own: one arm of one scenario, every disconnect. */
async function runJob(job: Job): Promise<ReadonlyArray<ReconnectMeasurement>> {
  const { options, transport, home, token } = job;
  const scenario = parseScenario(job.scenario);
  const corpus = readFixtureCorpus();
  rmSync(home, { recursive: true, force: true });
  cpSync(job.template, home, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const nodePort = await freePort();
  let node = await startNode(home, job.workspace, nodePort);
  const carrier = transport === "relay" ? await startRelayCarrier(nodePort) : null;
  const link = await startDelayProxy({
    listenPort: 0,
    targetPort: carrier?.port ?? nodePort,
    delayMs: options.delayMs,
    downKbps: options.downKbps,
    upKbps: options.upKbps,
  });
  const results: ReconnectMeasurement[] = [];
  try {
    // The app opened the thread before it lost the connection; nothing of that is measured.
    const state: PhoneState = { thread: 0, shell: 0 };
    const before = await connect({
      httpPort: nodePort,
      wsPort: nodePort,
      token,
      transport: "direct",
    });
    const initial = await measureCatchUp({
      connection: before,
      state,
      fresh: true,
      transport: "direct",
      target: 0,
      windowMs: 1_000,
      cutAfterMs: null,
    });
    await before.close();
    if (initial.outcome !== "completed") {
      throw new Error(initial.error ?? "Initial fixture catch-up did not complete");
    }
    let target = state.thread;
    for (const [index, spec] of scenario.cycles.entries()) {
      let appended = { events: 0, payloadBytes: 0 };
      if (spec.kind !== "none") {
        await stopNode(node);
        const history = await appendWhileAway({
          home,
          corpus,
          spec,
          cycle: index + 1,
          draw: job.repetition,
        });
        target = history.target;
        appended = history;
        node = await startNode(home, job.workspace, nodePort);
      }
      const connection = await connect({
        // The ws token comes over the same link as the socket; a relay client has none.
        httpPort: transport === "relay" ? nodePort : link.port,
        wsPort: link.port,
        token,
        transport,
      });
      // After a cut the window arm asks again only if its window had not arrived: the arm is
      // how a gap is answered, and a client that applied the window has none left.
      const fresh = job.arm === "window" && (!scenario.cut || state.thread < target);
      const measured = await measureCatchUp({
        connection,
        state,
        fresh,
        transport,
        target,
        windowMs: options.windowMs,
        cutAfterMs: scenario.cut && index === 0 ? options.cutMs : null,
      });
      await connection.close();
      results.push({
        scenario: scenario.name,
        transport,
        arm: job.arm,
        repetition: job.repetition,
        cycle: index + 1,
        appendedEvents: appended.events,
        appendedPayloadBytes: appended.payloadBytes,
        ...measured,
      });
    }
  } finally {
    await link.close();
    await carrier?.close();
    await stopNode(node);
    rmSync(home, { recursive: true, force: true });
  }
  return results;
}

function describeRow(row: ReconnectMeasurement): string {
  const seconds = (ms: number | null) => (ms === null ? "never" : `${(ms / 1000).toFixed(2)} s`);
  const kib = (bytes: number | undefined) =>
    bytes === undefined ? "–" : `${(bytes / 1024).toFixed(1)} KiB`;
  return (
    `${row.scenario} ${row.transport} ${row.arm} #${row.repetition} disconnect ${row.cycle}: ` +
    `${row.head ?? "no answer"}, ${row.replayedEvents} events; ` +
    `first ${seconds(row.firstContentMs)} ${kib(row.firstContent?.downWireBytes)}; ` +
    `current ${seconds(row.currentMs)} ${kib(row.current?.downWireBytes)}; ` +
    `through window ${kib(row.throughWindow.downWireBytes)}, ` +
    `${row.throughWindow.historyPages} history pages` +
    (row.outcome === "interrupted" ? "; intentional interruption" : "") +
    (row.error === null ? "" : `; failed: ${row.error}`)
  );
}

async function runInOwnProcess(job: Job): Promise<ReadonlyArray<ReconnectMeasurement>> {
  const jobFile = `${job.home}.job.json`;
  const resultFile = `${job.home}.result.json`;
  return withPrivateJobFile(jobFile, JSON.stringify(job), async () => {
    await execFileAsync(
      process.execPath,
      [import.meta.filename, "--run-job", jobFile, "--json", resultFile],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(readFileSync(resultFile, "utf8")) as ReadonlyArray<ReconnectMeasurement>;
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      "work-dir": { type: "string" },
      scenarios: { type: "string", default: "all" },
      transports: { type: "string", default: "direct,relay" },
      repetitions: { type: "string", default: "3" },
      jobs: { type: "string", default: "4" },
      turns: { type: "string", default: "150" },
      "delay-ms": { type: "string", default: "100" },
      "down-kbps": { type: "string", default: "500" },
      "up-kbps": { type: "string", default: "200" },
      "window-ms": { type: "string", default: "30000" },
      "cut-ms": { type: "string", default: "4000" },
      json: { type: "string" },
      "run-job": { type: "string" },
    },
  });
  if (values["run-job"] !== undefined) {
    const rows = await runJob(JSON.parse(readFileSync(values["run-job"], "utf8")) as Job);
    writeFileSync(values.json!, JSON.stringify(rows));
    process.exit(0);
  }
  if (!values["work-dir"]) {
    console.error(
      "Usage: node apps/server/scripts/measure-reconnect-catch-up.ts --work-dir <new dir> [...]",
    );
    process.exit(2);
  }
  const options: BenchOptions = {
    turns: Number(values.turns),
    delayMs: Number(values["delay-ms"]),
    downKbps: Number(values["down-kbps"]),
    upKbps: Number(values["up-kbps"]),
    windowMs: Number(values["window-ms"]),
    cutMs: Number(values["cut-ms"]),
  };
  const names = [
    ...new Set(values.scenarios === "all" ? DEFAULT_SCENARIOS : values.scenarios!.split(",")),
  ];
  const scenarios = names.map(parseScenario);
  const transports = values.transports!.split(",") as CatchUpTransport[];
  const workDir = resolve(values["work-dir"]);
  makePrivateWorkDir(workDir);
  const corpus = readFixtureCorpus();
  const loadBefore = loadavg();

  const templates = new Map<string, Pick<Job, "template" | "workspace" | "token">>();
  const templateOf = ({ children, workHours }: Scenario) => `${children}-${workHours}`;
  // Side by side: each is a home of its own, and nothing is measured yet.
  await Promise.all(
    [...new Map(scenarios.map((scenario) => [templateOf(scenario), scenario]))].map(
      async ([key, { children, workHours }]) => {
        const template = join(workDir, `template-${key}`);
        const workspace = join(workDir, `workspace-${key}`);
        const { turns } = options;
        await buildFixtureHome({ home: template, workspace, corpus, turns, children, workHours });
        // Issued before any node starts: a running node does not see sessions another process adds.
        templates.set(key, { template, workspace, token: await issueToken(template) });
      },
    ),
  );

  const queue: Job[] = [];
  for (let repetition = 1; repetition <= Number(values.repetitions); repetition += 1) {
    for (const transport of transports) {
      for (const [index, scenario] of scenarios.entries()) {
        // Arms of a pair run next to each other, and take turns going first.
        const arms: CatchUpArm[] = ["replay", "window"];
        if ((repetition + index) % 2 === 0) arms.reverse();
        for (const arm of arms) {
          queue.push({
            scenario: scenario.name,
            transport,
            arm,
            repetition,
            ...templates.get(templateOf(scenario))!,
            home: join(workDir, [scenario.name, transport, arm, repetition].join("-")),
            options,
          });
        }
      }
    }
  }
  const total = queue.length;
  let finished = 0;
  const rows: ReconnectMeasurement[] = [];
  const failures: string[] = [];
  const worker = async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      const label = `${job.scenario} ${job.transport} ${job.arm} #${job.repetition}`;
      try {
        const measured = await runInOwnProcess(job);
        rows.push(...measured);
        finished += 1;
        for (const row of measured) console.log(`[${finished}/${total}] ${describeRow(row)}`);
      } catch (cause) {
        finished += 1;
        failures.push(label);
        console.error(`[${finished}/${total}] ${label} did not run: ${String(cause)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.jobs) }, worker));

  // Report in the order of the scenario list, whatever order the jobs finished in.
  const arms = ["replay", "window"];
  rows.sort(
    (left, right) =>
      transports.indexOf(left.transport) - transports.indexOf(right.transport) ||
      names.indexOf(left.scenario) - names.indexOf(right.scenario) ||
      left.cycle - right.cycle ||
      arms.indexOf(left.arm) - arms.indexOf(right.arm) ||
      left.repetition - right.repetition,
  );
  const summaries = summarize(rows, options.windowMs);
  const crossovers = sweepsOf(names).flatMap((sweep) => sweepCrossovers(sweep, summaries));
  for (const transport of transports) {
    console.log(`\nHarness, ${transport}, medians\n`);
    console.log(formatSummaryTable(summaries.filter((row) => row.transport === transport)));
  }
  if (crossovers.length > 0) console.log(`\n${formatCrossoverTable(crossovers)}`);
  if (values.json !== undefined) {
    const git = async (...args: string[]) =>
      (await execFileAsync("git", args, { cwd: import.meta.dirname })).stdout.trim();
    const environment = {
      source: "harness (Node client on loopback; not a native device)",
      measuredAt: new Date().toISOString(),
      commit: await git("rev-parse", "HEAD"),
      // Whether the measured code itself had local changes, as opposed to this bench.
      sourceModified:
        (await git("status", "--porcelain", "--", "../src", "../../../packages")) !== "",
      node: process.version,
      machine: `${platform()} ${arch()}, ${cpus()[0]?.model ?? "unknown CPU"}`,
      loadBefore,
      loadAfter: loadavg(),
      jobs: Number(values.jobs),
      repetitions: Number(values.repetitions),
      corpus: { sha256: corpus.sha256, deflateRatio: corpus.deflateRatio },
    };
    writeFileSync(
      values.json,
      `${JSON.stringify({ environment, options, failures, summaries, crossovers, rows }, null, 2)}\n`,
    );
  }
  const failedMeasurements = countFailedReconnects(rows);
  if (failures.length > 0) {
    console.error(`${failures.length} jobs did not run: ${failures.join(", ")}`);
  }
  if (failedMeasurements > 0) {
    console.error(`${failedMeasurements} reconnect measurements failed or did not complete.`);
  }
  if (failures.length > 0 || failedMeasurements > 0) process.exit(1);
}

if (import.meta.main) await main();
