/**
 * The Devin adapter against `scripts/devin-acp-fixture-agent.ts`, a stand-in that answers with the
 * shapes Devin's ACP server is documented to use. No live Devin CLI is involved.
 */
import * as path from "node:path";
import * as os from "node:os";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Option, Redacted, Schema, Stream } from "effect";

import {
  ApprovalRequestId,
  DevinSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderApprovalDecision,
  type ProviderSessionAgentTools,
  type ProviderRuntimeEvent,
  type RuntimeMode,
  RuntimeSessionId,
  ThreadId,
} from "@ryco/contracts";

import type { AgentControlProviderBridge } from "../../agentControl/ProviderInjection.ts";
import { ServerConfig } from "../../config.ts";
import { makeDevinAdapter } from "./DevinAdapter.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureAgentPath = path.join(__dirname, "../../../scripts/devin-acp-fixture-agent.ts");
const DEVIN = ProviderDriverKind.make("devin");
const INSTANCE = ProviderInstanceId.make("devin");
const RAW_CREDENTIAL = `rycoac_${"d".repeat(43)}`;

interface LogEntry {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

async function makeFixture(extraEnv: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devin-acp-fixture-"));
  const logPath = path.join(dir, "requests.ndjson");
  const wrapperPath = path.join(dir, "devin");
  const envExports = Object.entries({ DEVIN_FIXTURE_LOG: logPath, ...extraEnv })
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  await writeFile(
    wrapperPath,
    `#!/bin/sh\n${envExports}\nexec bun ${JSON.stringify(fixtureAgentPath)} "$@"\n`,
    "utf8",
  );
  await chmod(wrapperPath, 0o755);
  await writeFile(logPath, "", "utf8");
  return { wrapperPath, logPath };
}

async function readLog(logPath: string): Promise<ReadonlyArray<LogEntry>> {
  const raw = await readFile(logPath, "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as LogEntry);
}

const entries = (log: ReadonlyArray<LogEntry>, method: string) =>
  log.filter((entry) => entry.method === method).map((entry) => entry.params);

function makeBridge(threadId: ThreadId): AgentControlProviderBridge {
  return {
    missedAgentControl: () => Effect.succeed(false),
    issueLease: () =>
      Effect.succeed(
        Option.some({
          sessionId: "devin-agent-control-session",
          endpointUrl: "http://127.0.0.1:45000/mcp",
          credential: Redacted.make(RAW_CREDENTIAL),
        }),
      ),
    issueStdioBootstrap: () => Effect.succeed(Option.none()),
    revokeLease: () => Effect.void,
    bindTurnAuthority: ({ sessionId, turnId }) =>
      Effect.succeed({ sessionId, threadId, turnId, boundAt: new Date().toISOString() }),
    retireTurnAuthority: () => Effect.void,
  };
}

const startDevin = (input: {
  readonly threadId: ThreadId;
  readonly wrapperPath: string;
  readonly runtimeMode: RuntimeMode;
  readonly model?: string;
  readonly agentControl?: AgentControlProviderBridge;
  readonly agentTools?: ProviderSessionAgentTools;
}) =>
  Effect.gen(function* () {
    const adapter = yield* makeDevinAdapter(
      Schema.decodeSync(DevinSettings)({ enabled: true, binaryPath: input.wrapperPath }),
      { instanceId: INSTANCE, ...(input.agentControl ? { agentControl: input.agentControl } : {}) },
    );
    const session = yield* adapter.startSession({
      runtimeSessionId: RuntimeSessionId.make(`runtime-${input.threadId}`),
      threadId: input.threadId,
      provider: DEVIN,
      cwd: process.cwd(),
      runtimeMode: input.runtimeMode,
      ...(input.model ? { modelSelection: { instanceId: INSTANCE, model: input.model } } : {}),
      ...(input.agentTools ? { agentTools: input.agentTools } : {}),
    });
    return { adapter, session };
  });

/** Runs one turn, answering each permission request with `decision`. */
const runTurn = (
  adapter: Effect.Success<ReturnType<typeof makeDevinAdapter>>,
  threadId: ThreadId,
  input: string,
  options: {
    readonly interactionMode?: "plan" | "default";
    readonly decision?: Exclude<ProviderApprovalDecision, "cancel">;
    readonly answerQuestion?: (
      event: Extract<ProviderRuntimeEvent, { type: "user-input.requested" }>,
    ) => Record<string, unknown>;
  } = {},
) =>
  Effect.gen(function* () {
    const events: ProviderRuntimeEvent[] = [];
    const completed = yield* Deferred.make<void>();
    const collector = yield* Stream.runForEach(adapter.streamEvents, (event) =>
      Effect.gen(function* () {
        if (event.threadId !== threadId) return;
        events.push(event);
        if (event.type === "request.opened" && event.requestId && options.decision) {
          yield* adapter.respondToRequest(
            threadId,
            ApprovalRequestId.make(String(event.requestId)),
            options.decision,
          );
        }
        if (event.type === "user-input.requested" && event.requestId && options.answerQuestion) {
          yield* adapter.respondToUserInput(
            threadId,
            ApprovalRequestId.make(String(event.requestId)),
            options.answerQuestion(event),
          );
        }
        if (event.type === "turn.completed") yield* Deferred.succeed(completed, undefined);
      }).pipe(Effect.orDie),
    ).pipe(Effect.forkChild);
    yield* adapter.sendTurn({
      threadId,
      input,
      attachments: [],
      ...(options.interactionMode ? { interactionMode: options.interactionMode } : {}),
    });
    yield* Deferred.await(completed).pipe(Effect.timeout("20 seconds"));
    yield* Fiber.interrupt(collector);
    return events;
  });

const THREAD_TOKEN = "thread-mcp-token-value-123";

/** One command server and one URL server, as a thread with both switched on hands them over. */
const threadAgentTools: ProviderSessionAgentTools = {
  mcpServers: [
    {
      name: "files",
      transport: {
        type: "stdio",
        command: "files-mcp",
        args: ["--root", "."],
        env: { FILES_TOKEN: Redacted.make(THREAD_TOKEN) },
      },
    },
    {
      name: "docs",
      transport: {
        type: "http",
        url: "https://docs.example.test/mcp",
        headers: { Authorization: Redacted.make(`Bearer ${THREAD_TOKEN}`) },
      },
    },
  ],
  disabledSkills: [],
};

const testLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "ryco-devin-adapter-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

it.layer(testLayer)("DevinAdapter against the Devin ACP fixture", (it) => {
  it.effect(
    "starts `devin acp` with form elicitation, the thread's Agent Control server, the model and the access mode",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("devin-start");
        const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
        const { adapter, session } = yield* startDevin({
          threadId,
          wrapperPath,
          runtimeMode: "full-access",
          model: "opus",
          agentControl: makeBridge(threadId),
        });
        assert.deepStrictEqual(session.resumeCursor, {
          schemaVersion: 1,
          sessionId: "devin-fixture-session-1",
        });

        const events = yield* runTurn(adapter, threadId, "hello", { interactionMode: "plan" });
        yield* adapter.stopSession(threadId);
        const deltas = events.flatMap((event) =>
          event.type === "content.delta" ? [event.payload.delta] : [],
        );
        assert.deepStrictEqual(deltas, ["hello from devin fixture"]);

        const log = yield* Effect.promise(() => readLog(logPath));
        const [initialize] = entries(log, "initialize");
        assert.deepStrictEqual(
          (initialize?.clientCapabilities as { elicitation?: unknown } | undefined)?.elicitation,
          { form: {} },
        );
        // Ryco never authenticates: Devin's only advertised method opens a browser.
        assert.deepStrictEqual(entries(log, "authenticate"), []);

        const [sessionNew] = entries(log, "session/new");
        assert.deepStrictEqual(sessionNew?.mcpServers, [
          {
            type: "http",
            name: "ryco",
            url: "http://127.0.0.1:45000/mcp",
            headers: [{ name: "Authorization", value: `Bearer ${RAW_CREDENTIAL}` }],
          },
        ]);

        // The model is a session config option; full access runs in bypass, a plan turn in plan.
        assert.deepStrictEqual(
          entries(log, "session/set_config_option").map((params) => [
            params.configId,
            params.value,
          ]),
          [["model", "opus"]],
        );
        assert.deepStrictEqual(
          entries(log, "session/set_mode").map((params) => params.modeId),
          ["bypass", "plan"],
        );
        // The host context naming the ryco_* tools rides on the first prompt.
        const [prompt] = entries(log, "session/prompt");
        assert.include(JSON.stringify(prompt?.prompt), "ryco_capabilities");
      }),
  );

  it.effect("keeps a session in the CLI's normal mode when approval is required", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-approval-required");
      const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
      const { adapter } = yield* startDevin({
        threadId,
        wrapperPath,
        runtimeMode: "approval-required",
      });
      yield* runTurn(adapter, threadId, "hello");
      yield* adapter.stopSession(threadId);
      const log = yield* Effect.promise(() => readLog(logPath));
      assert.deepStrictEqual(entries(log, "session/set_mode"), []);
      assert.deepStrictEqual(entries(log, "session/set_config_option"), []);
    }),
  );

  it.effect("answers Devin's ask_user_question (form elicitation) with the person's choice", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-elicitation");
      const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
      const { adapter } = yield* startDevin({ threadId, wrapperPath, runtimeMode: "auto" });
      let asked: ReadonlyArray<{ id: string; question: string; options: ReadonlyArray<unknown> }> =
        [];
      const events = yield* runTurn(adapter, threadId, "ask me which database", {
        answerQuestion: (event) => {
          asked = event.payload.questions;
          return { [event.payload.questions[0]!.id]: "SQLite" };
        },
      });
      yield* adapter.stopSession(threadId);

      assert.equal(asked.length, 1);
      assert.include(asked[0]!.question, "Which database should the service use?");
      assert.deepStrictEqual(
        asked[0]!.options.map((option) => (option as { label: string }).label),
        ["PostgreSQL", "SQLite", "Decline"],
      );
      assert.isTrue(events.some((event) => event.type === "user-input.resolved"));
      const log = yield* Effect.promise(() => readLog(logPath));
      assert.deepStrictEqual(entries(log, "session/elicitation:response"), [
        { action: { action: "accept", content: { database: "sqlite" } } },
      ]);
      // Auto runs in Devin's smart mode.
      assert.deepStrictEqual(
        entries(log, "session/set_mode").map((params) => params.modeId),
        ["smart"],
      );
    }),
  );

  it.effect("grants 'for this chat' as Devin's session grant, never its lasting 'always'", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-permission");
      const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
      const { adapter } = yield* startDevin({
        threadId,
        wrapperPath,
        runtimeMode: "approval-required",
      });
      yield* runTurn(adapter, threadId, "permission please", { decision: "acceptForSession" });
      yield* adapter.stopSession(threadId);
      const log = yield* Effect.promise(() => readLog(logPath));
      assert.deepStrictEqual(entries(log, "session/request_permission:response"), [
        { outcome: { outcome: "selected", optionId: "allow-session" } },
      ]);
    }),
  );

  it.effect("full access approves on its own with the session grant", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-permission-full-access");
      const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
      const { adapter } = yield* startDevin({ threadId, wrapperPath, runtimeMode: "full-access" });
      const events = yield* runTurn(adapter, threadId, "permission please");
      yield* adapter.stopSession(threadId);
      assert.isFalse(events.some((event) => event.type === "request.opened"));
      const log = yield* Effect.promise(() => readLog(logPath));
      assert.deepStrictEqual(entries(log, "session/request_permission:response"), [
        { outcome: { outcome: "selected", optionId: "allow-session" } },
      ]);
    }),
  );

  it.effect("hands the thread's own MCP servers to that session's session/new", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-thread-mcp");
      const { wrapperPath, logPath } = yield* Effect.promise(() => makeFixture());
      const { adapter } = yield* startDevin({
        threadId,
        wrapperPath,
        runtimeMode: "full-access",
        agentControl: makeBridge(threadId),
        agentTools: threadAgentTools,
      });
      yield* adapter.stopSession(threadId);
      const log = yield* Effect.promise(() => readLog(logPath));
      const [sessionNew] = entries(log, "session/new");
      assert.deepStrictEqual(sessionNew?.mcpServers, [
        {
          type: "http",
          name: "ryco",
          url: "http://127.0.0.1:45000/mcp",
          headers: [{ name: "Authorization", value: `Bearer ${RAW_CREDENTIAL}` }],
        },
        {
          name: "files",
          command: "files-mcp",
          args: ["--root", "."],
          env: [{ name: "FILES_TOKEN", value: THREAD_TOKEN }],
        },
        {
          type: "http",
          name: "docs",
          url: "https://docs.example.test/mcp",
          headers: [{ name: "Authorization", value: `Bearer ${THREAD_TOKEN}` }],
        },
      ]);
    }),
  );

  it.effect("sends only command servers to a Devin that advertises no URL MCP support", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("devin-thread-mcp-stdio-only");
      const { wrapperPath, logPath } = yield* Effect.promise(() =>
        makeFixture({ DEVIN_FIXTURE_NO_URL_MCP: "1" }),
      );
      const { adapter } = yield* startDevin({
        threadId,
        wrapperPath,
        runtimeMode: "full-access",
        agentTools: threadAgentTools,
      });
      yield* adapter.stopSession(threadId);
      const log = yield* Effect.promise(() => readLog(logPath));
      const [sessionNew] = entries(log, "session/new");
      assert.deepStrictEqual(sessionNew?.mcpServers, [
        {
          name: "files",
          command: "files-mcp",
          args: ["--root", "."],
          env: [{ name: "FILES_TOKEN", value: THREAD_TOKEN }],
        },
      ]);
    }),
  );
});
