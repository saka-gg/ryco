import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ApprovalRequestId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  RuntimeSessionId,
  MessageId,
  ThreadId,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import { parsePiResumeCursor } from "../pi/piSession.ts";
import { recordProviderRuntimeEvents } from "../../test/ProviderRuntimeEventLog.ts";
import { makePiAdapter } from "./PiAdapter.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockPath = path.join(__dirname, "../../../scripts/pi-rpc-mock.ts");
const INSTANCE = ProviderInstanceId.make("pi");

interface MockPi {
  readonly binaryPath: string;
  readonly logPath: string;
  readonly sessionDir: string;
}

async function makeMockPi(env: Record<string, string> = {}): Promise<MockPi> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-mock-"));
  const logPath = path.join(dir, "commands.jsonl");
  const sessionDir = path.join(dir, "sessions");
  const exports = Object.entries({
    RYCO_PI_MOCK_LOG: logPath,
    RYCO_PI_MOCK_SESSION_DIR: sessionDir,
    ...env,
  })
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  const binaryPath = path.join(dir, "pi");
  await writeFile(
    binaryPath,
    `#!/bin/sh\n${exports}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(mockPath)} "$@"\n`,
    "utf8",
  );
  await chmod(binaryPath, 0o755);
  return { binaryPath, logPath, sessionDir };
}

