/**
 * Temporary chats over the real engine, projections and database: the runtime is stepped by hand at
 * chosen times, and a restart is a second system over the same file.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  ProjectId,
  ProviderInstanceId,
  type TemporaryThreadRule,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { getEffectiveSettlementTimestamp } from "@ryco/shared/threadSettlement";
import { Effect, Layer, ManagedRuntime, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { checkpointRefForThreadTurn } from "../checkpointing/Utils.ts";
import { ServerConfig } from "../config.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import { readLifecycleMarker, writeLifecycleMarker } from "../persistence/lifecycleMarkers.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../project/Services/ProjectAvatarStore.ts";
import { readStatisticsThreadPartial } from "../statistics/statisticsRows.ts";
import { currentCommandReadModel } from "./currentCommandReadModel.ts";
import { OrchestrationEngineLive } from "./Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { makeThreadErasure, ThreadErasureError } from "./temporaryThreadErase.ts";
import { makeTemporaryThreads, TemporaryThreadError } from "./temporaryThreadRuntime.ts";
import * as ThreadBackgroundLiveness from "./ThreadBackgroundLiveness.ts";
import * as ThreadSessionModelSelections from "./ThreadSessionModelSelections.ts";
import { make as makeThreadViewers } from "./ThreadViewers.ts";
import { threadShellSettlementInput } from "./threadSettlementInput.ts";

const PROJECT = ProjectId.make("project");
const CHAT = ThreadId.make("chat");
const OTHER = ThreadId.make("ordinary");
const SECRET = "xylophone";
const NEVER: TemporaryThreadRule = { afterMinutes: null, onClose: false, onSettle: false };

const START = Date.now();
const minutes = (count: number) => START + count * 60_000;
const iso = (atMs: number) => new Date(atMs).toISOString();

let serial = 0;
const id = (kind: string) => CommandId.make(`${kind}-${++serial}`);

interface Outside {
  readonly deleted: string[];
  /** Fails that many provider deletions before one works. */
  failures: number;
}

