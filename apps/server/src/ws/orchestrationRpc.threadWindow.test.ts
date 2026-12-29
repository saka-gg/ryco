import {
  CheckpointRef,
  EventId,
  MessageId,
  TurnId,
  type OrchestrationCheckpointSummary,
  ORCHESTRATION_WS_METHODS,
  ThreadId,
  type OrchestrationGetThreadHistoryPageInput,
  type OrchestrationGetThreadWindowInput,
  type OrchestrationThreadHistoryPage,
  type OrchestrationSubscribeThreadWindowInput,
  type OrchestrationThreadHistoryRecoveryMode,
  type OrchestrationThreadWindowSnapshot,
} from "@ryco/contracts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option, Stream } from "effect";
import { expect } from "vite-plus/test";

import {
  decodeThreadHistoryCursor,
  encodeThreadHistoryCursor,
} from "../orchestration/threadHistoryCursor.ts";
import type { WsRpcContext } from "./context.ts";
import { THREAD_WINDOW_MAX_ENCODED_BYTES } from "./context/constants.ts";
import { makeOrchestrationHandlers, withCheckpointFileSummaries } from "./orchestrationRpc.ts";
import { fitThreadWindowToByteBudget } from "./threadWindowByteBudget.ts";

const limits = { messages: 50, proposedPlans: 10, activities: 50, checkpoints: 10 };

const timestamp = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();

type WindowOptions = {
  readonly messages?: number;
  readonly activities?: number;
  readonly textBytes?: number;
  readonly checkpoint?: boolean;
};

const makeWindow = (threadId: ThreadId, options: WindowOptions = {}) => {
  const messages = Array.from({ length: options.messages ?? 1 }, (_, index) => ({
    id: MessageId.make(`${threadId}-message-${index}`),
    role: "assistant",
    text: "m".repeat(options.textBytes ?? 16),
    turnId: null,
    streaming: false,
    createdAt: timestamp(index * 2),
    updatedAt: timestamp(index * 2),
  }));
  const activities: Array<Record<string, unknown>> = Array.from(
    { length: options.activities ?? 0 },
    (_, index) => ({
      id: EventId.make(`${threadId}-activity-${index}`),
      tone: "info",
      kind: "tool.completed",
      summary: "activity",
      payload: { output: "a".repeat(options.textBytes ?? 16) },
      turnId: null,
      sequence: index,
      createdAt: timestamp(index * 2 + 1),
    }),
  );
  if (options.checkpoint) {
    activities.push({
      id: EventId.make("~background-work:checkpoint"),
      tone: "info",
      kind: "background-work.checkpoint",
      summary: "Retained background work",
      payload: { version: 1 },
      turnId: null,
      createdAt: timestamp(1_000),
    });
  }
  const cursorOf = (collection: "messages" | "activities", index: number) =>
    collection === "messages"
      ? encodeThreadHistoryCursor({
          threadId,
          collection,
          order: { createdAt: messages[index]!.createdAt, id: messages[index]!.id },
        })
      : encodeThreadHistoryCursor({
          threadId,
          collection,
          order: {
            sequence: index,
            createdAt: activities[index]!.createdAt as string,
            id: activities[index]!.id as string,
          },
        });
  const pageInfo = (collection: "messages" | "activities", count: number) => ({
    oldestCursor: count === 0 ? null : cursorOf(collection, 0),
    newestCursor: count === 0 ? null : cursorOf(collection, count - 1),
    hasMoreBefore: false,
  });
  const empty = { oldestCursor: null, newestCursor: null, hasMoreBefore: false };
  return {
    snapshotSequence: 1,
    thread: { id: threadId, messages, activities, proposedPlans: [], checkpoints: [] },
    history: {
      messages: pageInfo("messages", messages.length),
      proposedPlans: empty,
      activities: pageInfo("activities", options.activities ?? 0),
      checkpoints: empty,
    },
  } as unknown as OrchestrationThreadWindowSnapshot;
};

