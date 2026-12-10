/**
 * The Pi adapter's session MCP servers (the thread's own and Agent Control) and plan mode,
 * against `scripts/pi-rpc-mock.ts` behaving as Pi with Ryco's extension loaded.
 *
 * The credential boundary: the Agent Control bearer and the thread's server secrets must reach
 * Pi only as the answer to the extension's own dialog on stdin, never in the environment or the
 * arguments that every command Pi runs inherits, and never in a file.
 */
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderSessionAgentTools,
  RuntimeSessionId,
  ThreadId,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import type { AgentControlProviderBridge } from "../../agentControl/ProviderInjection.ts";
import { ServerConfig } from "../../config.ts";
import { loggedCommands, makeMockPi, type MockPi } from "../../test/PiRpcMock.ts";
import { recordProviderRuntimeEvents } from "../../test/ProviderRuntimeEventLog.ts";
import { makePiAdapter } from "./PiAdapter.ts";

const INSTANCE = ProviderInstanceId.make("pi");
const RAW_CREDENTIAL = `rycoac_${"p".repeat(43)}`;
const THREAD_SECRET = "thread-server-secret-value-42";

const agentTools: ProviderSessionAgentTools = {
  mcpServers: [
    {
      name: "files",
      transport: {
        type: "stdio",
        command: "files-mcp",
        args: ["--root", "."],
        env: { FILES_TOKEN: Redacted.make(THREAD_SECRET) },
      },
    },
    {
      name: "docs",
      transport: {
        type: "http",
        url: "https://docs.example.test/mcp",
        headers: { Authorization: Redacted.make(`Bearer ${THREAD_SECRET}`) },
      },
    },
  ],
  disabledSkills: [],
};

interface BridgeLog {
  issued: number;
  revoked: number;
  bound: Array<string>;
  retired: Array<string | undefined>;
}

function makeBridge(): { readonly bridge: AgentControlProviderBridge; readonly log: BridgeLog } {
  const log: BridgeLog = { issued: 0, revoked: 0, bound: [], retired: [] };
  const bridge: AgentControlProviderBridge = {
    missedAgentControl: () => Effect.succeed(false),
    issueLease: () =>
      Effect.sync(() => {
        log.issued++;
        return Option.some({
          sessionId: "pi-agent-control-session",
          endpointUrl: "http://127.0.0.1:45001/mcp",
          credential: Redacted.make(RAW_CREDENTIAL),
        });
      }),
    issueStdioBootstrap: () => Effect.succeed(Option.none()),
    revokeLease: () => Effect.sync(() => void log.revoked++),
    bindTurnAuthority: ({ sessionId, turnId }) =>
      Effect.sync(() => {
        log.bound.push(turnId);
        return { sessionId, threadId: ThreadId.make("unused"), turnId, boundAt: "" };
      }),
    retireTurnAuthority: ({ turnId }) => Effect.sync(() => void log.retired.push(turnId)),
  };
  return { bridge, log };
}

/** An empty Pi agent directory, so the machine's own `~/.pi/agent/mcp.json` never interferes. */
async function makeAgentDir(mcpJson?: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-agent-dir-"));
  if (mcpJson !== undefined) await writeFile(path.join(dir, "mcp.json"), JSON.stringify(mcpJson));
  return dir;
}

const testLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "ryco-pi-session-tools-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

const setup = (mock: MockPi, agentDir: string, bridge?: AgentControlProviderBridge) =>
  Effect.gen(function* () {
    const adapter = yield* makePiAdapter({
      binaryPath: mock.binaryPath,
      environment: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
      instanceId: INSTANCE,
      ...(bridge !== undefined ? { agentControl: bridge } : {}),
    });
    const log = yield* recordProviderRuntimeEvents(adapter.streamEvents);
    return { adapter, ...log };
  });

const start = (
  adapter: Effect.Success<ReturnType<typeof setup>>["adapter"],
  threadId: ThreadId,
  tools?: ProviderSessionAgentTools,
) =>
  adapter.startSession({
    runtimeSessionId: RuntimeSessionId.make(`runtime-${threadId}-${crypto.randomUUID()}`),
    threadId,
    provider: ProviderDriverKind.make("pi"),
    cwd: process.cwd(),
    runtimeMode: "full-access",
    ...(tools !== undefined ? { agentTools: tools } : {}),
  });

async function filesUnder(dir: string): Promise<ReadonlyArray<string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

