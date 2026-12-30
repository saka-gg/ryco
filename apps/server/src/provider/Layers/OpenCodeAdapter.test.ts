import { stageComputerTurn } from "../../computer/computerTurnLifecycle.ts";
import type { AgentControlProviderBridge } from "../../agentControl/ProviderInjection.ts";
import assert from "node:assert/strict";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
  Scope,
  Queue,
  Stream,
  Tracer,
} from "effect";
import { TestClock } from "effect/testing";
import { beforeEach } from "vite-plus/test";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";

import {
  ApprovalRequestId,
  type ComposerSourceControlContext,
  OpenCodeSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { createModelSelection } from "@ryco/shared/model";
import { formatSourceControlContextsForAgent } from "@ryco/shared/sourceControlContextFormatter";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { agentControlHostContext } from "../../agentControl/ProviderInjection.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import type { OpenCodeAdapterShape } from "../Services/OpenCodeAdapter.ts";
import { isMissingConversationError } from "../resumeFailure.ts";
import { TOOL_UPDATE_HEARTBEAT_MS } from "../toolUpdateGate.ts";
import {
  buildOpenCodePermissionRules,
  isOpenCodeNativeAttachment,
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  type OpenCodeRuntimeShape,
  OPENCODE_NATIVE_ATTACHMENT_MAX_BYTES,
} from "../opencodeRuntime.ts";
import {
  drainRuntimeEvents,
  makeRetentionProbe,
  type RetentionProbe,
} from "../testUtils/adapterRetention.ts";
import {
  appendOpenCodeAssistantTextDelta,
  makeOpenCodeAdapter,
  mergeOpenCodeAssistantText,
} from "./OpenCodeAdapter.ts";

// Test-local service tag so the rest of the file can keep using `yield* OpenCodeAdapter`.
class OpenCodeAdapter extends Context.Service<OpenCodeAdapter, OpenCodeAdapterShape>()(
  "test/OpenCodeAdapter",
) {}

const asThreadId = (value: string): ThreadId => ThreadId.make(value);

type MessageEntry = {
  info: {
    id: string;
    role: "user" | "assistant";
  };
  parts: Array<unknown>;
};

const runtimeMock = {
  state: {
    mcpAddCalls: [] as Array<{ name: string; directory: string }>,
    startCalls: [] as string[],
    sessionCreateUrls: [] as string[],
    sessionGetCalls: [] as string[],
    sessionUpdateCalls: [] as string[],
    resumableSession: null as { id: string; directory?: string } | null,
    /** What `session.get` throws for a session that is not resumable; unset: a legacy 404. */
    sessionGetError: undefined as unknown,
    authHeaders: [] as Array<string | null>,
    abortCalls: [] as string[],
    abortErrorSessionIds: new Set<string>(),
    permissionRespondCalls: [] as Array<{
      sessionID: string;
      permissionID: string;
      response?: "once" | "always" | "reject";
    }>,
    pendingPermissions: [] as Array<{
      id: string;
      sessionID: string;
      permission: string;
      patterns: string[];
      metadata: Record<string, unknown>;
      always: string[];
    }>,
    pendingQuestions: [] as Array<{
      id: string;
      sessionID: string;
      questions: Array<{
        header: string;
        question: string;
        options: Array<{ label: string; description: string }>;
        multiple?: boolean;
      }>;
    }>,
    questionReplyCalls: [] as Array<{ requestID: string; answers: Array<Array<string>> }>,
    closeCalls: [] as string[],
    revertCalls: [] as Array<{ sessionID: string; messageID?: string }>,
    forkCalls: [] as Array<{ sessionID: string; messageID?: string }>,
    /** Messages of sessions other than the root (forks). */
    messagesBySession: new Map<string, MessageEntry[]>(),
    /** Overrides how many messages a fork keeps; default is everything before the boundary. */
    forkRetainedCount: null as number | null,
    /** Emit a session.created for the fork through the live event stream while forking. */
    announceFork: false,
    sessionUpdateInputs: [] as Array<{ sessionID: string; permission?: unknown }>,
    liveEvents: null as null | { queue: unknown[]; wake: (() => void) | null; closed: boolean },
    promptCalls: [] as Array<unknown>,
    promptAsyncError: null as Error | null,
    promptAsyncHandler: null as
      | ((input: unknown, signal: AbortSignal | undefined) => Promise<void>)
      | null,
    closeError: null as Error | null,
    messages: [] as MessageEntry[],
    children: [] as Array<unknown>,
    subscribedEvents: [] as unknown[],
    subscribeError: null as Error | null,
    streamReadError: null as Error | null,
    startupOrder: [] as string[],
    /** What `global.health` reports. */
    healthVersion: "1.18.18",
    sdkClients: [] as Array<{ baseUrl: string; directory: string }>,
    /** What `command.list` answers. */
    commands: [] as Array<unknown>,
    commandListCalls: [] as Array<{ directory?: string } | undefined>,
    commandListError: null as Error | null,
    commandCalls: [] as Array<unknown>,
    commandSignals: [] as Array<AbortSignal | undefined>,
    /** Answers `session.command`; unset: it answers at once. */
    commandHandler: null as
      | ((input: unknown, signal: AbortSignal | undefined) => Promise<unknown>)
      | null,
  },
  reset() {
    this.state.mcpAddCalls.length = 0;
    this.state.startCalls.length = 0;
    this.state.sessionCreateUrls.length = 0;
    this.state.sessionGetCalls.length = 0;
    this.state.sessionUpdateCalls.length = 0;
    this.state.resumableSession = null;
    this.state.sessionGetError = undefined;
    this.state.authHeaders.length = 0;
    this.state.abortCalls.length = 0;
    this.state.abortErrorSessionIds.clear();
    this.state.permissionRespondCalls.length = 0;
    this.state.pendingPermissions = [];
    this.state.pendingQuestions = [];
    this.state.questionReplyCalls.length = 0;
    this.state.closeCalls.length = 0;
    this.state.revertCalls.length = 0;
    this.state.forkCalls.length = 0;
    this.state.messagesBySession.clear();
    this.state.forkRetainedCount = null;
    this.state.announceFork = false;
    this.state.sessionUpdateInputs.length = 0;
    this.state.liveEvents = null;
    this.state.promptCalls.length = 0;
    this.state.promptAsyncError = null;
    this.state.promptAsyncHandler = null;
    this.state.closeError = null;
    this.state.messages = [];
    this.state.children = [];
    this.state.subscribedEvents = [];
    this.state.subscribeError = null;
    this.state.streamReadError = null;
    this.state.startupOrder = [];
    this.state.healthVersion = "1.18.18";
    this.state.sdkClients.length = 0;
    this.state.commands = [];
    this.state.commandListCalls.length = 0;
    this.state.commandListError = null;
    this.state.commandCalls.length = 0;
    this.state.commandSignals.length = 0;
    this.state.commandHandler = null;
  },
};

const OpenCodeRuntimeTestDouble: OpenCodeRuntimeShape = {
  startOpenCodeServerProcess: ({ binaryPath }) =>
    Effect.gen(function* () {
      runtimeMock.state.startCalls.push(binaryPath);
      const url = "http://127.0.0.1:4301";
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          runtimeMock.state.closeCalls.push(url);
          if (runtimeMock.state.closeError) {
            throw runtimeMock.state.closeError;
          }
        }),
      );
      return {
        url,
        exitCode: Effect.never,
      };
    }),
  connectToOpenCodeServer: ({ serverUrl, serverPassword }) =>
    Effect.gen(function* () {
      const url = serverUrl ?? "http://127.0.0.1:4301";
      // Unconditionally register a scope finalizer for test observability —
      // preserves the `closeCalls` / `closeError` probes that the existing
      // suites rely on. Production code never attaches a finalizer to an
      // external server (it simply returns `Effect.succeed(...)`).
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          runtimeMock.state.closeCalls.push(url);
          if (runtimeMock.state.closeError) {
            throw runtimeMock.state.closeError;
          }
        }),
      );
      return {
        url,
        ...(serverPassword ? { serverPassword } : {}),
        exitCode: null,
        external: Boolean(serverUrl),
      };
    }),
  runOpenCodeCommand: () => Effect.succeed({ stdout: "", stderr: "", code: 0 }),
  createOpenCodeSdkClient: ({ baseUrl, directory, serverPassword }) =>
    Effect.succeed({
      mcp: {
        add: async (input: { name: string; directory: string }) => {
          runtimeMock.state.mcpAddCalls.push(input);
          return { data: {} };
        },
      },
      global: {
        health: async () => ({
          data: { healthy: true, version: runtimeMock.state.healthVersion },
        }),
      },
      command: {
        list: async (parameters?: { directory?: string }) => {
          runtimeMock.state.commandListCalls.push(parameters);
          if (runtimeMock.state.commandListError) throw runtimeMock.state.commandListError;
          return { data: runtimeMock.state.commands };
        },
      },
      session: {
        command: async (input: unknown, options?: { signal?: AbortSignal }) => {
          runtimeMock.state.commandCalls.push(input);
          runtimeMock.state.commandSignals.push(options?.signal);
          if (runtimeMock.state.commandHandler) {
            return runtimeMock.state.commandHandler(input, options?.signal);
          }
          return { data: { info: { id: "command-reply", role: "assistant" }, parts: [] } };
        },
        create: async () => {
          runtimeMock.state.sessionCreateUrls.push(baseUrl);
          runtimeMock.state.authHeaders.push(
            serverPassword ? `Basic ${btoa(`opencode:${serverPassword}`)}` : null,
          );
          return { data: { id: `${baseUrl}/session` } };
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          runtimeMock.state.sessionGetCalls.push(sessionID);
          if (runtimeMock.state.resumableSession?.id === sessionID) {
            return { data: runtimeMock.state.resumableSession };
          }
          throw runtimeMock.state.sessionGetError ?? { response: { status: 404 } };
        },
        update: async (input: { sessionID: string; permission?: unknown }) => {
          runtimeMock.state.sessionUpdateCalls.push(input.sessionID);
          runtimeMock.state.sessionUpdateInputs.push(input);
          return { data: runtimeMock.state.resumableSession };
        },
        abort: async ({ sessionID }: { sessionID: string }) => {
          runtimeMock.state.abortCalls.push(sessionID);
          if (runtimeMock.state.abortErrorSessionIds.has(sessionID)) {
            throw new Error(`abort failed for ${sessionID}`);
          }
        },
        promptAsync: async (input: unknown, options?: { signal?: AbortSignal }) => {
          runtimeMock.state.promptCalls.push(input);
          if (runtimeMock.state.promptAsyncHandler) {
            return runtimeMock.state.promptAsyncHandler(input, options?.signal);
          }
          if (runtimeMock.state.promptAsyncError) {
            throw runtimeMock.state.promptAsyncError;
          }
        },
        messages: async ({ sessionID }: { sessionID: string }) => {
          runtimeMock.state.startupOrder.push("history");
          return {
            data: runtimeMock.state.messagesBySession.get(sessionID) ?? runtimeMock.state.messages,
          };
        },
        fork: async ({ sessionID, messageID }: { sessionID: string; messageID?: string }) => {
          runtimeMock.state.forkCalls.push({ sessionID, ...(messageID ? { messageID } : {}) });
          const forkId = `${sessionID}/fork-${runtimeMock.state.forkCalls.length}`;
          const boundary = runtimeMock.state.messages.findIndex(
            (entry) => entry.info.id === messageID,
          );
          const kept = runtimeMock.state.forkRetainedCount ?? Math.max(0, boundary);
          runtimeMock.state.messagesBySession.set(
            forkId,
            runtimeMock.state.messages.slice(0, kept),
          );
          const live = runtimeMock.state.liveEvents;
          if (runtimeMock.state.announceFork && live) {
            live.queue.push({
              type: "session.created",
              properties: {
                sessionID: forkId,
                info: { id: forkId, parentID: sessionID, title: "Fork", directory: "/tmp" },
              },
            });
            live.wake?.();
            live.wake = null;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return { data: { id: forkId } };
        },
        children: async () => ({ data: runtimeMock.state.children }),
        revert: async ({ sessionID, messageID }: { sessionID: string; messageID?: string }) => {
          runtimeMock.state.revertCalls.push({
            sessionID,
            ...(messageID ? { messageID } : {}),
          });
          if (!messageID) {
            runtimeMock.state.messages = [];
            return;
          }

          const targetIndex = runtimeMock.state.messages.findIndex(
            (entry) => entry.info.id === messageID,
          );
          runtimeMock.state.messages =
            targetIndex >= 0
              ? runtimeMock.state.messages.slice(0, targetIndex + 1)
              : runtimeMock.state.messages;
        },
      },
      event: {
        subscribe: async () => {
          if (runtimeMock.state.subscribeError) throw runtimeMock.state.subscribeError;
          return {
            stream: (async function* () {
              runtimeMock.state.startupOrder.push("stream");
              if (runtimeMock.state.streamReadError) throw runtimeMock.state.streamReadError;
              for (const event of runtimeMock.state.subscribedEvents) {
                yield event;
              }
              const live = runtimeMock.state.liveEvents;
              if (live) {
                // Tests push live events and close the stream when they finish.
                for (;;) {
                  while (live.queue.length > 0) yield live.queue.shift();
                  if (live.closed) break;
                  await new Promise<void>((resolve) => {
                    live.wake = resolve;
                  });
                }
              }
            })(),
          };
        },
      },
      permission: {
        list: async () => ({ data: runtimeMock.state.pendingPermissions }),
        respond: async (input: {
          sessionID: string;
          permissionID: string;
          response?: "once" | "always" | "reject";
        }) => {
          runtimeMock.state.permissionRespondCalls.push(input);
        },
      },
      question: {
        list: async () => ({ data: runtimeMock.state.pendingQuestions }),
        reply: async (input: { requestID: string; answers: Array<Array<string>> }) => {
          runtimeMock.state.questionReplyCalls.push(input);
        },
      },
    } as unknown as OpencodeClient).pipe(
      Effect.tap(() =>
        Effect.sync(() => runtimeMock.state.sdkClients.push({ baseUrl, directory })),
      ),
    ),
  loadOpenCodeInventory: () =>
    Effect.fail(
      new OpenCodeRuntimeError({
        operation: "loadOpenCodeInventory",
        detail: "OpenCodeRuntimeTestDouble.loadOpenCodeInventory not used in this test",
        cause: null,
      }),
    ),
};

