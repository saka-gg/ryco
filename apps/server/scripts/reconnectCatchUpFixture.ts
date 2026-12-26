/**
 * The homes `measure-reconnect-catch-up.ts` measures on: one project with a long thread (and
 * delegated children where a scenario asks for them), written through the real engine
 * (`fixtureEngine.ts`), and the history appended while the client is away.
 *
 * Text comes from this repository's own documentation, not from a word list: how well a message
 * compresses decides what the relay route sends for it, and a small vocabulary compresses
 * several times better than real replies do. The corpus's digest and its deflate ratio are part
 * of every result, since editing the documents changes both.
 *
 * @module reconnectCatchUpFixture
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";

import {
  CheckpointRef,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";

import { openFixtureEngine, type FixtureEngine } from "./fixtureEngine.ts";
import { planWork, workGap } from "./reconnectWorkHistory.ts";

const PROJECT_ID = ProjectId.make("bench-project");
export const LONG_THREAD_ID = ThreadId.make("bench-long-thread");
const childThreadId = (index: number) => ThreadId.make(`bench-child-${index + 1}`);

const CORPUS_FILES = [
  "agent-control.md",
  "hosted-hub-client.md",
  "thread-forks.md",
  "hub-connector.md",
];

export interface FixtureCorpus {
  readonly text: string;
  readonly sha256: string;
  /** Raw size over level-1 deflated size of a 40,000-character piece. */
  readonly deflateRatio: number;
}

export function readFixtureCorpus(): FixtureCorpus {
  const docs = resolve(import.meta.dirname, "../../../docs");
  const text = CORPUS_FILES.map((file) => readFileSync(join(docs, file), "utf8"))
    .join("\n")
    // One byte per character, so a scenario's character counts are its byte counts.
    .replaceAll(/[^\t\n\x20-\x7e]/gu, "-");
  const piece = Buffer.from(text.slice(0, 40_000));
  return {
    text,
    sha256: createHash("sha256").update(text).digest("hex"),
    deflateRatio: piece.length / deflateRawSync(piece, { level: 1 }).length,
  };
}

export function makeRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)) };
}
type Random = ReturnType<typeof makeRandom>;

/** A slice of the corpus from a random place: real prose, code and paths. */
export function corpusSlice(corpus: string, random: Random, length: number): string {
  let text = "";
  while (text.length < length) {
    const start = random.int(0, corpus.length - 1);
    text += corpus.slice(start, start + length - text.length);
  }
  return text;
}