const makeHandlers = (
  getThreadWindow: (input: OrchestrationGetThreadWindowInput) => Effect.Effect<unknown>,
  getThreadHistoryPage?: (input: OrchestrationGetThreadHistoryPageInput) => Effect.Effect<unknown>,
) => {
  const ctx = {
    projectionSnapshotQuery: { getThreadWindow, getThreadHistoryPage },
    providerRuntimeIngestion: Option.none(),
    threadViewers: Option.none(),
    recordThreadSnapshotDurationMs: () => Effect.void,
    makeReplayableThreadStream: (snapshot: Effect.Effect<unknown>) =>
      Stream.unwrap(
        snapshot.pipe(Effect.map((loaded) => Stream.make({ kind: "snapshot", loaded }))),
      ),
  } as unknown as WsRpcContext;
  const handlers = makeOrchestrationHandlers(ctx);
  return {
    setMode: handlers[ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery],
    subscribe: handlers[ORCHESTRATION_WS_METHODS.subscribeThreadWindow] as unknown as (
      input: OrchestrationSubscribeThreadWindowInput,
    ) => Stream.Stream<{
      readonly kind: "snapshot";
      readonly loaded: OrchestrationThreadWindowSnapshot;
    }>,
    getWindow: handlers[ORCHESTRATION_WS_METHODS.getThreadWindow] as unknown as (
      input: OrchestrationGetThreadWindowInput,
    ) => Effect.Effect<OrchestrationThreadWindowSnapshot>,
    getHistoryPage: handlers[ORCHESTRATION_WS_METHODS.getThreadHistoryPage],
  };
};

const subscribeInput = (
  id: string,
  historyRecovery: OrchestrationThreadHistoryRecoveryMode | undefined,
): OrchestrationSubscribeThreadWindowInput => ({
  threadId: ThreadId.make(id),
  limits,
  resumeFromSequence: undefined,
  ...(historyRecovery === undefined ? {} : { historyRecovery }),
});

const waitFor = (label: string, predicate: () => boolean) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 500; turn += 1) {
      if (predicate()) return;
      yield* Effect.yieldNow;
    }
    throw new Error(`timed out waiting for ${label}`);
  });

/** A window query whose loads stay open until their thread's gate is released. */
const makeGatedQuery = (threadIds: ReadonlyArray<string>) => {
  const gates = new Map(threadIds.map((id) => [id, Deferred.makeUnsafe<void>()] as const));
  const started: Array<string> = [];
  let inFlight = 0;
  let passiveInFlight = 0;
  let maxPassiveInFlight = 0;
  const query = (input: OrchestrationGetThreadWindowInput) =>
    Effect.gen(function* () {
      const id = String(input.threadId);
      const passive = id.startsWith("passive");
      started.push(id);
      inFlight += 1;
      if (passive) {
        passiveInFlight += 1;
        maxPassiveInFlight = Math.max(maxPassiveInFlight, passiveInFlight);
      }
      yield* Deferred.await(gates.get(id)!).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlight -= 1;
            if (passive) passiveInFlight -= 1;
          }),
        ),
      );
      return makeWindow(input.threadId);
    });
  return {
    query,
    started,
    release: (id: string) => Deferred.succeed(gates.get(id)!, undefined),
    inFlight: () => inFlight,
    maxPassiveInFlight: () => maxPassiveInFlight,
  };
};

const runFirstSnapshot = (
  subscribe: ReturnType<typeof makeHandlers>["subscribe"],
  input: OrchestrationSubscribeThreadWindowInput,
  completed: Array<string>,
) =>
  subscribe(input).pipe(
    Stream.runHead,
    Effect.tap(() => Effect.sync(() => completed.push(input.threadId))),
    Effect.forkChild,
  );