const providerSessionDirectoryTestLayer = Layer.succeed(ProviderSessionDirectory, {
  upsert: () => Effect.void,
  getProvider: () =>
    Effect.die(new Error("ProviderSessionDirectory.getProvider is not used in test")),
  getBinding: () => Effect.succeed(Option.none()),
  listActiveBindings: () => Effect.succeed([]),
  listBindings: () => Effect.succeed([]),
});

// The adapter now receives its settings as a plain argument (the old design
// read from `ServerSettingsService` internally). The test-only
// `ServerSettingsService` below is still kept because other dependencies in
// the layer graph reach for it — but the routing values the assertions
// probe (serverUrl, serverPassword) must be threaded directly through the
// decoded `OpenCodeSettings`.
const openCodeAdapterTestSettings = Schema.decodeSync(OpenCodeSettings)({
  binaryPath: "fake-opencode",
  serverUrl: "http://127.0.0.1:9999",
  serverPassword: "secret-password",
});

const OpenCodeAdapterTestLayer = Layer.effect(
  OpenCodeAdapter,
  makeOpenCodeAdapter(openCodeAdapterTestSettings),
).pipe(
  Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
  Layer.provideMerge(
    ServerSettingsService.layerTest({
      providers: {
        opencode: {
          binaryPath: "fake-opencode",
          serverUrl: "http://127.0.0.1:9999",
          serverPassword: "secret-password",
        },
      },
    }),
  ),
  Layer.provideMerge(providerSessionDirectoryTestLayer),
  Layer.provideMerge(NodeServices.layer),
);

beforeEach(() => {
  runtimeMock.reset();
});

const sleep = (ms: number) =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const makeChildSession = (id: string, parentID: string) => ({
  id,
  slug: id,
  projectID: "project-1",
  directory: "/tmp/project",
  parentID,
  title: "Child work",
  version: "test",
  time: {
    created: Date.now(),
    updated: Date.now(),
  },
});

const taskRoot = "http://127.0.0.1:9999/session";
const nativeTaskPart = (status: "running" | "completed" | "error", background = false) => ({
  id: "native-task",
  sessionID: taskRoot,
  messageID: "native-message",
  type: "tool",
  callID: "native-call",
  tool: "task",
  state: {
    status,
    input: { description: "Inspect native lifecycle", subagent_type: "explore" },
    title: "Inspect native lifecycle",
    time: { start: 1, end: 2 },
    ...(status === "error"
      ? { error: "Task failed" }
      : {
          metadata: {
            sessionId: "native-child",
            model: { providerID: "test", modelID: "child-model" },
            background,
          },
          output: "<task_result>Inspection finished</task_result>",
        }),
  },
});
const nativePartEvent = (part: unknown) => ({
  type: "message.part.updated",
  properties: { sessionID: taskRoot, part },
});
const taskSentinel = () =>
  nativePartEvent({
    ...nativeTaskPart("completed"),
    id: "sentinel",
    callID: "sentinel",
    tool: "read",
  });
const bashPart = (state: Record<string, unknown>, sessionID = taskRoot) => ({
  id: "bash-part",
  sessionID,
  messageID: "bash-message",
  type: "tool",
  callID: "bash-call",
  tool: "bash",
  state,
});

const retentionToolPart = (call: string, state: Record<string, unknown>) => ({
  id: `retention-part-${call}`,
  sessionID: taskRoot,
  messageID: "retention-message",
  type: "tool",
  callID: call,
  tool: "bash",
  state,
});
const RETENTION_RUNNING_UPDATES = 20;

// Plain function: an Effect.gen frame would keep its last call's tracked parts alive. Each update
// is a distinct part object, as OpenCode sends the whole part again; a running bash part carries
// its output so far in `metadata.output`, so retained running updates grow quadratically.
function queueRetentionToolCall(live: { queue: unknown[] }, probe: RetentionProbe, call: string) {
  const input = { command: `cat ${call}` };
  live.queue.push(
    nativePartEvent(probe.track(retentionToolPart(call, { status: "pending", input, raw: "" }))),
  );
  for (let update = 1; update <= RETENTION_RUNNING_UPDATES; update += 1) {
    const state = {
      status: "running",
      input,
      title: input.command,
      metadata: { output: probe.payload(200 * update) },
      time: { start: 1 },
    };
    live.queue.push(nativePartEvent(probe.track(retentionToolPart(call, state))));
  }
  const completed = {
    status: "completed",
    input,
    output: probe.payload(),
    title: input.command,
    metadata: {},
    time: { start: 1, end: 2 },
  };
  live.queue.push(nativePartEvent(probe.track(retentionToolPart(call, completed))));
}

