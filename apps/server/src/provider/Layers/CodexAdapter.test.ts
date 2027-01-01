import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ApprovalRequestId,
  CodexSettings,
  EventId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderItemId,
  RuntimeSessionId,
  type ProviderApprovalDecision,
  type ProviderEvent,
  type ProviderSession,
  type ProviderTurnSteerResult,
  type ProviderTurnStartResult,
  type ProviderUserInputAnswers,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { createModelSelection } from "@ryco/shared/model";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it, vi } from "@effect/vitest";

import { Context, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as EffectCodexSchema from "effect-codex-app-server/schema";

import { ServerConfig } from "../../config.ts";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { buildAgentTokenModeInstructions } from "../../tokenReduction.ts";
import { ProviderAdapterValidationError } from "../Errors.ts";
import type { CodexAdapterShape } from "../Services/CodexAdapter.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import type { CodexStoredThreadReader } from "./CodexStoredThreadReader.ts";
import {
  CodexSessionRuntimeCompactionNotStartedError,
  CodexStartupPhaseTimeout,
  type CodexSessionRuntimeOptions,
  type CodexSessionRuntimeSendTurnInput,
  type CodexSessionRuntimeSteerTurnInput,
  type CodexSessionRuntimeShape,
  type CodexThreadSnapshot,
} from "./CodexSessionRuntime.ts";
import { CODEX_PROMPT_SUGGESTION_PROMPT, makeCodexAdapter } from "./CodexAdapter.ts";

// Test-local service tag so the rest of the file can keep using `yield* CodexAdapter`.
class CodexAdapter extends Context.Service<CodexAdapter, CodexAdapterShape>()(
  "test/CodexAdapter",
) {}

const asThreadId = (value: string): ThreadId => ThreadId.make(value);
const asTurnId = (value: string): TurnId => TurnId.make(value);
const asEventId = (value: string): EventId => EventId.make(value);
const asItemId = (value: string): ProviderItemId => ProviderItemId.make(value);

class FakeCodexRuntime implements CodexSessionRuntimeShape {
  private readonly eventQueue = Effect.runSync(Queue.unbounded<ProviderEvent>());
  private readonly now = new Date().toISOString();

  public readonly startImpl = vi.fn(() =>
    Promise.resolve({
      provider: ProviderDriverKind.make("codex"),
      status: "ready" as const,
      runtimeMode: this.options.runtimeMode,
      threadId: this.options.threadId,
      cwd: this.options.cwd,
      ...(this.options.model ? { model: this.options.model } : {}),
      createdAt: this.now,
      updatedAt: this.now,
    } satisfies ProviderSession),
  );

  public readonly sendTurnImpl = vi.fn(
    (_input: CodexSessionRuntimeSendTurnInput): Promise<ProviderTurnStartResult> =>
      Promise.resolve({
        threadId: this.options.threadId,
        turnId: asTurnId("turn-1"),
      }),
  );

  public readonly compactThreadImpl = vi.fn((): Promise<ProviderTurnStartResult> =>
    Promise.resolve({
      threadId: this.options.threadId,
      turnId: asTurnId("turn-compact"),
    }),
  );
  /** When set, compaction runs this instead of resolving `compactThreadImpl`. */
  public compactThreadEffect: ReturnType<CodexSessionRuntimeShape["compactThread"]> | null = null;

  public readonly steerTurnImpl = vi.fn(
    (input: CodexSessionRuntimeSteerTurnInput): Promise<ProviderTurnSteerResult> =>
      Promise.resolve({
        threadId: this.options.threadId,
        turnId: input.expectedTurnId,
      }),
  );

  public readonly interruptTurnImpl = vi.fn((_turnId?: TurnId): Promise<void> =>
    Promise.resolve(undefined),
  );
  public interruptTurnEffect: ReturnType<CodexSessionRuntimeShape["interruptTurn"]> | null = null;

  public readonly readThreadImpl = vi.fn((): Promise<CodexThreadSnapshot> =>
    Promise.resolve({
      threadId: "provider-thread-1",
      turns: [],
    }),
  );

  public readonly rollbackThreadImpl = vi.fn(
    (
      _input: Parameters<CodexSessionRuntimeShape["rollbackThread"]>[0],
    ): Promise<CodexThreadSnapshot> =>
      Promise.resolve({
        threadId: "provider-thread-1",
        turns: [],
      }),
  );

  public readonly respondToRequestImpl = vi.fn(
    (_requestId: ApprovalRequestId, _decision: ProviderApprovalDecision): Promise<void> =>
      Promise.resolve(undefined),
  );

  public readonly respondToUserInputImpl = vi.fn(
    (_requestId: ApprovalRequestId, _answers: ProviderUserInputAnswers): Promise<void> =>
      Promise.resolve(undefined),
  );

  public readonly closeImpl = vi.fn(() => Promise.resolve(undefined));

  readonly options: CodexSessionRuntimeOptions;

  constructor(options: CodexSessionRuntimeOptions) {
    this.options = options;
  }

  /** When set, start runs this instead of resolving `startImpl`. */
  public startEffect: ReturnType<CodexSessionRuntimeShape["start"]> | null = null;

  start() {
    return this.startEffect ?? Effect.promise(() => this.startImpl());
  }

  /** When set, the runtime reports this session instead of the started one. */
  public sessionOverride: ProviderSession | null = null;

  getSession = Effect.suspend(() =>
    this.sessionOverride
      ? Effect.succeed(this.sessionOverride)
      : Effect.promise(() => this.startImpl()),
  );

  sendTurn(input: CodexSessionRuntimeSendTurnInput) {
    return Effect.promise(() => this.sendTurnImpl(input));
  }

  compactThread() {
    return this.compactThreadEffect ?? Effect.promise(() => this.compactThreadImpl());
  }

  public readonly sampleThreadImpl = vi.fn(
    (_input: { readonly turnId: TurnId; readonly prompt: string }): Promise<string | null> =>
      Promise.resolve(null),
  );

  sampleThread(input: { readonly turnId: TurnId; readonly prompt: string }) {
    return Effect.promise(() => this.sampleThreadImpl(input));
  }

  public steerTurnEffect: ReturnType<CodexSessionRuntimeShape["steerTurn"]> | null = null;

  steerTurn(input: CodexSessionRuntimeSteerTurnInput) {
    return this.steerTurnEffect ?? Effect.promise(() => this.steerTurnImpl(input));
  }

  interruptTurn(turnId?: TurnId) {
    return this.interruptTurnEffect ?? Effect.promise(() => this.interruptTurnImpl(turnId));
  }

  readThread = Effect.promise(() => this.readThreadImpl());

  rollbackThread(input: Parameters<CodexSessionRuntimeShape["rollbackThread"]>[0]) {
    return Effect.promise(() => this.rollbackThreadImpl(input));
  }

  setGoal(input: Omit<EffectCodexSchema.V2ThreadGoalSetParams, "threadId">) {
    const timestamp = Math.floor(Date.now() / 1_000);
    return Effect.succeed({
      goal: {
        threadId: "provider-thread-1",
        objective: input.objective ?? "Test goal",
        status: input.status ?? "active",
        tokenBudget: input.tokenBudget ?? null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    });
  }

  getGoal: CodexSessionRuntimeShape["getGoal"] = Effect.succeed({ goal: null });

  clearGoal = Effect.succeed({ cleared: true });

  respondToRequest(requestId: ApprovalRequestId, decision: ProviderApprovalDecision) {
    return Effect.promise(() => this.respondToRequestImpl(requestId, decision));
  }

  respondToUserInput(requestId: ApprovalRequestId, answers: ProviderUserInputAnswers) {
    return Effect.promise(() => this.respondToUserInputImpl(requestId, answers));
  }

  get events() {
    return Stream.fromQueue(this.eventQueue);
  }

  close = Effect.promise(() => this.closeImpl());

  emit(event: ProviderEvent) {
    return Queue.offer(this.eventQueue, event).pipe(Effect.asVoid);
  }
}

function makeRuntimeFactory() {
  const runtimes: Array<FakeCodexRuntime> = [];
  const factory = vi.fn((options: CodexSessionRuntimeOptions) => {
    const runtime = new FakeCodexRuntime(options);
    runtimes.push(runtime);
    return Effect.succeed(runtime);
  });

  return {
    factory,
    get lastRuntime(): FakeCodexRuntime | undefined {
      return runtimes.at(-1);
    },
  };
}

function makeScopedRuntimeFactory(options?: { readonly failConstruction?: boolean }) {
  const runtimes: Array<FakeCodexRuntime> = [];
  const releasedThreadIds: Array<ThreadId> = [];

  const factory = vi.fn((runtimeOptions: CodexSessionRuntimeOptions) =>
    Effect.gen(function* () {
      yield* Scope.Scope;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          releasedThreadIds.push(runtimeOptions.threadId);
        }),
      );

      if (options?.failConstruction) {
        return yield* new CodexErrors.CodexAppServerSpawnError({
          command: `${runtimeOptions.binaryPath} app-server`,
          cause: new Error("runtime construction failed"),
        });
      }

      const runtime = new FakeCodexRuntime(runtimeOptions);
      runtimes.push(runtime);
      return runtime;
    }),
  );

  return {
    factory,
    releasedThreadIds,
    get lastRuntime(): FakeCodexRuntime | undefined {
      return runtimes.at(-1);
    },
  };
}

function makeCodexAdapterTestLayer(input: {
  readonly runtimeFactory: ReturnType<typeof makeRuntimeFactory>;
  readonly prefix: string;
}) {
  return Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: input.runtimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: input.prefix })),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  );
}