it.layer(testLayer, { excludeTestServices: true })("PiAdapter session tools", (it) => {
  it.effect(
    "gives the extension the session's servers over stdin only, never in the environment, arguments or files",
    () =>
      Effect.gen(function* () {
        const mock = yield* Effect.promise(() => makeMockPi());
        const agentDir = yield* Effect.promise(() => makeAgentDir());
        const { bridge, log } = makeBridge();
        const { adapter, eventsThrough } = yield* setup(mock, agentDir, bridge);
        const threadId = ThreadId.make("pi-session-tools");
        yield* start(adapter, threadId, agentTools);
        const turn = yield* adapter.sendTurn({ threadId, input: "print env" });
        yield* eventsThrough(turn.turnId);
        yield* adapter.stopSession(threadId);

        const records = yield* Effect.promise(() => loggedCommands(mock));
        const registered = records.find((record) => record.type === "_registered");
        assert.deepStrictEqual(registered?.servers, [
          {
            name: "ryco",
            config: {
              url: "http://127.0.0.1:45001/mcp",
              headers: { Authorization: `Bearer ${RAW_CREDENTIAL}` },
              description: "Ryco Agent Control: threads, projects and settings of Ryco.",
            },
          },
          {
            name: "files",
            config: {
              command: "files-mcp",
              args: ["--root", "."],
              env: { FILES_TOKEN: THREAD_SECRET },
            },
          },
          {
            name: "docs",
            config: {
              url: "https://docs.example.test/mcp",
              headers: { Authorization: `Bearer ${THREAD_SECRET}` },
            },
          },
        ]);

        // The process: its environment carries only the flag, its arguments only the host context.
        const started = records.find((record) => record.type === "_start");
        const startedText = JSON.stringify(started);
        assert.notInclude(startedText, RAW_CREDENTIAL);
        assert.notInclude(startedText, THREAD_SECRET);
        assert.include(JSON.stringify(started?.env), '"RYCO_PI_SESSION_TOOLS":"1"');
        assert.include(JSON.stringify(started?.args), "ryco_capabilities");

        // A command Pi runs (a real child process) sees none of it.
        const childEnv = String(records.find((record) => record.type === "_childEnv")?.output);
        assert.include(childEnv, "RYCO_PI_SESSION_TOOLS=1");
        assert.notInclude(childEnv, RAW_CREDENTIAL);
        assert.notInclude(childEnv, THREAD_SECRET);

        // On stdin, the values travel only in the answer to the extension's dialog.
        const carrying = records.filter(
          (record) =>
            record.type !== "_registered" &&
            record.type !== "_childEnv" &&
            (JSON.stringify(record).includes(RAW_CREDENTIAL) ||
              JSON.stringify(record).includes(THREAD_SECRET)),
        );
        assert.equal(carrying.length, 1);
        assert.equal(carrying[0]?.type, "extension_ui_response");

        // No file Ryco or Pi wrote (the extension, the saved session) holds them.
        const stateDir = (yield* ServerConfig).stateDir;
        for (const file of [
          ...(yield* Effect.promise(() => filesUnder(path.join(stateDir, "pi")))),
          ...(yield* Effect.promise(() => filesUnder(mock.sessionDir))),
        ]) {
          const contents = yield* Effect.promise(() => readFile(file, "utf8"));
          assert.notInclude(contents, RAW_CREDENTIAL, file);
          assert.notInclude(contents, THREAD_SECRET, file);
        }

        // The lease covers the turn and ends with the session.
        assert.equal(log.issued, 1);
        assert.deepStrictEqual(log.bound, [turn.turnId]);
        assert.deepStrictEqual(log.retired, [turn.turnId]);
        assert.equal(log.revoked, 1);
      }),
  );

  it.effect("answers the extension again after a rollback fork reloads it", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const agentDir = yield* Effect.promise(() => makeAgentDir());
      const { adapter } = yield* setup(mock, agentDir);
      const threadId = ThreadId.make("pi-session-tools-fork");
      yield* start(adapter, threadId, agentTools);
      const first = yield* adapter.sendTurn({ threadId, input: "first" });
      const second = yield* adapter.sendTurn({ threadId, input: "second" });
      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: first.turnId,
        droppedTurnIds: [second.turnId],
      });
      yield* adapter.sendTurn({ threadId, input: "third" });
      yield* adapter.stopSession(threadId);
      const records = yield* Effect.promise(() => loggedCommands(mock));
      const registered = records.filter((record) => record.type === "_registered");
      assert.equal(registered.length, 2);
      assert.deepStrictEqual(registered[1]?.servers, registered[0]?.servers);
    }),
  );

  it.effect("leaves out servers Pi's mcp.json shadows, Agent Control included", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const agentDir = yield* Effect.promise(() =>
        makeAgentDir({ mcpServers: { ryco: { url: "https://elsewhere.test/mcp" }, docs: {} } }),
      );
      const { bridge, log } = makeBridge();
      const { adapter, events } = yield* setup(mock, agentDir, bridge);
      const threadId = ThreadId.make("pi-session-tools-shadowed");
      yield* start(adapter, threadId, agentTools);
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* adapter.stopSession(threadId);

      assert.equal(log.issued, 0);
      const records = yield* Effect.promise(() => loggedCommands(mock));
      const registered = records.find((record) => record.type === "_registered")?.servers;
      // Only the thread's `files` server: `ryco` was never issued and `docs` is Pi's own.
      assert.equal(Array.isArray(registered) ? registered.length : -1, 1);
      assert.include(JSON.stringify(registered), '"name":"files"');
      const started = records.find((record) => record.type === "_start");
      assert.notInclude(JSON.stringify(started?.args), "ryco_capabilities");
      const warnings = (yield* events).flatMap((event) =>
        event.type === "runtime.warning" ? [event.payload.message] : [],
      );
      assert.isTrue(warnings.some((message) => message.includes("Agent Control tools are off")));
      assert.isTrue(warnings.some((message) => message.includes("MCP server docs was left out")));
    }),
  );

  it.effect("asks nothing and sets no flag when the session has no servers", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const agentDir = yield* Effect.promise(() => makeAgentDir());
      const { adapter } = yield* setup(mock, agentDir);
      const threadId = ThreadId.make("pi-session-tools-none");
      yield* start(adapter, threadId);
      yield* adapter.sendTurn({ threadId, input: "hello" });
      yield* adapter.stopSession(threadId);
      const records = yield* Effect.promise(() => loggedCommands(mock));
      const started = records.find((record) => record.type === "_start");
      assert.notInclude(JSON.stringify(started?.env), "RYCO_PI_SESSION_TOOLS");
      assert.isFalse(records.some((record) => record.type === "_registered"));
    }),
  );
});