it.effect("loads an active window ahead of queued passive windows", () =>
  Effect.gen(function* () {
    const passiveIds = ["passive-1", "passive-2", "passive-3", "passive-4", "passive-5"];
    const gated = makeGatedQuery([...passiveIds, "active-1"]);
    const { subscribe } = makeHandlers(gated.query);
    const completed: Array<string> = [];

    const passiveFibers = [];
    for (const id of passiveIds) {
      passiveFibers.push(
        yield* runFirstSnapshot(subscribe, subscribeInput(id, "passive"), completed),
      );
    }
    yield* waitFor("two passive loads", () => gated.started.length === 2);
    yield* Effect.yieldNow;
    expect(gated.started).toEqual(["passive-1", "passive-2"]);

    // The routed thread's window starts at once even though both passive slots
    // are taken and three more passive requests are queued.
    const activeFiber = yield* runFirstSnapshot(
      subscribe,
      subscribeInput("active-1", undefined),
      completed,
    );
    yield* waitFor("active load", () => gated.started.includes("active-1"));
    expect(gated.started).toEqual(["passive-1", "passive-2", "active-1"]);

    yield* gated.release("active-1");
    yield* Fiber.join(activeFiber);
    expect(completed).toEqual(["active-1"]);

    // Queued passive loads wait for the active one, then take freed slots in
    // arrival order, never more than two at a time.
    yield* gated.release("passive-1");
    yield* waitFor("third passive load", () => gated.started.includes("passive-3"));
    expect(gated.started.slice(3)).toEqual(["passive-3"]);
    for (const id of passiveIds) yield* gated.release(id);
    for (const fiber of passiveFibers) yield* Fiber.join(fiber);

    expect(gated.started).toEqual([
      "passive-1",
      "passive-2",
      "active-1",
      "passive-3",
      "passive-4",
      "passive-5",
    ]);
    expect(completed[0]).toBe("active-1");
    expect([...completed].toSorted()).toEqual(["active-1", ...passiveIds]);
    expect(gated.maxPassiveInFlight()).toBe(2);
    expect(gated.inFlight()).toBe(0);
  }),
);

it.effect("holds queued passive loads back while an active load runs", () =>
  Effect.gen(function* () {
    const gated = makeGatedQuery(["passive-1", "passive-2", "passive-3", "active-1"]);
    const { subscribe } = makeHandlers(gated.query);
    const completed: Array<string> = [];

    const first = yield* runFirstSnapshot(
      subscribe,
      subscribeInput("passive-1", "passive"),
      completed,
    );
    yield* waitFor("first passive load", () => gated.started.length === 1);
    const active = yield* runFirstSnapshot(
      subscribe,
      subscribeInput("active-1", "active"),
      completed,
    );
    yield* waitFor("active load", () => gated.started.length === 2);

    // A free passive slot does not start a passive load while the active one runs.
    const later = [
      yield* runFirstSnapshot(subscribe, subscribeInput("passive-2", "passive"), completed),
      yield* runFirstSnapshot(subscribe, subscribeInput("passive-3", "passive"), completed),
    ];
    for (let turn = 0; turn < 20; turn += 1) yield* Effect.yieldNow;
    expect(gated.started).toEqual(["passive-1", "active-1"]);

    yield* gated.release("active-1");
    yield* Fiber.join(active);
    yield* waitFor("held passive load", () => gated.started.length === 3);
    expect(gated.started.slice(2)).toEqual(["passive-2"]);

    yield* gated.release("passive-1");
    yield* waitFor("last passive load", () => gated.started.length === 4);
    expect(gated.started.slice(3)).toEqual(["passive-3"]);

    for (const id of ["passive-2", "passive-3"]) yield* gated.release(id);
    for (const fiber of [first, ...later]) yield* Fiber.join(fiber);
  }),
);

