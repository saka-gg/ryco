/**
 * The Pi adapter against a real `pi` binary, opt-in:
 *
 *   RYCO_PI_LIVE_BINARY=$(which pi) bun run --cwd apps/server test -- src/provider/Layers/PiAdapter.live.test.ts
 *
 * No model credentials are used: the test serves a scripted OpenAI-compatible model on
 * localhost and points a temporary Pi agent directory (`PI_CODING_AGENT_DIR`) at it, with every
 * provider key removed from Pi's environment.
 */
import * as http from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ApprovalRequestId,
  MessageId,
  PiSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  RuntimeSessionId,
  ThreadId,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { openPiOneShot, runPiPrompt } from "../pi/piOneShot.ts";
import { parsePiResumeCursor } from "../pi/piSession.ts";
import { recordProviderRuntimeEvents } from "../../test/ProviderRuntimeEventLog.ts";
import { makePiAdapter } from "./PiAdapter.ts";
import { checkPiProviderStatus } from "./PiProvider.ts";

const binary = process.env.RYCO_PI_LIVE_BINARY;
const INSTANCE = ProviderInstanceId.make("pi");
const MODEL = { instanceId: INSTANCE, model: "mock/mock-1" } as const;

type Chunk = Record<string, unknown>;

/** A scripted chat-completions stream, chosen by the last user message. */
function script(messages: ReadonlyArray<{ role: string; content: unknown }>): {
  readonly chunks: ReadonlyArray<Chunk>;
  /** Hold the stream after its first chunk until the test releases it or Pi closes it. */
  readonly hold: boolean;
} {
  const last = messages.at(-1);
  const lastUser = [...messages].reverse().find((message) => message.role === "user");
  const text =
    typeof lastUser?.content === "string"
      ? lastUser.content
      : Array.isArray(lastUser?.content)
        ? lastUser.content.map((part: { text?: string }) => part.text ?? "").join("")
        : "";
  const say = (content: string): ReadonlyArray<Chunk> => [{ role: "assistant", content }];
  if (last?.role === "tool") return { chunks: say("Tool finished."), hold: false };
  if (/use bash/i.test(text)) {
    return {
      chunks: [
        { role: "assistant", content: "Running it." },
        {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "bash", arguments: '{"command":"echo hi from bash"}' },
            },
          ],
        },
      ],
      hold: false,
    };
  }
  if (/edit file/i.test(text)) {
    return {
      chunks: [
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_w",
              type: "function",
              function: { name: "write", arguments: '{"path":"note.txt","content":"hello\\n"}' },
            },
          ],
        },
      ],
      hold: false,
    };
  }
  if (/slow/i.test(text)) {
    return {
      chunks: Array.from({ length: 15 }, (_, index) => ({
        role: "assistant",
        content: `${index} `,
      })),
      hold: true,
    };
  }
  return { chunks: say(`you said: ${text.slice(0, 60)}`), hold: false };
}

interface ModelServer {
  readonly url: string;
  /** Lets every held stream finish. */
  readonly release: () => void;
  readonly close: () => void;
}

async function startModelServer(): Promise<ModelServer> {
  let releaseHeld = Promise.withResolvers<void>();
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    if (!request.url?.includes("chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    const { messages } = JSON.parse(body) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const { chunks, hold } = script(messages);
    const released = releaseHeld.promise;
    const closed = new Promise<void>((resolve) => response.once("close", () => resolve()));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: Chunk, finish: string | null = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    for (const [index, chunk] of chunks.entries()) {
      if (response.destroyed) return;
      send(chunk);
      if (hold && index === 0) await Promise.race([released, closed]);
    }
    if (response.destroyed) return;
    const toolCall = chunks.some((chunk) => "tool_calls" in chunk);
    send({}, toolCall ? "tool_calls" : "stop");
    response.write(
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "mock", choices: [], usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 } })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    release: () => {
      releaseHeld.resolve();
      releaseHeld = Promise.withResolvers<void>();
    },
    close: () => server.close(),
  };
}

async function makeAgentDir(baseUrl: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-live-agent-"));
  await writeFile(
    path.join(dir, "models.json"),
    JSON.stringify({
      providers: {
        mock: {
          baseUrl,
          api: "openai-completions",
          apiKey: "mock",
          models: [{ id: "mock-1", name: "Mock One", reasoning: true, contextWindow: 32_000 }],
        },
      },
    }),
  );
  return dir;
}