it.layer(OpenCodeAdapterTestLayer)("OpenCodeAdapterLive", (it) => {
  it.effect(
    "projects native Task failures without losing tool rows or duplicating child identity",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("native-task-failure");
        const child = makeChildSession("native-child", taskRoot);
        runtimeMock.state.subscribedEvents = [
          { type: "session.created", properties: { info: child } },
          nativePartEvent(nativeTaskPart("running")),
          nativePartEvent(nativeTaskPart("running")),
          { type: "session.idle", properties: { sessionID: child.id } },
          nativePartEvent(nativeTaskPart("error")),
          nativePartEvent(nativeTaskPart("error")),
          taskSentinel(),
        ];
        const fiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.takeUntil((event) => event.itemId === "sentinel"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("native-failure"),
          threadId,
          runtimeMode: "full-access",
        });
        const events = yield* Fiber.join(fiber).pipe(Effect.timeout("2 seconds"));
        const starts = events.filter((event) => event.type === "subagent.started");
        const terminals = events.filter((event) => event.type === "subagent.completed");
        assert.equal(starts.length, 1);
        assert.equal(terminals.length, 1);
        assert.equal(terminals[0]?.payload.status, "failed");
        assert.equal(
          terminals[0]?.payload.subagent.subagentId,
          starts[0]?.payload.subagent.subagentId,
        );
        assert.equal(terminals[0]?.payload.subagent.model, "test/child-model");
        assert.equal(terminals[0]?.payload.subagent.parentProviderItemId, "native-call");
        // Two running and two failed parts arrive. The second running part repeats what clients
        // already show, so the tool-update gate drops it; terminal updates always pass.
        assert.equal(events.filter((event) => event.itemId === "native-call").length, 3);
        yield* adapter.stopSession(threadId);
      }),
  );

  it.effect("emits a running bash part only when what clients show changes", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("bash-tool-updates");
      const input = { command: "bun run test", description: "Run tests" };
      const outputUpTo = (lines: number) =>
        Array.from({ length: lines }, (_, line) => `line ${line + 1}\n`).join("");
      runtimeMock.state.subscribedEvents = [
        // OpenCode streams the tool input into `raw` while the part is pending.
        ...["", '{"command":', '{"command":"bun run test"'].map((raw) =>
          nativePartEvent(bashPart({ status: "pending", input: {}, raw })),
        ),
        // Bash rewrites the part with the output so far for every chunk.
        ...Array.from({ length: 40 }, (_, chunk) =>
          nativePartEvent(
            bashPart({
              status: "running",
              input,
              metadata: { output: outputUpTo(chunk + 1) },
              time: { start: 1 },
            }),
          ),
        ),
        ...Array.from({ length: 6 }, (_, chunk) =>
          nativePartEvent(
            bashPart({
              status: "running",
              input,
              title: "Run tests",
              metadata: { output: outputUpTo(41 + chunk) },
              time: { start: 1 },
            }),
          ),
        ),
        nativePartEvent(
          bashPart({
            status: "completed",
            input,
            output: outputUpTo(46),
            title: "Run tests",
            metadata: { output: outputUpTo(46) },
            time: { start: 1, end: 2 },
          }),
        ),
        taskSentinel(),
      ];
      const fiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.takeUntil((event) => event.itemId === "sentinel"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("bash-tool-updates"),
        threadId,
        runtimeMode: "full-access",
      });
      const events = Array.from(yield* Fiber.join(fiber).pipe(Effect.timeout("2 seconds")));
      const toolEvents = events.filter((event) => event.itemId === "bash-call");
      // Without the gate: 3 started, 46 updated, 1 completed.
      assert.deepEqual(
        toolEvents.map((event) => event.type),
        ["item.started", "item.updated", "item.updated", "item.completed"],
      );
      assert.deepEqual(
        toolEvents.map((event) => (event.type === "item.updated" ? event.payload.title : null)),
        [null, "bash", "Run tests", null],
      );
      const completed = toolEvents.at(-1);
      assert.equal(
        completed?.type === "item.completed" ? completed.payload.detail : undefined,
        outputUpTo(46),
      );
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("re-emits an unchanged running tool once its heartbeat has passed", () => {
    const live = { queue: [] as unknown[], wake: null as (() => void) | null, closed: false };
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("bash-tool-heartbeat");
      runtimeMock.state.liveEvents = live;
      // Startup primes the stream with its first event before reading history.
      runtimeMock.state.subscribedEvents = [{ type: "server.connected", properties: {} }];
      const received = yield* Queue.unbounded<ProviderRuntimeEvent>();
      yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.runForEach((event) => Queue.offer(received, event)),
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("bash-tool-heartbeat"),
        threadId,
        runtimeMode: "full-access",
      });
      const running = (chunk: number) =>
        nativePartEvent(
          bashPart({
            status: "running",
            input: { command: "bun run test" },
            metadata: { output: "line\n".repeat(chunk) },
            time: { start: 1 },
          }),
        );
      // Events are handled in order and a terminal part always passes, so receiving the sentinel
      // means every chunk sent before it was handled at the current clock.
      const send = (...events: Array<unknown>) =>
        Effect.gen(function* () {
          live.queue.push(...events, taskSentinel());
          live.wake?.();
          live.wake = null;
          const updates: Array<ProviderRuntimeEvent> = [];
          for (;;) {
            const event = yield* Queue.take(received);
            if (event.itemId === "sentinel") return updates;
            if (event.itemId === "bash-call") updates.push(event);
          }
        });

      const first = yield* send(running(1), running(2));
      yield* TestClock.adjust(TOOL_UPDATE_HEARTBEAT_MS - 1);
      const beforeHeartbeat = yield* send(running(3));
      yield* TestClock.adjust(1);
      const atHeartbeat = yield* send(running(4), running(5));

      assert.deepEqual(
        [first, beforeHeartbeat, atHeartbeat].map((updates) => updates.length),
        [1, 0, 1],
      );
      const [heartbeat] = atHeartbeat;
      assert.equal(heartbeat?.type === "item.updated" ? heartbeat.payload.title : null, "bash");
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          live.closed = true;
          live.wake?.();
        }),
      ),
    );
  });

  it.effect("gates a child-session tool's subagent.updated with its item.updated", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("child-bash-tool-updates");
      const child = makeChildSession("bash-child", taskRoot);
      const childPartEvent = (part: unknown) => ({
        type: "message.part.updated",
        properties: { sessionID: child.id, part },
      });
      runtimeMock.state.subscribedEvents = [
        { type: "session.created", properties: { sessionID: child.id, info: child } },
        ...Array.from({ length: 10 }, (_, chunk) =>
          childPartEvent(
            bashPart(
              {
                status: "running",
                input: { command: "ls" },
                metadata: { output: "file\n".repeat(chunk + 1) },
                time: { start: 1 },
              },
              child.id,
            ),
          ),
        ),
        taskSentinel(),
      ];
      const fiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.takeUntil((event) => event.itemId === "sentinel"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("child-bash-tool-updates"),
        threadId,
        runtimeMode: "full-access",
      });
      const events = Array.from(yield* Fiber.join(fiber).pipe(Effect.timeout("2 seconds")));
      assert.equal(events.filter((event) => event.type === "subagent.started").length, 1);
      // Only the tool branch's updates (their summary is the tool title); without the gate: 10.
      const toolSubagentUpdates = events.filter(
        (event) => event.type === "subagent.updated" && event.payload.summary === "bash",
      );
      assert.equal(toolSubagentUpdates.length, 1);
      const toolUpdates = events.filter(
        (event) => event.type === "item.updated" && event.itemId === "bash-call",
      );
      assert.equal(toolUpdates.length, 1);
      const [toolUpdate] = toolUpdates;
      assert.equal(
        toolUpdate?.type === "item.updated" ? toolUpdate.payload.agentId : undefined,
        toolSubagentUpdates[0]?.type === "subagent.updated"
          ? String(toolSubagentUpdates[0].payload.subagent.subagentId)
          : null,
      );
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps background Tasks running until a native completion notification", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("native-task-background");
      const notice = {
        type: "text",
        id: "notice",
        sessionID: taskRoot,
        messageID: "notice-message",
        synthetic: true,
        text: '<task id="native-child" state="completed"><task_result>Background finished</task_result></task>',
      };
      runtimeMock.state.subscribedEvents = [
        nativePartEvent(nativeTaskPart("completed", true)),
        { type: "session.idle", properties: { sessionID: "native-child" } },
        nativePartEvent(notice),
        nativePartEvent(notice),
        taskSentinel(),
      ];
      const fiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.takeUntil((event) => event.itemId === "sentinel"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("native-background"),
        threadId,
        runtimeMode: "full-access",
      });
      const events = yield* Fiber.join(fiber).pipe(Effect.timeout("2 seconds"));
      const terminals = events.filter((event) => event.type === "subagent.completed");
      assert.equal(terminals.length, 1);
      assert.equal(terminals[0]?.payload.summary, "Background finished");
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reconstructs Task terminals on resume and deduplicates buffered live replay", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("native-task-history");
      runtimeMock.state.resumableSession = { id: taskRoot };
      runtimeMock.state.messages = [
        { info: { id: "native-message", role: "assistant" }, parts: [nativeTaskPart("completed")] },
      ];
      runtimeMock.state.children = [makeChildSession("native-child", taskRoot)];
      const ids: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        runtimeMock.state.subscribedEvents = [
          nativePartEvent(nativeTaskPart("completed")),
          taskSentinel(),
        ];
        const fiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.takeUntil((event) => event.itemId === "sentinel"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make(`native-history-${attempt}`),
          threadId,
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: taskRoot },
        });
        const events = yield* Fiber.join(fiber).pipe(Effect.timeout("2 seconds"));
        const terminals = events.filter((event) => event.type === "subagent.completed");
        assert.equal(terminals.length, 1);
        assert.equal(terminals[0]?.payload.subagent.model, "test/child-model");
        ids.push(terminals[0]!.eventId);
        yield* adapter.stopSession(threadId);
      }
      assert.equal(ids[0], ids[1]);
      assert.deepEqual(runtimeMock.state.startupOrder, ["stream", "history", "stream", "history"]);
    }),
  );

  it.effect("interrupts active native Tasks even without child-session discovery", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("native-task-interrupt");
      runtimeMock.state.subscribedEvents = [
        nativePartEvent(nativeTaskPart("running")),
        taskSentinel(),
      ];
      const ready = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.takeUntil((event) => event.itemId === "sentinel"),
        Stream.runDrain,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("native-interrupt"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* Fiber.join(ready).pipe(Effect.timeout("2 seconds"));
      const completed = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) => event.threadId === threadId && event.type === "subagent.completed",
        ),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.interruptTurn(threadId);
      const events = yield* Fiber.join(completed).pipe(Effect.timeout("2 seconds"));
      assert.equal(events[0]?.type, "subagent.completed");
      if (events[0]?.type === "subagent.completed")
        assert.equal(events[0].payload.status, "stopped");
      assert.ok(runtimeMock.state.abortCalls.includes("native-child"));
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("does not publish or abort a reused session when subscription startup fails", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("native-subscribe-failure");
      runtimeMock.state.resumableSession = { id: taskRoot };
      runtimeMock.state.subscribeError = new Error("subscription unavailable");
      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("native-subscribe-failure"),
          threadId,
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: taskRoot },
        })
        .pipe(Effect.exit);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(runtimeMock.state.abortCalls, []);
      assert.equal(
        (yield* adapter.listSessions()).some((session) => session.threadId === threadId),
        false,
      );
    }),
  );

  it.effect("cleans up when the lazy event stream fails on its first read", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("native-lazy-subscribe-failure");
      runtimeMock.state.streamReadError = new Error("lazy fetch failed");
      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("native-lazy-failure"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.exit);
      assert.equal(result._tag, "Failure");
      assert.equal(
        (yield* adapter.listSessions()).some((session) => session.threadId === threadId),
        false,
      );
      assert.deepEqual(runtimeMock.state.abortCalls, [taskRoot]);
    }),
  );

  it.effect("reuses a configured OpenCode server URL instead of spawning a local server", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;

      const session = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-1"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode"),
        runtimeMode: "full-access",
      });

      assert.equal(session.provider, "opencode");
      assert.equal(session.threadId, "thread-opencode");
      assert.deepEqual(runtimeMock.state.startCalls, []);
      assert.deepEqual(runtimeMock.state.sessionCreateUrls, ["http://127.0.0.1:9999"]);
      assert.deepEqual(runtimeMock.state.authHeaders, [
        `Basic ${btoa("opencode:secret-password")}`,
      ]);
    }),
  );

  it.effect("stops a configured-server session without trying to own server lifecycle", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-1"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode"),
        runtimeMode: "full-access",
      });

      yield* adapter.stopSession(asThreadId("thread-opencode"));

      assert.deepEqual(runtimeMock.state.startCalls, []);
      assert.deepEqual(
        runtimeMock.state.abortCalls.includes("http://127.0.0.1:9999/session"),
        true,
      );
    }),
  );

  it.effect("re-adopts the durable native session cursor after an in-memory restart", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const firstThreadId = asThreadId("thread-opencode-resume-first");
      const first = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-resume-first"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: firstThreadId,
        runtimeMode: "full-access",
      });
      const cursor = first.resumeCursor as { schemaVersion: number; sessionId: string };
      runtimeMock.state.resumableSession = {
        id: cursor.sessionId,
        directory: "/tmp/project",
      };
      yield* adapter.stopSession(firstThreadId);

      const resumed = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-resume-second"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode-resume-second"),
        runtimeMode: "approval-required",
        resumeCursor: cursor,
      });

      assert.deepEqual(resumed.resumeCursor, first.resumeCursor);
      assert.deepEqual(runtimeMock.state.sessionGetCalls, [cursor.sessionId]);
      assert.deepEqual(runtimeMock.state.sessionUpdateCalls, [cursor.sessionId]);
      assert.equal(runtimeMock.state.sessionCreateUrls.length, 1);
      yield* adapter.stopSession(asThreadId("thread-opencode-resume-second"));
    }),
  );

  const resumeMissingSession = (sessionGetError: unknown) =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.sessionGetError = sessionGetError;
      const exit = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-resume-missing"),
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-opencode-resume-missing"),
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: "ses_gone" },
        })
        .pipe(Effect.exit);
      assert.deepEqual(runtimeMock.state.sessionGetCalls, ["ses_gone"]);
      // Never a silent new session: the orchestrator decides between fresh and a handoff.
      assert.equal(runtimeMock.state.sessionCreateUrls.length, 0);
      assert.equal(Exit.isFailure(exit), true);
      return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    });

  it.effect("fails a resume of a session OpenCode no longer has as a missing session", () =>
    Effect.gen(function* () {
      for (const sessionGetError of [
        // What the SDK throws for the server's 404 answer.
        new Error("Resource not found: /home/u/.local/share/opencode/storage/session/ses_gone", {
          cause: {
            status: 404,
            body: { name: "NotFoundError", data: { message: "Resource not found" } },
          },
        }),
        // Older SDKs threw the response itself.
        { response: { status: 404 } },
      ]) {
        runtimeMock.reset();
        const failure = yield* resumeMissingSession(sessionGetError);
        assert.equal(isMissingConversationError(failure), true);
        assert.match(String(Reflect.get(failure ?? {}, "detail")), /^Session not found: ses_gone/);
      }
    }),
  );

  it.effect("keeps any other failure of the session lookup on resume", () =>
    Effect.gen(function* () {
      const failure = yield* resumeMissingSession(
        new Error("Internal server error", { cause: { status: 500, body: {} } }),
      );
      assert.equal(isMissingConversationError(failure), false);
      assert.equal(Reflect.get(failure ?? {}, "detail"), "Internal server error");
    }),
  );

  it.effect("stops hydrated child sessions with their parent session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.children = [makeChildSession("child-session-stop", rootSessionId)];

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-child-stop"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode-child-stop"),
        runtimeMode: "full-access",
      });
      yield* sleep(10);
      yield* adapter.stopSession(asThreadId("thread-opencode-child-stop"));

      assert.deepEqual(runtimeMock.state.abortCalls, [rootSessionId, "child-session-stop"]);
    }),
  );

  it.effect("interrupts active child sessions with the parent turn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.children = [makeChildSession("child-session-interrupt", rootSessionId)];
      const threadId = asThreadId("thread-opencode-child-interrupt");

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-child-interrupt"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* sleep(10);
      yield* adapter.interruptTurn(threadId);

      assert.deepEqual(runtimeMock.state.abortCalls, [rootSessionId, "child-session-interrupt"]);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("still interrupts children when the parent interrupt fails", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.children = [makeChildSession("child-session-recovery", rootSessionId)];
      runtimeMock.state.abortErrorSessionIds.add(rootSessionId);
      const threadId = asThreadId("thread-opencode-child-interrupt-recovery");

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-child-interrupt-recovery"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* sleep(10);
      const error = yield* adapter.interruptTurn(threadId).pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterRequestError");
      assert.deepEqual(runtimeMock.state.abortCalls, [rootSessionId, "child-session-recovery"]);
      runtimeMock.state.abortErrorSessionIds.clear();
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("routes child permission responses to the session that owns the request", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const rootSessionId = "http://127.0.0.1:9999/session";
      const childSessionId = "child-session-approval";
      runtimeMock.state.subscribedEvents = [
        {
          type: "session.created",
          properties: {
            sessionID: childSessionId,
            info: makeChildSession(childSessionId, rootSessionId),
          },
        },
        {
          type: "permission.asked",
          properties: {
            id: "permission-child-1",
            sessionID: childSessionId,
            permission: "bash",
            patterns: ["git status"],
            metadata: {},
            always: [],
          },
        },
      ];
      const threadId = asThreadId("thread-opencode-child-approval");

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-child-approval"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* sleep(10);
      yield* adapter.respondToRequest(
        threadId,
        ApprovalRequestId.make("permission-child-1"),
        "accept",
      );

      assert.deepEqual(runtimeMock.state.permissionRespondCalls, [
        {
          sessionID: childSessionId,
          permissionID: "permission-child-1",
          response: "once",
        },
      ]);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("recovers pending approval requests from child sessions", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const rootSessionId = "http://127.0.0.1:9999/session";
      const childSessionId = "child-session-recovered-approval";
      runtimeMock.state.children = [makeChildSession(childSessionId, rootSessionId)];
      runtimeMock.state.pendingPermissions = [
        {
          id: "permission-recovered-child-1",
          sessionID: childSessionId,
          permission: "bash",
          patterns: ["git status"],
          metadata: {},
          always: [],
        },
      ];
      const threadId = asThreadId("thread-opencode-recovered-child-approval");
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-recovered-child-approval"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "approval-required",
      });
      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));

      const recoveredRequest = events.find((event) => event.type === "request.opened");
      assert.equal(recoveredRequest?.type, "request.opened");
      if (recoveredRequest?.type === "request.opened") {
        assert.equal(recoveredRequest.requestId, "permission-recovered-child-1");
      }
      yield* adapter.respondToRequest(
        threadId,
        ApprovalRequestId.make("permission-recovered-child-1"),
        "accept",
      );
      assert.deepEqual(runtimeMock.state.permissionRespondCalls, [
        {
          sessionID: childSessionId,
          permissionID: "permission-recovered-child-1",
          response: "once",
        },
      ]);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("emits one session.exited event when stopping a session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-stop-event");
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-3"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* adapter.stopSession(threadId);

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      assert.equal(
        events.every(
          (event) =>
            event.providerInstanceId === ProviderInstanceId.make("opencode") &&
            event.runtimeSessionId === RuntimeSessionId.make("test-opencodeadapter-3"),
        ),
        true,
      );
      assert.deepEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "session.exited"],
      );
    }),
  );

  it.effect("clears session state even when cleanup finalizers throw", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-4"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-stop-all-a"),
        runtimeMode: "full-access",
      });
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-5"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-stop-all-b"),
        runtimeMode: "full-access",
      });

      runtimeMock.state.closeError = new Error("close failed");
      // `stopAll` relies on `stopOpenCodeContext`, which is typed as
      // never-failing. A throwing finalizer surfaces as a defect — `Effect.exit`
      // captures it so the assertions can still run. The key invariant we're
      // validating is "the sessions map and close-call probes reflect cleanup
      // attempts regardless of finalizer outcome".
      yield* Effect.exit(adapter.stopAll());
      const sessions = yield* adapter.listSessions();

      assert.deepEqual(runtimeMock.state.closeCalls, [
        "http://127.0.0.1:9999",
        "http://127.0.0.1:9999",
      ]);
      assert.deepEqual(sessions, []);
    }),
  );

  it.effect("completes streamEvents when the adapter scope closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential");
      let scopeClosed = false;

      try {
        const adapterLayer = Layer.effect(
          OpenCodeAdapter,
          makeOpenCodeAdapter(openCodeAdapterTestSettings),
        ).pipe(
          Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
          Layer.provideMerge(ServerSettingsService.layerTest()),
          Layer.provideMerge(providerSessionDirectoryTestLayer),
          Layer.provideMerge(NodeServices.layer),
        );
        const context = yield* Layer.buildWithScope(adapterLayer, scope);
        const adapter = yield* Effect.service(OpenCodeAdapter).pipe(Effect.provide(context));
        const eventsFiber = yield* adapter.streamEvents.pipe(Stream.runCollect, Effect.forkChild);

        yield* Scope.close(scope, Exit.void);
        scopeClosed = true;

        const exit = yield* Fiber.await(eventsFiber).pipe(Effect.timeout("1 second"));
        assert.equal(Exit.hasInterrupts(exit), true);
      } finally {
        if (!scopeClosed) {
          yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
        }
      }
    }),
  );

  it.effect("rolls back session state when sendTurn fails before OpenCode accepts the prompt", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-6"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-send-turn-failure"),
        runtimeMode: "full-access",
      });

      runtimeMock.state.promptAsyncError = new Error("prompt failed");
      const error = yield* adapter
        .sendTurn({
          threadId: asThreadId("thread-send-turn-failure"),
          input: "Fix it",
          modelSelection: {
            instanceId: ProviderInstanceId.make("opencode"),
            model: "openai/gpt-5",
          },
        })
        .pipe(Effect.flip);
      const sessions = yield* adapter.listSessions();

      assert.equal(error._tag, "ProviderAdapterRequestError");
      if (error._tag !== "ProviderAdapterRequestError") {
        throw new Error("Unexpected error type");
      }
      assert.equal(error.detail, "prompt failed");
      assert.equal(
        error.message,
        "Provider adapter request failed (opencode) for session.promptAsync: prompt failed",
      );
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.status, "ready");
      assert.equal(sessions[0]?.activeTurnId, undefined);
      assert.equal(sessions[0]?.lastError, "prompt failed");
    }),
  );

  it.effect("cancels a pending prompt before stopping its session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-stop-pending-prompt");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-stop-pending"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      let notifyPromptStarted: (() => void) | undefined;
      const promptStarted = new Promise<void>((resolve) => {
        notifyPromptStarted = resolve;
      });
      let completedAfterStop = false;
      runtimeMock.state.promptAsyncHandler = async (_input, signal) => {
        notifyPromptStarted?.();
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
          if (!signal) {
            resolve();
          }
        });
        completedAfterStop = true;
      };

      const sendFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Do not run after stop",
          modelSelection: {
            instanceId: ProviderInstanceId.make("opencode"),
            model: "openai/gpt-5",
          },
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => promptStarted);

      yield* adapter.stopSession(threadId);
      const sendExit = yield* Fiber.await(sendFiber);

      assert.equal(Exit.hasInterrupts(sendExit), true);
      assert.equal(completedAfterStop, false);
      assert.deepEqual(runtimeMock.state.abortCalls, ["http://127.0.0.1:9999/session"]);
    }),
  );

  it.effect("serializes prompt submissions within a session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-serialized-prompts");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-serialized-prompts"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const startedResolvers: Array<(() => void) | undefined> = [];
      const releaseResolvers: Array<(() => void) | undefined> = [];
      const started = [0, 1].map(
        (index) =>
          new Promise<void>((resolve) => {
            startedResolvers[index] = resolve;
          }),
      );
      const releases = [0, 1].map(
        (index) =>
          new Promise<void>((resolve) => {
            releaseResolvers[index] = resolve;
          }),
      );
      let activePrompts = 0;
      let maxActivePrompts = 0;
      runtimeMock.state.promptAsyncHandler = async () => {
        const index = runtimeMock.state.promptCalls.length - 1;
        activePrompts += 1;
        maxActivePrompts = Math.max(maxActivePrompts, activePrompts);
        startedResolvers[index]?.();
        await releases[index];
        activePrompts -= 1;
      };

      const send = (input: string) =>
        adapter.sendTurn({
          threadId,
          input,
          modelSelection: {
            instanceId: ProviderInstanceId.make("opencode"),
            model: "openai/gpt-5",
          },
        });
      const first = yield* send("first").pipe(Effect.forkChild);
      yield* Effect.promise(() => started[0]!);
      const second = yield* send("second").pipe(Effect.forkChild);
      yield* sleep(20);
      assert.equal(runtimeMock.state.promptCalls.length, 1);

      releaseResolvers[0]?.();
      yield* Fiber.join(first);
      yield* Effect.promise(() => started[1]!);
      releaseResolvers[1]?.();
      yield* Fiber.join(second);

      assert.equal(runtimeMock.state.promptCalls.length, 2);
      assert.equal(maxActivePrompts, 1);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("routes a validated general file as an inline native file part", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig;
      const threadId = asThreadId("thread-general-file");
      const attachment = {
        type: "file" as const,
        id: "thread-general-file-attachment",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
      };
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      const attachmentPath = `${config.attachmentsDir}/${attachmentRelativePath(attachment)}`;
      yield* fileSystem.writeFile(attachmentPath, new TextEncoder().encode("abc"));
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-general-file"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      yield* adapter
        .sendTurn({
          threadId,
          input: "Review this",
          attachments: [attachment],
          modelSelection: createModelSelection(ProviderInstanceId.make("opencode"), "openai/gpt-5"),
        })
        .pipe(Effect.ensuring(fileSystem.remove(attachmentPath).pipe(Effect.ignore)));

      assert.deepEqual(runtimeMock.state.promptCalls.at(-1), {
        sessionID: "http://127.0.0.1:9999/session",
        model: { providerID: "openai", modelID: "gpt-5" },
        parts: [
          {
            type: "text",
            text: `<ryco_host_context>${agentControlHostContext(false)}</ryco_host_context>\n\nReview this\n\n[Attached file] notes.txt (text/plain, 3 bytes) saved at: ${attachmentPath}`,
          },
          {
            type: "file",
            mime: "text/plain",
            filename: "notes.txt",
            url: "data:text/plain;base64,YWJj",
          },
        ],
      });
    }),
  );

  it.effect("sends a pasted image natively and tells the agent where it is saved", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig;
      const threadId = asThreadId("thread-native-image");
      const attachment = {
        type: "image" as const,
        id: "thread-native-image-attachment",
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      const attachmentPath = `${config.attachmentsDir}/${attachmentRelativePath(attachment)}`;
      yield* fileSystem.writeFile(attachmentPath, Uint8Array.from([1, 2, 3, 4]));
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-native-image"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      yield* adapter
        .sendTurn({
          threadId,
          input: "Put this screenshot in the PR",
          attachments: [attachment],
          modelSelection: createModelSelection(ProviderInstanceId.make("opencode"), "openai/gpt-5"),
        })
        .pipe(Effect.ensuring(fileSystem.remove(attachmentPath).pipe(Effect.ignore)));

      const lastPrompt = runtimeMock.state.promptCalls.at(-1) as {
        parts: Array<Record<string, unknown>>;
      };
      assert.deepEqual(
        lastPrompt.parts.filter((part) => part.type === "file"),
        [
          {
            type: "file",
            mime: "image/png",
            filename: "screenshot.png",
            url: "data:image/png;base64,AQIDBA==",
          },
        ],
      );
      const text = lastPrompt.parts.find((part) => part.type === "text")?.text as string;
      assert.ok(
        text.endsWith(
          `Put this screenshot in the PR\n\n[Attached image "screenshot.png" is saved at: ${attachmentPath}]`,
        ),
      );
    }),
  );

  it.effect("gates native file parts and degrades the rest to path lines", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig;
      const threadId = asThreadId("thread-gated-attachments");
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });

      const smallPdf = {
        type: "file" as const,
        id: "thread-gated-small-pdf-attachment",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
      };
      const oversizedPdf = {
        type: "file" as const,
        id: "thread-gated-big-pdf-attachment",
        name: "huge.pdf",
        mimeType: "application/pdf",
        sizeBytes: OPENCODE_NATIVE_ATTACHMENT_MAX_BYTES + 1,
      };
      const zip = {
        type: "file" as const,
        id: "thread-gated-zip-attachment",
        name: "bundle.zip",
        mimeType: "application/zip",
        sizeBytes: 10,
      };
      const bitmap = {
        type: "image" as const,
        id: "thread-gated-bmp-attachment",
        name: "diagram.bmp",
        mimeType: "image/bmp",
        sizeBytes: 2,
      };
      for (const [attachment, bytes] of [
        [smallPdf, Uint8Array.from([1, 2, 3, 4])],
        [zip, Uint8Array.from(Array.from({ length: 10 }, (_, index) => index))],
      ] as const) {
        const attachmentPath = `${config.attachmentsDir}/${attachmentRelativePath(attachment)}`;
        yield* fileSystem.writeFile(attachmentPath, bytes);
      }
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-gated-attachments"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      yield* adapter
        .sendTurn({
          threadId,
          input: "Review everything",
          attachments: [smallPdf, oversizedPdf, zip, bitmap],
          modelSelection: createModelSelection(ProviderInstanceId.make("opencode"), "openai/gpt-5"),
        })
        .pipe(
          Effect.ensuring(
            Effect.forEach(
              [smallPdf, zip],
              (attachment) =>
                fileSystem
                  .remove(`${config.attachmentsDir}/${attachmentRelativePath(attachment)}`)
                  .pipe(Effect.ignore),
              { discard: true },
            ),
          ),
        );

      assert.equal(isOpenCodeNativeAttachment(smallPdf), true);
      assert.equal(isOpenCodeNativeAttachment(oversizedPdf), false);
      assert.equal(isOpenCodeNativeAttachment(zip), false);
      assert.equal(isOpenCodeNativeAttachment(bitmap), false);
      const lastPrompt = runtimeMock.state.promptCalls.at(-1) as {
        parts: Array<Record<string, unknown>>;
      };
      const fileParts = lastPrompt.parts.filter((part) => part.type === "file");
      assert.deepEqual(fileParts, [
        {
          type: "file",
          mime: "application/pdf",
          filename: "report.pdf",
          url: "data:application/pdf;base64,AQIDBA==",
        },
      ]);
      const textPart = lastPrompt.parts.find((part) => part.type === "text");
      const text = textPart?.text as string;
      assert.equal(typeof text, "string");
      assert.ok(text.includes("Review everything"));
      // Files sent natively are named with their saved path too.
      assert.ok(
        text.includes(
          `[Attached file] report.pdf (application/pdf, 4 bytes) saved at: ${config.attachmentsDir}/${attachmentRelativePath(smallPdf)}`,
        ),
      );
      assert.ok(
        text.includes(
          `[Attached file] huge.pdf (application/pdf, ${OPENCODE_NATIVE_ATTACHMENT_MAX_BYTES + 1} bytes) saved at: ${config.attachmentsDir}/${attachmentRelativePath(oversizedPdf)}`,
        ),
      );
      assert.ok(
        text.includes(
          `[Attached file] bundle.zip (application/zip, 10 bytes) saved at: ${config.attachmentsDir}/${attachmentRelativePath(zip)}`,
        ),
      );
      assert.ok(
        text.includes(
          `[Attached image "diagram.bmp" is saved at: ${config.attachmentsDir}/${attachmentRelativePath(bitmap)}]`,
        ),
      );
    }),
  );

  it.effect("passes agent and variant options for the adapter's bound custom instance id", () => {
    const customInstanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, {
        instanceId: customInstanceId,
      }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-7"),
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-custom-instance"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: asThreadId("thread-custom-instance"),
        input: "Fix it",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode_zen"),
          "anthropic/claude-sonnet-4-5",
          [
            { id: "agent", value: "github-copilot" },
            { id: "variant", value: "high" },
          ],
        ),
      });

      assert.deepEqual(runtimeMock.state.promptCalls.at(-1), {
        sessionID: "http://127.0.0.1:9999/session",
        model: {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
        },
        agent: "github-copilot",
        variant: "high",
        parts: [
          {
            type: "text",
            text: `<ryco_host_context>${agentControlHostContext(false)}</ryco_host_context>\n\nFix it`,
          },
        ],
      });
    }).pipe(Effect.provide(adapterLayer));
  });

  it.effect("uses the bound custom instance id for fallback sendTurn model selection", () => {
    const customInstanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, {
        instanceId: customInstanceId,
      }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-custom-instance-fallback-model");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-8"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode_zen"),
          "anthropic/claude-sonnet-4-5",
        ),
      });

      yield* adapter.sendTurn({
        threadId,
        input: "Fix it",
      });

      assert.deepEqual(runtimeMock.state.promptCalls.at(-1), {
        sessionID: "http://127.0.0.1:9999/session",
        model: {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
        },
        parts: [
          {
            type: "text",
            text: `<ryco_host_context>${agentControlHostContext(false)}</ryco_host_context>\n\nFix it`,
          },
        ],
      });
    }).pipe(Effect.provide(adapterLayer));
  });

  it.effect("rejects sendTurn model selections for another instance id", () => {
    const customInstanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, {
        instanceId: customInstanceId,
      }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-custom-instance-wrong-selection");
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-9"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const error = yield* adapter
        .sendTurn({
          threadId,
          input: "Fix it",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "anthropic/claude-sonnet-4-5",
          ),
        })
        .pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterValidationError");
      if (error._tag !== "ProviderAdapterValidationError") {
        throw new Error("Unexpected error type");
      }
      assert.equal(
        error.issue,
        "OpenCode model selection is bound to instance 'opencode', expected 'opencode_zen'.",
      );
      assert.deepEqual(runtimeMock.state.promptCalls, []);
    }).pipe(Effect.provide(adapterLayer));
  });

  const reviewCommand = { name: "review", hints: ["$ARGUMENTS"], template: "T" };
  const commandModel = createModelSelection(ProviderInstanceId.make("opencode"), "p/m");
  const hostContextText = `<ryco_host_context>${agentControlHostContext(false)}</ryco_host_context>`;
  const lastPromptText = () =>
    (runtimeMock.state.promptCalls.at(-1) as { parts: Array<{ text?: string }> } | undefined)
      ?.parts[0]?.text;
  const rootStatus = (type: "busy" | "idle") => ({
    type: "session.status",
    properties: { sessionID: taskRoot, status: { type } },
  });
  type LiveEvents = { queue: unknown[]; wake: (() => void) | null; closed: boolean };
  const pushLive = (live: LiveEvents, ...events: Array<unknown>) => {
    live.queue.push(...events);
    live.wake?.();
    live.wake = null;
  };
  const closeLive = (live: LiveEvents) =>
    Effect.sync(() => {
      live.closed = true;
      live.wake?.();
    });
  /** A `session.command` that runs until the test settles it or its request is aborted. */
  const holdCommand = () => {
    const call = {
      resolve: (_value: unknown) => {},
      reject: (_error: unknown) => {},
    };
    runtimeMock.state.commandHandler = (_input, signal) =>
      new Promise((resolve, reject) => {
        call.resolve = resolve;
        call.reject = reject;
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    return call;
  };
  const waitUntil = (condition: () => boolean) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) yield* sleep(5);
      assert.ok(condition());
    });
  const takeEvent = (
    received: Queue.Queue<ProviderRuntimeEvent>,
    predicate: (event: ProviderRuntimeEvent) => boolean,
  ) =>
    Effect.gen(function* () {
      for (;;) {
        const event = yield* Queue.take(received);
        if (predicate(event)) return event;
      }
    });
  /** A session whose directory lists `/review`, with its runtime events collected. */
  const startCommandSession = (threadId: ThreadId, live: LiveEvents) =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.liveEvents = live;
      // Startup primes the stream with its first event before reading history.
      runtimeMock.state.subscribedEvents = [{ type: "server.connected", properties: {} }];
      runtimeMock.state.commands = [reviewCommand];
      const received = yield* Queue.unbounded<ProviderRuntimeEvent>();
      yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.runForEach((event) => Queue.offer(received, event)),
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make(`runtime-${threadId}`),
        threadId,
        runtimeMode: "full-access",
      });
      return { adapter, received };
    });

  /** What the SDK throws for an error response: the status rides on the cause. */
  const openCodeErrorResponse = (message: string, status: number) =>
    new Error(message, { cause: { body: { name: "UnknownError", data: { message } }, status } });
  const isSettling = (event: ProviderRuntimeEvent) =>
    event.type === "runtime.warning" ||
    event.type === "turn.completed" ||
    event.type === "turn.aborted";
  /** Sends `/review` with the call held, and returns once the send is admitted. */
  const sendHeldCommand = (
    adapter: OpenCodeAdapterShape,
    threadId: ThreadId,
    admit: Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      const call = holdCommand();
      const send = yield* adapter
        .sendTurn({ threadId, input: "/review", modelSelection: commandModel })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => runtimeMock.state.commandCalls.length === 1);
      yield* sleep(20);
      yield* admit;
      const { turnId } = yield* Fiber.join(send);
      return { call, turnId };
    });
  const pastAdmissionBound = TestClock.adjust("10 seconds");
  /** The thread's session; the adapter layer is shared by every test in this block. */
  const sessionOf = (adapter: OpenCodeAdapterShape, threadId: ThreadId) =>
    adapter
      .listSessions()
      .pipe(Effect.map((sessions) => sessions.find((session) => session.threadId === threadId)));
  const waitForStatus = (adapter: OpenCodeAdapterShape, threadId: ThreadId, status: string) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if ((yield* sessionOf(adapter, threadId))?.status === status) return;
        yield* sleep(5);
      }
      assert.equal((yield* sessionOf(adapter, threadId))?.status, status);
    });

  it.effect("runs a listed command with session.command and keeps the host context back", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-native-command");
      runtimeMock.state.commands = [reviewCommand];
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("runtime-native-command"),
        threadId,
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId,
        input: "/review focus api",
        modelSelection: commandModel,
      });

      // The client is bound to the session's directory.
      assert.deepEqual(runtimeMock.state.commandListCalls, [undefined]);
      assert.deepEqual(runtimeMock.state.commandCalls, [
        { sessionID: taskRoot, command: "review", arguments: "focus api", model: "p/m" },
      ]);
      assert.deepEqual(runtimeMock.state.promptCalls, []);

      // The host context waits for the next ordinary turn.
      yield* adapter.sendTurn({ threadId, input: "Thanks", modelSelection: commandModel });
      assert.equal(lastPromptText(), `${hostContextText}\n\nThanks`);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("sends an unknown name, a path or an unlisted command as an ordinary prompt", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-command-fallback");
      runtimeMock.state.commands = [reviewCommand];
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("runtime-command-fallback"),
        threadId,
        runtimeMode: "full-access",
      });
      const send = (input: string) =>
        adapter.sendTurn({ threadId, input, modelSelection: commandModel });

      yield* send("/nope x");
      assert.equal(lastPromptText(), `${hostContextText}\n\n/nope x`);
      yield* send("/Users/a/b.ts explain");
      assert.equal(lastPromptText(), "/Users/a/b.ts explain");
      // A path is never looked up.
      assert.equal(runtimeMock.state.commandListCalls.length, 1);

      runtimeMock.state.commandListError = new Error("command list unavailable");
      yield* send("/review focus api");
      assert.equal(lastPromptText(), "/review focus api");
      assert.deepEqual(runtimeMock.state.commandCalls, []);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("appends source-control contexts and attachment paths to a command's arguments", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const config = yield* ServerConfig;
      const threadId = asThreadId("thread-command-contexts");
      runtimeMock.state.commands = [reviewCommand];
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("runtime-command-contexts"),
        threadId,
        runtimeMode: "full-access",
      });
      const issue = {
        id: "context-1",
        kind: "issue",
        provider: "github",
        reference: "owner/repo#42",
        detail: {
          provider: "github",
          number: 42,
          title: "Login fails",
          url: "https://github.com/owner/repo/issues/42",
          state: "open",
          body: "Steps to reproduce.",
          comments: [],
          truncated: false,
        },
      } as unknown as ComposerSourceControlContext;
      const zip = {
        type: "file" as const,
        id: "thread-command-contexts-zip",
        name: "bundle.zip",
        mimeType: "application/zip",
        sizeBytes: 10,
      };

      yield* adapter.sendTurn({
        threadId,
        input: "/review focus api",
        sourceControlContexts: [issue],
        attachments: [zip],
        modelSelection: commandModel,
      });

      assert.deepEqual(runtimeMock.state.commandCalls, [
        {
          sessionID: taskRoot,
          command: "review",
          arguments: [
            "focus api",
            formatSourceControlContextsForAgent([issue]),
            `[Attached file] bundle.zip (application/zip, 10 bytes) saved at: ${config.attachmentsDir}/${attachmentRelativePath(zip)}`,
          ].join("\n\n"),
          model: "p/m",
        },
      ]);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("returns once OpenCode takes a running command and completes it on idle", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-admission");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      const call = holdCommand();

      const send = yield* adapter
        .sendTurn({ threadId, input: "/review", modelSelection: commandModel })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => runtimeMock.state.commandCalls.length === 1);
      yield* sleep(20);
      // `session.command` answers only when the generation ends: busy is the admission.
      assert.equal(send.pollUnsafe(), undefined);
      assert.equal((runtimeMock.state.commandCalls[0] as { arguments: string }).arguments, "");
      pushLive(live, rootStatus("busy"));
      const { turnId } = yield* Fiber.join(send);

      pushLive(live, rootStatus("idle"));
      const completed = yield* takeEvent(received, (event) => event.type === "turn.completed");
      assert.equal(completed.turnId, turnId);
      call.resolve({ data: {} });
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("admits a command when its user message is stored", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-user-message");
      const { adapter } = yield* startCommandSession(threadId, live);
      const userMessage = (sessionID: string, id: string) => ({
        type: "message.updated",
        properties: { sessionID, info: { id, role: "user" } },
      });
      pushLive(live, userMessage(taskRoot, "earlier-user"));
      yield* sleep(20);
      holdCommand();

      const send = yield* adapter
        .sendTurn({ threadId, input: "/review now", modelSelection: commandModel })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => runtimeMock.state.commandCalls.length === 1);
      // An earlier turn's user message updated again, or a child session's, is not this command's.
      pushLive(live, userMessage(taskRoot, "earlier-user"), userMessage("child", "child-user"));
      yield* sleep(20);
      assert.equal(send.pollUnsafe(), undefined);
      pushLive(live, userMessage(taskRoot, "command-user"));
      yield* Fiber.join(send);
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("interrupting a running command aborts its request and the OpenCode session", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-interrupt");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      holdCommand();
      const send = yield* adapter
        .sendTurn({ threadId, input: "/review", modelSelection: commandModel })
        .pipe(Effect.forkChild);
      yield* waitUntil(() => runtimeMock.state.commandCalls.length === 1);
      pushLive(live, rootStatus("busy"));
      const { turnId } = yield* Fiber.join(send);

      yield* adapter.interruptTurn(threadId);

      assert.equal(runtimeMock.state.commandSignals[0]?.aborted, true);
      assert.deepEqual(runtimeMock.state.abortCalls, [taskRoot]);
      const aborted = yield* takeEvent(received, (event) => event.type === "turn.aborted");
      assert.equal(aborted.turnId, turnId);
      // An aborted request is no failure to warn about.
      yield* sleep(20);
      const rest = yield* Queue.clear(received);
      assert.deepEqual(
        rest.filter((event) => event.type === "runtime.warning"),
        [],
      );
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("aborts the turn when OpenCode rejects a command before taking it", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-command-rejected");
      runtimeMock.state.commands = [reviewCommand];
      runtimeMock.state.commandHandler = async () => {
        throw new Error("Agent not found");
      };
      const aborted = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.aborted"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("runtime-command-rejected"),
        threadId,
        runtimeMode: "full-access",
      });

      const error = yield* adapter
        .sendTurn({ threadId, input: "/review", modelSelection: commandModel })
        .pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterRequestError");
      if (error._tag !== "ProviderAdapterRequestError") throw new Error("Unexpected error type");
      assert.equal(error.method, "session.command");
      assert.equal(error.detail, "Agent not found");
      const event = Option.getOrUndefined(yield* Fiber.join(aborted));
      assert.equal(event?.type === "turn.aborted" ? event.payload.reason : null, "Agent not found");
      const session = yield* sessionOf(adapter, threadId);
      assert.equal(session?.status, "ready");
      assert.equal(session?.activeTurnId, undefined);
      assert.deepEqual(runtimeMock.state.promptCalls, []);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("warns on the turn when a command could not be checked against the list", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-unchecked");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      runtimeMock.state.commandListError = new Error("command list unavailable");

      const turn = yield* adapter.sendTurn({
        threadId,
        input: "/review focus api",
        modelSelection: commandModel,
      });
      assert.equal(lastPromptText(), `${hostContextText}\n\n/review focus api`);
      assert.deepEqual(runtimeMock.state.commandCalls, []);
      const warning = yield* takeEvent(received, (event) => event.type === "runtime.warning");
      assert.equal(warning.turnId, turn.turnId);
      assert.equal(
        warning.type === "runtime.warning" ? warning.payload.message : null,
        "Couldn't check whether /review is an OpenCode command, so it went to the model as a prompt.",
      );
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("warns when OpenCode answers a started command with an error", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-late-failure");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      const { call, turnId } = yield* sendHeldCommand(
        adapter,
        threadId,
        Effect.sync(() => pushLive(live, rootStatus("busy"))),
      );

      call.reject(openCodeErrorResponse("Session is busy", 500));

      const warning = yield* takeEvent(received, isSettling);
      assert.equal(warning.type, "runtime.warning");
      assert.equal(warning.turnId, turnId);
      assert.deepEqual(warning.type === "runtime.warning" ? warning.payload : null, {
        message: "OpenCode /review failed after it was accepted.",
        detail: "Session is busy",
      });
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("keeps a started command's turn when its request ends without a response", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-request-dropped");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      const { call, turnId } = yield* sendHeldCommand(
        adapter,
        threadId,
        Effect.sync(() => pushLive(live, rootStatus("busy"))),
      );

      // Node's fetch gives up on the held response after 5 minutes; OpenCode keeps going.
      call.reject(new TypeError("fetch failed"));
      yield* sleep(20);
      pushLive(live, rootStatus("idle"));

      const settled = yield* takeEvent(received, isSettling);
      assert.equal(settled.type, "turn.completed");
      assert.equal(settled.turnId, turnId);
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("runs a command OpenCode still holds at the admission bound", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-admission-bound");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      // OpenCode resolves the template (a slow shell substitution) before the turn starts.
      const { turnId } = yield* sendHeldCommand(adapter, threadId, pastAdmissionBound);

      // Aborting the request would not stop OpenCode, so it stays open.
      assert.equal(runtimeMock.state.commandSignals[0]?.aborted, false);
      const session = yield* sessionOf(adapter, threadId);
      assert.equal(session?.status, "running");
      assert.equal(session?.activeTurnId, turnId);

      pushLive(live, rootStatus("busy"), rootStatus("idle"));
      const settled = yield* takeEvent(received, isSettling);
      assert.equal(settled.type, "turn.completed");
      assert.equal(settled.turnId, turnId);
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("aborts the turn when OpenCode refuses a command it held past the bound", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-late-refusal");
      const { adapter, received } = yield* startCommandSession(threadId, live);
      const { call, turnId } = yield* sendHeldCommand(adapter, threadId, pastAdmissionBound);

      call.reject(openCodeErrorResponse("Command not found: review", 400));

      const settled = yield* takeEvent(received, isSettling);
      assert.equal(settled.type, "turn.aborted");
      assert.equal(settled.turnId, turnId);
      assert.equal(
        settled.type === "turn.aborted" ? settled.payload.reason : null,
        "Command not found: review",
      );
      const session = yield* sessionOf(adapter, threadId);
      assert.equal(session?.status, "ready");
      assert.equal(session?.activeTurnId, undefined);
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  it.effect("hands the session back when an interrupted command runs anyway", () => {
    const live: LiveEvents = { queue: [], wake: null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-command-untracked-run");
      const { adapter } = yield* startCommandSession(threadId, live);
      yield* sendHeldCommand(adapter, threadId, pastAdmissionBound);
      yield* adapter.interruptTurn(threadId);

      // OpenCode finishes the template and runs the command with no turn left to track it.
      pushLive(live, rootStatus("busy"));
      yield* waitForStatus(adapter, threadId, "running");
      pushLive(live, rootStatus("idle"));
      yield* waitForStatus(adapter, threadId, "ready");
      yield* adapter.stopSession(threadId);
    }).pipe(Effect.ensuring(closeLive(live)));
  });

  const commandsAdapterLayer = (
    settings: OpenCodeSettings,
    options?: Parameters<typeof makeOpenCodeAdapter>[1],
  ) =>
    Layer.effect(OpenCodeAdapter, makeOpenCodeAdapter(settings, options)).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

  it.effect("lists a directory's commands through a lease on the shared server", () => {
    const leases: Array<string> = [];
    const layer = commandsAdapterLayer(
      Schema.decodeSync(OpenCodeSettings)({ binaryPath: "fake-opencode" }),
      {
        serverOwner: {
          acquire: Effect.gen(function* () {
            leases.push("acquired");
            yield* Effect.addFinalizer(() => Effect.sync(() => leases.push("released")));
            return { url: "http://127.0.0.1:4555", exitCode: Effect.never };
          }),
        },
      },
    );
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.commands = [
        {
          name: "review",
          description: "Review changes",
          source: "command",
          hints: ["$ARGUMENTS"],
          template: "Review $ARGUMENTS",
        },
        { name: "brainstorm", source: "skill", hints: [], template: "Skill body" },
      ];
      assert.ok(adapter.readProjectCommands);

      const commands = yield* adapter.readProjectCommands("/repo");

      assert.deepEqual(commands, {
        skills: [],
        slashCommands: [
          { name: "review", description: "Review changes", input: { hint: "$ARGUMENTS" } },
        ],
      });
      assert.deepEqual(runtimeMock.state.sdkClients, [
        { baseUrl: "http://127.0.0.1:4555", directory: "/repo" },
      ]);
      assert.deepEqual(runtimeMock.state.commandListCalls, [{ directory: "/repo" }]);
      assert.deepEqual(leases, ["acquired", "released"]);
      assert.deepEqual(runtimeMock.state.startCalls, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses an OpenCode 2.x server before listing its commands", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.healthVersion = "2.0.18";
      runtimeMock.state.commands = [reviewCommand];
      assert.ok(adapter.readProjectCommands);

      const error = yield* adapter.readProjectCommands("/repo").pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterRequestError");
      if (error._tag !== "ProviderAdapterRequestError") throw new Error("Unexpected error type");
      assert.equal(error.method, "global.health");
      assert.deepEqual(runtimeMock.state.commandListCalls, []);
    }),
  );

  it.effect("lists no commands for a disabled instance", () => {
    const layer = commandsAdapterLayer(
      Schema.decodeSync(OpenCodeSettings)({ enabled: false, binaryPath: "fake-opencode" }),
    );
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.commands = [reviewCommand];
      assert.ok(adapter.readProjectCommands);

      assert.deepEqual(yield* adapter.readProjectCommands("/repo"), {
        skills: [],
        slashCommands: [],
      });
      assert.deepEqual(runtimeMock.state.sdkClients, []);
      assert.deepEqual(runtimeMock.state.startCalls, []);
    }).pipe(Effect.provide(layer));
  });

  const rollbackMessages = () => [
    { info: { id: "u1", role: "user" as const }, parts: [] },
    { info: { id: "a1a", role: "assistant" as const }, parts: [] },
    { info: { id: "a1b", role: "assistant" as const }, parts: [] },
    { info: { id: "u2", role: "user" as const }, parts: [] },
    { info: { id: "a2", role: "assistant" as const }, parts: [] },
  ];
  const ROOT_SESSION_ID = "http://127.0.0.1:9999/session";

  const startRollbackSession = (
    threadId: ThreadId,
    runtimeMode: "full-access" | "approval-required" = "full-access",
  ) =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make(`runtime-${threadId}`),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode,
      });
      runtimeMock.state.messages = rollbackMessages();
      return adapter;
    });

  it.effect("forks before the first dropped user message so the kept turn survives", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-fork");
      const adapter = yield* startRollbackSession(threadId, "approval-required");

      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: null,
        droppedTurnIds: [],
      });

      assert.deepEqual(runtimeMock.state.forkCalls, [
        { sessionID: ROOT_SESSION_ID, messageID: "u2" },
      ]);
      assert.deepEqual(runtimeMock.state.revertCalls, []);
      const forkId = `${ROOT_SESSION_ID}/fork-1`;
      assert.deepEqual(
        runtimeMock.state.messagesBySession.get(forkId)?.map((entry) => entry.info.id),
        ["u1", "a1a", "a1b"],
      );
      assert.deepEqual(runtimeMock.state.sessionUpdateInputs.at(-1), {
        sessionID: forkId,
        permission: buildOpenCodePermissionRules("approval-required"),
      });
      const session = (yield* adapter.listSessions()).find((entry) => entry.threadId === threadId);
      assert.deepEqual(session?.resumeCursor, { schemaVersion: 1, sessionId: forkId });
    }),
  );

  it.effect("forks at the first user message when reverting every turn", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-all");
      const adapter = yield* startRollbackSession(threadId);

      const snapshot = yield* adapter.rollbackThread(threadId, {
        numTurns: 2,
        targetTurnId: null,
        droppedTurnIds: [],
      });

      assert.deepEqual(runtimeMock.state.forkCalls, [
        { sessionID: ROOT_SESSION_ID, messageID: "u1" },
      ]);
      assert.deepEqual(snapshot.turns, []);
    }),
  );

  it.effect("does not count OpenCode's background Task reports as turns", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-report");
      const adapter = yield* startRollbackSession(threadId);
      const [u1, a1a, a1b, u2, a2] = rollbackMessages();
      // OpenCode stores a finished background Task's report as a user message of synthetic text.
      runtimeMock.state.messages = [
        u1!,
        a1a!,
        {
          info: { id: "report", role: "user" },
          parts: [
            {
              id: "report:text:0",
              sessionID: ROOT_SESSION_ID,
              messageID: "report",
              type: "text",
              synthetic: true,
              text: '<task id="child" state="completed">\n<task_result>\nDone\n</task_result>\n</task>',
            },
          ],
        },
        a1b!,
        u2!,
        a2!,
      ];

      yield* adapter.rollbackThread(threadId, {
        numTurns: 2,
        targetTurnId: null,
        droppedTurnIds: [],
      });

      assert.deepEqual(runtimeMock.state.forkCalls, [
        { sessionID: ROOT_SESSION_ID, messageID: "u1" },
      ]);
    }),
  );

  it.effect("refuses to drop more turns than OpenCode's conversation has", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-short");
      const adapter = yield* startRollbackSession(threadId);

      const error = yield* Effect.flip(
        adapter.rollbackThread(threadId, { numTurns: 3, targetTurnId: null, droppedTurnIds: [] }),
      );

      assert.match(error.message, /conversation is shorter than this thread's history/);
      assert.deepEqual(runtimeMock.state.forkCalls, []);
    }),
  );

  it.effect("fails when the fork does not keep the requested boundary", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-mismatch");
      const adapter = yield* startRollbackSession(threadId);
      runtimeMock.state.forkRetainedCount = 4;

      const error = yield* Effect.flip(
        adapter.rollbackThread(threadId, { numTurns: 1, targetTurnId: null, droppedTurnIds: [] }),
      );

      assert.match(error.message, /did not preserve the requested rewind boundary/);
      const session = (yield* adapter.listSessions()).find((entry) => entry.threadId === threadId);
      assert.deepEqual(session?.resumeCursor, { schemaVersion: 1, sessionId: ROOT_SESSION_ID });
    }),
  );

  const turnOne = TurnId.make("turn-rollback-1");
  const turnTwo = TurnId.make("turn-rollback-2");

  it.effect("does not drop a kept turn when a revert whose fork landed is retried", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-retry");
      const adapter = yield* startRollbackSession(threadId);
      const revert = { numTurns: 1, targetTurnId: turnOne, droppedTurnIds: [turnTwo] };

      yield* adapter.rollbackThread(threadId, revert);
      const forkId = `${ROOT_SESSION_ID}/fork-1`;
      const cursor = (yield* adapter.listSessions()).find(
        (entry) => entry.threadId === threadId,
      )?.resumeCursor;
      assert.deepEqual(cursor, {
        schemaVersion: 1,
        sessionId: forkId,
        forgottenTurnIds: [turnTwo],
      });

      // Ryco restarts before it projects the revert, then the user retries it.
      yield* adapter.stopSession(threadId);
      runtimeMock.state.resumableSession = { id: forkId };
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make(`runtime-${threadId}-resumed`),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
        resumeCursor: cursor,
      });
      yield* adapter.rollbackThread(threadId, revert);

      // The fork already holds exactly the kept turn: no second fork drops it.
      assert.deepEqual(runtimeMock.state.forkCalls, [
        { sessionID: ROOT_SESSION_ID, messageID: "u2" },
      ]);
      const session = (yield* adapter.listSessions()).find((entry) => entry.threadId === threadId);
      assert.deepEqual(session?.resumeCursor, cursor);
    }),
  );

  it.effect("drops only the rest when a retried revert reaches further back", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-retry-further");
      const adapter = yield* startRollbackSession(threadId);
      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: turnOne,
        droppedTurnIds: [turnTwo],
      });
      const forkId = `${ROOT_SESSION_ID}/fork-1`;

      yield* adapter.rollbackThread(threadId, {
        numTurns: 2,
        targetTurnId: null,
        droppedTurnIds: [turnOne, turnTwo],
      });

      assert.deepEqual(runtimeMock.state.forkCalls, [
        { sessionID: ROOT_SESSION_ID, messageID: "u2" },
        { sessionID: forkId, messageID: "u1" },
      ]);
    }),
  );

  it.effect("refuses a revert that would keep turns an unfinished revert removed", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-retry-partial");
      const adapter = yield* startRollbackSession(threadId);
      const turnThree = TurnId.make("turn-rollback-3");
      runtimeMock.state.messages = [
        ...rollbackMessages(),
        { info: { id: "u3", role: "user" as const }, parts: [] },
      ];
      yield* adapter.rollbackThread(threadId, {
        numTurns: 2,
        targetTurnId: turnOne,
        droppedTurnIds: [turnTwo, turnThree],
      });

      const error = yield* Effect.flip(
        adapter.rollbackThread(threadId, {
          numTurns: 1,
          targetTurnId: turnTwo,
          droppedTurnIds: [turnThree],
        }),
      );

      assert.match(error.message, /already removed turns this revert would keep/);
      assert.equal(runtimeMock.state.forkCalls.length, 1);
    }),
  );

  it.effect("re-sends the Ryco host context after a fork drops the first prompt", () =>
    Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-host-context");
      const adapter = yield* startRollbackSession(threadId);
      const hostContext = `<ryco_host_context>${agentControlHostContext(false)}</ryco_host_context>`;
      const promptText = () =>
        (runtimeMock.state.promptCalls.at(-1) as { parts: Array<{ text?: string }> }).parts[0]
          ?.text;
      const send = (input: string) =>
        adapter.sendTurn({
          threadId,
          input,
          modelSelection: createModelSelection(ProviderInstanceId.make("opencode"), "openai/gpt-5"),
        });
      // A failed prompt still delivered the host context and leaves no turn running.
      runtimeMock.state.promptAsyncError = new Error("prompt rejected");
      yield* Effect.flip(send("first"));
      assert.equal(promptText(), `${hostContext}\n\nfirst`);
      yield* Effect.flip(send("second"));
      assert.equal(promptText(), "second");

      // Keeping the first prompt keeps the host context with it.
      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: turnOne,
        droppedTurnIds: [turnTwo],
      });
      yield* Effect.flip(send("kept"));
      assert.equal(promptText(), "kept");

      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: null,
        droppedTurnIds: [turnOne],
      });
      yield* Effect.flip(send("fresh"));
      assert.equal(promptText(), `${hostContext}\n\nfresh`);
    }),
  );

  it.effect("does not adopt the fork as a child session", () => {
    const live = { queue: [] as unknown[], wake: null as (() => void) | null, closed: false };
    return Effect.gen(function* () {
      const threadId = asThreadId("thread-rollback-announce");
      runtimeMock.state.liveEvents = live;
      runtimeMock.state.announceFork = true;
      // Startup primes the stream with its first event before reading history.
      runtimeMock.state.subscribedEvents = [{ type: "server.connected", properties: {} }];
      const adapter = yield* startRollbackSession(threadId);
      const subagentEvents = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "subagent.started",
      ).pipe(Stream.runHead, Effect.forkChild);

      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: null,
        droppedTurnIds: [],
      });

      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 30)));
      assert.equal(runtimeMock.state.forkCalls.length, 1);
      assert.equal(subagentEvents.pollUnsafe(), undefined);
      yield* Fiber.interrupt(subagentEvents);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          live.closed = true;
          live.wake?.();
        }),
      ),
    );
  });

  it.effect(
    "releases completed text without replaying late snapshots, deltas, or removed messages",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("completed-text-replay");
        const textPart = {
          id: "text-part",
          sessionID: taskRoot,
          messageID: "message",
          type: "text",
          text: "Hello world",
          time: { start: 1, end: 2 },
        };
        const messageEvent = {
          type: "message.updated",
          properties: {
            sessionID: taskRoot,
            info: {
              id: "message",
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          },
        };
        runtimeMock.state.subscribedEvents = [
          // A completed part can arrive before its message role is known.
          nativePartEvent(textPart),
          messageEvent,
          nativePartEvent(textPart),
          {
            type: "message.part.delta",
            properties: {
              sessionID: taskRoot,
              messageID: "message",
              partID: "text-part",
              field: "text",
              delta: "world",
            },
          },
          messageEvent,
          { type: "message.removed", properties: { sessionID: taskRoot, messageID: "message" } },
          nativePartEvent({ ...textPart, id: "late-unseen-part", text: "Do not resurrect" }),
          messageEvent,
          taskSentinel(),
        ];
        const fiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.takeUntil((event) => event.itemId === "sentinel"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-completed-text-replay"),
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        });
        const events = Array.from(yield* Fiber.join(fiber).pipe(Effect.timeout("1 second")));
        const deltas = events.filter((event) => event.type === "content.delta");
        assert.deepEqual(
          deltas.map((event) => event.payload.delta),
          ["Hello world"],
        );
        const completed = events.filter(
          (event) => event.type === "item.completed" && event.itemId === "text-part",
        );
        assert.equal(completed.length, 1);
        if (completed[0]?.type === "item.completed")
          assert.equal(completed[0].payload.detail, "Hello world");
      }),
  );

  it.effect("deduplicates overlapping assistant text deltas after part updates", () =>
    Effect.sync(() => {
      const firstUpdate = mergeOpenCodeAssistantText(undefined, "Hello");
      const overlapDelta = appendOpenCodeAssistantTextDelta(firstUpdate.latestText, "lo world");
      const secondUpdate = mergeOpenCodeAssistantText(overlapDelta.nextText, "Hello world!");

      assert.deepEqual(
        [firstUpdate.deltaToEmit, overlapDelta.deltaToEmit, secondUpdate.deltaToEmit],
        ["Hello", " world", "!"],
      );
      assert.equal(secondUpdate.latestText, "Hello world!");
    }),
  );

  it.effect("correlates OpenCode subtask parts with child session transcript deltas", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-subagent");
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.part.updated",
          properties: {
            sessionID: rootSessionId,
            part: {
              id: "subtask-part-1",
              sessionID: rootSessionId,
              messageID: "root-message-1",
              type: "subtask",
              prompt: "Inspect retry handling and report back.",
              description: "Inspect retry handling",
              agent: "code-reviewer",
              model: { providerID: "test-provider", modelID: "test-model" },
            },
            time: Date.now(),
          },
        },
        {
          type: "session.created",
          properties: {
            sessionID: "child-session-1",
            info: {
              id: "child-session-1",
              slug: "child-session-1",
              projectID: "project-1",
              directory: "/tmp/project",
              parentID: rootSessionId,
              title: "Retry review",
              version: "test",
              time: {
                created: Date.now(),
                updated: Date.now(),
              },
            },
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: "child-session-1",
            info: {
              id: "child-message-1",
              sessionID: "child-session-1",
              role: "assistant",
              time: {
                created: Date.now(),
              },
              parentID: "parent-message-1",
              modelID: "test-model",
              providerID: "test-provider",
              mode: "build",
              agent: "code-reviewer",
              path: {
                cwd: "/tmp/project",
                root: "/tmp/project",
              },
              cost: 0,
              tokens: {
                input: 0,
                output: 0,
                reasoning: 0,
                cache: {
                  read: 0,
                  write: 0,
                },
              },
            },
          },
        },
        {
          type: "message.part.updated",
          properties: {
            sessionID: "child-session-1",
            part: {
              id: "child-text-1",
              sessionID: "child-session-1",
              messageID: "child-message-1",
              type: "text",
              text: "",
            },
            time: Date.now(),
          },
        },
        {
          type: "message.part.delta",
          properties: {
            sessionID: "child-session-1",
            messageID: "child-message-1",
            partID: "child-text-1",
            field: "text",
            delta: "Retry handling looks stable.",
          },
        },
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(6),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-11"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      const subagentStarted = events.find((event) => event.type === "subagent.started");
      const boundUpdate = events.find(
        (event) =>
          event.type === "subagent.updated" &&
          event.payload.subagent.providerSessionId === "child-session-1",
      );
      const childDelta = events.find((event) => event.type === "subagent.message.delta");

      assert.equal(subagentStarted?.type, "subagent.started");
      if (subagentStarted?.type === "subagent.started") {
        assert.equal(subagentStarted.payload.subagent.description, "Inspect retry handling");
        assert.equal(subagentStarted.payload.subagent.capability, "summary");
        assert.equal(subagentStarted.payload.subagent.model, "test-provider/test-model");
      }
      assert.equal(boundUpdate?.type, "subagent.updated");
      if (boundUpdate?.type === "subagent.updated") {
        assert.equal(boundUpdate.payload.subagent.capability, "transcript");
        assert.equal(boundUpdate.payload.subagent.providerSessionId, "child-session-1");
        assert.equal(boundUpdate.payload.subagent.model, "test-provider/test-model");
      }
      assert.equal(childDelta?.type, "subagent.message.delta");
      if (childDelta?.type === "subagent.message.delta") {
        assert.equal(childDelta.payload.delta, "Retry handling looks stable.");
        assert.equal(childDelta.payload.providerSessionId, "child-session-1");
        assert.equal(
          childDelta.payload.subagentId,
          boundUpdate?.type === "subagent.updated"
            ? boundUpdate.payload.subagent.subagentId
            : undefined,
        );
      }
    }),
  );

  it.effect("adds no span per streamed event", () => {
    const spanNames: Array<string> = [];
    const tracer = Tracer.make({
      span: (options) => {
        spanNames.push(options.name);
        return new Tracer.NativeSpan(options);
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-untraced-events");
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            sessionID: rootSessionId,
            info: {
              id: "message-untraced",
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          },
        },
        {
          type: "message.part.updated",
          properties: {
            sessionID: rootSessionId,
            part: {
              id: "text-untraced",
              sessionID: rootSessionId,
              messageID: "message-untraced",
              type: "text",
              text: "Hello",
              time: { start: 1 },
            },
          },
        },
        {
          type: "todo.updated",
          properties: {
            sessionID: rootSessionId,
            todos: [{ id: "todo-1", content: "Inspect", status: "pending", priority: "high" }],
          },
        },
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.takeUntil((event) => event.type === "turn.plan.updated"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-untraced-events"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      assert.ok(events.some((event) => event.type === "turn.plan.updated"));
      // The text part went through emitAssistantTextDelta.
      assert.ok(
        events.some((event) => event.type === "content.delta" && event.payload.delta === "Hello"),
      );

      // The session lifecycle is still traced; the per-event handlers are not.
      assert.ok(spanNames.includes("startSession"));
      assert.ok(!spanNames.includes("handleSubscribedEvent"));
      assert.ok(!spanNames.includes("emitAssistantTextDelta"));
    }).pipe(Effect.withTracer(tracer));
  });

  it.effect("projects root-session todos, token usage, and permission resolutions", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-plan-usage");
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.subscribedEvents = [
        {
          type: "todo.updated",
          properties: {
            sessionID: rootSessionId,
            todos: [
              { id: "todo-1", content: "Inspect retries", status: "completed", priority: "high" },
              {
                id: "todo-2",
                content: "Patch the dedup key",
                status: "in_progress",
                priority: "high",
              },
              { id: "todo-3", content: "Cancelled work", status: "cancelled", priority: "low" },
            ],
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: rootSessionId,
            info: {
              id: "root-message-1",
              sessionID: rootSessionId,
              role: "assistant",
              time: { created: Date.now() },
              parentID: rootSessionId,
              modelID: "test-model",
              providerID: "test-provider",
              mode: "build",
              path: { cwd: "/tmp/project", root: "/tmp/project" },
              cost: 0,
              tokens: {
                input: 100,
                output: 40,
                reasoning: 10,
                cache: { read: 25, write: 5 },
              },
            },
          },
        },
        {
          type: "permission.asked",
          properties: {
            id: "permission-root-1",
            sessionID: rootSessionId,
            permission: "edit",
            patterns: ["src/app.ts"],
            metadata: {},
            always: [],
          },
        },
        {
          type: "permission.replied",
          properties: {
            requestID: "permission-root-1",
            sessionID: rootSessionId,
            reply: "once",
          },
        },
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(6),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-plan-usage"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      const types = events.map((event) => event.type);
      assert.deepEqual(types, [
        "session.started",
        "thread.started",
        "turn.plan.updated",
        "thread.token-usage.updated",
        "request.opened",
        "request.resolved",
      ]);

      const planUpdated = events.find((event) => event.type === "turn.plan.updated");
      if (planUpdated?.type === "turn.plan.updated") {
        assert.deepEqual(planUpdated.payload.plan, [
          { step: "Inspect retries", status: "completed" },
          { step: "Patch the dedup key", status: "inProgress" },
        ]);
      }

      const tokenUsage = events.find((event) => event.type === "thread.token-usage.updated");
      if (tokenUsage?.type === "thread.token-usage.updated") {
        assert.deepEqual(tokenUsage.payload.usage.processedUsage, {
          scope: "request",
          requestId: "root-message-1",
          inputTokens: 130,
          cachedInputTokens: 25,
          cacheWriteInputTokens: 5,
          outputTokens: 50,
          reasoningOutputTokens: 10,
          totalTokens: 180,
        });
        assert.equal(tokenUsage.payload.usage.usedTokens, 180);
        assert.equal(tokenUsage.payload.usage.inputTokens, 130);
        assert.equal(tokenUsage.payload.usage.cachedInputTokens, 25);
        assert.equal(tokenUsage.payload.usage.outputTokens, 40);
        assert.equal(tokenUsage.payload.usage.reasoningOutputTokens, 10);
      }

      const resolved = events.find((event) => event.type === "request.resolved");
      if (resolved?.type === "request.resolved") {
        assert.equal(resolved.payload.requestType, "file_change_approval");
        assert.equal(resolved.payload.decision, "accept");
      }
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("suppresses duplicate retry warnings and re-emits on new attempts", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-retry-dedup");
      const rootSessionId = "http://127.0.0.1:9999/session";
      runtimeMock.state.subscribedEvents = [
        {
          type: "session.status",
          properties: {
            sessionID: rootSessionId,
            status: { type: "retry", attempt: 1, message: "rate limited", next: 1 },
          },
        },
        {
          type: "session.status",
          properties: {
            sessionID: rootSessionId,
            status: { type: "retry", attempt: 1, message: "rate limited", next: 2 },
          },
        },
        {
          type: "session.status",
          properties: {
            sessionID: rootSessionId,
            status: { type: "retry", attempt: 2, message: "rate limited", next: 3 },
          },
        },
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.threadId === threadId &&
            (event.type === "runtime.warning" || event.type === "session.started"),
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-retry-dedup"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      const warnings = events.filter((event) => event.type === "runtime.warning");
      assert.equal(warnings.length, 2);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("writes provider-native observability records using the session thread id", () =>
    Effect.gen(function* () {
      const nativeEvents: Array<{
        readonly event?: {
          readonly provider?: string;
          readonly threadId?: string;
          readonly providerThreadId?: string;
          readonly type?: string;
        };
      }> = [];
      const nativeThreadIds: Array<string | null> = [];
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            info: {
              id: "msg-missing-session",
              role: "assistant",
            },
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/other-session",
            info: {
              id: "msg-other-session",
              role: "assistant",
            },
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            info: {
              id: "msg-native-log",
              role: "assistant",
            },
          },
        },
      ];

      const nativeEventLogger = {
        filePath: "memory://opencode-native-events",
        write: (event: unknown, threadId: ThreadId | null) => {
          nativeEvents.push(event as (typeof nativeEvents)[number]);
          nativeThreadIds.push(threadId ?? null);
          return Effect.void;
        },
        close: () => Effect.void,
      };

      const adapterLayer = Layer.effect(
        OpenCodeAdapter,
        makeOpenCodeAdapter(openCodeAdapterTestSettings, {
          nativeEventLogger,
        }),
      ).pipe(
        Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
        Layer.provideMerge(
          ServerSettingsService.layerTest({
            providers: {
              opencode: {
                binaryPath: "fake-opencode",
                serverUrl: "http://127.0.0.1:9999",
                serverPassword: "secret-password",
              },
            },
          }),
        ),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      const session = yield* Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const started = yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-12"),
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-native-log"),
          runtimeMode: "full-access",
        });
        yield* sleep(10);
        return started;
      }).pipe(Effect.provide(adapterLayer));

      assert.equal(session.threadId, "thread-native-log");
      assert.equal(nativeEvents.length, 1);
      assert.equal(
        nativeEvents.some((record) => record.event?.provider === "opencode"),
        true,
      );
      assert.equal(
        nativeEvents.some(
          (record) => record.event?.providerThreadId === "http://127.0.0.1:9999/session",
        ),
        true,
      );
      assert.equal(
        nativeEvents.some((record) => record.event?.threadId === "thread-native-log"),
        true,
      );
      assert.equal(
        nativeEvents.some((record) => record.event?.type === "message.updated"),
        true,
      );
      assert.equal(
        nativeThreadIds.every((threadId) => threadId === "thread-native-log"),
        true,
      );
    }),
  );

  it.effect("keeps the event pump alive when native event logging fails", () =>
    Effect.gen(function* () {
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            info: {
              id: "msg-native-log-failure",
              role: "assistant",
            },
          },
        },
      ];

      const nativeEventLogger = {
        filePath: "memory://opencode-native-events",
        write: () => Effect.die(new Error("native log write failed")),
        close: () => Effect.void,
      };

      const adapterLayer = Layer.effect(
        OpenCodeAdapter,
        makeOpenCodeAdapter(openCodeAdapterTestSettings, {
          nativeEventLogger,
        }),
      ).pipe(
        Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
        Layer.provideMerge(
          ServerSettingsService.layerTest({
            providers: {
              opencode: {
                binaryPath: "fake-opencode",
                serverUrl: "http://127.0.0.1:9999",
                serverPassword: "secret-password",
              },
            },
          }),
        ),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      // Capture closeCalls *inside* the provided layer scope: the adapter's
      // layer finalizer now tears down any live sessions when the layer
      // closes (which is exactly what we want for leak prevention), so
      // inspecting closeCalls after `Effect.provide` completes would observe
      // the teardown — not the behavior under test. We care that the event
      // pump kept the session alive while logging was failing.
      const { sessions, closeCallsDuringRun } = yield* Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-opencodeadapter-13"),
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-native-log-failure"),
          runtimeMode: "full-access",
        });
        yield* sleep(10);
        return {
          sessions: yield* adapter.listSessions(),
          closeCallsDuringRun: [...runtimeMock.state.closeCalls],
        };
      }).pipe(Effect.provide(adapterLayer));

      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.threadId, "thread-native-log-failure");
      assert.deepEqual(closeCallsDuringRun, []);
    }),
  );

  it.effect("retention: keeps no tool part history during a turn", () => {
    const live = { queue: [] as unknown[], wake: null as (() => void) | null, closed: false };
    const probe = makeRetentionProbe();
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-retention");
      runtimeMock.state.liveEvents = live;
      runtimeMock.state.subscribedEvents = [{ type: "server.connected", properties: {} }];
      const events = yield* drainRuntimeEvents(adapter.streamEvents);
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("runtime-opencode-retention"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId,
        input: "Read every file",
        modelSelection: createModelSelection(ProviderInstanceId.make("opencode"), "openai/gpt-5"),
      });

      const isCompleted = (event: ProviderRuntimeEvent) =>
        event.threadId === threadId && event.type === "item.completed";
      const toolsCompleted = events.expect(isCompleted, 50);
      const sentinelSeen = events.expect(
        (event) => isCompleted(event) && event.itemId === "retention-sentinel",
      );
      for (let call = 0; call < 50; call += 1) {
        queueRetentionToolCall(live, probe, `retention-call-${call}`);
      }
      // Untracked and last, so the drained stream's latest event holds none of the tracked parts.
      live.queue.push(
        nativePartEvent(
          retentionToolPart("retention-sentinel", {
            status: "completed",
            input: {},
            output: "",
            title: "sentinel",
            metadata: {},
            time: { start: 1, end: 2 },
          }),
        ),
      );
      live.wake?.();
      live.wake = null;
      yield* toolsCompleted;
      yield* sentinelSeen;

      assert.equal(probe.tracked, 50 * (RETENTION_RUNNING_UPDATES + 2));
      assert.equal(yield* Effect.promise(probe.reachable), 0);
      yield* adapter.stopSession(threadId);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          live.closed = true;
          live.wake?.();
        }),
      ),
    );
  });
});