const providerSessionDirectoryTestLayer = Layer.succeed(ProviderSessionDirectory, {
  upsert: () => Effect.void,
  getProvider: () =>
    Effect.die(new Error("ProviderSessionDirectory.getProvider is not used in test")),
  getBinding: () => Effect.succeed(Option.none()),
  listActiveBindings: () => Effect.succeed([]),
  listBindings: () => Effect.succeed([]),
});

const validationRuntimeFactory = makeRuntimeFactory();
const validationLayer = it.layer(
  Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: validationRuntimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  ),
);

it.effect("deletes a conversation through Codex's own app-server, by its thread id", () => {
  const requests: Array<readonly [string, unknown]> = [];
  const unused = () => Effect.die(new Error("not used"));
  return Effect.gen(function* () {
    const adapter = yield* makeCodexAdapter(Schema.decodeSync(CodexSettings)({}), {
      makeRuntime: makeRuntimeFactory().factory,
      storedThreadReader: {
        withClient: (use) =>
          use(
            // A client with this one method: any other call fails the test.
            Object.assign(Object.create(null), {
              request: (method: string, payload: unknown) =>
                Effect.sync(() => {
                  requests.push([method, payload]);
                  return {};
                }),
            }),
            {
              initialize: {
                codexHome: "/codex",
                platformFamily: "unix",
                platformOs: "linux",
                userAgent: "codex",
              },
              retire: Effect.void,
            },
          ),
        retireIfBinaryChanged: Effect.void,
        starts: () => 0,
        isRunning: () => false,
      },
    });
    const deleteConversation = adapter.deleteConversation ?? unused;
    assert.equal(yield* deleteConversation({ resumeCursor: { threadId: "codex-thread" } }), true);
    assert.equal(yield* deleteConversation({ resumeCursor: { other: "cursor" } }), false);
    assert.deepEqual(requests, [["thread/delete", { threadId: "codex-thread" }]]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), process.cwd()).pipe(
        Layer.provideMerge(ServerSettingsService.layerTest()),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );
});

validationLayer("CodexAdapterLive validation", (it) => {
  it.effect("returns validation error for non-codex provider on startSession", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-1"),
          provider: ProviderDriverKind.make("claudeAgent"),
          threadId: asThreadId("thread-1"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.deepStrictEqual(
        result.failure,
        new ProviderAdapterValidationError({
          provider: ProviderDriverKind.make("codex"),
          operation: "startSession",
          issue: "Expected provider 'codex' but received 'claudeAgent'.",
        }),
      );
      assert.equal(validationRuntimeFactory.factory.mock.calls.length, 0);
    }),
  );
  it.effect("returns validation error for a mismatched provider instance", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-instance-mismatch"),
          provider: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex-other"),
          threadId: asThreadId("thread-instance-mismatch"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(result.failure._tag, "ProviderAdapterValidationError");
      assert.match(result.failure.issue, /Expected provider instance 'codex'/);
      assert.equal(validationRuntimeFactory.factory.mock.calls.length, 0);
    }),
  );
  it.effect("maps codex model options and defaults token saving off", () =>
    Effect.gen(function* () {
      validationRuntimeFactory.factory.mockClear();
      const adapter = yield* CodexAdapter;

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-2"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.3-codex", [
          { id: "fastMode", value: true },
        ]),
        runtimeMode: "full-access",
      });

      const runtimeOptions = validationRuntimeFactory.factory.mock.calls[0]?.[0];
      const { tokenReductionInstructions, ...stableRuntimeOptions } = runtimeOptions ?? {};
      assert.deepStrictEqual(stableRuntimeOptions, {
        binaryPath: "codex",
        cwd: process.cwd(),
        model: "gpt-5.3-codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-2"),
        serviceTier: "fast",
        threadId: asThreadId("thread-1"),
        runtimeMode: "full-access",
        tokenMode: "off",
      });
      assert.strictEqual(tokenReductionInstructions, undefined);
    }),
  );
  it.effect("preserves an explicit balanced token-saving opt-in", () =>
    Effect.gen(function* () {
      validationRuntimeFactory.factory.mockClear();
      const adapter = yield* CodexAdapter;

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-balanced"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-balanced"),
        modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.3-codex"),
        runtimeMode: "full-access",
        tokenMode: "balanced",
      });

      const runtimeOptions = validationRuntimeFactory.factory.mock.calls[0]?.[0];
      assert.strictEqual(runtimeOptions?.tokenMode, "balanced");
      assert.ok(
        runtimeOptions?.tokenReductionInstructions?.includes(
          buildAgentTokenModeInstructions("balanced") ?? "",
        ),
      );
    }),
  );
});

const sessionRuntimeFactory = makeRuntimeFactory();
const sessionErrorLayer = it.layer(
  Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: sessionRuntimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  ),
);