async function startSystem(databasePath: string, outside: Outside) {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(OrchestrationProjectionPipelineLive),
      ),
      OrchestrationProjectionSnapshotQueryLive,
    ).pipe(
      Layer.provideMerge(ThreadBackgroundLiveness.layer),
      Layer.provideMerge(ThreadSessionModelSelections.layer),
      Layer.provide(Layer.mock(ProjectAvatarStore)({})),
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provideMerge(makeSqlitePersistenceLive(databasePath)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-temporary-" })),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const snapshots = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
  const withSql = Effect.provideService(SqlClient.SqlClient, sql);
  const viewers = makeThreadViewers();

  const failed = (step: "read" | "dispatch" | "note" | "erase") => (cause: unknown) =>
    new TemporaryThreadError({ step, cause });
  const erasure = makeThreadErasure(sql, {
    awaitCleanup: () => Effect.void,
    readThreadUsage: readStatisticsThreadPartial,
    conversations: (threadId) =>
      Effect.succeed([
        {
          instanceId: ProviderInstanceId.make("codex"),
          resumeCursor: { threadId: `codex-${threadId}` },
        },
      ]),
    deleteConversation: ({ resumeCursor }) =>
      Effect.suspend(() => {
        if (outside.failures > 0) {
          outside.failures -= 1;
          return Effect.fail(new ThreadErasureError({ step: "conversation", cause: "offline" }));
        }
        outside.deleted.push((resumeCursor as { readonly threadId: string }).threadId);
        return Effect.void;
      }),
    removeProviderLogs: (threadId) =>
      Effect.sync(() => void outside.deleted.push(`logs ${threadId}`)),
    checkpointRefs: (threadId, turns) =>
      Array.from({ length: turns + 1 }, (_, turn) => checkpointRefForThreadTurn(threadId, turn)),
    deleteCheckpointRefs: ({ checkpointRefs }) =>
      Effect.sync(() => void outside.deleted.push(`${checkpointRefs.length} checkpoints`)),
    removeEmptyChatFolder: ({ folder }) =>
      Effect.sync(() => void outside.deleted.push(`folder ${folder}`)),
  });
  let nowMs = START;
  const temporaryThreads = makeTemporaryThreads({
    readModel: currentCommandReadModel(engine, snapshots).pipe(Effect.mapError(failed("read"))),
    readShell: (threadId) =>
      snapshots.getThreadShellById(threadId).pipe(Effect.mapError(failed("read"))),
    describe: (shell, atMs) =>
      Effect.sync(() => {
        const input = threadShellSettlementInput(shell, iso(atMs));
        return {
          ...input,
          temporary: shell.temporary,
          hasQueuedFollowUps: input.hasLocalQueuedMessage,
          settledAt: getEffectiveSettlementTimestamp(input),
        };
      }),
    isViewed: viewers.isViewed,
    dispatch: (command) => engine.dispatch(command).pipe(Effect.mapError(failed("dispatch"))),
    noteConversation: () => Effect.void,
    overwriteFreedSpace: (on) =>
      erasure.overwriteFreedSpace(on).pipe(Effect.mapError(failed("erase"))),
    emptyLog: erasure.emptyLog.pipe(Effect.mapError(failed("erase"))),
    erase: (threadId, options) =>
      erasure.erase(threadId, options).pipe(Effect.mapError(failed("erase"))),
    alive: {
      read: readLifecycleMarker("alive").pipe(
        withSql,
        Effect.map((stored) => (Option.isSome(stored) ? Date.parse(stored.value) : null)),
        Effect.mapError(failed("read")),
      ),
      write: (atMs) =>
        writeLifecycleMarker("alive", iso(atMs)).pipe(withSql, Effect.mapError(failed("note"))),
    },
    bootId: `boot-${++serial}`,
  });
  viewers.onChange((change) => void temporaryThreads.observeView(change, nowMs));

  let observed = await runtime.runPromise(
    sql<{ readonly head: number | null }>`
      SELECT MAX(sequence) AS head FROM orchestration_events
    `.pipe(Effect.map((rows) => Number(rows[0]?.head ?? 0))),
  );
  /** Hands the runtime what was committed since, as its subscription would. */
  const observeNew = async () => {
    const rows = await runtime.runPromise(
      sql<{ sequence: number; type: string; streamId: string; kind: string; payload: string }>`
        SELECT sequence, event_type AS type, stream_id AS "streamId", aggregate_kind AS kind,
          payload_json AS payload
        FROM orchestration_events WHERE sequence > ${observed} ORDER BY sequence
      `,
    );
    for (const row of rows) {
      observed = Number(row.sequence);
      temporaryThreads.observe({
        type: row.type,
        aggregateKind: row.kind,
        aggregateId: row.streamId,
        payload: JSON.parse(row.payload),
      } as unknown as OrchestrationEvent);
    }
  };
  return {
    sql,
    viewers,
    run: <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(effect),
    dispatch: (command: OrchestrationCommand) => runtime.runPromise(engine.dispatch(command)),
    at: (atMs: number) => {
      nowMs = atMs;
    },
    /** Passes until nothing more is due now: what a pass records can make the next one due. */
    pass: async (atMs: number) => {
      nowMs = atMs;
      let nextMs: number | null = null;
      for (let count = 0; count < 4; count += 1) {
        await observeNew();
        nextMs = await runtime.runPromise(temporaryThreads.step(nowMs));
      }
      return nextMs;
    },
    thread: async (threadId: ThreadId) =>
      Option.getOrNull(await runtime.runPromise(snapshots.getThreadShellById(threadId))),
    stop: () => runtime.dispose(),
  };
}
type System = Awaited<ReturnType<typeof startSystem>>;

let directory: string;
let outside: Outside;
let system: System;
const restart = async () => {
  await system.stop();
  system = await startSystem(path.join(directory, "state.sqlite"), outside);
};

const createThread = (threadId: ThreadId, temporary?: TemporaryThreadRule) =>
  system.dispatch({
    type: "thread.create",
    commandId: id("create"),
    threadId,
    projectId: PROJECT,
    title: `About the ${SECRET}`,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: iso(START),
    ...(temporary === undefined ? {} : { temporary }),
  });

const session = (threadId: ThreadId, turn: string | null, atMs: number) =>
  system.dispatch({
    type: "thread.session.set",
    commandId: id("session"),
    threadId,
    session: {
      threadId,
      status: turn === null ? "ready" : "running",
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId: turn === null ? null : TurnId.make(turn),
      lastError: null,
      updatedAt: iso(atMs),
    },
    createdAt: iso(atMs),
  });

/** One question and its answer, `fromMs` to `toMs`; left running without `toMs`. */
const talk = async (threadId: ThreadId, fromMs: number, toMs: number | null) => {
  const turn = `turn-${threadId}-${++serial}`;
  await system.dispatch({
    type: "thread.turn.start",
    commandId: id("turn"),
    threadId,
    message: {
      messageId: MessageId.make(`question-${turn}`),
      role: "user",
      text: `Where does one buy a ${SECRET}?`,
      attachments: [],
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: iso(fromMs),
  });
  await session(threadId, turn, fromMs);
  if (toMs === null) return;
  await system.dispatch({
    type: "thread.message.assistant.delta",
    commandId: id("delta"),
    threadId,
    messageId: MessageId.make(`answer-${turn}`),
    delta: `A ${SECRET} is sold in every music shop.`,
    turnId: TurnId.make(turn),
    createdAt: iso(toMs),
  });
  await system.dispatch({
    type: "thread.message.assistant.complete",
    commandId: id("complete"),
    threadId,
    messageId: MessageId.make(`answer-${turn}`),
    turnId: TurnId.make(turn),
    createdAt: iso(toMs),
  });
  await session(threadId, null, toMs);
};

const setRule = (rule: TemporaryThreadRule | null) =>
  system.dispatch({ type: "thread.temporary.set", commandId: id("rule"), threadId: CHAT, rule });

/** Whether the secret is anywhere in the thread's rows: every table, every column. */
const secretsLeft = async () => {
  const found: string[] = [];
  const tables = await system.run(
    system.sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'projection_message_search%'
    `,
  );
  for (const { name } of tables) {
    const rows = await system.run(system.sql`SELECT * FROM ${system.sql(name)}`);
    if (JSON.stringify(rows).includes(SECRET)) found.push(name);
  }
  const searched = await system.run(
    system.sql`SELECT rowid FROM projection_message_search(${SECRET.slice(0, 3)})`,
  );
  if (searched.length > 0) found.push("projection_message_search");
  return found;
};

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-temporary-threads-"));
  outside = { deleted: [], failures: 0 };
  system = await startSystem(path.join(directory, "state.sqlite"), outside);
  await system.dispatch({
    type: "project.create",
    commandId: id("project"),
    projectId: PROJECT,
    title: "Project",
    workspaceRoot: directory,
    projectMetadataDir: ".ryco",
    createdAt: iso(START),
  });
});
afterEach(async () => {
  await system.stop();
  await fs.rm(directory, { recursive: true, force: true });
});

describe("a chat that goes after a while without activity", () => {
  it("counts from the last answer and is erased, while an ordinary thread stays", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 30 });
    await createThread(OTHER);
    await talk(CHAT, minutes(1), minutes(5));
    expect(await secretsLeft()).toContain("projection_thread_messages");
    await system.pass(minutes(34));
    expect(await system.thread(CHAT)).not.toBeNull();
    await system.pass(minutes(36));
    expect(await system.thread(CHAT)).toBeNull();
    expect(outside.deleted).toEqual(["codex-chat", "1 checkpoints", "logs chat"]);

    const ordinary = await system.thread(OTHER);
    expect(ordinary?.title).toContain(SECRET);
    expect(ordinary).not.toHaveProperty("temporary");
    await system.run(
      system.sql`DELETE FROM orchestration_events WHERE stream_id = ${OTHER}`.pipe(
        Effect.andThen(system.sql`DELETE FROM projection_threads WHERE thread_id = ${OTHER}`),
      ),
    );
    expect(await secretsLeft()).toEqual([]);
  });

  it("leaves no text in the database's files, its write-ahead log included", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 1 });
    // Its creation wakes the runtime, which has the database overwrite what goes from then on.
    await system.pass(0);
    await talk(CHAT, minutes(1), minutes(2));
    const holdsSecret = async () => {
      const files = ["state.sqlite", "state.sqlite-wal"];
      const contents = await Promise.all(
        files.map((file) => fs.readFile(path.join(directory, file))),
      );
      return contents.some((content) => content.includes(SECRET));
    };
    expect(await holdsSecret()).toBe(true);
    await system.pass(minutes(4));
    // The log is emptied a moment after the erasure.
    await system.pass(minutes(5));
    expect(await holdsSecret()).toBe(false);
  });

  it("keeps its usage totals and the deletion, which clients that were away read", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 1 });
    await talk(CHAT, minutes(1), minutes(2));
    await system.pass(minutes(5));
    const events = await system.run(
      system.sql<{ readonly type: string }>`
        SELECT event_type AS type FROM orchestration_events WHERE stream_id = ${CHAT}
      `,
    );
    expect(events.map((event) => event.type)).toEqual(["thread.deleted"]);
    const rollups = await system.run(
      system.sql`SELECT thread_id FROM statistics_usage_rollups WHERE thread_id = ${CHAT}`,
    );
    expect(rollups).toHaveLength(1);
  });

  it("goes at the first pass after a restart when its time came while the node was off", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 30 });
    await talk(CHAT, minutes(1), minutes(2));
    await restart();
    expect(await system.thread(CHAT)).not.toBeNull();
    await system.pass(minutes(600));
    expect(await system.thread(CHAT)).toBeNull();
    expect(await secretsLeft()).toEqual([]);
  });

  it("is never deleted while its agent works", async () => {
    await createThread(CHAT, { afterMinutes: 1, onClose: true, onSettle: true });
    await talk(CHAT, minutes(1), null);
    await system.pass(minutes(90));
    expect(await system.thread(CHAT)).not.toBeNull();
  });

  it("starts over with another rule, and stays for good once it is kept", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 5 });
    await talk(CHAT, minutes(-20), minutes(-10));
    await setRule({ ...NEVER, afterMinutes: 60 });
    await system.pass(minutes(30));
    expect(await system.thread(CHAT)).not.toBeNull();
    await setRule(null);
    await system.pass(minutes(10_000));
    expect((await system.thread(CHAT))?.temporary).toBeUndefined();
  });
});

describe("a chat that goes when it is closed", () => {
  const open = async () => void (await system.run(system.viewers.retain(CHAT)));
  const closesAt = async () => (await system.thread(CHAT))?.temporary?.closesAt;

  it("goes two minutes after the last client left it", async () => {
    await createThread(CHAT, { ...NEVER, onClose: true });
    await talk(CHAT, minutes(0), minutes(1));
    const laptop = await system.run(system.viewers.retain(CHAT));
    const phone = await system.run(system.viewers.retain(CHAT));
    system.at(minutes(2));
    await system.run(system.viewers.noteLeft(CHAT).pipe(Effect.andThen(laptop)));
    await system.pass(minutes(60));
    expect(await closesAt()).toBeUndefined();

    system.at(minutes(61));
    await system.run(system.viewers.noteLeft(CHAT).pipe(Effect.andThen(phone)));
    await system.pass(minutes(61) + 1_000);
    // A reload is no closing.
    expect(await closesAt()).toBeUndefined();
    await system.pass(minutes(61) + 5_000);
    expect(await closesAt()).toBe(iso(minutes(63)));
    await system.pass(minutes(62));
    expect(await system.thread(CHAT)).not.toBeNull();
    await system.pass(minutes(63));
    expect(await system.thread(CHAT)).toBeNull();
  });

  it("stays when a client opens it again in time", async () => {
    await createThread(CHAT, { ...NEVER, onClose: true });
    const release = await system.run(system.viewers.retain(CHAT));
    system.at(minutes(1));
    await system.run(system.viewers.noteLeft(CHAT).pipe(Effect.andThen(release)));
    await system.pass(minutes(2));
    expect(await closesAt()).toBe(iso(minutes(3)));
    system.at(minutes(2.5));
    await open();
    await system.pass(minutes(2.5));
    expect(await closesAt()).toBeUndefined();
    await system.pass(minutes(600));
    expect(await system.thread(CHAT)).not.toBeNull();
  });

  it("gives an app that only vanished ten minutes to come back", async () => {
    await createThread(CHAT, { ...NEVER, onClose: true });
    const release = await system.run(system.viewers.retain(CHAT));
    system.at(minutes(1));
    await system.run(release);
    await system.pass(minutes(2));
    expect(await closesAt()).toBe(iso(minutes(11)));
  });

  it("lets the work end first, then leaves its answer ten minutes", async () => {
    await createThread(CHAT, { ...NEVER, onClose: true });
    const release = await system.run(system.viewers.retain(CHAT));
    await talk(CHAT, minutes(0), null);
    system.at(minutes(1));
    await system.run(system.viewers.noteLeft(CHAT).pipe(Effect.andThen(release)));
    await system.pass(minutes(30));
    expect(await closesAt()).toBeUndefined();
    await session(CHAT, null, minutes(31));
    await system.pass(minutes(31));
    expect(await closesAt()).toBe(iso(minutes(41)));
    await system.pass(minutes(42));
    expect(await system.thread(CHAT)).toBeNull();
  });

  it("counts from when a crashed node was last alive", async () => {
    await createThread(CHAT, { ...NEVER, onClose: true });
    await talk(CHAT, minutes(0), minutes(1));
    await open();
    await system.pass(minutes(5));
    await restart();
    await system.pass(minutes(8));
    expect(await closesAt()).toBe(iso(minutes(15)));
    // The app is back before that.
    await open();
    await system.pass(minutes(9));
    expect(await closesAt()).toBeUndefined();
    await restart();
    await system.pass(minutes(500));
    expect(await system.thread(CHAT)).toBeNull();
  });

  it("starts from the rule when a chat nobody has open gets it", async () => {
    await createThread(CHAT, NEVER);
    const release = await system.run(system.viewers.retain(CHAT));
    system.at(minutes(-60));
    await system.run(system.viewers.noteLeft(CHAT).pipe(Effect.andThen(release)));
    await setRule({ ...NEVER, onClose: true });
    await system.pass(minutes(1));
    expect(Date.parse((await closesAt())!)).toBeGreaterThan(minutes(1));
  });
});

describe("a chat that goes when it is settled", () => {
  it("can be taken back for a moment", async () => {
    await createThread(CHAT, { ...NEVER, onSettle: true });
    await talk(CHAT, minutes(-5), minutes(-4));
    const settle = () =>
      system.dispatch({
        type: "thread.settle",
        commandId: id("settle"),
        threadId: CHAT,
      });
    await settle();
    await system.pass(Date.now());
    expect(await system.thread(CHAT)).not.toBeNull();
    await system.dispatch({
      type: "thread.unsettle",
      commandId: id("unsettle"),
      threadId: CHAT,
      reason: "user",
    });
    await system.pass(Date.now() + 60_000);
    expect(await system.thread(CHAT)).not.toBeNull();
    await settle();
    await system.pass(Date.now() + 60_000);
    expect(await system.thread(CHAT)).toBeNull();
  });
});

describe("what belongs to a deleted chat", () => {
  const CHILD = ThreadId.make("child");

  it("goes with it: the threads its agent started", async () => {
    await createThread(CHAT, { ...NEVER, afterMinutes: 1 });
    await system.dispatch({
      type: "thread.delegated.create",
      commandId: id("delegate"),
      threadId: CHILD,
      parentThreadId: CHAT,
      projectId: PROJECT,
      title: `Look for a ${SECRET}`,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: iso(START),
    });
    await system.pass(minutes(3));
    await system.pass(minutes(4));
    expect(await system.thread(CHAT)).toBeNull();
    expect(await system.thread(CHILD)).toBeNull();
    expect(await secretsLeft()).toEqual([]);
  });

  it("is erased after a deletion by hand too, once its undo is over", async () => {
    await createThread(CHAT, NEVER);
    await talk(CHAT, minutes(0), minutes(1));
    await system.dispatch({ type: "thread.trash", commandId: id("trash"), threadId: CHAT });
    await system.pass(minutes(2));
    expect(await secretsLeft()).toContain("projection_thread_messages");
    await system.dispatch({ type: "thread.delete", commandId: id("delete"), threadId: CHAT });
    await system.pass(minutes(3));
    expect(await secretsLeft()).toEqual([]);
  });

  it("is erased again after a refusal, and after a restart", async () => {
    outside.failures = 1;
    await createThread(CHAT, { ...NEVER, afterMinutes: 1 });
    await talk(CHAT, minutes(0), minutes(1));
    outside.failures = 100;
    await system.pass(minutes(3));
    expect(await system.thread(CHAT)).toBeNull();
    outside.failures = 0;
    await restart();
    await system.pass(minutes(4));
    expect(outside.deleted).toContain("codex-chat");
    expect(await secretsLeft()).toEqual([]);
  });
});