it.effect(
  "isolates Computer MCP in a dedicated managed OpenCode process and retires its lease",
  () => {
    const threadId = asThreadId("computer-isolated-opencode");
    const lifecycle: string[] = [];
    const bridge: AgentControlProviderBridge = {
      missedAgentControl: () => Effect.succeed(false),
      issueLease: () =>
        Effect.succeed(
          Option.some({
            sessionId: "computer-lease",
            endpointUrl: "http://127.0.0.1:2222/mcp",
            credential: Redacted.make("test-only"),
          }),
        ),
      issueStdioBootstrap: () => Effect.succeed(Option.none()),
      bindTurnAuthority: (input) =>
        Effect.sync(() => {
          lifecycle.push("bound");
          return {
            sessionId: input.sessionId,
            threadId,
            turnId: input.turnId,
            boundAt: new Date().toISOString(),
          };
        }),
      retireTurnAuthority: () =>
        Effect.sync(() => {
          lifecycle.push("retired");
        }),
      revokeLease: () =>
        Effect.sync(() => {
          lifecycle.push("revoked");
        }),
    };
    const layer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(Schema.decodeSync(OpenCodeSettings)({ binaryPath: "fake-opencode" }), {
        agentControl: bridge,
        serverOwner: {
          acquire: Effect.die(new Error("Computer must never use the shared server")),
        },
      }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );
    stageComputerTurn(threadId, {
      text: "Inspect Calculator",
      intent: { mode: "request", generation: "test:0" },
      runtimeMode: "full-access",
      label: "Calculator",
      instructions: "Ask before purchases.",
    });
    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("isolated-computer-runtime"),
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      assert.equal(runtimeMock.state.mcpAddCalls.at(-1)?.name, "ryco_computer");
      yield* adapter.sendTurn({
        threadId,
        input: "Inspect Calculator",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "anthropic/claude-sonnet-4-5",
        ),
      });
      assert.ok(lifecycle.includes("bound"));
      const prompt = runtimeMock.state.promptCalls.at(-1) as {
        system?: string;
        parts: ReadonlyArray<{ text?: string }>;
      };
      assert.equal(prompt.system, "Ask before purchases.");
      assert.deepEqual(
        prompt.parts.map((part) => part.text),
        ["Inspect Calculator"],
      );
      yield* adapter.interruptTurn(threadId);
      assert.ok(lifecycle.includes("retired"));
      yield* adapter.stopSession(threadId);
      assert.ok(lifecycle.includes("revoked"));
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(Effect.sync(() => stageComputerTurn(threadId, undefined))),
    );
  },
);