sessionErrorLayer("CodexAdapterLive session errors", (it) => {
  it.effect("maps missing adapter sessions to ProviderAdapterSessionNotFoundError", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const result = yield* adapter
        .sendTurn({
          threadId: asThreadId("sess-missing"),
          input: "hello",
          attachments: [],
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(result.failure._tag, "ProviderAdapterSessionNotFoundError");
      assert.equal(result.failure.provider, "codex");
      assert.equal(result.failure.threadId, "sess-missing");
    }),
  );

  it.effect("maps codex model options before sending a turn", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-3"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-missing"),
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* Effect.ignore(
        adapter.sendTurn({
          threadId: asThreadId("sess-missing"),
          input: "hello",
          modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.3-codex", [
            { id: "reasoningEffort", value: "max" },
            { id: "fastMode", value: true },
          ]),
          attachments: [],
        }),
      );

      assert.deepStrictEqual(runtime.sendTurnImpl.mock.calls[0]?.[0], {
        input: "hello",
        model: "gpt-5.3-codex",
        effort: "max",
        serviceTier: "fast",
      });
    }),
  );

  it.effect("runs /compact as Codex's own compaction instead of a prompt", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-compact");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-compact"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      const result = yield* adapter.sendTurn({
        threadId,
        input: " /compact\n",
        modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.3-codex"),
        attachments: [],
      });

      assert.equal(result.turnId, asTurnId("turn-compact"));
      assert.equal(runtime.compactThreadImpl.mock.calls.length, 1);
      assert.equal(runtime.sendTurnImpl.mock.calls.length, 0);
    }),
  );

  it.effect("sends anything but the bare /compact as a prompt through turn/start", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-compact-prompt");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-compact-prompt"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* adapter.sendTurn({ threadId, input: "/compact the logs", attachments: [] });
      yield* adapter.sendTurn({
        threadId,
        input: "/compact",
        attachments: [{ type: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 3 }],
      });

      assert.deepStrictEqual(
        runtime.sendTurnImpl.mock.calls.map((call) => call[0].input),
        ["/compact the logs", "/compact\n\n[Attached file] notes.txt (text/plain, 3 bytes)"],
      );
      assert.equal(runtime.compactThreadImpl.mock.calls.length, 0);
    }),
  );

  it.effect("reports a compaction Codex did not start as a request error", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-compact-failed");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-compact-failed"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.compactThreadEffect = Effect.fail(
        new CodexSessionRuntimeCompactionNotStartedError({
          threadId,
          detail: "Method not found",
        }),
      );

      const failure = yield* Effect.flip(
        adapter.sendTurn({ threadId, input: "/compact", attachments: [] }),
      );
      runtime.compactThreadEffect = null;

      assert.equal(failure._tag, "ProviderAdapterRequestError");
      if (failure._tag !== "ProviderAdapterRequestError") return;
      assert.equal(failure.method, "thread/compact/start");
      assert.equal(failure.detail, "Codex did not start compaction: Method not found");
    }),
  );

  it.effect("offers /compact among a project's Codex commands", () => {
    const skillsList = vi.fn((_method: string, _params: unknown) => Effect.succeed({ data: [] }));
    const storedThreadReader = {
      withClient: <A>(use: (client: never, session: never) => Effect.Effect<A, never>) =>
        use({ request: skillsList } as never, {} as never),
      retireIfBinaryChanged: Effect.void,
      starts: () => 0,
      isRunning: () => false,
    } as unknown as CodexStoredThreadReader;
    const layer = Layer.effect(
      CodexAdapter,
      Effect.gen(function* () {
        const codexConfig = Schema.decodeSync(CodexSettings)({});
        return yield* makeCodexAdapter(codexConfig, {
          makeRuntime: makeRuntimeFactory().factory,
          storedThreadReader,
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const commands = yield* adapter.readProjectCommands!("/repo");
      assert.deepStrictEqual(skillsList.mock.calls, [["skills/list", { cwds: ["/repo"] }]]);
      assert.deepStrictEqual(commands, {
        skills: [],
        slashCommands: [
          { name: "compact", description: "Summarize the conversation to free context" },
        ],
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("steers the exact active Codex turn with the stable message id", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-steer");
      const expectedTurnId = asTurnId("turn-active");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-steer"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.steerTurnImpl.mockClear();

      const result = yield* adapter.steerTurn!({
        threadId,
        expectedTurnId,
        messageId: MessageId.make("message-steer"),
        input: "Check this before continuing",
        attachments: [],
      });

      assert.deepStrictEqual(runtime.steerTurnImpl.mock.calls[0]?.[0], {
        expectedTurnId,
        messageId: MessageId.make("message-steer"),
        input: "Check this before continuing",
      });
      assert.equal(result.turnId, expectedTurnId);
    }),
  );

  it.effect("defers a Codex steer that lost its race with the end of the turn", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-steer-late");
      const expectedTurnId = asTurnId("turn-ended");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-steer-late"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.steerTurnEffect = Effect.fail(
        new CodexErrors.CodexAppServerRequestError({
          code: -32600,
          errorMessage: "no active turn",
        }),
      );

      const failure = yield* Effect.flip(
        adapter.steerTurn!({
          threadId,
          expectedTurnId,
          messageId: MessageId.make("message-steer-late"),
          input: "Too late",
          attachments: [],
        }),
      );
      runtime.steerTurnEffect = null;

      assert.equal(failure._tag, "ProviderTurnNotSteerableError");
      if (failure._tag === "ProviderTurnNotSteerableError") {
        assert.equal(failure.reason, "turn-ended");
        assert.equal(failure.turnId, expectedTurnId);
      }
    }),
  );

  it.effect("defers a Codex steer of a turn that can't be steered", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-steer-review");
      const expectedTurnId = asTurnId("turn-review");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-steer-review"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      const started = yield* Effect.promise(() => runtime.startImpl());
      // The review still runs: only the refusal's data says the message has to wait.
      runtime.sessionOverride = { ...started, status: "running", activeTurnId: expectedTurnId };
      runtime.steerTurnEffect = Effect.fail(
        new CodexErrors.CodexAppServerRequestError({
          code: -32600,
          errorMessage: "cannot steer a review turn",
          data: {
            message: "cannot steer a review turn",
            codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } },
          },
        }),
      );

      const failure = yield* Effect.flip(
        adapter.steerTurn!({
          threadId,
          expectedTurnId,
          messageId: MessageId.make("message-steer-review"),
          input: "Check this too",
          attachments: [],
        }),
      );
      runtime.steerTurnEffect = null;
      runtime.sessionOverride = null;

      assert.equal(failure._tag, "ProviderTurnNotSteerableError");
      if (failure._tag === "ProviderTurnNotSteerableError") {
        assert.equal(failure.reason, "busy");
        assert.ok(failure.detail.includes("review"));
      }
    }),
  );

  it.effect("does not send a steer into the compaction it started", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-steer-compact");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-steer-compact"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      const compaction = yield* adapter.sendTurn({
        threadId,
        input: "/compact",
        modelSelection: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.3-codex"),
        attachments: [],
      });
      runtime.steerTurnImpl.mockClear();

      const failure = yield* Effect.flip(
        adapter.steerTurn!({
          threadId,
          expectedTurnId: compaction.turnId,
          messageId: MessageId.make("message-steer-compact"),
          input: "And keep the tests",
          attachments: [],
        }),
      );

      assert.equal(failure._tag, "ProviderTurnNotSteerableError");
      if (failure._tag === "ProviderTurnNotSteerableError") {
        assert.equal(failure.reason, "busy");
        assert.ok(failure.detail.includes("compacting"));
      }
      assert.equal(runtime.steerTurnImpl.mock.calls.length, 0);
    }),
  );

  it.effect("keeps a Codex steer request error while the expected turn still runs", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("sess-steer-error");
      const expectedTurnId = asTurnId("turn-running");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-steer-error"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        runtimeMode: "full-access",
      });
      const runtime = sessionRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      const started = yield* Effect.promise(() => runtime.startImpl());
      runtime.sessionOverride = { ...started, status: "running", activeTurnId: expectedTurnId };
      runtime.steerTurnEffect = Effect.fail(
        new CodexErrors.CodexAppServerRequestError({
          code: -32603,
          errorMessage: "steer exploded",
        }),
      );

      const failure = yield* Effect.flip(
        adapter.steerTurn!({
          threadId,
          expectedTurnId,
          messageId: MessageId.make("message-steer-error"),
          input: "Check this",
          attachments: [],
        }),
      );
      runtime.steerTurnEffect = null;
      runtime.sessionOverride = null;

      assert.equal(failure._tag, "ProviderAdapterRequestError");
    }),
  );

  it.effect("maps codex model options for the adapter's bound custom instance id", () => {
    const customInstanceId = ProviderInstanceId.make("codex_personal");
    const customRuntimeFactory = makeRuntimeFactory();
    const customLayer = Layer.effect(
      CodexAdapter,
      Effect.gen(function* () {
        const codexConfig = Schema.decodeSync(CodexSettings)({});
        return yield* makeCodexAdapter(codexConfig, {
          instanceId: customInstanceId,
          makeRuntime: customRuntimeFactory.factory,
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-4"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-custom-instance"),
        runtimeMode: "full-access",
      });
      const runtime = customRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* Effect.ignore(
        adapter.sendTurn({
          threadId: asThreadId("sess-custom-instance"),
          input: "hello",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("codex_personal"),
            "gpt-5.3-codex",
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ),
          attachments: [],
        }),
      );

      assert.deepStrictEqual(runtime.sendTurnImpl.mock.calls[0]?.[0], {
        input: "hello",
        model: "gpt-5.3-codex",
        effort: "high",
        serviceTier: "fast",
      });
    }).pipe(Effect.provide(customLayer));
  });

  it.effect("reports a startup phase that never answered as a request error naming it", () => {
    const runtimes: Array<FakeCodexRuntime> = [];
    const detail =
      "`codex` did not answer the Codex `thread/start` request within 30 seconds. Run `codex` in a terminal to check that it is signed in (`codex login`) and that its MCP servers start.";
    const runtimeFactory = {
      factory: vi.fn((options: CodexSessionRuntimeOptions) => {
        const runtime = new FakeCodexRuntime(options);
        runtime.startEffect = Effect.fail(
          new CodexErrors.CodexAppServerTransportError({
            detail,
            cause: new CodexStartupPhaseTimeout("thread/start", 30_000),
          }),
        );
        runtimes.push(runtime);
        return Effect.succeed(runtime);
      }),
      get lastRuntime(): FakeCodexRuntime | undefined {
        return runtimes.at(-1);
      },
    };
    const layer = makeCodexAdapterTestLayer({
      runtimeFactory,
      prefix: "ryco-codex-startup-deadline-",
    });

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const error = yield* Effect.flip(
        adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-startup-deadline"),
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("sess-startup-deadline"),
          runtimeMode: "full-access",
        }),
      );

      assert.equal(error._tag, "ProviderAdapterRequestError");
      if (error._tag !== "ProviderAdapterRequestError") return;
      assert.equal(error.method, "thread/start");
      assert.equal(error.detail, detail);
      // The failed start closed the hung runtime.
      assert.equal(runtimeFactory.lastRuntime?.closeImpl.mock.calls.length, 1);
      assert.deepStrictEqual(yield* adapter.listSessions(), []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stats and embeds small image attachments before sending a turn", () => {
    const attachmentRuntimeFactory = makeRuntimeFactory();
    const attachmentLayer = makeCodexAdapterTestLayer({
      runtimeFactory: attachmentRuntimeFactory,
      prefix: "ryco-codex-attachment-small-",
    });

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const { attachmentsDir } = yield* ServerConfig;
      const attachment = {
        type: "image" as const,
        id: "thread-codex-attachment-12345678-1234-1234-1234-123456789abc",
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment)!);
      fs.mkdirSync(path.dirname(attachmentPath), { recursive: true });
      fs.writeFileSync(attachmentPath, Uint8Array.from([1, 2, 3, 4]));

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-5"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-attachment-small"),
        runtimeMode: "full-access",
      });
      const runtime = attachmentRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* adapter.sendTurn({
        threadId: asThreadId("sess-attachment-small"),
        input: "What's in this image?",
        attachments: [attachment],
      });

      assert.deepStrictEqual(runtime.sendTurnImpl.mock.calls[0]?.[0], {
        // The model sees the image; the path lets its tools open or copy the file.
        input: `What's in this image?\n\n[Attached image "diagram.png" is saved at: ${attachmentPath}]`,
        attachments: [
          {
            type: "image",
            url: "data:image/png;base64,AQIDBA==",
          },
        ],
      });
    }).pipe(Effect.provide(attachmentLayer));
  });

  it.effect("appends on-disk path lines for file attachments instead of native ingestion", () => {
    const attachmentRuntimeFactory = makeRuntimeFactory();
    const attachmentLayer = makeCodexAdapterTestLayer({
      runtimeFactory: attachmentRuntimeFactory,
      prefix: "ryco-codex-attachment-file-",
    });

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const { attachmentsDir } = yield* ServerConfig;
      const fileAttachment = {
        type: "file" as const,
        id: "thread-codex-file-12345678-1234-1234-1234-123456789abc",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 123456,
      };
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-file"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-attachment-file"),
        runtimeMode: "full-access",
      });
      const runtime = attachmentRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* adapter.sendTurn({
        threadId: asThreadId("sess-attachment-file"),
        input: "Review the report",
        attachments: [fileAttachment],
      });

      assert.deepStrictEqual(runtime.sendTurnImpl.mock.calls[0]?.[0], {
        input: `Review the report\n\n[Attached file] report.pdf (application/pdf, 123456 bytes) saved at: ${path.join(
          attachmentsDir,
          attachmentRelativePath(fileAttachment)!,
        )}`,
      });
    }).pipe(Effect.provide(attachmentLayer));
  });

  it.effect("appends path-less lines for unknown attachments", () => {
    const attachmentRuntimeFactory = makeRuntimeFactory();
    const attachmentLayer = makeCodexAdapterTestLayer({
      runtimeFactory: attachmentRuntimeFactory,
      prefix: "ryco-codex-attachment-unknown-",
    });

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const unknownAttachment = {
        type: "vendor-secret",
        name: "mystery.bin",
        mimeType: "application/octet-stream",
      };
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-unknown"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-attachment-unknown"),
        runtimeMode: "full-access",
      });
      const runtime = attachmentRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      yield* adapter.sendTurn({
        threadId: asThreadId("sess-attachment-unknown"),
        input: "What is this?",
        attachments: [unknownAttachment],
      });

      assert.deepStrictEqual(runtime.sendTurnImpl.mock.calls[0]?.[0], {
        input: `What is this?\n\n[Attached file] mystery.bin (application/octet-stream, size unknown bytes)`,
      });
    }).pipe(Effect.provide(attachmentLayer));
  });

  it.effect("rejects turns that exceed the provider attachment count before reading files", () => {
    const attachmentRuntimeFactory = makeRuntimeFactory();
    const attachmentLayer = makeCodexAdapterTestLayer({
      runtimeFactory: attachmentRuntimeFactory,
      prefix: "ryco-codex-attachment-count-",
    });

    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-6"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("sess-attachment-count"),
        runtimeMode: "full-access",
      });
      const runtime = attachmentRuntimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sendTurnImpl.mockClear();

      const attachments = Array.from(
        { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1 },
        (_, index) => ({
          type: "image" as const,
          id: `thread-codex-count-${index}`,
          name: `image-${index}.png`,
          mimeType: "image/png",
          sizeBytes: 1,
        }),
      );
      const result = yield* adapter
        .sendTurn({
          threadId: asThreadId("sess-attachment-count"),
          input: "too many",
          attachments,
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(result.failure._tag, "ProviderAdapterRequestError");
      assert.equal(
        result.failure.detail,
        `Turn has ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1} attachments; limit is ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}.`,
      );
      assert.equal(runtime.sendTurnImpl.mock.calls.length, 0);
    }).pipe(Effect.provide(attachmentLayer));
  });

  it.effect(
    "rejects persisted attachments that exceed the provider byte limit before base64",
    () => {
      const attachmentRuntimeFactory = makeRuntimeFactory();
      const attachmentLayer = makeCodexAdapterTestLayer({
        runtimeFactory: attachmentRuntimeFactory,
        prefix: "ryco-codex-attachment-large-",
      });

      return Effect.gen(function* () {
        const adapter = yield* CodexAdapter;
        const { attachmentsDir } = yield* ServerConfig;
        const attachment = {
          type: "image" as const,
          id: "thread-codex-large-12345678-1234-1234-1234-123456789abc",
          name: "large.png",
          mimeType: "image/png",
          sizeBytes: 1,
        };
        const attachmentPath = path.join(attachmentsDir, attachmentRelativePath(attachment)!);
        fs.mkdirSync(path.dirname(attachmentPath), { recursive: true });
        fs.writeFileSync(attachmentPath, Buffer.alloc(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1));

        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-7"),
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("sess-attachment-large"),
          runtimeMode: "full-access",
        });
        const runtime = attachmentRuntimeFactory.lastRuntime;
        assert.ok(runtime);
        runtime.sendTurnImpl.mockClear();

        const result = yield* adapter
          .sendTurn({
            threadId: asThreadId("sess-attachment-large"),
            input: "too large",
            attachments: [attachment],
          })
          .pipe(Effect.result);

        assert.equal(result._tag, "Failure");
        assert.equal(result.failure._tag, "ProviderAdapterRequestError");
        assert.match(
          result.failure.detail,
          new RegExp(
            `Attachment 'large\\.png' is ${PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1} bytes; limit is ${PROVIDER_SEND_TURN_MAX_IMAGE_BYTES} bytes\\.`,
          ),
        );
        assert.equal(runtime.sendTurnImpl.mock.calls.length, 0);
      }).pipe(Effect.provide(attachmentLayer));
    },
  );
});

