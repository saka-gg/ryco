import { CommandId, MessageId, type OrchestrationCommand, ThreadId, TurnId } from "@ryco/contracts";
import { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type { McpAppCallInput } from "@ryco/contracts/mcp-app-rpc";
import { MCP_APP_MAX_CALL_RESULT_BYTES } from "@ryco/shared/mcpAppCalls";
import { Deferred, Effect, Exit, Fiber, Option, type Scope } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { ProjectionThreadMessage } from "../persistence/Services/ProjectionThreadMessages.ts";
import type { ProviderMcpAppRequestInput } from "../provider/Services/ProviderAdapter.ts";
import { make, type McpAppCallsDependencies, mcpAppCallIds } from "./McpAppCalls.ts";
import type { McpAppCallsShape } from "./McpAppCallsTag.ts";

const threadId = ThreadId.make("thread-1");
const messageId = MessageId.make("assistant:toolu_1:mcp-app");
const attachmentId = "thread-1-mcp-app-1";
const createdAt = "2026-12-10T10:00:00.000Z";

const appMessage: ProjectionThreadMessage = {
  messageId,
  threadId,
  turnId: TurnId.make("turn-1"),
  role: "assistant",
  text: "",
  attachments: [
    {
      type: "file",
      id: attachmentId,
      name: "show_weather.mcp-app.json",
      mimeType: "application/vnd.ryco.mcp-app+json",
      sizeBytes: 100,
      mcpApp: {
        server: "weather",
        tool: "show_weather",
        resourceUri: "ui://weather/card.html",
        toolCallId: "toolu_1",
      },
    },
  ],
  isStreaming: false,
  createdAt,
  updatedAt: createdAt,
};

const callInput = (callId: string, overrides: Partial<McpAppCallInput> = {}): McpAppCallInput => ({
  threadId,
  messageId,
  attachmentId,
  callId,
  request: { kind: "tool", name: "refresh", arguments: { city: "Oslo" } },
  ...overrides,
});

interface Harness {
  readonly dispatched: Array<OrchestrationCommand>;
  readonly requests: Array<ProviderMcpAppRequestInput>;
}

function dependencies(input: {
  readonly scope: Scope.Scope;
  readonly harness: Harness;
  readonly answer: (
    request: ProviderMcpAppRequestInput,
  ) => Effect.Effect<Record<string, unknown>, McpAppCallError>;
  readonly startedBefore?: ReadonlySet<string>;
}): McpAppCallsDependencies {
  const { harness } = input;
  return {
    scope: input.scope,
    engine: {
      dispatch: (command) =>
        Effect.sync(() => {
          harness.dispatched.push(command);
          return { sequence: harness.dispatched.length };
        }),
    },
    messages: {
      getByMessageId: ({ messageId: id }) =>
        Effect.succeed(id === messageId ? Option.some(appMessage) : Option.none()),
    },
    receipts: {
      getByCommandId: ({ commandId }) =>
        Effect.succeed(
          input.startedBefore?.has(commandId)
            ? Option.some({
                commandId,
                aggregateKind: "thread" as const,
                aggregateId: threadId,
                acceptedAt: createdAt,
                resultSequence: 1,
                status: "accepted" as const,
                error: null,
              })
            : Option.none(),
        ),
    },
    snapshots: { getThreadShellById: () => Effect.succeed(Option.none()) },
    providers: {
      mcpAppRequest: (request) =>
        Effect.suspend(() => {
          harness.requests.push(request);
          return input.answer(request);
        }),
    },
  };
}

const run = <A, E>(
  options: Omit<Parameters<typeof dependencies>[0], "scope">,
  body: (service: McpAppCallsShape) => Effect.Effect<A, E>,
) =>
  Effect.runPromiseExit(
    Effect.scoped(
      Effect.flatMap(Effect.scope, (scope) => body(make(dependencies({ ...options, scope })))),
    ),
  );

const newHarness = (): Harness => ({ dispatched: [], requests: [] });

const activities = (harness: Harness) =>
  harness.dispatched.flatMap((command) =>
    command.type === "thread.activity.append"
      ? [{ commandId: command.commandId, activity: command.activity }]
      : [],
  );

describe("McpAppCalls", () => {
  it("runs a call through the thread's session as the app's, and records it in the thread", async () => {
    const harness = newHarness();
    const exit = await run(
      { harness, answer: () => Effect.succeed({ content: [{ type: "text", text: "20°C" }] }) },
      (service) => service.call(callInput("call-1")),
    );
    expect(exit).toEqual(Exit.succeed({ result: { content: [{ type: "text", text: "20°C" }] } }));
    expect(harness.requests).toEqual([
      {
        threadId,
        callId: "call-1",
        app: { server: "weather", tool: "show_weather" },
        request: { kind: "tool", name: "refresh", arguments: { city: "Oslo" } },
      },
    ]);
    const ids = mcpAppCallIds(threadId, "call-1");
    expect(activities(harness)).toEqual([
      {
        commandId: ids.started,
        activity: expect.objectContaining({
          id: ids.activityId,
          kind: "mcp-app.call",
          summary: "App show_weather (weather) called refresh",
          payload: expect.objectContaining({ status: "started", detail: '{"city":"Oslo"}' }),
        }),
      },
      {
        commandId: ids.settled,
        activity: expect.objectContaining({
          id: ids.activityId,
          payload: expect.objectContaining({ status: "completed" }),
        }),
      },
    ]);
  });

  it("refuses an app that is not on a message of the thread", async () => {
    const harness = newHarness();
    const exit = await run({ harness, answer: () => Effect.succeed({ content: [] }) }, (service) =>
      service.call(callInput("call-2", { attachmentId: "thread-1-other" })),
    );
    expect(exit).toEqual(
      Exit.fail(
        new McpAppCallError({ reason: "refused", message: "This app is not part of this thread." }),
      ),
    );
    const other = await run({ harness, answer: () => Effect.succeed({ content: [] }) }, (service) =>
      service.call(callInput("call-3", { threadId: ThreadId.make("thread-2") })),
    );
    expect(Exit.isFailure(other)).toBe(true);
    expect(harness.requests).toEqual([]);
    expect(harness.dispatched).toEqual([]);
  });

  it("runs a call once: a retry joins it, and a call an earlier process started is not run again", async () => {
    const harness = newHarness();
    const reached = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const exit = await run(
      {
        harness,
        answer: () =>
          Deferred.succeed(reached, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ content: [] }),
          ),
        startedBefore: new Set([mcpAppCallIds(threadId, "lost").started]),
      },
      (service) =>
        Effect.gen(function* () {
          const firstFiber = yield* Effect.forkChild(service.call(callInput("call-4")));
          yield* Deferred.await(reached);
          // The retry comes while the call still waits on its server.
          const retryFiber = yield* Effect.forkChild(service.call(callInput("call-4")));
          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);
          const first = yield* Fiber.join(firstFiber);
          const retry = yield* Fiber.join(retryFiber);
          const late = yield* service.call(callInput("call-4"));
          const lost = yield* Effect.exit(service.call(callInput("lost")));
          return { first, retry, late, lost };
        }),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(exit.value.first).toEqual(exit.value.retry);
    expect(exit.value.late).toEqual(exit.value.first);
    expect(exit.value.lost).toEqual(
      Exit.fail(
        new McpAppCallError({
          reason: "interrupted",
          message: "This call was already started and its result is lost. It is not run again.",
        }),
      ),
    );
    expect(harness.requests.map((request) => request.callId)).toEqual(["call-4"]);
  });

  it("refuses a result over the size limit, and records the failure", async () => {
    const harness = newHarness();
    const exit = await run(
      {
        harness,
        answer: () =>
          Effect.succeed({
            content: [{ type: "text", text: "x".repeat(MCP_APP_MAX_CALL_RESULT_BYTES) }],
          }),
      },
      (service) => service.call(callInput("call-5")),
    );
    expect(exit).toEqual(Exit.fail(expect.objectContaining({ reason: "tooLarge" })));
    expect(activities(harness).at(-1)?.activity).toMatchObject({
      tone: "error",
      payload: { status: "failed", reason: "tooLarge" },
    });
  });

  it("limits how many calls one app runs at once", async () => {
    const harness = newHarness();
    const exit = await run({ harness, answer: () => Effect.never }, (service) =>
      Effect.gen(function* () {
        const fibers = yield* Effect.forEach(["a", "b", "c", "d"], (id) =>
          Effect.forkChild(service.call(callInput(id))),
        );
        yield* Effect.yieldNow;
        const fifth = yield* Effect.exit(service.call(callInput("e")));
        yield* Effect.forEach(fibers, Fiber.interrupt);
        return fifth;
      }),
    );
    expect(exit).toEqual(
      Exit.succeed(Exit.fail(expect.objectContaining({ reason: "rateLimited" }))),
    );
  });

  it("cancels a running call on request, which ends it as declined", async () => {
    const harness = newHarness();
    const reached = Deferred.makeUnsafe<void>();
    const exit = await run(
      {
        harness,
        answer: () => Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)),
      },
      (service) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(service.call(callInput("call-6")));
          yield* Deferred.await(reached);
          yield* service.cancel({ threadId, callIds: ["call-6", "unknown"] });
          return yield* Fiber.join(fiber).pipe(Effect.exit);
        }),
    );
    expect(exit).toEqual(Exit.succeed(Exit.fail(expect.objectContaining({ reason: "declined" }))));
    expect(activities(harness).at(-1)?.activity).toMatchObject({
      payload: { status: "failed", reason: "declined" },
    });
    expect(activities(harness).at(-1)?.commandId).toBe(
      CommandId.make(`mcp-app-call:${threadId}:call-6:settled`),
    );
  });
});