/** The server's environment without any provider credential, with Pi's own directory. */
function liveEnv(agentDir: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/(_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN)$/.test(key) && !key.startsWith("RYCO_"),
    ),
  );
  return { ...env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
}

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "ryco-pi-live-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer, { excludeTestServices: true })("PiAdapter against a real pi", (it) => {
  it.effect.skipIf(binary === undefined)(
    "runs turns, approvals, steering, interrupt, rollback, resume and text generation",
    () =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(startModelServer);
        yield* Effect.addFinalizer(() => Effect.sync(model.close));
        const agentDir = yield* Effect.promise(() => makeAgentDir(model.url));
        const cwd = yield* Effect.promise(() =>
          mkdtemp(path.join(os.tmpdir(), "ryco-pi-live-cwd-")),
        );
        const env = liveEnv(agentDir);

        const status = yield* checkPiProviderStatus(
          Schema.decodeSync(PiSettings)({ enabled: true, binaryPath: binary }),
          env,
        );
        assert.equal(status.status, "ready", status.message);
        assert.isTrue(status.models.some((entry) => entry.slug === "mock/mock-1"));

        const oneShot = yield* Effect.gen(function* () {
          const connection = yield* openPiOneShot({ binaryPath: binary!, env, cwd });
          return yield* runPiPrompt(connection, {
            prompt: "say hi",
            model: { provider: "mock", modelId: "mock-1" },
          });
        }).pipe(Effect.scoped);
        assert.equal(oneShot, "you said: say hi");

        const adapter = yield* makePiAdapter({
          binaryPath: binary!,
          environment: env,
          instanceId: INSTANCE,
        });
        const { waitFor, eventsThrough } = yield* recordProviderRuntimeEvents(adapter.streamEvents);
        const threadId = ThreadId.make("pi-live");
        const start = (runtimeMode: RuntimeMode, resumeCursor?: unknown) =>
          adapter.startSession({
            runtimeSessionId: RuntimeSessionId.make(`pi-live-${crypto.randomUUID()}`),
            threadId,
            provider: ProviderDriverKind.make("pi"),
            cwd,
            runtimeMode,
            modelSelection: MODEL,
            ...(resumeCursor !== undefined ? { resumeCursor } : {}),
          });

        const session = yield* start("approval-required");
        assert.equal(session.model, "mock/mock-1");

        // Ryco's extension asks before bash; the command runs once approved.
        const bashTurn = yield* adapter
          .sendTurn({ threadId, input: "use bash please" })
          .pipe(Effect.forkChild);
        const bashApproval = yield* waitFor("request.opened");
        assert.equal(bashApproval.payload.requestType, "exec_command_approval");
        assert.equal(bashApproval.payload.detail, "echo hi from bash");
        yield* adapter.respondToRequest(
          threadId,
          ApprovalRequestId.make(String(bashApproval.requestId)),
          "accept",
        );
        const first = yield* Fiber.join(bashTurn);
        const afterBash = yield* eventsThrough(first.turnId);
        const bashItem = afterBash.find(
          (event) =>
            event.type === "item.completed" && event.payload.itemType === "command_execution",
        );
        assert.equal(bashItem?.type === "item.completed" && bashItem.payload.status, "completed");
        assert.isTrue(
          afterBash.some(
            (event) =>
              event.type === "content.delta" &&
              event.payload.streamKind === "command_output" &&
              event.payload.delta.includes("hi from bash"),
          ),
        );

        // A declined write does not run.
        const writeTurn = yield* adapter
          .sendTurn({ threadId, input: "edit file now" })
          .pipe(Effect.forkChild);
        const writeApproval = yield* waitFor(
          "request.opened",
          (event) => event.requestId !== bashApproval.requestId,
        );
        assert.equal(writeApproval.payload.requestType, "file_change_approval");
        yield* adapter.respondToRequest(
          threadId,
          ApprovalRequestId.make(String(writeApproval.requestId)),
          "decline",
        );
        const second = yield* Fiber.join(writeTurn);
        const writeItem = (yield* eventsThrough(second.turnId)).find(
          (event) => event.type === "item.completed" && event.payload.itemType === "file_change",
        );
        assert.equal(writeItem?.type === "item.completed" && writeItem.payload.status, "failed");

        // Steer a running turn; interrupt the next.
        const slowTurn = yield* adapter
          .sendTurn({ threadId, input: "go slow" })
          .pipe(Effect.forkChild);
        const slowStarted = yield* waitFor(
          "turn.started",
          (event) => event.turnId !== first.turnId && event.turnId !== second.turnId,
        );
        yield* waitFor("content.delta", (event) => event.turnId === slowStarted.turnId);
        yield* adapter.steerTurn!({
          threadId,
          expectedTurnId: slowStarted.turnId!,
          messageId: MessageId.make("live-steer"),
          input: "also say steered",
        });
        model.release();
        const third = yield* Fiber.join(slowTurn);
        assert.isTrue(
          (yield* eventsThrough(third.turnId)).some(
            (event) =>
              event.type === "content.delta" &&
              event.turnId === third.turnId &&
              event.payload.delta.includes("also say steered"),
          ),
        );

        const interrupted = yield* adapter
          .sendTurn({ threadId, input: "slow again" })
          .pipe(Effect.forkChild);
        const interruptedStarted = yield* waitFor(
          "turn.started",
          (event) => ![first.turnId, second.turnId, third.turnId].includes(event.turnId!),
        );
        yield* waitFor("content.delta", (event) => event.turnId === interruptedStarted.turnId);
        yield* adapter.interruptTurn(threadId);
        model.release();
        const fourth = yield* Fiber.join(interrupted);
        const fourthDone = yield* waitFor(
          "turn.completed",
          (event) => event.turnId === fourth.turnId,
        );
        assert.equal(fourthDone.payload.state, "interrupted");

        // Roll back the last two turns, then resume the forked session after a restart.
        const before = parsePiResumeCursor(fourth.resumeCursor);
        assert.equal(before?.turns.length, 4);
        yield* adapter.rollbackThread(threadId, {
          numTurns: 2,
          targetTurnId: second.turnId,
          droppedTurnIds: [third.turnId, fourth.turnId],
        });
        const [rolledBack] = yield* adapter.listSessions();
        const afterRollback = parsePiResumeCursor(rolledBack?.resumeCursor);
        assert.equal(afterRollback?.turns.length, 2);
        assert.notEqual(afterRollback?.sessionFile, before?.sessionFile);

        yield* adapter.stopSession(threadId);
        yield* start("full-access", rolledBack?.resumeCursor);
        const fifth = yield* adapter.sendTurn({ threadId, input: "after resume" });
        const resumed = parsePiResumeCursor(fifth.resumeCursor);
        assert.equal(resumed?.sessionFile, afterRollback?.sessionFile);
        assert.deepStrictEqual(
          resumed?.turns.map(([turnId]) => turnId),
          [first.turnId, second.turnId, fifth.turnId],
        );

        yield* adapter.stopSession(threadId);
      }).pipe(Effect.scoped),
    120_000,
  );
});