const lifecycleRuntimeFactory = makeRuntimeFactory();
const lifecycleLayer = it.layer(
  Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: lifecycleRuntimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  ),
);

it.effect("CodexAdapter keeps a late A1 exit stamped A1 after starting A2", () => {
  const runtimeFactory = makeRuntimeFactory();
  const layer = makeCodexAdapterTestLayer({
    runtimeFactory,
    prefix: "ryco-codex-runtime-epoch-",
  });
  const threadId = asThreadId("thread-codex-runtime-epoch");
  const runtimeA1 = RuntimeSessionId.make("runtime-codex-a1");
  const runtimeA2 = RuntimeSessionId.make("runtime-codex-a2");

  return Effect.gen(function* () {
    const adapter = yield* CodexAdapter;
    yield* adapter.startSession({
      runtimeSessionId: runtimeA1,
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      threadId,
      runtimeMode: "full-access",
    });
    const firstRuntime = runtimeFactory.lastRuntime;
    assert.ok(firstRuntime);

    const lateEventFiber = yield* adapter.streamEvents.pipe(
      Stream.filter((event) => event.eventId === asEventId("evt-codex-late-a1-exit")),
      Stream.runHead,
      Effect.forkChild,
    );
    firstRuntime.closeImpl.mockImplementation(async () => {
      await Effect.runPromise(
        firstRuntime.emit({
          id: asEventId("evt-codex-late-a1-exit"),
          kind: "session",
          provider: ProviderDriverKind.make("codex"),
          threadId,
          createdAt: new Date().toISOString(),
          method: "session/closed",
          message: "Late A1 exit",
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    yield* adapter.stopSession(threadId);
    yield* adapter.startSession({
      runtimeSessionId: runtimeA2,
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      threadId,
      runtimeMode: "full-access",
    });

    const lateEvent = yield* Fiber.join(lateEventFiber).pipe(Effect.timeout("1 second"));
    assert.equal(lateEvent._tag, "Some");
    if (lateEvent._tag === "Some") {
      assert.equal(lateEvent.value.runtimeSessionId, runtimeA1);
      assert.notEqual(lateEvent.value.runtimeSessionId, runtimeA2);
    }
  }).pipe(Effect.provide(layer));
});

it.effect("CodexAdapter stores a generated image and publishes only its name", () => {
  const runtimeFactory = makeRuntimeFactory();
  const threadId = asThreadId("thread-generated-image");
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  return Effect.gen(function* () {
    const adapter = yield* CodexAdapter;
    yield* adapter.startSession({
      runtimeSessionId: RuntimeSessionId.make("runtime-generated-image"),
      provider: ProviderDriverKind.make("codex"),
      threadId,
      runtimeMode: "full-access",
    });
    const runtime = runtimeFactory.lastRuntime;
    assert.ok(runtime);
    const completions = yield* adapter.streamEvents.pipe(
      Stream.filter((event) => event.type === "item.completed"),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild,
    );
    const complete = (id: string, result: string) =>
      runtime.emit({
        id: asEventId(`evt-${id}`),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId,
        turnId: asTurnId("turn-1"),
        itemId: asItemId(id),
        createdAt: "2026-12-31T00:00:00.000Z",
        method: "item/completed",
        payload: {
          completedAtMs: 1_778_000_000_000,
          threadId,
          turnId: "turn-1",
          item: {
            type: "imageGeneration",
            id,
            status: "completed",
            revisedPrompt: "A red fox",
            result,
          },
        },
      });
    yield* complete("ig_1", png);
    // Not an image: the turn goes on without one.
    yield* complete("ig_2", "AAAA");
    const [stored, bad] = Array.from(
      yield* Fiber.join(completions).pipe(Effect.timeout("10 seconds")),
    );
    assert.ok(stored?.type === "item.completed" && bad?.type === "item.completed");
    assert.equal(stored.payload.title, "Image generation");
    assert.equal(stored.payload.generatedImage?.name, "A red fox.png");
    assert.equal(stored.payload.generatedImage?.width, 1);
    assert.equal(JSON.stringify(stored).includes(png), false);
    assert.equal(stored.payload.status, "completed");
    assert.equal(bad.payload.generatedImage, undefined);
    assert.equal(bad.payload.status, "failed");
  }).pipe(
    Effect.provide(
      makeCodexAdapterTestLayer({ runtimeFactory, prefix: "ryco-codex-generated-image-" }),
    ),
    TestClock.withLive,
  );
});

let lifecycleRuntimeSequence = 0;

function startLifecycleRuntime() {
  return Effect.gen(function* () {
    const adapter = yield* CodexAdapter;
    if (yield* adapter.hasSession(asThreadId("thread-1"))) {
      yield* adapter.stopSession(asThreadId("thread-1"));
    }
    const session = yield* adapter.startSession({
      runtimeSessionId: RuntimeSessionId.make(
        `test-codexadapter-lifecycle-${++lifecycleRuntimeSequence}`,
      ),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      runtimeMode: "full-access",
    });
    const runtime = lifecycleRuntimeFactory.lastRuntime;
    assert.ok(runtime);
    return { adapter, runtime, session };
  });
}

lifecycleLayer("CodexAdapterLive lifecycle", (it) => {
  // Production calls startSession from a request fiber that finishes as soon as
  // the session exists. Starting it in a fiber that finishes reproduces that
  // lifecycle instead of keeping the event consumer alive under the test fiber.
  it.effect("keeps consuming runtime events after the startSession fiber completes", () =>
    Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      const threadId = asThreadId("thread-outlives-start");
      const startSessionFiber = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-outlives-start"),
          provider: ProviderDriverKind.make("codex"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      yield* Fiber.join(startSessionFiber);

      const runtime = lifecycleRuntimeFactory.lastRuntime;
      assert.ok(runtime);

      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);
      yield* runtime.emit({
        id: asEventId("evt-after-start-session"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: "2026-01-01T00:00:00.000Z",
        method: "item/completed",
        threadId,
        turnId: asTurnId("turn-1"),
        itemId: asItemId("msg_after_start"),
        payload: {
          completedAtMs: 1_778_000_000_000,
          threadId: "thread-outlives-start",
          turnId: "turn-1",
          item: {
            type: "agentMessage",
            id: "msg_after_start",
            text: "emitted after startSession returned",
          },
        },
      });

      const firstEvent = yield* Fiber.join(firstEventFiber).pipe(Effect.timeout("10 seconds"));
      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag === "Some") {
        assert.equal(firstEvent.value.type, "item.completed");
      }
    }).pipe(TestClock.withLive),
  );

  it.effect("reverts before the first dropped turn", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      yield* adapter.rollbackThread(session.threadId, {
        numTurns: 2,
        targetTurnId: asTurnId("turn-1"),
        droppedTurnIds: [asTurnId("turn-2"), asTurnId("turn-3")],
      });
      assert.deepStrictEqual(runtime.rollbackThreadImpl.mock.calls, [
        [{ numTurns: 2, beforeTurnId: "turn-2" }],
      ]);
    }),
  );

  it.effect("recycles a provider session when its interrupt RPC never settles", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      runtime.interruptTurnEffect = Effect.never;

      const interruptFiber = yield* adapter.interruptTurn(session.threadId).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("15 seconds");
      yield* Fiber.join(interruptFiber);

      assert.equal(runtime.closeImpl.mock.calls.length, 1);
      assert.equal(yield* adapter.hasSession(session.threadId), false);
    }),
  );

  it.effect("stops an idle parent session when child cancellation fails", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      const exitEvent = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "session.exited"),
        Stream.runHead,
        Effect.forkChild,
      );
      runtime.interruptTurnEffect = Effect.fail(
        new CodexErrors.CodexAppServerTransportError({
          detail: "Child cancellation failed",
          cause: new Error("child gone"),
        }),
      );
      yield* adapter.interruptTurn(session.threadId);
      const settled = yield* Fiber.join(exitEvent);
      assert.equal(settled._tag, "Some");
      assert.equal(runtime.closeImpl.mock.calls.length, 1);
      assert.equal(yield* adapter.hasSession(session.threadId), false);
    }),
  );

  it.effect("preserves child command payloads and ownership", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      const first = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);
      yield* runtime.emit({
        id: asEventId("child-command"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        method: "collabAgent/item",
        threadId: session.threadId,
        payload: {
          agentThreadId: "child",
          lifecycle: "item/completed",
          item: {
            id: "cmd",
            type: "commandExecution",
            command: "cat README.md",
            aggregatedOutput: "Documentation",
            status: "completed",
          },
        },
      });
      const result = yield* Fiber.join(first);
      assert.equal(result._tag, "Some");
      if (result._tag !== "Some" || result.value.type !== "item.completed")
        return assert.fail("Expected child tool completion");
      assert.equal(result.value.payload.agentId, "child");
      assert.equal(result.value.itemId, "child:cmd");
      assert.deepEqual(result.value.payload.data, {
        item: {
          id: "cmd",
          type: "commandExecution",
          command: "cat README.md",
          aggregatedOutput: "Documentation",
          status: "completed",
        },
      });
    }),
  );

  it.effect("routes a completed child message to its own transcript", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      const first = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);
      yield* runtime.emit({
        id: asEventId("child-message"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        method: "collabAgent/item",
        threadId: session.threadId,
        payload: {
          agentThreadId: "child",
          lifecycle: "item/completed",
          item: { id: "message", type: "agentMessage", text: "Detailed child findings" },
        },
      });
      const result = yield* Fiber.join(first);
      assert.equal(result._tag, "Some");
      if (result._tag !== "Some" || result.value.type !== "subagent.message.delta")
        return assert.fail("Expected a child message");
      assert.equal(result.value.payload.subagentId, "child");
      assert.equal(result.value.payload.delta, "Detailed child findings");
      assert.equal(result.value.payload.providerMessageId, "message");
    }),
  );

  it.effect("maps completed agent message items to canonical item.completed events", () =>
    Effect.gen(function* () {
      const { adapter, runtime, session } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-msg-complete"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        method: "item/completed",
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        itemId: asItemId("msg_1"),
        payload: {
          completedAtMs: 1_778_000_000_000,
          threadId: "thread-1",
          turnId: "turn-1",
          item: {
            type: "agentMessage",
            id: "msg_1",
            text: "done",
          },
        },
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "item.completed");
      assert.equal(firstEvent.value.providerInstanceId, ProviderInstanceId.make("codex"));
      assert.equal(firstEvent.value.runtimeSessionId, session.runtimeSessionId);
      if (firstEvent.value.type !== "item.completed") {
        return;
      }
      assert.equal(firstEvent.value.itemId, "msg_1");
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(firstEvent.value.payload.itemType, "assistant_message");
    }),
  );

  it.effect(
    "names the subagent threads a collab tool call addressed in the canonical payload",
    () =>
      Effect.gen(function* () {
        const { adapter, runtime, session } = yield* startLifecycleRuntime();
        const eventsFiber = yield* Stream.take(adapter.streamEvents, 3).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );
        const item = (
          status: "inProgress" | "completed",
          receiverThreadIds: ReadonlyArray<string>,
        ) => ({
          type: "collabAgentToolCall",
          id: "collab_1",
          tool: "spawnAgent",
          status,
          senderThreadId: "parent-thread",
          receiverThreadIds,
          prompt: "Inspect the retry flow.",
          model: null,
          reasoningEffort: null,
          agentsStates: {},
        });
        const base = {
          kind: "notification" as const,
          provider: ProviderDriverKind.make("codex"),
          createdAt: new Date().toISOString(),
          threadId: asThreadId("thread-1"),
          turnId: asTurnId("turn-1"),
          itemId: asItemId("collab_1"),
        };
        yield* runtime.emit({
          ...base,
          id: asEventId("evt-collab-start"),
          method: "item/started",
          payload: {
            startedAtMs: 1_778_000_000_000,
            threadId: "thread-1",
            turnId: "turn-1",
            item: item("inProgress", [" child-a ", "", "child-b"]),
          },
        });
        yield* runtime.emit({
          ...base,
          id: asEventId("evt-collab-complete"),
          method: "item/completed",
          payload: {
            completedAtMs: 1_778_000_000_100,
            threadId: "thread-1",
            turnId: "turn-1",
            item: item("completed", []),
          },
        });
        // A child thread's own collab call reaches the adapter untyped.
        yield* runtime.emit({
          ...base,
          id: asEventId("evt-child-collab"),
          method: "collabAgent/item",
          threadId: session.threadId,
          payload: {
            agentThreadId: "child-a",
            lifecycle: "item/started",
            item: item("inProgress", ["grandchild"]),
          },
        });
        const events = Array.from(yield* Fiber.join(eventsFiber));
        assert.deepEqual(
          events.map((event) =>
            event.type === "item.started" ||
            event.type === "item.updated" ||
            event.type === "item.completed"
              ? [event.type, event.payload.itemType, event.payload.receiverThreadIds]
              : [event.type],
          ),
          [
            ["item.started", "collab_agent_tool_call", ["child-a", "child-b"]],
            ["item.completed", "collab_agent_tool_call", undefined],
            ["item.updated", "collab_agent_tool_call", ["grandchild"]],
          ],
        );
        const completed = events[1];
        assert.ok(completed?.type === "item.completed");
        assert.equal("receiverThreadIds" in completed.payload, false);
      }),
  );

  it.effect("shows Ryco HTML tool items by page title, without the page markup", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const eventsFiber = yield* Stream.take(adapter.streamEvents, 2).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );
      const item = (status: "inProgress" | "completed") => ({
        type: "mcpToolCall",
        id: "mcp_1",
        server: "ryco_agent_control",
        tool: "ryco_html_render",
        status,
        arguments: {
          html: "<!doctype html><script>drawSecretChart()</script>",
          title: "Quarterly revenue",
          height: 420,
        },
      });
      const base = {
        kind: "notification" as const,
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        itemId: asItemId("mcp_1"),
      };
      yield* runtime.emit({
        ...base,
        id: asEventId("evt-html-start"),
        method: "item/started",
        payload: {
          startedAtMs: 1_778_000_000_000,
          threadId: "thread-1",
          turnId: "turn-1",
          item: item("inProgress"),
        },
      });
      yield* runtime.emit({
        ...base,
        id: asEventId("evt-html-complete"),
        method: "item/completed",
        payload: {
          completedAtMs: 1_778_000_000_100,
          threadId: "thread-1",
          turnId: "turn-1",
          item: item("completed"),
        },
      });
      const events = Array.from(yield* Fiber.join(eventsFiber));
      assert.deepEqual(
        events.map((event) =>
          event.type === "item.started" || event.type === "item.completed"
            ? [event.type, event.payload.itemType, event.payload.title, event.payload.detail]
            : [event.type],
        ),
        [
          ["item.started", "mcp_tool_call", "Rendered HTML", "Quarterly revenue"],
          ["item.completed", "mcp_tool_call", "Rendered HTML", "Quarterly revenue"],
        ],
      );
      const completed = events[1];
      if (completed?.type !== "item.completed") return assert.fail("Expected a completion");
      assert.deepEqual(
        (completed.payload.data as { item: { arguments: unknown } }).item.arguments,
        { title: "Quarterly revenue", height: 420, htmlChars: 49 },
      );
      for (const event of events)
        assert.equal(JSON.stringify(event.payload).includes("drawSecretChart"), false);
    }),
  );

  it.effect("maps completed plan items to canonical proposed-plan completion events", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-plan-complete"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        method: "item/completed",
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        itemId: asItemId("plan_1"),
        payload: {
          completedAtMs: 1_778_000_000_000,
          threadId: "thread-1",
          turnId: "turn-1",
          item: {
            type: "plan",
            id: "plan_1",
            text: "## Final plan\n\n- one\n- two",
          },
        },
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "turn.proposed.completed");
      if (firstEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(firstEvent.value.payload.planMarkdown, "## Final plan\n\n- one\n- two");
    }),
  );

  it.effect("maps plan deltas to canonical proposed-plan delta events", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-plan-delta"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        method: "item/plan/delta",
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        itemId: asItemId("plan_1"),
        payload: {
          threadId: "thread-1",
          turnId: "turn-1",
          itemId: "plan_1",
          delta: "## Final plan",
        },
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "turn.proposed.delta");
      if (firstEvent.value.type !== "turn.proposed.delta") {
        return;
      }
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(firstEvent.value.payload.delta, "## Final plan");
    }),
  );

  it.effect("maps session/closed lifecycle events to canonical session.exited runtime events", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-session-closed"),
        kind: "session",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "session/closed",
        message: "Session stopped",
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "session.exited");
      if (firstEvent.value.type !== "session.exited") {
        return;
      }
      assert.equal(firstEvent.value.threadId, "thread-1");
      assert.equal(firstEvent.value.payload.reason, "Session stopped");
    }),
  );

  it.effect("maps retryable Codex error notifications to runtime.warning", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-retryable-error"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "error",
        turnId: asTurnId("turn-1"),
        payload: {
          threadId: "thread-1",
          turnId: "turn-1",
          error: {
            message: "Reconnecting... 2/5",
          },
          willRetry: true,
        },
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "runtime.warning");
      if (firstEvent.value.type !== "runtime.warning") {
        return;
      }
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(firstEvent.value.payload.message, "Reconnecting... 2/5");
    }),
  );

  it.effect("maps process stderr notifications to runtime.warning", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-process-stderr"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "process/stderr",
        turnId: asTurnId("turn-1"),
        message: "The filename or extension is too long. (os error 206)",
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "runtime.warning");
      if (firstEvent.value.type !== "runtime.warning") {
        return;
      }
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(
        firstEvent.value.payload.message,
        "The filename or extension is too long. (os error 206)",
      );
    }),
  );

  it.effect("maps fatal websocket stderr notifications to runtime.error", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-process-stderr-websocket"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "process/stderr",
        turnId: asTurnId("turn-1"),
        message:
          "2026-03-31T18:14:06.833399Z ERROR codex_api::endpoint::responses_websocket: failed to connect to websocket: HTTP error: 503 Service Unavailable, url: wss://chatgpt.com/backend-api/codex/responses",
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "runtime.error");
      if (firstEvent.value.type !== "runtime.error") {
        return;
      }
      assert.equal(firstEvent.value.turnId, "turn-1");
      assert.equal(firstEvent.value.payload.class, "provider_error");
      assert.equal(
        firstEvent.value.payload.message,
        "2026-03-31T18:14:06.833399Z ERROR codex_api::endpoint::responses_websocket: failed to connect to websocket: HTTP error: 503 Service Unavailable, url: wss://chatgpt.com/backend-api/codex/responses",
      );
    }),
  );

  it.effect("keeps a failed turn/completed whose codexErrorInfo is not in the pinned schema", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-turn-completed-unknown-error-literal"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "turn/completed",
        turnId: asTurnId("turn-1"),
        payload: {
          threadId: "thread-1",
          turn: {
            id: "turn-1",
            status: "failed",
            items: [],
            error: { message: "Rate limit reached", codexErrorInfo: "rateLimitExceeded" },
          },
        },
      } satisfies ProviderEvent);

      // The client hands a notification strict decoding rejects over raw; the mapper reads it
      // structurally so the turn still completes.
      const firstEvent = yield* Fiber.join(firstEventFiber).pipe(Effect.timeout("2 seconds"));
      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") return;
      const completed = firstEvent.value;
      assert.equal(completed.type, "turn.completed");
      if (completed.type !== "turn.completed") return;
      assert.equal(completed.turnId, "turn-1");
      assert.equal(completed.payload.state, "failed");
      assert.equal(completed.payload.errorMessage, "Rate limit reached");
    }).pipe(TestClock.withLive),
  );

  it.effect("classifies an exhausted usageLimitExceeded error as usage_limit with its reset", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const eventsFiber = yield* Stream.take(adapter.streamEvents, 2).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );
      const resetsAtSeconds = Math.floor(Date.now() / 1000) + 3_600;

      yield* runtime.emit({
        id: asEventId("evt-rate-limits-exhausted"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "account/rateLimits/updated",
        payload: {
          rateLimits: { primary: { usedPercent: 100, resetsAt: resetsAtSeconds } },
        },
      } satisfies ProviderEvent);
      yield* runtime.emit({
        id: asEventId("evt-usage-limit-error"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "error",
        turnId: asTurnId("turn-1"),
        payload: {
          threadId: "thread-1",
          turnId: "turn-1",
          error: { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" },
          willRetry: false,
        },
      } satisfies ProviderEvent);

      const [rateLimits, error] = Array.from(yield* Fiber.join(eventsFiber));
      assert.equal(rateLimits?.type, "account.rate-limits.updated");
      if (rateLimits?.type === "account.rate-limits.updated") {
        assert.deepEqual(rateLimits.payload.usageLimitState, {
          exhausted: true,
          resetAt: new Date(resetsAtSeconds * 1000).toISOString(),
        });
      }
      assert.equal(error?.type, "runtime.error");
      if (error?.type !== "runtime.error") return;
      assert.equal(error.turnId, "turn-1");
      assert.equal(error.payload.class, "usage_limit");
      assert.equal(error.payload.resetAt, new Date(resetsAtSeconds * 1000).toISOString());
    }),
  );

  it.effect("keeps a non-limit Codex error as provider_error", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-non-limit-error"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "error",
        turnId: asTurnId("turn-1"),
        payload: {
          threadId: "thread-1",
          turnId: "turn-1",
          error: { message: "Bad request", codexErrorInfo: "badRequest" },
          willRetry: false,
        },
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);
      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some" || firstEvent.value.type !== "runtime.error") return;
      assert.equal(firstEvent.value.payload.class, "provider_error");
      assert.equal(firstEvent.value.payload.resetAt, undefined);
    }),
  );

  it.effect("preserves request type when mapping serverRequest/resolved", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-request-resolved"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "serverRequest/resolved",
        requestKind: "command",
        requestId: ApprovalRequestId.make("req-1"),
        payload: {
          threadId: "thread-1",
          requestId: "req-1",
        },
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "request.resolved");
      if (firstEvent.value.type !== "request.resolved") {
        return;
      }
      assert.equal(firstEvent.value.payload.requestType, "command_execution_approval");
    }),
  );

  it.effect("preserves file-read request type when mapping serverRequest/resolved", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-file-read-request-resolved"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "serverRequest/resolved",
        requestKind: "file-read",
        requestId: ApprovalRequestId.make("req-file-read-1"),
        payload: {
          threadId: "thread-1",
          requestId: "req-file-read-1",
        },
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "request.resolved");
      if (firstEvent.value.type !== "request.resolved") {
        return;
      }
      assert.equal(firstEvent.value.payload.requestType, "file_read_approval");
    }),
  );

  it.effect("preserves explicit empty multi-select user-input answers", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      const event: ProviderEvent = {
        id: asEventId("evt-user-input-empty"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "item/tool/requestUserInput/answered",
        payload: {
          answers: {
            scope: {
              answers: [],
            },
          },
        },
      };

      yield* runtime.emit(event);
      const firstEvent = yield* Fiber.join(firstEventFiber);

      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "user-input.resolved");
      if (firstEvent.value.type !== "user-input.resolved") {
        return;
      }
      assert.deepEqual(firstEvent.value.payload.answers, {
        scope: [],
      });
    }),
  );

  it.effect("maps windowsSandbox/setupCompleted to session state and warning on failure", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const eventsFiber = yield* Stream.runCollect(Stream.take(adapter.streamEvents, 2)).pipe(
        Effect.forkChild,
      );

      const event: ProviderEvent = {
        id: asEventId("evt-windows-sandbox-failed"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "windowsSandbox/setupCompleted",
        message: "Sandbox setup failed",
        payload: {
          mode: "unelevated",
          success: false,
          error: "unsupported environment",
        },
      };

      yield* runtime.emit(event);
      const events = Array.from(yield* Fiber.join(eventsFiber));

      assert.equal(events.length, 2);

      const firstEvent = events[0];
      const secondEvent = events[1];

      assert.equal(firstEvent?.type, "session.state.changed");
      if (firstEvent?.type === "session.state.changed") {
        assert.equal(firstEvent.payload.state, "error");
        assert.equal(firstEvent.payload.reason, "Sandbox setup failed");
      }

      assert.equal(secondEvent?.type, "runtime.warning");
      if (secondEvent?.type === "runtime.warning") {
        assert.equal(secondEvent.payload.message, "Sandbox setup failed");
      }
    }),
  );

  it.effect(
    "maps native optional cards separately from blocking requests while work continues",
    () =>
      Effect.gen(function* () {
        const { adapter, runtime } = yield* startLifecycleRuntime();
        const eventsFiber = yield* Stream.runCollect(Stream.take(adapter.streamEvents, 2)).pipe(
          Effect.forkChild,
        );
        yield* runtime.emit({
          id: asEventId("optional-card"),
          kind: "notification",
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("thread-1"),
          createdAt: new Date().toISOString(),
          method: "item/agentMessage/optionalQuestions",
          requestId: ApprovalRequestId.make("optional:1"),
          turnId: TurnId.make("turn-1"),
          itemId: ProviderItemId.make("item-1"),
          payload: {
            threadId: "native-thread",
            questions: [
              {
                id: "0",
                header: "Question",
                question: "Audience?",
                options: [],
                multiSelect: false,
              },
            ],
            nonBlocking: true,
          },
        });
        yield* runtime.emit({
          id: asEventId("optional-work"),
          kind: "notification",
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("thread-1"),
          createdAt: new Date().toISOString(),
          method: "item/agentMessage/delta",
          turnId: TurnId.make("turn-1"),
          itemId: ProviderItemId.make("work"),
          textDelta: "Continuing",
          payload: {
            threadId: "native-thread",
            turnId: "turn-1",
            itemId: "work",
            delta: "Continuing",
          },
        });
        const events = Array.from(yield* Fiber.join(eventsFiber));
        assert.equal(events[0]?.type, "user-input.requested");
        if (events[0]?.type === "user-input.requested") {
          assert.equal(events[0].payload.nonBlocking, true);
          assert.equal(events[0].itemId, "item-1");
          assert.equal(events[0].turnId, "turn-1");
        }
        assert.equal(events[1]?.type, "content.delta");
      }),
  );

  it.effect(
    "maps requestUserInput requests and answered notifications to canonical user-input events",
    () =>
      Effect.gen(function* () {
        const { adapter, runtime } = yield* startLifecycleRuntime();
        const eventsFiber = yield* Stream.runCollect(Stream.take(adapter.streamEvents, 2)).pipe(
          Effect.forkChild,
        );

        yield* runtime.emit({
          id: asEventId("evt-user-input-requested"),
          kind: "request",
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("thread-1"),
          createdAt: new Date().toISOString(),
          method: "item/tool/requestUserInput",
          requestId: ApprovalRequestId.make("req-user-input-1"),
          payload: {
            autoResolutionMs: 10,
            isBlocking: false,
            itemId: "item-user-input-1",
            threadId: "thread-1",
            turnId: "turn-1",
            questions: [
              {
                id: "sandbox_mode",
                header: "Sandbox",
                question: "Which mode should be used?",
                options: [
                  {
                    label: "workspace-write",
                    description: "Allow workspace writes only",
                  },
                ],
              },
            ],
          },
        } satisfies ProviderEvent);
        yield* runtime.emit({
          id: asEventId("evt-user-input-resolved"),
          kind: "notification",
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("thread-1"),
          createdAt: new Date().toISOString(),
          method: "item/tool/requestUserInput/answered",
          requestId: ApprovalRequestId.make("req-user-input-1"),
          payload: {
            answers: {
              sandbox_mode: {
                answers: ["workspace-write"],
              },
            },
          },
        } satisfies ProviderEvent);

        const events = Array.from(yield* Fiber.join(eventsFiber));
        assert.equal(events[0]?.type, "user-input.requested");
        if (events[0]?.type === "user-input.requested") {
          assert.equal(events[0].requestId, "req-user-input-1");
          assert.equal(events[0].payload.nonBlocking, undefined);
          assert.equal(events[0].payload.questions[0]?.id, "sandbox_mode");
          assert.equal(events[0].payload.questions[0]?.multiSelect, false);
        }

        assert.equal(events[1]?.type, "user-input.resolved");
        if (events[1]?.type === "user-input.resolved") {
          assert.equal(events[1].requestId, "req-user-input-1");
          assert.deepEqual(events[1].payload.answers, {
            sandbox_mode: "workspace-write",
          });
        }
      }),
  );

  it.effect("maps MCP elicitations to canonical user-input events, cancelled ones included", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const eventsFiber = yield* Stream.runCollect(Stream.take(adapter.streamEvents, 3)).pipe(
        Effect.forkChild,
      );
      const question = {
        id: "decision",
        header: "Codex Computer Use",
        question: 'Allow Computer Use to use "TextEdit"?',
        options: [
          { label: "Allow once", description: "Ask again next time" },
          { label: "Deny", description: "Don't allow it" },
        ],
        multiSelect: false,
      };
      const base = {
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        turnId: asTurnId("turn-1"),
        requestId: ApprovalRequestId.make("req-elicitation-1"),
      };
      yield* runtime.emit({
        ...base,
        id: asEventId("evt-elicitation-requested"),
        kind: "request",
        method: "mcpServer/elicitation/request",
        payload: { questions: [question], serverName: "node_repl", mode: "form" },
      } satisfies ProviderEvent);
      yield* runtime.emit({
        ...base,
        id: asEventId("evt-elicitation-answered"),
        kind: "notification",
        method: "mcpServer/elicitation/request/answered",
        payload: { answers: { decision: "Allow once" }, action: "accept" },
      } satisfies ProviderEvent);
      yield* runtime.emit({
        ...base,
        id: asEventId("evt-elicitation-cancelled"),
        kind: "notification",
        method: "mcpServer/elicitation/request/answered",
        requestId: ApprovalRequestId.make("req-elicitation-2"),
        payload: { answers: {}, action: "cancel", cancelled: true },
      } satisfies ProviderEvent);

      const events = Array.from(yield* Fiber.join(eventsFiber));
      assert.equal(events[0]?.type, "user-input.requested");
      if (events[0]?.type === "user-input.requested") {
        assert.equal(events[0].requestId, "req-elicitation-1");
        assert.equal(events[0].payload.nonBlocking, undefined);
        assert.deepEqual(events[0].payload.questions, [question]);
      }
      assert.equal(events[1]?.type, "user-input.resolved");
      if (events[1]?.type === "user-input.resolved") {
        assert.deepEqual(events[1].payload, { answers: { decision: "Allow once" } });
      }
      assert.equal(events[2]?.type, "user-input.resolved");
      if (events[2]?.type === "user-input.resolved") {
        assert.equal(events[2].requestId, "req-elicitation-2");
        assert.deepEqual(events[2].payload, { answers: {}, cancelled: true });
      }
    }),
  );

  it.effect("unwraps Codex token usage payloads for context window events", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-codex-thread-token-usage-updated"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        createdAt: new Date().toISOString(),
        method: "thread/tokenUsage/updated",
        payload: {
          threadId: "thread-1",
          turnId: "turn-1",
          tokenUsage: {
            total: {
              inputTokens: 11_833,
              cachedInputTokens: 3456,
              outputTokens: 6,
              reasoningOutputTokens: 0,
              totalTokens: 11_839,
            },
            last: {
              inputTokens: 120,
              cachedInputTokens: 0,
              outputTokens: 6,
              reasoningOutputTokens: 0,
              totalTokens: 126,
            },
            modelContextWindow: 258_400,
          },
        },
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);
      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some") {
        return;
      }
      assert.equal(firstEvent.value.type, "thread.token-usage.updated");
      if (firstEvent.value.type !== "thread.token-usage.updated") {
        return;
      }

      assert.deepEqual(firstEvent.value.payload.usage, {
        processedUsage: {
          scope: "session",
          sessionId: "thread-1",
          inputTokens: 11_833,
          cachedInputTokens: 3456,
          outputTokens: 6,
          reasoningOutputTokens: 0,
          totalTokens: 11_839,
        },
        usedTokens: 126,
        totalProcessedTokens: 11_839,
        maxTokens: 258_400,
        inputTokens: 120,
        cachedInputTokens: 0,
        outputTokens: 6,
        reasoningOutputTokens: 0,
        lastUsedTokens: 126,
        lastInputTokens: 120,
        lastCachedInputTokens: 0,
        lastOutputTokens: 6,
        lastReasoningOutputTokens: 0,
        compactsAutomatically: true,
        compactsOnRequest: true,
      });
    }),
  );

  it.effect("uses native mutation responses and omits the objective on status-only edits", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const native = {
        threadId: "provider-thread-1",
        objective: "Ship the migration",
        status: "complete" as const,
        tokenBudget: 1000,
        tokensUsed: 750,
        timeUsedSeconds: 60,
        createdAt: 1_787_011_200,
        updatedAt: 1_787_011_275,
      };
      runtime.getGoal = Effect.succeed({ goal: native });
      const setGoal = vi
        .spyOn(runtime, "setGoal")
        .mockImplementation(() => Effect.succeed({ goal: native }));
      const canonical = yield* adapter.getThreadGoal!(asThreadId("thread-1"), null);
      assert.ok(canonical);
      assert.equal(canonical.tokensUsed, 750);
      const result = yield* adapter.setThreadGoal!(asThreadId("thread-1"), {
        ...canonical,
        status: "paused",
        synchronization: {
          requestId: "pause",
          state: "pending",
          action: "set",
          fields: ["status"],
        },
      });
      assert.ok(result);
      assert.equal(result.tokensUsed, 750);
      assert.equal(result.status, "complete");
      assert.deepEqual(setGoal.mock.calls[0]?.[0], { status: "paused" });
      yield* adapter.setThreadGoal!(asThreadId("thread-1"), {
        ...canonical,
        status: "active",
        createdAt: "2026-08-19T00:00:00.000Z",
        synchronization: {
          requestId: "replace",
          state: "pending",
          action: "set",
          fields: ["objective", "status"],
        },
      });
      assert.equal(setGoal.mock.calls[1]?.[0].objective, native.objective);
      yield* adapter.setThreadGoal!(asThreadId("thread-1"), {
        ...canonical,
        tokenBudget: 2000,
        synchronization: {
          requestId: "budget",
          state: "pending",
          action: "set",
          fields: ["tokenBudget"],
        },
      });
      assert.deepEqual(setGoal.mock.calls[2]?.[0], { tokenBudget: 2000 });
    }),
  );

  it.effect("maps Codex goal updates to the canonical thread goal", () =>
    Effect.gen(function* () {
      const { adapter, runtime } = yield* startLifecycleRuntime();
      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);

      yield* runtime.emit({
        id: asEventId("evt-codex-thread-goal-updated"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        method: "thread/goal/updated",
        payload: {
          threadId: "provider-thread-1",
          goal: {
            threadId: "provider-thread-1",
            objective: "Finish the integration",
            status: "active",
            tokenBudget: 40_000,
            tokensUsed: 1_200,
            timeUsedSeconds: 75,
            createdAt: 1_787_011_200,
            updatedAt: 1_787_011_275,
          },
        },
      } satisfies ProviderEvent);

      const firstEvent = yield* Fiber.join(firstEventFiber);
      assert.equal(firstEvent._tag, "Some");
      if (firstEvent._tag !== "Some" || firstEvent.value.type !== "thread.goal.updated") return;
      assert.deepEqual(firstEvent.value.payload.goal, {
        objective: "Finish the integration",
        status: "active",
        tokenBudget: 40_000,
        tokensUsed: 1_200,
        timeUsedSeconds: 75,
        createdAt: "2026-08-18T00:00:00.000Z",
        updatedAt: "2026-08-18T00:01:15.000Z",
      });
    }),
  );
});