it.effect("frees a passive slot when a queued passive subscription goes away", () =>
  Effect.gen(function* () {
    const gated = makeGatedQuery(["passive-1", "passive-2", "passive-3", "passive-4"]);
    const { subscribe } = makeHandlers(gated.query);
    const completed: Array<string> = [];

    const fibers = [];
    for (const id of ["passive-1", "passive-2", "passive-3", "passive-4"]) {
      fibers.push(yield* runFirstSnapshot(subscribe, subscribeInput(id, "passive"), completed));
    }
    yield* waitFor("two passive loads", () => gated.started.length === 2);

    // passive-3 is still queued when its subscription ends.
    yield* Fiber.interrupt(fibers[2]!);
    yield* gated.release("passive-1");
    yield* waitFor("passive-4 load", () => gated.started.includes("passive-4"));
    expect(gated.started).toEqual(["passive-1", "passive-2", "passive-4"]);

    yield* gated.release("passive-2");
    yield* gated.release("passive-4");
    yield* Fiber.join(fibers[0]!);
    yield* Fiber.join(fibers[1]!);
    yield* Fiber.join(fibers[3]!);
    expect(gated.maxPassiveInFlight()).toBe(2);
  }),
);

it.effect(
  "opening a queued prewarm starts that same window without waiting for passive slots",
  () =>
    Effect.gen(function* () {
      const gated = makeGatedQuery(["passive-1", "passive-2", "passive-3", "selected"]);
      const { subscribe, setMode } = makeHandlers(gated.query);
      const completed: Array<string> = [];
      const fibers = [];
      for (const id of ["passive-1", "passive-2", "passive-3", "selected"]) {
        fibers.push(yield* runFirstSnapshot(subscribe, subscribeInput(id, "passive"), completed));
      }
      yield* waitFor("two passive loads", () => gated.started.length === 2);
      const activate = setMode({ threadId: ThreadId.make("selected"), mode: "active" });
      yield* activate;
      yield* activate;
      yield* waitFor("selected window", () => gated.started.includes("selected"));
      yield* gated.release("passive-1");
      yield* Fiber.join(fibers[0]!);
      expect(gated.started).toEqual(["passive-1", "passive-2", "selected"]);

      yield* gated.release("selected");
      yield* waitFor("third passive load", () => gated.started.includes("passive-3"));
      yield* gated.release("passive-2");
      yield* gated.release("passive-3");
      for (const fiber of fibers) yield* Fiber.join(fiber);
      expect(gated.started).toEqual(["passive-1", "passive-2", "selected", "passive-3"]);
      expect(completed.toSorted()).toEqual(gated.started.toSorted());
    }),
);

it.effect("clamps an oversized window under the byte budget and keeps the newest message", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("oversized-thread");
    const oversized = makeWindow(threadId, {
      messages: 40,
      activities: 40,
      textBytes: 60_000,
      checkpoint: true,
    });
    expect(Buffer.byteLength(JSON.stringify(oversized))).toBeGreaterThan(
      THREAD_WINDOW_MAX_ENCODED_BYTES,
    );
    const { subscribe, getWindow } = makeHandlers(() => Effect.succeed(oversized));

    const viaGet = yield* getWindow({ threadId, limits });
    const viaSubscription = yield* subscribe(subscribeInput(threadId, "active")).pipe(
      Stream.runHead,
      Effect.map((head) => (Option.isSome(head) ? head.value.loaded : undefined)),
    );

    for (const window of [viaGet, viaSubscription]) {
      expect(window).toBeDefined();
      expect(Buffer.byteLength(JSON.stringify(window))).toBeLessThanOrEqual(
        THREAD_WINDOW_MAX_ENCODED_BYTES,
      );
      const { messages, activities } = window!.thread;
      expect(messages.at(-1)?.id).toBe(oversized.thread.messages.at(-1)?.id);
      expect(messages.length).toBeLessThan(oversized.thread.messages.length);
      expect(window!.history.messages.hasMoreBefore).toBe(true);
      expect(window!.history.activities.hasMoreBefore).toBe(true);
      expect(window!.history.messages.newestCursor).toBe(oversized.history.messages.newestCursor);
      expect(activities.at(-1)?.kind).toBe("background-work.checkpoint");
    }
  }),
);