async function loggedCommands(mock: MockPi): Promise<ReadonlyArray<Record<string, unknown>>> {
  const raw = await readFile(mock.logPath, "utf8").catch(() => "");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "ryco-pi-adapter-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** An adapter on the mock, its event log, and a helper that waits for an event. */
const setup = (mock: MockPi) =>
  Effect.gen(function* () {
    const adapter = yield* makePiAdapter({
      binaryPath: mock.binaryPath,
      environment: process.env,
      instanceId: INSTANCE,
    });
    const { events, waitFor, eventsThrough } = yield* recordProviderRuntimeEvents(
      adapter.streamEvents,
    );
    return { adapter, events, waitFor, eventsThrough };
  });

const start = (
  adapter: Effect.Success<ReturnType<typeof setup>>["adapter"],
  threadId: ThreadId,
  options: { readonly runtimeMode?: RuntimeMode; readonly resumeCursor?: unknown } = {},
) =>
  adapter.startSession({
    runtimeSessionId: RuntimeSessionId.make(`runtime-${threadId}-${crypto.randomUUID()}`),
    threadId,
    provider: ProviderDriverKind.make("pi"),
    cwd: process.cwd(),
    runtimeMode: options.runtimeMode ?? "full-access",
    ...(options.resumeCursor !== undefined ? { resumeCursor: options.resumeCursor } : {}),
  });

it.layer(testLayer, { excludeTestServices: true })("PiAdapter", (it) => {
  it.effect("streams a turn's text, reasoning and usage, and records its entry for rollback", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, eventsThrough } = yield* setup(mock);
      const threadId = ThreadId.make("pi-basic");
      const session = yield* start(adapter, threadId);
      assert.equal(session.model, "mock/mock-1");

      const result = yield* adapter.sendTurn({ threadId, input: "please think" });
      const all = yield* eventsThrough(result.turnId);
      const turnEvents = all.filter((event) => event.turnId === result.turnId);
      const types = turnEvents.map((event) => event.type);
      assert.equal(types[0], "turn.started");
      assert.equal(types.at(-1), "turn.completed");

      const reasoning = turnEvents.find(
        (event) => event.type === "item.started" && event.payload.itemType === "reasoning",
      );
      assert.isDefined(reasoning);
      const deltas = turnEvents.flatMap((event) =>
        event.type === "content.delta"
          ? [`${event.payload.streamKind}:${event.payload.delta}`]
          : [],
      );
      assert.deepStrictEqual(deltas, [
        "reasoning_text:Let me consider.",
        "assistant_text:echo: please think",
      ]);
      const usage = turnEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.isDefined(usage);
      if (usage?.type === "thread.token-usage.updated") {
        assert.equal(usage.payload.usage.usedTokens, 138);
        assert.equal(usage.payload.usage.maxTokens, 32_000);
        assert.equal(usage.payload.usage.lastCachedInputTokens, 10);
      }
      const completed = turnEvents.at(-1);
      assert.equal(completed?.type === "turn.completed" && completed.payload.state, "completed");
      assert.isTrue(
        all.every(
          (event) =>
            event.providerInstanceId === INSTANCE &&
            event.runtimeSessionId === session.runtimeSessionId,
        ),
      );

      const cursor = parsePiResumeCursor(result.resumeCursor);
      assert.isDefined(cursor);
      assert.equal(cursor?.turns.length, 1);
      assert.equal(cursor?.turns[0]?.[0], result.turnId);
      assert.isTrue(cursor?.sessionFile.startsWith(mock.sessionDir));

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("asks before bash in approval-required mode and streams the command's output", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, eventsThrough, waitFor } = yield* setup(mock);
      const threadId = ThreadId.make("pi-approval");
      yield* start(adapter, threadId, { runtimeMode: "approval-required" });

      const turn = yield* adapter
        .sendTurn({ threadId, input: "use bash now" })
        .pipe(Effect.forkChild);
      const opened = yield* waitFor("request.opened");
      assert.equal(opened.payload.requestType, "exec_command_approval");
      assert.equal(opened.payload.detail, "echo hi from bash");
      assert.equal(opened.payload.acceptForSessionOffered, false);
      yield* adapter.respondToRequest(
        threadId,
        ApprovalRequestId.make(String(opened.requestId)),
        "accept",
      );
      const done = yield* Fiber.join(turn);

      const all = yield* eventsThrough(done.turnId);
      const output = all.flatMap((event) =>
        event.type === "content.delta" && event.payload.streamKind === "command_output"
          ? [event.payload.delta]
          : [],
      );
      assert.equal(output.join(""), "hi from bash\n");
      const tool = all.find(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "command_execution",
      );
      assert.equal(tool?.type === "item.completed" && tool.payload.status, "completed");
      const resolved = all.find((event) => event.type === "request.resolved");
      assert.equal(resolved?.type === "request.resolved" && resolved.payload.decision, "accept");

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("turns an extension's select dialog into a question and sends the answer back", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, eventsThrough, waitFor } = yield* setup(mock);
      const threadId = ThreadId.make("pi-question");
      yield* start(adapter, threadId);

      const turn = yield* adapter
        .sendTurn({ threadId, input: "ask me something" })
        .pipe(Effect.forkChild);
      const requested = yield* waitFor("user-input.requested");
      const question = requested.payload.questions[0];
      assert.deepStrictEqual(
        question?.options.map((option) => option.label),
        ["red", "blue"],
      );
      yield* adapter.respondToUserInput(
        threadId,
        ApprovalRequestId.make(String(requested.requestId)),
        { answer: "blue" },
      );
      const done = yield* Fiber.join(turn);
      const text = (yield* eventsThrough(done.turnId)).flatMap((event) =>
        event.type === "content.delta" && event.payload.streamKind === "assistant_text"
          ? [event.payload.delta]
          : [],
      );
      assert.deepStrictEqual(text, ["chose blue"]);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("steers a running turn and interrupts another", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi({ RYCO_PI_MOCK_SLOW_STEPS: "6" }));
      const { adapter, eventsThrough, waitFor } = yield* setup(mock);
      const threadId = ThreadId.make("pi-steer");
      yield* start(adapter, threadId);

      const first = yield* adapter.sendTurn({ threadId, input: "go slow" }).pipe(Effect.forkChild);
      const started = yield* waitFor("turn.started");
      yield* waitFor("content.delta");
      const steered = yield* adapter.steerTurn!({
        threadId,
        expectedTurnId: started.turnId!,
        messageId: MessageId.make("steer-1"),
        input: "also say steered",
      });
      assert.equal(steered.turnId, started.turnId);
      const firstResult = yield* Fiber.join(first);
      const steeredText = (yield* eventsThrough(firstResult.turnId)).some(
        (event) =>
          event.type === "content.delta" &&
          event.turnId === firstResult.turnId &&
          event.payload.delta === "echo: also say steered",
      );
      assert.isTrue(steeredText);

      // The steered message is in the same turn: one entry recorded for it, the first.
      const cursor = parsePiResumeCursor(firstResult.resumeCursor);
      assert.equal(cursor?.turns.length, 1);

      const late = yield* adapter.steerTurn!({
        threadId,
        expectedTurnId: firstResult.turnId,
        messageId: MessageId.make("steer-2"),
        input: "too late",
      }).pipe(Effect.flip);
      assert.equal(late._tag, "ProviderTurnNotSteerableError");

      const second = yield* adapter
        .sendTurn({ threadId, input: "slow again" })
        .pipe(Effect.forkChild);
      yield* waitFor("content.delta", (event) => event.turnId !== firstResult.turnId);
      yield* adapter.interruptTurn(threadId);
      const secondResult = yield* Fiber.join(second);
      const completed = (yield* eventsThrough(secondResult.turnId)).find(
        (event) => event.type === "turn.completed" && event.turnId === secondResult.turnId,
      );
      assert.equal(completed?.type === "turn.completed" && completed.payload.state, "interrupted");

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("fails a turn whose model request failed", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, eventsThrough } = yield* setup(mock);
      const threadId = ThreadId.make("pi-fail");
      yield* start(adapter, threadId);
      const result = yield* adapter.sendTurn({ threadId, input: "fail please" });
      const completed = (yield* eventsThrough(result.turnId)).find(
        (event) => event.type === "turn.completed" && event.turnId === result.turnId,
      );
      assert.isTrue(completed?.type === "turn.completed");
      if (completed?.type === "turn.completed") {
        assert.equal(completed.payload.state, "failed");
        assert.equal(completed.payload.errorMessage, "mock model error");
      }
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("rolls back by forking, and resumes the forked session after a restart", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter } = yield* setup(mock);
      const threadId = ThreadId.make("pi-rollback");
      yield* start(adapter, threadId);
      const first = yield* adapter.sendTurn({ threadId, input: "first" });
      const second = yield* adapter.sendTurn({ threadId, input: "second" });
      const before = parsePiResumeCursor(second.resumeCursor);
      assert.equal(before?.turns.length, 2);

      const snapshot = yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: first.turnId,
        droppedTurnIds: [second.turnId],
      });
      assert.deepStrictEqual(
        snapshot.turns.map((turn) => turn.id),
        [first.turnId],
      );
      const [session] = yield* adapter.listSessions();
      const after = parsePiResumeCursor(session?.resumeCursor);
      assert.equal(after?.turns.length, 1);
      assert.notEqual(after?.sessionFile, before?.sessionFile);
      const fork = (yield* Effect.promise(() => loggedCommands(mock))).find(
        (command) => command.type === "fork",
      );
      assert.equal(fork?.entryId, before?.turns[1]?.[1]);

      yield* adapter.stopSession(threadId);
      yield* start(adapter, threadId, { resumeCursor: session?.resumeCursor });
      const third = yield* adapter.sendTurn({ threadId, input: "third" });
      const resumed = parsePiResumeCursor(third.resumeCursor);
      assert.equal(resumed?.sessionFile, after?.sessionFile);
      assert.deepStrictEqual(
        resumed?.turns.map(([turnId]) => turnId),
        [first.turnId, third.turnId],
      );
      const lastStart = (yield* Effect.promise(() => loggedCommands(mock)))
        .filter((command) => command.type === "_start")
        .at(-1);
      const startArgs = lastStart?.args as ReadonlyArray<string> | undefined;
      assert.equal(startArgs?.[(startArgs?.indexOf("--session") ?? -2) + 1], after?.sessionFile);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("runs /compact as Pi's compact command and reports the compaction", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, eventsThrough } = yield* setup(mock);
      const threadId = ThreadId.make("pi-compact");
      yield* start(adapter, threadId);
      const result = yield* adapter.sendTurn({ threadId, input: "/compact keep the API notes" });
      const all = yield* eventsThrough(result.turnId);
      assert.isTrue(
        all.some(
          (event) => event.type === "thread.state.changed" && event.payload.state === "compacted",
        ),
      );
      const completed = all.find(
        (event) => event.type === "turn.completed" && event.turnId === result.turnId,
      );
      assert.equal(completed?.type === "turn.completed" && completed.payload.state, "completed");
      const compact = (yield* Effect.promise(() => loggedCommands(mock))).find(
        (command) => command.type === "compact",
      );
      assert.equal(compact?.customInstructions, "keep the API notes");
      const commands = yield* adapter.readLiveProjectCommands!(process.cwd());
      assert.deepStrictEqual(
        commands?.slashCommands.map((command) => command.name),
        ["compact", "review"],
      );
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("retires a session whose Pi process exits", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter, waitFor } = yield* setup(mock);
      const threadId = ThreadId.make("pi-exit");
      yield* start(adapter, threadId);
      const started = (yield* Effect.promise(() => loggedCommands(mock))).find(
        (command) => command.type === "_start",
      );
      process.kill(Number(started?.pid), "SIGKILL");
      const exited = yield* waitFor("session.exited");
      assert.equal(exited.payload.exitKind, "error");
      assert.isFalse(yield* adapter.hasSession(threadId));
    }),
  );

  it.effect("rejects a resume cursor it cannot read", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const { adapter } = yield* setup(mock);
      const error = yield* start(adapter, ThreadId.make("pi-bad-cursor"), {
        resumeCursor: { schemaVersion: 9 },
      }).pipe(Effect.flip);
      assert.equal(error._tag, "ProviderAdapterValidationError");
    }),
  );
});