const scopedLifecycleRuntimeFactory = makeScopedRuntimeFactory();
const scopedLifecycleLayer = it.layer(
  Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: scopedLifecycleRuntimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  ),
);

scopedLifecycleLayer("CodexAdapterLive scoped lifecycle", (it) => {
  it.effect("closes the externally owned session scope on stopSession", () =>
    Effect.gen(function* () {
      scopedLifecycleRuntimeFactory.releasedThreadIds.length = 0;
      const adapter = yield* CodexAdapter;

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-9"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-stop"),
        runtimeMode: "full-access",
      });

      const runtime = scopedLifecycleRuntimeFactory.lastRuntime;
      assert.ok(runtime);

      yield* adapter.stopSession(asThreadId("thread-stop"));

      assert.equal(runtime.closeImpl.mock.calls.length, 1);
      assert.deepStrictEqual(scopedLifecycleRuntimeFactory.releasedThreadIds, [
        asThreadId("thread-stop"),
      ]);
      assert.equal(yield* adapter.hasSession(asThreadId("thread-stop")), false);
    }),
  );
});

const scopedFailureRuntimeFactory = makeScopedRuntimeFactory({ failConstruction: true });
const scopedFailureLayer = it.layer(
  Layer.effect(
    CodexAdapter,
    Effect.gen(function* () {
      const codexConfig = Schema.decodeSync(CodexSettings)({});
      return yield* makeCodexAdapter(codexConfig, {
        makeRuntime: scopedFailureRuntimeFactory.factory,
      });
    }),
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(providerSessionDirectoryTestLayer),
    Layer.provideMerge(NodeServices.layer),
  ),
);