it.effect("leaves a window within the budget untouched", () =>
  Effect.gen(function* () {
    const window = makeWindow(ThreadId.make("small-thread"), {
      messages: 5,
      activities: 5,
      checkpoint: true,
    });
    const { getWindow } = makeHandlers(() => Effect.succeed(window));
    expect(yield* getWindow({ threadId: window.thread.id, limits })).toBe(window);
  }),
);

it("trims equal-time ordinary work in storage order, not locale display order", () => {
  const threadId = ThreadId.make("storage-order-thread");
  const window = makeWindow(threadId, { messages: 0, activities: 2, textBytes: 1_000 });
  const createdAt = timestamp(1);
  const { sequence: _a, ...first } = window.thread.activities[0]!;
  const { sequence: _z, ...second } = window.thread.activities[1]!;
  const lower = { ...first, id: EventId.make("ordinary-a"), createdAt };
  const upper = { ...second, id: EventId.make("ordinary-Z"), createdAt };
  const orderFor = (id: EventId) =>
    encodeThreadHistoryCursor({
      threadId,
      collection: "activities",
      order: { id, createdAt, sequence: null, other: null },
    });
  const input: OrchestrationThreadWindowSnapshot = {
    ...window,
    // This is the locale display order; the durable order is Z, then a.
    thread: { ...window.thread, activities: [lower, upper] },
    history: {
      ...window.history,
      activities: {
        oldestCursor: orderFor(upper.id),
        newestCursor: orderFor(lower.id),
        hasMoreBefore: false,
      },
    },
  };
  const budget = Buffer.byteLength(JSON.stringify(input)) - 500;
  const fitted = fitThreadWindowToByteBudget(input, budget);
  expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(budget);
  expect(fitted.thread.activities).toEqual([lower]);
  expect(
    decodeThreadHistoryCursor(fitted.history.activities.oldestCursor!, {
      threadId,
      collection: "activities",
    }),
  ).toEqual({ ok: true, order: { id: lower.id, createdAt, sequence: null, other: null } });
  expect(fitted.history.activities.hasMoreBefore).toBe(true);
});

it("drops the oldest items across messages and activities and repoints the cursors", () => {
  const threadId = ThreadId.make("trimmed-thread");
  const window = makeWindow(threadId, { messages: 10, activities: 10, textBytes: 1_000 });
  const budget = Math.floor(Buffer.byteLength(JSON.stringify(window)) / 2);

  const fitted = fitThreadWindowToByteBudget(window, budget);

  expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(budget);
  const { messages, activities } = fitted.thread;
  // What stays is a suffix of each collection and of the interleaved timeline.
  expect(messages).toEqual(window.thread.messages.slice(-messages.length));
  expect(activities).toEqual(window.thread.activities.slice(-activities.length));
  expect(messages.length + activities.length).toBeLessThan(20);
  const oldestKept = [messages[0]!.createdAt, activities[0]!.createdAt].toSorted()[0]!;
  const newestDropped = [
    ...window.thread.messages.slice(0, -messages.length),
    ...window.thread.activities.slice(0, -activities.length),
  ]
    .map((item) => item.createdAt)
    .toSorted()
    .at(-1)!;
  expect(newestDropped < oldestKept).toBe(true);

  expect(
    decodeThreadHistoryCursor(fitted.history.messages.oldestCursor!, {
      threadId,
      collection: "messages",
    }),
  ).toEqual({
    ok: true,
    order: { createdAt: messages[0]!.createdAt, id: messages[0]!.id },
  });
  expect(
    decodeThreadHistoryCursor(fitted.history.activities.oldestCursor!, {
      threadId,
      collection: "activities",
    }),
  ).toEqual({
    ok: true,
    order: {
      sequence: activities[0]!.sequence,
      createdAt: activities[0]!.createdAt,
      id: activities[0]!.id,
    },
  });
  expect(fitted.history.messages.hasMoreBefore).toBe(true);
  expect(fitted.history.activities.hasMoreBefore).toBe(true);
});