/** Writes history into a home through the engine, with its own clock and ids. */
export class HistoryWriter {
  private clockMs: number;
  private serial = 0;
  private readonly engine: FixtureEngine;
  private readonly random: Random;
  private readonly corpus: string;
  constructor(engine: FixtureEngine, corpus: string, seed: number, clockOffsetMs = 0) {
    this.engine = engine;
    this.corpus = corpus;
    this.random = makeRandom(seed);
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

  private text(length: number): string {
    return corpusSlice(this.corpus, this.random, length);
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
        text: this.text(this.random.int(80, 600)),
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

  /**
   * A turn as long as one measured gap of an agent at work (`reconnectWorkHistory.ts`). It is
   * settled at the end, so that a starting node has nothing to repair in it.
   */
  async work(threadId: ThreadId, minutes: number) {
    const turnId = TurnId.make(this.nextId("turn"));
    await this.engine.dispatch({
      type: "thread.turn.start",
      threadId,
      message: {
        messageId: MessageId.make(this.nextId("user")),
        role: "user",
        text: this.text(this.random.int(80, 600)),
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: this.tick(),
    });
    const setSession = (status: "running" | "ready") =>
      this.engine.dispatch({
        type: "thread.session.set",
        threadId,
        session: this.session(threadId, status, status === "running" ? turnId : null),
        createdAt: this.tick(),
      });
    await setSession("running");
    const items = planWork(workGap(minutes), {
      threadId,
      int: this.random.int,
      text: (length) => this.text(length),
      id: (kind) => this.nextId(kind),
    });
    for (const item of items) {
      const createdAt = this.tick(500);
      if (item.type === "session") {
        await setSession("running");
      } else if (item.type === "activity") {
        await this.engine.dispatch({
          type: "thread.activity.append",
          threadId,
          activity: { ...item.activity, id: EventId.make(item.activity.id), turnId, createdAt },
          createdAt,
        });
      } else {
        await this.engine.dispatch({
          ...(item.type === "reply"
            ? { type: "thread.message.assistant.delta", delta: item.text }
            : { type: "thread.message.assistant.complete" }),
          threadId,
          messageId: MessageId.make(item.messageId),
          turnId,
          createdAt,
        });
      }
    }
    await setSession("ready");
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
        summary: `Bash ${this.random.int(1, 999)}`,
        payload: {
          itemType: "command_execution",
          title: "Bash",
          ...(kind === "tool.completed" ? { detail: this.text(detailBytes) } : {}),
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
      text: this.text(bytes),
      turnId,
      createdAt: this.tick(),
    });
  }
}

/** What happens to the long thread while the client is away. */
export type AppendSpec =
  | { readonly kind: "none" }
  /** Finished assistant replies: one event each, sent whole by a replay. */
  | { readonly kind: "messages"; readonly count: number; readonly bytes: number }
  /** Tool results: one event each, bounded to a preview by both arms. */
  | { readonly kind: "activities"; readonly count: number; readonly bytes: number }
  /** Ordinary turns of about 12 to 20 events. */
  | { readonly kind: "turns"; readonly count: number }
  /** What an agent at work writes in that many minutes. */
  | { readonly kind: "work"; readonly minutes: number }
  /** One turn in every child, then one in the long thread. */
  | { readonly kind: "children-turns"; readonly children: number };

export async function buildFixtureHome(input: {
  readonly home: string;
  readonly workspace: string;
  readonly corpus: FixtureCorpus;
  readonly turns: number;
  readonly children: number;
  /** Hours of an agent at work after the turns: the history a client catching up on work has. */
  readonly workHours: number;
}) {
  mkdirSync(input.workspace, { recursive: true });
  const engine = await openFixtureEngine(input.home, {
    commandIdPrefix: "bench-base",
    quiet: true,
  });
  try {
    const writer = new HistoryWriter(engine, input.corpus.text, 1);
    await writer.createProject(input.workspace);
    await writer.createThread(LONG_THREAD_ID, "Long mobile thread");
    for (let turn = 0; turn < input.turns; turn += 1) await writer.turn(LONG_THREAD_ID);
    for (let hour = 0; hour < input.workHours; hour += 1) await writer.work(LONG_THREAD_ID, 60);
    for (let child = 0; child < input.children; child += 1) {
      await writer.createThread(childThreadId(child), `Child ${child + 1}`, LONG_THREAD_ID);
      await writer.turn(childThreadId(child), 1_000);
    }
  } finally {
    await engine.close();
  }
}

export interface AppendedHistory {
  /** The long thread's last sequence: a client that applied it is caught up. */
  readonly target: number;
  readonly events: number;
  /** Bytes of the events' stored payloads. */
  readonly payloadBytes: number;
}

/** Appends one cycle's history. The home's node must be stopped. */
export async function appendWhileAway(input: {
  readonly home: string;
  readonly corpus: FixtureCorpus;
  readonly spec: AppendSpec;
  readonly cycle: number;
  /**
   * Which draw of `work` to append. A window's size depends on the events a gap happens to end
   * with, so repetitions differ in it; the arms of one repetition must not.
   */
  readonly draw: number;
}): Promise<AppendedHistory> {
  const { spec, cycle } = input;
  const engine = await openFixtureEngine(input.home, {
    commandIdPrefix: `bench-cycle-${cycle}`,
    quiet: true,
  });
  try {
    const before = await threadLogState(engine);
    const seed = 100 + cycle + (spec.kind === "work" ? 1_000 * input.draw : 0);
    const writer = new HistoryWriter(engine, input.corpus.text, seed, cycle * 86_400_000);
    if (spec.kind === "messages") {
      for (let index = 0; index < spec.count; index += 1) {
        await writer.assistantMessage(LONG_THREAD_ID, null, spec.bytes);
      }
    } else if (spec.kind === "activities") {
      for (let index = 0; index < spec.count; index += 1) {
        await writer.activity(LONG_THREAD_ID, null, "tool.completed", spec.bytes);
      }
    } else if (spec.kind === "turns") {
      for (let index = 0; index < spec.count; index += 1) await writer.turn(LONG_THREAD_ID);
    } else if (spec.kind === "work") {
      await writer.work(LONG_THREAD_ID, spec.minutes);
    } else if (spec.kind === "children-turns") {
      for (let child = 0; child < spec.children; child += 1) {
        await writer.turn(childThreadId(child), 1_000);
      }
      await writer.turn(LONG_THREAD_ID);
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