scopedFailureLayer("CodexAdapterLive scoped startup failure", (it) => {
  it.effect("closes the externally owned session scope when startSession fails", () =>
    Effect.gen(function* () {
      scopedFailureRuntimeFactory.releasedThreadIds.length = 0;
      const adapter = yield* CodexAdapter;

      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-codexadapter-10"),
          provider: ProviderDriverKind.make("codex"),
          threadId: asThreadId("thread-fail"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(result.failure._tag, "ProviderAdapterProcessError");
      assert.deepStrictEqual(scopedFailureRuntimeFactory.releasedThreadIds, [
        asThreadId("thread-fail"),
      ]);
      assert.equal(yield* adapter.hasSession(asThreadId("thread-fail")), false);
    }),
  );
});

it.effect("flushes managed native logs when the adapter layer shuts down", () =>
  Effect.gen(function* () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-codex-adapter-native-log-"));
    const basePath = path.join(tempDir, "provider-native.ndjson");
    const runtimeFactory = makeRuntimeFactory();
    const scope = yield* Scope.make("sequential");
    let scopeClosed = false;

    try {
      const layer = Layer.effect(
        CodexAdapter,
        Effect.gen(function* () {
          const codexConfig = Schema.decodeSync(CodexSettings)({});
          return yield* makeCodexAdapter(codexConfig, {
            makeRuntime: runtimeFactory.factory,
            nativeEventLogPath: basePath,
          });
        }),
      ).pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
        Layer.provideMerge(ServerSettingsService.layerTest()),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      );
      const context = yield* Layer.buildWithScope(layer, scope);
      const adapter = yield* Effect.service(CodexAdapter).pipe(Effect.provide(context));

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-codexadapter-11"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-logger"),
        runtimeMode: "full-access",
      });

      const runtime = runtimeFactory.lastRuntime;
      assert.ok(runtime);

      const firstEventFiber = yield* Stream.runHead(adapter.streamEvents).pipe(Effect.forkChild);
      yield* runtime.emit({
        id: asEventId("evt-native-log"),
        kind: "notification",
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-logger"),
        createdAt: new Date().toISOString(),
        method: "process/stderr",
        message: "native flush test",
      } satisfies ProviderEvent);
      yield* Fiber.join(firstEventFiber);

      yield* Scope.close(scope, Exit.void);
      scopeClosed = true;

      const threadLogPath = path.join(tempDir, "thread-logger.native.log");
      assert.equal(fs.existsSync(threadLogPath), true);
      const contents = fs.readFileSync(threadLogPath, "utf8");
      assert.match(contents, /NTIVE: .*"message":"native flush test"/);
    } finally {
      if (!scopeClosed) {
        yield* Scope.close(scope, Exit.void);
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }),
);