it("trims the oldest work and requests alike, and never an open request", () => {
  const threadId = ThreadId.make("trimmed-requests-thread");
  const window = makeWindow(threadId, { messages: 1, activities: 24, textBytes: 1_000 });
  // As a window orders them: work without a sequence first, then every request.
  const rows = window.thread.activities.map((activity, index) => {
    if (index % 2 === 0) {
      const { sequence: _, ...work } = activity;
      return work;
    }
    return {
      ...activity,
      kind: index === 1 ? "approval.requested" : "approval.resolved",
      payload: { ...(activity.payload as object), requestId: `request-${index}` },
    };
  });
  const activities = [
    ...rows.filter((row) => !("sequence" in row)),
    ...rows.filter((row) => "sequence" in row),
  ];
  const withRequests = {
    ...window,
    thread: { ...window.thread, activities },
  } as OrchestrationThreadWindowSnapshot;
  const budget = Math.floor(Buffer.byteLength(JSON.stringify(withRequests)) / 2);

  const fitted = fitThreadWindowToByteBudget(withRequests, budget);

  const open = rows[1]!.id;
  const kept = fitted.thread.activities.map((activity) => activity.id);
  expect(kept).toContain(open);
  // Besides the open request, the newest rows by time stay, in display order.
  const newest = new Set<string>(rows.slice(-(kept.length - 1)).map((row) => row.id));
  expect(kept).toEqual(
    activities.map((row) => row.id).filter((id) => id === open || newest.has(id)),
  );
  const cursor = decodeThreadHistoryCursor(fitted.history.activities.oldestCursor!, {
    threadId,
    collection: "activities",
  });
  const oldest = (sequenced: boolean) =>
    rows.find((row) => newest.has(row.id) && "sequence" in row === sequenced)!;
  const position = (row: (typeof rows)[number]) => ({
    sequence: "sequence" in row ? row.sequence : null,
    createdAt: row.createdAt,
    id: row.id,
  });
  expect(cursor).toEqual({
    ok: true,
    order: { ...position(oldest(false)), other: position(oldest(true)) },
  });
});

it("opens a window whose newest message alone exceeds the budget", () => {
  const window = makeWindow(ThreadId.make("huge-thread"), {
    messages: 3,
    activities: 2,
    textBytes: 10_000,
  });

  const fitted = fitThreadWindowToByteBudget(window, 100);

  expect(fitted.thread.messages.map((message) => message.id)).toEqual([
    window.thread.messages.at(-1)!.id,
  ]);
  expect(fitted.thread.activities).toHaveLength(1);
  expect(fitted.history.messages.hasMoreBefore).toBe(true);
});

// #1371: checkpoint file lists in the first window.
const checkpointFiles = (turn: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    path: `packages/workspace-feature-${turn}/src/components/shared/module-${index}/ComponentImplementation${index}.tsx`,
    kind: "modified",
    additions: 12 + (index % 7),
    deletions: index % 5,
  }));

const withCheckpoints = (
  window: OrchestrationThreadWindowSnapshot,
  checkpoints: ReadonlyArray<{ readonly files: number }>,
): OrchestrationThreadWindowSnapshot => {
  const threadId = window.thread.id;
  const rows: Array<OrchestrationCheckpointSummary> = checkpoints.map((checkpoint, index) => ({
    turnId: TurnId.make(`${threadId}-turn-${index + 1}`),
    checkpointTurnCount: index + 1,
    checkpointRef: CheckpointRef.make(`refs/ryco/checkpoints/${threadId}/turn/${index + 1}`),
    status: "ready",
    files: checkpointFiles(index + 1, checkpoint.files),
    assistantMessageId: null,
    completedAt: timestamp(100 + index),
  }));
  const cursorOf = (row: OrchestrationCheckpointSummary) =>
    encodeThreadHistoryCursor({
      threadId,
      collection: "checkpoints",
      order: { checkpointTurnCount: row.checkpointTurnCount, id: row.turnId },
    });
  const oldest = rows[0];
  const newest = rows.at(-1);
  return {
    ...window,
    thread: { ...window.thread, checkpoints: rows },
    history: {
      ...window.history,
      checkpoints: {
        oldestCursor: oldest === undefined ? null : cursorOf(oldest),
        newestCursor: newest === undefined ? null : cursorOf(newest),
        hasMoreBefore: false,
      },
    },
  };
};