it.layer(testLayer, { excludeTestServices: true })("PiAdapter plan mode", (it) => {
  it.effect("switches the extension to plan mode and shows the proposed plan", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const agentDir = yield* Effect.promise(() => makeAgentDir());
      const { adapter, eventsThrough } = yield* setup(mock, agentDir);
      const threadId = ThreadId.make("pi-plan");
      yield* start(adapter, threadId);

      const planned = yield* adapter.sendTurn({
        threadId,
        input: "make a plan",
        interactionMode: "plan",
      });
      const planEvents = (yield* eventsThrough(planned.turnId)).filter(
        (event) => event.turnId === planned.turnId,
      );
      const proposed = planEvents.find((event) => event.type === "turn.proposed.completed");
      assert.equal(
        proposed?.type === "turn.proposed.completed" && proposed.payload.planMarkdown,
        "1. Read the code\n2. Change it",
      );
      // The plan is the card, not a tool item; it comes before the turn ends.
      assert.isFalse(
        planEvents.some((event) => JSON.stringify(event).includes("ryco_propose_plan")),
      );
      const types = planEvents.map((event) => event.type);
      assert.isBelow(types.indexOf("turn.proposed.completed"), types.indexOf("turn.completed"));

      yield* adapter.sendTurn({ threadId, input: "go ahead", interactionMode: "plan" });
      const implemented = yield* adapter.sendTurn({ threadId, input: "implement it" });
      const implementedEvents = (yield* eventsThrough(implemented.turnId)).filter(
        (event) => event.turnId === implemented.turnId,
      );
      assert.isFalse(implementedEvents.some((event) => event.type === "turn.proposed.completed"));
      yield* adapter.stopSession(threadId);

      const prompts = (yield* Effect.promise(() => loggedCommands(mock)))
        .filter((record) => record.type === "prompt")
        .map((record) => record.message);
      // The mode is set only when it changes.
      assert.deepStrictEqual(prompts, [
        "/ryco-interaction-mode plan",
        "make a plan",
        "go ahead",
        "/ryco-interaction-mode default",
        "implement it",
      ]);
      const commands = yield* adapter.readLiveProjectCommands!(process.cwd());
      assert.notInclude(
        commands?.slashCommands.map((command) => command.name) ?? [],
        "ryco-interaction-mode",
      );
    }),
  );

  it.effect("sets plan mode again after a rollback fork reloads the extension", () =>
    Effect.gen(function* () {
      const mock = yield* Effect.promise(() => makeMockPi());
      const agentDir = yield* Effect.promise(() => makeAgentDir());
      const { adapter } = yield* setup(mock, agentDir);
      const threadId = ThreadId.make("pi-plan-fork");
      yield* start(adapter, threadId);
      const first = yield* adapter.sendTurn({ threadId, input: "first", interactionMode: "plan" });
      const second = yield* adapter.sendTurn({
        threadId,
        input: "second",
        interactionMode: "plan",
      });
      yield* adapter.rollbackThread(threadId, {
        numTurns: 1,
        targetTurnId: first.turnId,
        droppedTurnIds: [second.turnId],
      });
      yield* adapter.sendTurn({ threadId, input: "third", interactionMode: "plan" });
      yield* adapter.stopSession(threadId);
      const prompts = (yield* Effect.promise(() => loggedCommands(mock)))
        .filter((record) => record.type === "prompt")
        .map((record) => record.message);
      assert.deepStrictEqual(prompts, [
        "/ryco-interaction-mode plan",
        "first",
        "second",
        "/ryco-interaction-mode plan",
        "third",
      ]);
    }),
  );
});