describe("CodexAdapter prompt suggestions", () => {
  const completedTurn = (status: "completed" | "failed", turnId: string): ProviderEvent => ({
    id: asEventId(`evt-turn-${turnId}-${status}`),
    kind: "notification",
    provider: ProviderDriverKind.make("codex"),
    threadId: asThreadId("thread-suggest"),
    createdAt: new Date().toISOString(),
    method: "turn/completed",
    turnId: asTurnId(turnId),
    payload: {
      threadId: "thread-suggest",
      turn: {
        id: turnId,
        status,
        items: [],
        ...(status === "failed" ? { error: { message: "boom" } } : {}),
      },
    },
  });

  const run = (input: {
    readonly enabled: boolean;
    readonly status: "completed" | "failed";
    readonly sample: string | null;
    /** Start the turn with `/compact` first, so the completion is the compaction's. */
    readonly compaction?: boolean;
  }) => {
    const runtimeFactory = makeRuntimeFactory();
    const layer = Layer.effect(
      CodexAdapter,
      Effect.gen(function* () {
        return yield* makeCodexAdapter(Schema.decodeSync(CodexSettings)({}), {
          makeRuntime: runtimeFactory.factory,
          promptSuggestionsEnabled: Effect.succeed(input.enabled),
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-codex-suggest-" })),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );
    return Effect.gen(function* () {
      const adapter = yield* CodexAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make(`runtime-codex-suggest-${input.status}`),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-suggest"),
        runtimeMode: "full-access",
      });
      const runtime = runtimeFactory.lastRuntime;
      assert.ok(runtime);
      runtime.sampleThreadImpl.mockResolvedValue(input.sample);
      const turnId = input.compaction ? "turn-compact" : "turn-7";
      if (input.compaction) {
        yield* adapter.sendTurn({
          threadId: asThreadId("thread-suggest"),
          input: "/compact",
          attachments: [],
        });
      }
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) => event.type === "turn.completed" || event.type === "turn.prompt-suggestion",
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.timeout("1 second"),
        Effect.option,
        Effect.forkChild,
      );
      yield* runtime.emit(completedTurn(input.status, turnId));
      const events = yield* Fiber.join(eventsFiber);
      yield* adapter.stopSession(asThreadId("thread-suggest"));
      return { events, sampleCalls: runtime.sampleThreadImpl.mock.calls };
    }).pipe(Effect.provide(layer), TestClock.withLive);
  };

  it.effect("samples the next prompt after a completed turn and publishes it for that turn", () =>
    Effect.gen(function* () {
      const { events, sampleCalls } = yield* run({
        enabled: true,
        status: "completed",
        sample: '  "commit it"  ',
      });
      assert.deepEqual(sampleCalls, [
        [{ turnId: "turn-7", prompt: CODEX_PROMPT_SUGGESTION_PROMPT }],
      ]);
      assert.equal(events._tag, "Some");
      if (events._tag !== "Some") return;
      const suggestion = Array.from(events.value).find(
        (event) => event.type === "turn.prompt-suggestion",
      );
      assert.equal(suggestion?.turnId, "turn-7");
      assert.equal(suggestion?.threadId, "thread-suggest");
      assert.deepEqual(suggestion?.payload, { suggestion: "commit it" });
    }),
  );

  it.effect("publishes nothing when the sample has no text", () =>
    Effect.gen(function* () {
      const { events, sampleCalls } = yield* run({
        enabled: true,
        status: "completed",
        sample: "  ",
      });
      assert.equal(sampleCalls.length, 1);
      // Only the completion arrives, so two events never do.
      assert.equal(events._tag, "None");
    }),
  );

  it.effect("never samples after a failed turn or while the setting is off", () =>
    Effect.gen(function* () {
      const failed = yield* run({ enabled: true, status: "failed", sample: "x" });
      assert.equal(failed.sampleCalls.length, 0);
      const off = yield* run({ enabled: false, status: "completed", sample: "x" });
      assert.equal(off.sampleCalls.length, 0);
      const compacted = yield* run({
        enabled: true,
        status: "completed",
        sample: "x",
        compaction: true,
      });
      assert.equal(compacted.sampleCalls.length, 0);
    }),
  );
});