const windowBytes = (window: unknown) => Buffer.byteLength(JSON.stringify(window));

const checkpointLimits = { ...limits, checkpoints: 30 };

it.effect("keeps a window with 30 checkpoints of 1,000 files each under the byte budget", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("many-checkpoints");
    const window = withCheckpoints(
      makeWindow(threadId, { messages: 1 }),
      Array.from({ length: 30 }, () => ({ files: 1_000 })),
    );
    const sourceBytes = windowBytes(window);
    expect(sourceBytes).toBeGreaterThan(THREAD_WINDOW_MAX_ENCODED_BYTES);
    const { getWindow } = makeHandlers(() => Effect.succeed(window));

    // An older caller (full details): the oldest checkpoints page out, the rest keep every file.
    const full = yield* getWindow({ threadId, limits: checkpointLimits });
    const fullBytes = windowBytes(full);
    expect(fullBytes).toBeLessThanOrEqual(THREAD_WINDOW_MAX_ENCODED_BYTES);
    expect(full.thread.messages).toEqual(window.thread.messages);
    expect(full.thread.checkpoints.length).toBeGreaterThan(0);
    expect(full.thread.checkpoints.length).toBeLessThan(30);
    expect(full.thread.checkpoints).toEqual(
      window.thread.checkpoints.slice(-full.thread.checkpoints.length),
    );
    expect(full.history.checkpoints.hasMoreBefore).toBe(true);
    expect(
      decodeThreadHistoryCursor(full.history.checkpoints.oldestCursor!, {
        threadId,
        collection: "checkpoints",
      }),
    ).toEqual({
      ok: true,
      order: {
        checkpointTurnCount: full.thread.checkpoints[0]!.checkpointTurnCount,
        id: full.thread.checkpoints[0]!.turnId,
      },
    });

    // A summary caller: every checkpoint, each with its count and no file list.
    const summary = yield* getWindow({
      threadId,
      limits: checkpointLimits,
      checkpointFiles: "summary",
    });
    const summaryBytes = windowBytes(summary);
    expect(summary.thread.checkpoints.map((checkpoint) => checkpoint.turnId)).toEqual(
      window.thread.checkpoints.map((checkpoint) => checkpoint.turnId),
    );
    for (const checkpoint of summary.thread.checkpoints) {
      expect(checkpoint.files).toEqual([]);
      expect(checkpoint.filesDeferred).toEqual({ fileCount: 1_000 });
      expect(checkpoint.status).toBe("ready");
    }
    expect(summary.history.checkpoints).toEqual(window.history.checkpoints);
    expect(summaryBytes).toBeLessThan(32 * 1024);
  }),
);

it.effect("opens a window whose one checkpoint list alone exceeds the byte budget", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("one-huge-checkpoint");
    const window = withCheckpoints(makeWindow(threadId, { messages: 1 }), [{ files: 25_000 }]);
    const sourceBytes = windowBytes(window);
    expect(sourceBytes).toBeGreaterThan(THREAD_WINDOW_MAX_ENCODED_BYTES);
    const { getWindow } = makeHandlers(() => Effect.succeed(window));

    // An older caller keeps the newest checkpoint's whole list, as before: dropping it would
    // leave it out of reach of pagination and end its Review range a turn early.
    const full = yield* getWindow({ threadId, limits: checkpointLimits });
    expect(full.thread.checkpoints).toEqual(window.thread.checkpoints);

    const summary = yield* getWindow({
      threadId,
      limits: checkpointLimits,
      checkpointFiles: "summary",
    });
    const summaryBytes = windowBytes(summary);
    expect(summary.thread.checkpoints).toHaveLength(1);
    expect(summary.thread.checkpoints[0]!.filesDeferred).toEqual({ fileCount: 25_000 });
    expect(summaryBytes).toBeLessThan(4 * 1024);
  }),
);

it.effect("sends checkpoint history pages as summaries only to a client that asked", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("checkpoint-pages");
    const window = withCheckpoints(
      makeWindow(threadId, { messages: 1 }),
      Array.from({ length: 3 }, () => ({ files: 400 })),
    );
    const cursor = window.history.checkpoints.newestCursor!;
    const page: OrchestrationThreadHistoryPage = {
      collection: "checkpoints",
      snapshotSequence: 1,
      items: window.thread.checkpoints,
      page: window.history.checkpoints,
    };
    const { getHistoryPage } = makeHandlers(
      () => Effect.succeed(window),
      () => Effect.succeed(page),
    );
    const request = {
      threadId,
      collection: "checkpoints",
      mode: { kind: "before", cursor },
      limit: 3,
    } as const;

    const full = yield* getHistoryPage(request);
    expect(full).toEqual(page);

    const summary = yield* getHistoryPage({ ...request, checkpointFiles: "summary" });
    if (summary.collection !== "checkpoints") throw new Error("expected a checkpoint page");
    expect(summary.page).toEqual(page.page);
    expect(
      summary.items.map(({ turnId, checkpointTurnCount, status, files }) => ({
        turnId,
        checkpointTurnCount,
        status,
        files,
      })),
    ).toEqual(
      window.thread.checkpoints.map(({ turnId, checkpointTurnCount, status }) => ({
        turnId,
        checkpointTurnCount,
        status,
        files: [],
      })),
    );
    expect(summary.items.map((item) => item.filesDeferred)).toEqual([
      { fileCount: 400 },
      { fileCount: 400 },
      { fileCount: 400 },
    ]);
  }),
);

it.effect("does not share one in-flight window between full and summary callers", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("shared-modes");
    const window = withCheckpoints(makeWindow(threadId, { messages: 1 }), [{ files: 3 }]);
    const gate = yield* Deferred.make<void>();
    let reads = 0;
    const { getWindow } = makeHandlers(() =>
      Effect.sync(() => {
        reads += 1;
      }).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(window)),
    );
    const fullFiber = yield* getWindow({ threadId, limits: checkpointLimits }).pipe(
      Effect.forkChild,
    );
    const summaryFiber = yield* getWindow({
      threadId,
      limits: checkpointLimits,
      checkpointFiles: "summary",
    }).pipe(Effect.forkChild);
    yield* waitFor("both reads", () => reads === 2);
    yield* Deferred.succeed(gate, undefined);
    const full = yield* Fiber.join(fullFiber);
    const summary = yield* Fiber.join(summaryFiber);
    expect(full.thread.checkpoints[0]!.files).toHaveLength(3);
    expect(full.thread.checkpoints[0]!.filesDeferred).toBeUndefined();
    expect(summary.thread.checkpoints[0]!.files).toEqual([]);
    expect(summary.thread.checkpoints[0]!.filesDeferred).toEqual({ fileCount: 3 });
  }),
);

it("counts only the files a client shows, so a deferred zero is a true zero", () => {
  const window = withCheckpoints(makeWindow(ThreadId.make("zero-files")), [{ files: 0 }]);
  const base = window.thread.checkpoints[0]!;
  const summarized = withCheckpointFileSummaries({
    ...window,
    thread: {
      ...window.thread,
      checkpoints: [
        {
          ...base,
          files: [
            { path: "mode-only.sh", kind: "modified", additions: 0, deletions: 0 },
            { path: "added.ts", kind: "added", additions: 0, deletions: 0 },
          ],
        },
        { ...base, turnId: TurnId.make("empty-turn"), checkpointTurnCount: 2 },
      ],
    },
  });
  expect(summarized.thread.checkpoints.map((checkpoint) => checkpoint.filesDeferred)).toEqual([
    { fileCount: 1 },
    { fileCount: 0 },
  ]);
});
