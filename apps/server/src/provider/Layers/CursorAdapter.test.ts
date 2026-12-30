import * as path from "node:path";
import * as os from "node:os";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Option, Redacted, Schema, Stream } from "effect";
import { createModelSelection } from "@ryco/shared/model";

import {
  ApprovalRequestId,
  CursorSettings,
  ProviderDriverKind,
  type ProviderRuntimeEvent,
  ThreadId,
  ProviderInstanceId,
  RuntimeSessionId,
} from "@ryco/contracts";

import type { AgentControlProviderBridge } from "../../agentControl/ProviderInjection.ts";
import { stageComputerTurn } from "../../computer/computerTurnLifecycle.ts";
import { attachmentRelativePath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService, type ServerSettingsShape } from "../../serverSettings.ts";
import type { CursorAdapterShape } from "../Services/CursorAdapter.ts";
import { assertTurnIdsOnly } from "../testUtils/adapterRetention.ts";
import { waitForLiveProjectCommands } from "../testUtils/liveProjectCommands.ts";
import { makeCursorAdapter } from "./CursorAdapter.ts";

// Test-local service tag so the rest of the file can keep using `yield* CursorAdapter`.
class CursorAdapter extends Context.Service<CursorAdapter, CursorAdapterShape>()(
  "test/CursorAdapter",
) {}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mockAgentPath = path.join(__dirname, "../../../scripts/acp-mock-agent.ts");
const bunExe = "bun";
const runtimeAssistantItemIdPattern = /^assistant:mock-session-1:runtime:[0-9a-f-]{36}:segment:0$/;

async function makeMockAgentWrapper(
  extraEnv?: Record<string, string>,
  options?: { initialDelaySeconds?: number },
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cursor-acp-mock-"));
  const wrapperPath = path.join(dir, "fake-agent.sh");
  const envExports = Object.entries(extraEnv ?? {})
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  const script = `#!/bin/sh
${envExports}
${options?.initialDelaySeconds ? `sleep ${JSON.stringify(String(options.initialDelaySeconds))}` : ""}
exec ${JSON.stringify(bunExe)} ${JSON.stringify(mockAgentPath)} "$@"
`;
  await writeFile(wrapperPath, script, "utf8");
  await chmod(wrapperPath, 0o755);
  return wrapperPath;
}

async function makeProbeWrapper(
  requestLogPath: string,
  argvLogPath: string,
  extraEnv?: Record<string, string>,
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cursor-acp-probe-"));
  const wrapperPath = path.join(dir, "fake-agent.sh");
  const envExports = Object.entries(extraEnv ?? {})
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  const script = `#!/bin/sh
printf '%s\t' "$@" >> ${JSON.stringify(argvLogPath)}
printf '\n' >> ${JSON.stringify(argvLogPath)}
export RYCO_ACP_REQUEST_LOG_PATH=${JSON.stringify(requestLogPath)}
${envExports}
exec ${JSON.stringify(bunExe)} ${JSON.stringify(mockAgentPath)} "$@"
`;
  await writeFile(wrapperPath, script, "utf8");
  await chmod(wrapperPath, 0o755);
  return wrapperPath;
}

async function readArgvLog(filePath: string) {
  const raw = await readFile(filePath, "utf8");
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split("\t").filter((token) => token.length > 0));
}

async function readJsonLines(filePath: string) {
  const raw = await readFile(filePath, "utf8");
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitForFileContent(filePath: string, attempts = 40) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const raw = await readFile(filePath, "utf8");
      if (raw.trim().length > 0) {
        return raw;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for file content at ${filePath}`);
}

// Tests mutate `ServerSettingsService` mid-flight (e.g. setting
// `providers.cursor.binaryPath` to a mock ACP wrapper). The adapter
// captures `cursorSettings` once at construction, so without a resolver
// the mutation is invisible — sessions would spawn the constructor's
// (empty) binary path. Wiring `resolveSettings` through
// `ServerSettingsService.getSettings` makes each session read the latest
// snapshot, matching the old "always read live" behavior that these
// tests assumed.
function resolveCursorSettingsFrom(serverSettings: ServerSettingsShape) {
  return serverSettings.getSettings.pipe(
    Effect.map((snapshot) => snapshot.providers.cursor),
    Effect.orDie,
  );
}

// Agent Control that issues no lease: the session gets the "tools unavailable" host context.
const agentControlWithoutLease: AgentControlProviderBridge = {
  missedAgentControl: () => Effect.succeed(false),
  issueLease: () => Effect.succeed(Option.none()),
  issueStdioBootstrap: () => Effect.succeed(Option.none()),
  revokeLease: () => Effect.void,
  bindTurnAuthority: () => Effect.die(new Error("No Agent Control lease was issued.")),
  retireTurnAuthority: () => Effect.void,
};

const cursorAdapterTestLayer = it.layer(
  Layer.effect(
    CursorAdapter,
    Effect.gen(function* () {
      const cursorConfig = Schema.decodeSync(CursorSettings)({});
      const serverSettings = yield* ServerSettingsService;
      const resolveSettings = resolveCursorSettingsFrom(serverSettings);
      return yield* makeCursorAdapter(cursorConfig, { resolveSettings });
    }),
  ).pipe(
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "ryco-cursor-adapter-test-",
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  ),
);

cursorAdapterTestLayer("CursorAdapterLive", (it) => {
  it.effect("starts a session and maps mock ACP prompt flow to runtime events", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const settings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-mock-thread");

      const wrapperPath = yield* Effect.promise(() => makeMockAgentWrapper());
      yield* settings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 9).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-1"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      assert.equal(session.provider, "cursor");
      assert.deepStrictEqual(session.resumeCursor, {
        schemaVersion: 1,
        sessionId: "mock-session-1",
      });

      yield* adapter.sendTurn({
        threadId,
        input: "hello mock",
        attachments: [],
      });

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.equal(
        runtimeEvents.every(
          (event) =>
            event.providerInstanceId === ProviderInstanceId.make("cursor") &&
            event.runtimeSessionId === session.runtimeSessionId,
        ),
        true,
      );
      const types = runtimeEvents.map((e) => e.type);

      for (const t of [
        "session.started",
        "session.state.changed",
        "thread.started",
        "turn.started",
        "turn.plan.updated",
        "item.started",
        "content.delta",
        "item.completed",
        "turn.completed",
      ] as const) {
        assert.include(types, t);
      }

      const assistantStarted = runtimeEvents.find(
        (event) => event.type === "item.started" && event.payload.itemType === "assistant_message",
      );
      assert.isDefined(assistantStarted);

      const delta = runtimeEvents.find((e) => e.type === "content.delta");
      assert.isDefined(delta);
      if (delta?.type === "content.delta") {
        assert.equal(delta.payload.delta, "hello from mock");
        assert.match(String(delta.itemId), runtimeAssistantItemIdPattern);
      }

      const assistantCompleted = runtimeEvents.find(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      assert.isDefined(assistantCompleted);

      const planUpdate = runtimeEvents.find((event) => event.type === "turn.plan.updated");
      assert.isDefined(planUpdate);
      if (planUpdate?.type === "turn.plan.updated") {
        assert.deepStrictEqual(planUpdate.payload.plan, [
          { step: "Inspect mock ACP state", status: "completed" },
          { step: "Implement the requested change", status: "inProgress" },
        ]);
      }

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("closes the ACP child process when a session stops", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const settings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-stop-session-close");
      const tempDir = yield* Effect.promise(() =>
        mkdtemp(path.join(os.tmpdir(), "cursor-adapter-exit-log-")),
      );
      const exitLogPath = path.join(tempDir, "exit.log");

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({
          RYCO_ACP_EXIT_LOG_PATH: exitLogPath,
        }),
      );
      yield* settings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-2"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      yield* adapter.stopSession(threadId);

      const exitLog = yield* Effect.promise(() => waitForFileContent(exitLogPath));
      assert.include(exitLog, "SIGTERM");
    }),
  );

  it.effect("rejects a different runtime epoch until the ACP session is stopped", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const settings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-concurrent-start-session");
      const tempDir = yield* Effect.promise(() =>
        mkdtemp(path.join(os.tmpdir(), "cursor-adapter-concurrent-exit-log-")),
      );
      const exitLogPath = path.join(tempDir, "exit.log");

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper(
          {
            RYCO_ACP_EXIT_LOG_PATH: exitLogPath,
          },
          { initialDelaySeconds: 0.2 },
        ),
      );
      yield* settings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      const firstSession = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-3"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });
      const replacement = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-4"),
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          resumePolicy: "fresh",
          modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
        })
        .pipe(Effect.result);

      assert.equal(firstSession.threadId, threadId);
      assert.equal(replacement._tag, "Failure");
      if (replacement._tag === "Failure") {
        assert.equal(replacement.failure._tag, "ProviderAdapterValidationError");
      }

      yield* adapter.stopSession(threadId);

      const exitLog = yield* Effect.promise(() => waitForFileContent(exitLogPath));
      assert.equal(exitLog.match(/SIGTERM/g)?.length ?? 0, 1);
    }),
  );

  it.effect("rejects startSession when provider mismatches", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const result = yield* adapter
        .startSession({
          runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-5"),
          threadId: ThreadId.make("bad-provider"),
          provider: ProviderDriverKind.make("codex"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
    }),
  );

  it.effect("maps app plan mode onto the ACP plan session mode", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-plan-mode-probe");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-6"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2" },
      });

      yield* adapter.sendTurn({
        threadId,
        input: "plan this change",
        attachments: [],
        interactionMode: "plan",
      });
      yield* adapter.stopSession(threadId);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const modeRequest = requests
        .toReversed()
        .find(
          (entry) =>
            entry.method === "session/set_mode" ||
            (entry.method === "session/set_config_option" &&
              (entry.params as Record<string, unknown> | undefined)?.configId === "mode"),
        );
      assert.isDefined(modeRequest);
      assert.equal(
        (modeRequest?.params as Record<string, unknown> | undefined)?.sessionId,
        "mock-session-1",
      );
      assert.include(
        ["architect", "plan"],
        String(
          (modeRequest?.params as Record<string, unknown> | undefined)?.modeId ??
            (modeRequest?.params as Record<string, unknown> | undefined)?.value,
        ),
      );
    }),
  );

  it.effect("maps app ask mode onto the ACP ask session mode", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-ask-mode-probe");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-7"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2" },
      });

      yield* adapter.sendTurn({
        threadId,
        input: "explain this change",
        attachments: [],
        interactionMode: "ask",
      });
      yield* adapter.stopSession(threadId);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const modeRequest = requests
        .toReversed()
        .find(
          (entry) =>
            entry.method === "session/set_mode" ||
            (entry.method === "session/set_config_option" &&
              (entry.params as Record<string, unknown> | undefined)?.configId === "mode"),
        );
      assert.isDefined(modeRequest);
      assert.equal(
        (modeRequest?.params as Record<string, unknown> | undefined)?.sessionId,
        "mock-session-1",
      );
      assert.equal(
        String(
          (modeRequest?.params as Record<string, unknown> | undefined)?.modeId ??
            (modeRequest?.params as Record<string, unknown> | undefined)?.value,
        ),
        "ask",
      );
    }),
  );

  it.effect("degrades file attachments to on-disk path lines in the prompt text", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const { attachmentsDir } = yield* ServerConfig;
      const threadId = ThreadId.make("cursor-file-attachment-probe");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-file-attachment"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const fileAttachment = {
        type: "file" as const,
        id: "cursor-file-attachment-12345678-1234-1234-1234-123456789abc",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 123456,
      };
      yield* adapter.sendTurn({
        threadId,
        input: "review the file",
        attachments: [fileAttachment],
      });
      yield* adapter.stopSession(threadId);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const promptRequest = requests.find((entry) => entry.method === "session/prompt");
      assert.isDefined(promptRequest);
      const prompt = (promptRequest?.params as { prompt: Array<Record<string, unknown>> }).prompt;
      const textBlock = prompt.find((block) => block.type === "text") as
        | { text: string }
        | undefined;
      assert.isDefined(textBlock);
      assert.ok(textBlock.text.includes("review the file"));
      assert.ok(
        textBlock.text.includes(
          `[Attached file] report.pdf (application/pdf, 123456 bytes) saved at: ${path.join(
            attachmentsDir,
            `${fileAttachment.id}.bin`,
          )}`,
        ),
      );
      assert.equal(
        prompt.some((block) => block.type === "image"),
        false,
      );
    }),
  );

  it.effect("sends a pasted image natively and tells the agent where it is saved", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const { attachmentsDir } = yield* ServerConfig;
      const threadId = ThreadId.make("cursor-image-attachment-probe");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-image-attachment"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const imageAttachment = {
        type: "image" as const,
        id: "cursor-image-attachment-12345678-1234-1234-1234-123456789abc",
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const imagePath = path.join(attachmentsDir, attachmentRelativePath(imageAttachment)!);
      yield* Effect.promise(async () => {
        await mkdir(path.dirname(imagePath), { recursive: true });
        await writeFile(imagePath, Uint8Array.from([1, 2, 3, 4]));
      });
      yield* adapter.sendTurn({
        threadId,
        input: "put this screenshot in the PR",
        attachments: [imageAttachment],
      });
      yield* adapter.stopSession(threadId);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const promptRequest = requests.find((entry) => entry.method === "session/prompt");
      const prompt =
        (promptRequest?.params as { prompt: Array<Record<string, unknown>> } | undefined)?.prompt ??
        [];
      assert.deepInclude(prompt, { type: "image", data: "AQIDBA==", mimeType: "image/png" });
      const textBlock = prompt.find((block) => block.type === "text") as { text: string };
      assert.ok(
        textBlock.text.endsWith(
          `put this screenshot in the PR\n\n[Attached image "screenshot.png" is saved at: ${imagePath}]`,
        ),
      );
    }),
  );

  it.effect(
    "applies initial model and mode configuration during startSession and skips repeating it on first send",
    () =>
      Effect.gen(function* () {
        const adapter = yield* CursorAdapter;
        const serverSettings = yield* ServerSettingsService;
        const threadId = ThreadId.make("cursor-initial-config-probe");
        const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
        const requestLogPath = path.join(tempDir, "requests.ndjson");
        const argvLogPath = path.join(tempDir, "argv.txt");
        yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
        const wrapperPath = yield* Effect.promise(() =>
          makeProbeWrapper(requestLogPath, argvLogPath),
        );
        yield* serverSettings.updateSettings({
          providers: { cursor: { binaryPath: wrapperPath } },
        });

        const modelSelection = createModelSelection(ProviderInstanceId.make("cursor"), "gpt-5.4", [
          { id: "reasoning", value: "xhigh" },
          { id: "contextWindow", value: "1m" },
          { id: "fastMode", value: true },
        ]);

        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-8"),
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          modelSelection,
        });

        yield* Effect.promise(() => waitForFileContent(requestLogPath));

        const requestsAfterStart = yield* Effect.promise(() => readJsonLines(requestLogPath));
        const configIdsAfterStart = requestsAfterStart.flatMap((entry) =>
          entry.method === "session/set_config_option" &&
          typeof (entry.params as Record<string, unknown> | undefined)?.configId === "string"
            ? [String((entry.params as Record<string, unknown>).configId)]
            : [],
        );
        assert.deepStrictEqual(configIdsAfterStart, [
          "model",
          "reasoning",
          "context",
          "fast",
          "mode",
        ]);

        yield* adapter.sendTurn({
          threadId,
          input: "hello mock",
          attachments: [],
          modelSelection,
          interactionMode: "default",
        });
        yield* adapter.stopSession(threadId);

        const finalRequests = yield* Effect.promise(() => readJsonLines(requestLogPath));
        const finalConfigIds = finalRequests.flatMap((entry) =>
          entry.method === "session/set_config_option" &&
          typeof (entry.params as Record<string, unknown> | undefined)?.configId === "string"
            ? [String((entry.params as Record<string, unknown>).configId)]
            : [],
        );
        assert.deepStrictEqual(finalConfigIds, ["model", "reasoning", "context", "fast", "mode"]);
        assert.equal(finalRequests.filter((entry) => entry.method === "session/prompt").length, 1);
      }),
  );

  it.effect(
    "streams ACP tool calls and approvals on the active turn in approval-required mode",
    () =>
      Effect.gen(function* () {
        const previousEmitToolCalls = process.env.RYCO_ACP_EMIT_TOOL_CALLS;
        process.env.RYCO_ACP_EMIT_TOOL_CALLS = "1";

        const adapter = yield* CursorAdapter;
        const serverSettings = yield* ServerSettingsService;
        const threadId = ThreadId.make("cursor-tool-call-probe");
        const runtimeEvents: Array<ProviderRuntimeEvent> = [];
        const settledEventTypes = new Set<string>();
        const settledEventsReady = yield* Deferred.make<void>();

        const wrapperPath = yield* Effect.promise(() =>
          makeMockAgentWrapper({ RYCO_ACP_EMIT_TOOL_CALLS: "1" }),
        );
        yield* serverSettings.updateSettings({
          providers: { cursor: { binaryPath: wrapperPath } },
        });

        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.gen(function* () {
            runtimeEvents.push(event);
            if (String(event.threadId) !== String(threadId)) {
              return;
            }
            if (event.type === "request.opened" && event.requestId) {
              yield* adapter.respondToRequest(
                threadId,
                ApprovalRequestId.make(String(event.requestId)),
                "accept",
              );
            }
            if (
              event.type === "turn.completed" ||
              (event.type === "item.completed" && event.payload.itemType === "command_execution") ||
              event.type === "content.delta"
            ) {
              settledEventTypes.add(event.type);
              if (settledEventTypes.size === 3) {
                yield* Deferred.succeed(settledEventsReady, undefined).pipe(Effect.orDie);
              }
            }
          }),
        ).pipe(Effect.forkChild);

        const program = Effect.gen(function* () {
          yield* adapter.startSession({
            runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-9"),
            threadId,
            provider: ProviderDriverKind.make("cursor"),
            cwd: process.cwd(),
            runtimeMode: "approval-required",
            modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
          });

          const turn = yield* adapter.sendTurn({
            threadId,
            input: "run a tool call",
            attachments: [],
          });
          yield* Deferred.await(settledEventsReady);

          const threadEvents = runtimeEvents.filter(
            (event) => String(event.threadId) === String(threadId),
          );
          assert.includeMembers(
            threadEvents.map((event) => event.type),
            [
              "session.started",
              "session.state.changed",
              "thread.started",
              "turn.started",
              "request.opened",
              "request.resolved",
              "item.updated",
              "item.completed",
              "content.delta",
              "turn.completed",
            ],
          );

          const turnEvents = threadEvents.filter(
            (event) => String(event.turnId) === String(turn.turnId),
          );
          const toolUpdates = turnEvents.filter((event) => event.type === "item.updated");
          // ACP updates can arrive either as distinct pending + in-progress events
          // or as a single coalesced in-progress update before approval resolves.
          assert.isAtLeast(toolUpdates.length, 1);
          for (const toolUpdate of toolUpdates) {
            if (toolUpdate.type !== "item.updated") {
              continue;
            }
            assert.equal(toolUpdate.payload.itemType, "command_execution");
            assert.equal(toolUpdate.payload.status, "inProgress");
            assert.equal(toolUpdate.payload.detail, "cat server/package.json");
            assert.equal(String(toolUpdate.itemId), "tool-call-1");
          }

          const requestOpened = turnEvents.find((event) => event.type === "request.opened");
          assert.isDefined(requestOpened);
          if (requestOpened?.type === "request.opened") {
            assert.equal(String(requestOpened.turnId), String(turn.turnId));
            assert.equal(requestOpened.payload.requestType, "exec_command_approval");
            assert.equal(requestOpened.payload.detail, "cat server/package.json");
          }

          const requestResolved = turnEvents.find((event) => event.type === "request.resolved");
          assert.isDefined(requestResolved);
          if (requestResolved?.type === "request.resolved") {
            assert.equal(String(requestResolved.turnId), String(turn.turnId));
            assert.equal(requestResolved.payload.requestType, "exec_command_approval");
            assert.equal(requestResolved.payload.decision, "accept");
          }

          const toolCompleted = turnEvents.find(
            (event) =>
              event.type === "item.completed" && event.payload.itemType === "command_execution",
          );
          assert.isDefined(toolCompleted);
          if (toolCompleted?.type === "item.completed") {
            assert.equal(String(toolCompleted.turnId), String(turn.turnId));
            assert.equal(toolCompleted.payload.itemType, "command_execution");
            assert.equal(toolCompleted.payload.status, "completed");
            assert.equal(toolCompleted.payload.detail, "cat server/package.json");
            assert.equal(String(toolCompleted.itemId), "tool-call-1");
          }

          const contentDelta = turnEvents.find((event) => event.type === "content.delta");
          assert.isDefined(contentDelta);
          if (contentDelta?.type === "content.delta") {
            assert.equal(String(contentDelta.turnId), String(turn.turnId));
            assert.equal(contentDelta.payload.delta, "hello from mock");
            assert.match(String(contentDelta.itemId), runtimeAssistantItemIdPattern);
          }
        });

        yield* program.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (previousEmitToolCalls === undefined) {
                delete process.env.RYCO_ACP_EMIT_TOOL_CALLS;
              } else {
                process.env.RYCO_ACP_EMIT_TOOL_CALLS = previousEmitToolCalls;
              }
            }),
          ),
        );
      }).pipe(
        Effect.provide(
          Layer.effect(
            CursorAdapter,
            Effect.gen(function* () {
              const cursorConfig = Schema.decodeSync(CursorSettings)({});
              const serverSettings = yield* ServerSettingsService;
              const resolveSettings = resolveCursorSettingsFrom(serverSettings);
              return yield* makeCursorAdapter(cursorConfig, { resolveSettings });
            }),
          ).pipe(
            Layer.provideMerge(ServerSettingsService.layerTest()),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), {
                prefix: "ryco-cursor-adapter-test-",
              }),
            ),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
  );

  it.effect(
    "auto-approves ACP tool permissions in full-access mode without approval runtime events",
    () =>
      Effect.gen(function* () {
        const adapter = yield* CursorAdapter;
        const serverSettings = yield* ServerSettingsService;
        const threadId = ThreadId.make("cursor-full-access-auto-approve");
        const runtimeEvents: Array<ProviderRuntimeEvent> = [];
        const settledEventTypes = new Set<string>();
        const settledEventsReady = yield* Deferred.make<void>();
        const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
        const requestLogPath = path.join(tempDir, "requests.ndjson");
        const argvLogPath = path.join(tempDir, "argv.txt");
        yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
        const wrapperPath = yield* Effect.promise(() =>
          makeProbeWrapper(requestLogPath, argvLogPath, { RYCO_ACP_EMIT_TOOL_CALLS: "1" }),
        );
        yield* serverSettings.updateSettings({
          providers: { cursor: { binaryPath: wrapperPath } },
        });

        const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.gen(function* () {
            runtimeEvents.push(event);
            if (String(event.threadId) !== String(threadId)) {
              return;
            }
            if (
              event.type === "turn.completed" ||
              (event.type === "item.completed" && event.payload.itemType === "command_execution") ||
              event.type === "content.delta"
            ) {
              settledEventTypes.add(event.type);
              if (settledEventTypes.size === 3) {
                yield* Deferred.succeed(settledEventsReady, undefined).pipe(Effect.orDie);
              }
            }
          }),
        ).pipe(Effect.forkChild);

        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-10"),
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
        });

        const turn = yield* adapter.sendTurn({
          threadId,
          input: "run a tool call",
          attachments: [],
        });

        yield* Deferred.await(settledEventsReady);
        yield* Fiber.interrupt(runtimeEventsFiber);

        const turnEvents = runtimeEvents.filter(
          (event) =>
            String(event.threadId) === String(threadId) &&
            String(event.turnId) === String(turn.turnId),
        );
        assert.notInclude(
          turnEvents.map((event) => event.type),
          "request.opened",
        );
        assert.notInclude(
          turnEvents.map((event) => event.type),
          "request.resolved",
        );
        assert.includeMembers(
          turnEvents.map((event) => event.type),
          ["item.updated", "item.completed", "content.delta", "turn.completed"],
        );

        const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
        const permissionResponse = requests.find(
          (entry) =>
            !("method" in entry) &&
            typeof entry.result === "object" &&
            entry.result !== null &&
            "outcome" in entry.result &&
            typeof entry.result.outcome === "object" &&
            entry.result.outcome !== null &&
            "outcome" in entry.result.outcome &&
            entry.result.outcome.outcome === "selected" &&
            "optionId" in entry.result.outcome &&
            entry.result.outcome.optionId === "allow-always",
        );
        assert.isDefined(permissionResponse);

        yield* adapter.stopSession(threadId);
      }),
  );

  it.effect("segments assistant messages around ACP tool activity in full-access mode", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-assistant-tool-segmentation");
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];
      const settledEventTypes = new Set<string>();
      const settledEventsReady = yield* Deferred.make<void>();

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({ RYCO_ACP_EMIT_INTERLEAVED_ASSISTANT_TOOL_CALLS: "1" }),
      );
      yield* serverSettings.updateSettings({
        providers: { cursor: { binaryPath: wrapperPath } },
      });

      const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.gen(function* () {
          runtimeEvents.push(event);
          if (String(event.threadId) !== String(threadId)) {
            return;
          }
          if (
            event.type === "content.delta" ||
            (event.type === "item.completed" && event.payload.itemType === "command_execution") ||
            event.type === "turn.completed"
          ) {
            if (event.type === "content.delta") {
              settledEventTypes.add(`delta:${event.payload.delta}`);
            } else {
              settledEventTypes.add(event.type);
            }
            if (
              settledEventTypes.has("delta:before tool") &&
              settledEventTypes.has("delta:after tool") &&
              settledEventTypes.has("item.completed") &&
              settledEventTypes.has("turn.completed")
            ) {
              yield* Deferred.succeed(settledEventsReady, undefined).pipe(Effect.orDie);
            }
          }
        }),
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-11"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const turn = yield* adapter.sendTurn({
        threadId,
        input: "run an interleaved tool call",
        attachments: [],
      });

      yield* Deferred.await(settledEventsReady);
      yield* Fiber.interrupt(runtimeEventsFiber);

      const turnEvents = runtimeEvents.filter(
        (event) =>
          String(event.threadId) === String(threadId) &&
          String(event.turnId) === String(turn.turnId),
      );
      const firstAssistantStartIndex = turnEvents.findIndex(
        (event) => event.type === "item.started" && event.payload.itemType === "assistant_message",
      );
      const firstAssistantDeltaIndex = turnEvents.findIndex(
        (event) => event.type === "content.delta" && event.payload.delta === "before tool",
      );
      const assistantBoundaryIndex = turnEvents.findIndex(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      const toolUpdateIndex = turnEvents.findIndex(
        (event) => event.type === "item.updated" && event.payload.itemType === "command_execution",
      );
      const toolCompletedIndex = turnEvents.findIndex(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "command_execution",
      );
      const secondAssistantStartIndex = turnEvents.findIndex(
        (event, index) =>
          index > toolCompletedIndex &&
          event.type === "item.started" &&
          event.payload.itemType === "assistant_message",
      );
      const secondAssistantDeltaIndex = turnEvents.findIndex(
        (event) => event.type === "content.delta" && event.payload.delta === "after tool",
      );

      assert.isAtLeast(firstAssistantStartIndex, 0);
      assert.isAtLeast(firstAssistantDeltaIndex, 0);
      assert.isAtLeast(assistantBoundaryIndex, 0);
      assert.isAtLeast(toolUpdateIndex, 0);
      assert.isAtLeast(toolCompletedIndex, 0);
      assert.isAtLeast(secondAssistantStartIndex, 0);
      assert.isAtLeast(secondAssistantDeltaIndex, 0);
      assert.isBelow(firstAssistantStartIndex, firstAssistantDeltaIndex);
      assert.isBelow(firstAssistantDeltaIndex, assistantBoundaryIndex);
      assert.isBelow(assistantBoundaryIndex, toolUpdateIndex);
      assert.isBelow(toolUpdateIndex, toolCompletedIndex);
      assert.isBelow(toolCompletedIndex, secondAssistantStartIndex);
      assert.isBelow(secondAssistantStartIndex, secondAssistantDeltaIndex);

      const assistantStarts = turnEvents.filter(
        (event) => event.type === "item.started" && event.payload.itemType === "assistant_message",
      );
      const assistantDeltas = turnEvents.filter((event) => event.type === "content.delta");
      assert.lengthOf(assistantStarts, 2);
      assert.lengthOf(assistantDeltas, 2);
      if (
        assistantStarts[0]?.type === "item.started" &&
        assistantStarts[1]?.type === "item.started" &&
        assistantDeltas[0]?.type === "content.delta" &&
        assistantDeltas[1]?.type === "content.delta"
      ) {
        assert.notEqual(String(assistantStarts[0].itemId), String(assistantStarts[1].itemId));
        assert.equal(String(assistantDeltas[0].itemId), String(assistantStarts[0].itemId));
        assert.equal(String(assistantDeltas[1].itemId), String(assistantStarts[1].itemId));
      }

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect(
    "a resumed Cursor session does not re-emit replayed history and mints fresh assistant ids",
    () =>
      Effect.gen(function* () {
        const adapter = yield* CursorAdapter;
        const serverSettings = yield* ServerSettingsService;
        const threadId = ThreadId.make("cursor-resume-replay-quarantine");
        const firstRuntimeSessionId = RuntimeSessionId.make("test-cursoradapter-resume-1");
        const resumedRuntimeSessionId = RuntimeSessionId.make("test-cursoradapter-resume-2");
        const runtimeEvents: Array<ProviderRuntimeEvent> = [];
        const firstTurnSettled = yield* Deferred.make<void>();
        const resumedTurnSettled = yield* Deferred.make<void>();

        const wrapperPath = yield* Effect.promise(() =>
          makeMockAgentWrapper({ RYCO_ACP_REPLAY_HISTORY_CHUNKS: "3" }),
        );
        yield* serverSettings.updateSettings({
          providers: { cursor: { binaryPath: wrapperPath } },
        });

        const eventsOf = (runtimeSessionId: RuntimeSessionId) =>
          runtimeEvents.filter(
            (event) => String(event.runtimeSessionId) === String(runtimeSessionId),
          );
        // Settled once the turn completed and its assistant segment was closed.
        const isTurnSettled = (runtimeSessionId: RuntimeSessionId) => {
          const events = eventsOf(runtimeSessionId);
          const completed = events.find((event) => event.type === "turn.completed");
          return (
            completed !== undefined &&
            events.some(
              (event) =>
                event.type === "item.completed" &&
                event.payload.itemType === "assistant_message" &&
                String(event.turnId) === String(completed.turnId),
            )
          );
        };
        const firstAssistantItemId = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
          events.find(
            (event) =>
              event.type === "item.started" && event.payload.itemType === "assistant_message",
          )?.itemId;

        const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
          Effect.gen(function* () {
            if (String(event.threadId) !== String(threadId)) {
              return;
            }
            runtimeEvents.push(event);
            if (isTurnSettled(firstRuntimeSessionId)) {
              yield* Deferred.succeed(firstTurnSettled, undefined);
            }
            if (isTurnSettled(resumedRuntimeSessionId)) {
              yield* Deferred.succeed(resumedTurnSettled, undefined);
            }
          }),
        ).pipe(Effect.forkChild);

        yield* adapter.startSession({
          runtimeSessionId: firstRuntimeSessionId,
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
        });
        yield* adapter.sendTurn({ threadId, input: "first turn", attachments: [] });
        yield* Deferred.await(firstTurnSettled);
        yield* adapter.stopSession(threadId);

        const resumed = yield* adapter.startSession({
          runtimeSessionId: resumedRuntimeSessionId,
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: "mock-session-1" },
          modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
        });
        assert.deepStrictEqual(resumed.resumeCursor, {
          schemaVersion: 1,
          sessionId: "mock-session-1",
        });
        const resumedTurn = yield* adapter.sendTurn({
          threadId,
          input: "resumed turn",
          attachments: [],
        });
        yield* Deferred.await(resumedTurnSettled);
        yield* Fiber.interrupt(runtimeEventsFiber);

        const resumedEvents = eventsOf(resumedRuntimeSessionId);
        const turnStartedIndex = resumedEvents.findIndex((event) => event.type === "turn.started");
        assert.isAtLeast(turnStartedIndex, 0);
        // The session/load replay must not surface as turn-less transcript output.
        assert.deepStrictEqual(
          resumedEvents
            .slice(0, turnStartedIndex)
            .filter((event) => event.type === "content.delta" || event.type.startsWith("item."))
            .map((event) => event.type),
          [],
        );

        const contentDeltas = resumedEvents.filter((event) => event.type === "content.delta");
        assert.isAbove(contentDeltas.length, 0);
        for (const delta of contentDeltas) {
          assert.equal(String(delta.turnId), String(resumedTurn.turnId));
          if (delta.type === "content.delta") {
            assert.notInclude(delta.payload.delta, "replayed");
          }
        }

        const idA = String(firstAssistantItemId(eventsOf(firstRuntimeSessionId)));
        const idB = String(firstAssistantItemId(resumedEvents));
        assert.match(idA, runtimeAssistantItemIdPattern);
        assert.match(idB, runtimeAssistantItemIdPattern);
        assert.notEqual(idB, idA);

        yield* adapter.stopSession(threadId);
      }),
  );

  /** Collects turn lifecycle events; `terminal` resolves on the first turn.completed. */
  const collectTurnEvents = (adapter: CursorAdapterShape, threadId: ThreadId) =>
    Effect.gen(function* () {
      const events: Array<ProviderRuntimeEvent> = [];
      const terminal = yield* Deferred.make<ProviderRuntimeEvent>();
      const fiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.gen(function* () {
          if (String(event.threadId) !== String(threadId)) return;
          if (event.type === "turn.started" || event.type === "turn.completed") {
            events.push(event);
          }
          if (event.type === "turn.completed") {
            yield* Deferred.succeed(terminal, event).pipe(Effect.ignore);
          }
        }),
      ).pipe(Effect.forkChild);
      return { events, terminal, fiber };
    });

  it.effect("closes a started turn as failed when the ACP prompt fails", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-prompt-failure-probe");
      const runtimeSessionId = RuntimeSessionId.make("test-cursoradapter-prompt-failure");
      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({ RYCO_ACP_FAIL_PROMPT: "1" }),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });
      const collected = yield* collectTurnEvents(adapter, threadId);

      yield* adapter.startSession({
        runtimeSessionId,
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });
      const sendExit = yield* adapter
        .sendTurn({ threadId, input: "this prompt fails", attachments: [] })
        .pipe(Effect.exit);
      yield* Deferred.await(collected.terminal);
      yield* Fiber.interrupt(collected.fiber);
      yield* adapter.stopSession(threadId);
      const events = collected.events;

      assert.equal(sendExit._tag, "Failure");
      const started = events.find((event) => event.type === "turn.started");
      const completed = events.filter((event) => event.type === "turn.completed");
      assert.isDefined(started);
      assert.equal(completed.length, 1);
      const terminal = completed[0]!;
      assert.equal(terminal.turnId, started?.turnId);
      assert.equal(terminal.runtimeSessionId, runtimeSessionId);
      if (terminal.type === "turn.completed") {
        assert.equal(terminal.payload.state, "failed");
        assert.include(terminal.payload.errorMessage ?? "", "Mock failure for session/prompt");
      }
    }),
  );

  it.effect("closes a started turn as failed when an image attachment cannot be read", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-missing-image-probe");
      const runtimeSessionId = RuntimeSessionId.make("test-cursoradapter-missing-image");
      const wrapperPath = yield* Effect.promise(() => makeMockAgentWrapper());
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });
      const collected = yield* collectTurnEvents(adapter, threadId);

      yield* adapter.startSession({
        runtimeSessionId,
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });
      const sendExit = yield* adapter
        .sendTurn({
          threadId,
          input: "look at this",
          attachments: [
            {
              type: "image",
              id: "cursor-missing-image-12345678-1234-1234-1234-123456789abc",
              name: "missing.png",
              mimeType: "image/png",
              sizeBytes: 12,
            },
          ],
        })
        .pipe(Effect.exit);
      yield* Deferred.await(collected.terminal);
      yield* Fiber.interrupt(collected.fiber);
      yield* adapter.stopSession(threadId);
      const events = collected.events;

      assert.equal(sendExit._tag, "Failure");
      const started = events.find((event) => event.type === "turn.started");
      const completed = events.filter((event) => event.type === "turn.completed");
      assert.isDefined(started);
      assert.equal(completed.length, 1);
      assert.equal(completed[0]?.turnId, started?.turnId);
      assert.equal(completed[0]?.runtimeSessionId, runtimeSessionId);
      if (completed[0]?.type === "turn.completed") {
        assert.equal(completed[0].payload.state, "failed");
        assert.isAbove((completed[0].payload.errorMessage ?? "").length, 0);
      }
    }),
  );

  it.effect("cancels pending ACP approvals and marks the turn cancelled when interrupted", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-cancel-probe");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath, { RYCO_ACP_EMIT_TOOL_CALLS: "1" }),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      const requestResolvedReady = yield* Deferred.make<ProviderRuntimeEvent>();
      const turnCompletedReady = yield* Deferred.make<ProviderRuntimeEvent>();
      let interrupted = false;
      let turnCompletedCount = 0;

      const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.gen(function* () {
          if (String(event.threadId) !== String(threadId)) {
            return;
          }
          if (event.type === "request.opened" && !interrupted) {
            interrupted = true;
            yield* adapter.interruptTurn(threadId);
            return;
          }
          if (event.type === "request.resolved") {
            yield* Deferred.succeed(requestResolvedReady, event).pipe(Effect.ignore);
            return;
          }
          if (event.type === "turn.completed") {
            turnCompletedCount += 1;
            yield* Deferred.succeed(turnCompletedReady, event).pipe(Effect.ignore);
          }
        }),
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-12"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const sendTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "cancel this turn",
          attachments: [],
        })
        .pipe(Effect.forkChild);

      const requestResolved = yield* Deferred.await(requestResolvedReady);
      const turnCompleted = yield* Deferred.await(turnCompletedReady);
      yield* Fiber.join(sendTurnFiber);
      yield* Fiber.interrupt(runtimeEventsFiber);

      assert.equal(requestResolved.type, "request.resolved");
      if (requestResolved.type === "request.resolved") {
        assert.equal(requestResolved.payload.decision, "cancel");
      }

      assert.equal(turnCompleted.type, "turn.completed");
      if (turnCompleted.type === "turn.completed") {
        assert.equal(turnCompleted.payload.state, "cancelled");
        assert.equal(turnCompleted.payload.stopReason, "cancelled");
      }
      // A cancelled stop reason is the turn's only terminal; no failed one follows.
      assert.equal(turnCompletedCount, 1);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      assert.isTrue(requests.some((entry) => entry.method === "session/cancel"));
      assert.isTrue(
        requests.some(
          (entry) =>
            !("method" in entry) &&
            typeof entry.result === "object" &&
            entry.result !== null &&
            "outcome" in entry.result &&
            typeof entry.result.outcome === "object" &&
            entry.result.outcome !== null &&
            "outcome" in entry.result.outcome &&
            entry.result.outcome.outcome === "cancelled",
        ),
      );

      yield* adapter.stopSession(threadId);
    }),
  );
  it.effect("stopping a session settles pending approval waits", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-stop-pending-approval");
      const approvalRequested = yield* Deferred.make<void>();

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({ RYCO_ACP_EMIT_TOOL_CALLS: "1" }),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* Stream.runForEach(adapter.streamEvents, (event) => {
        if (String(event.threadId) !== String(threadId) || event.type !== "request.opened") {
          return Effect.void;
        }
        return Deferred.succeed(approvalRequested, undefined).pipe(Effect.ignore);
      }).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-13"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const sendTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "run a tool call and then stop",
          attachments: [],
        })
        .pipe(Effect.forkChild);

      yield* Deferred.await(approvalRequested);
      yield* adapter.stopSession(threadId);
      yield* Fiber.await(sendTurnFiber);

      assert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("stopping a session settles pending user-input waits", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-stop-pending-user-input");
      const userInputRequested = yield* Deferred.make<void>();

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({ RYCO_ACP_EMIT_ASK_QUESTION: "1" }),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* Stream.runForEach(adapter.streamEvents, (event) => {
        if (String(event.threadId) !== String(threadId) || event.type !== "user-input.requested") {
          return Effect.void;
        }
        return Deferred.succeed(userInputRequested, undefined).pipe(Effect.ignore);
      }).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-14"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const sendTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "ask me a question and then stop",
          attachments: [],
        })
        .pipe(Effect.forkChild);

      yield* Deferred.await(userInputRequested);
      yield* adapter.stopSession(threadId);
      yield* Fiber.await(sendTurnFiber);

      assert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("interrupting a session settles pending user-input waits", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-interrupt-pending-user-input");
      const userInputRequested = yield* Deferred.make<void>();

      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({ RYCO_ACP_EMIT_ASK_QUESTION: "1" }),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* Stream.runForEach(adapter.streamEvents, (event) => {
        if (String(event.threadId) !== String(threadId) || event.type !== "user-input.requested") {
          return Effect.void;
        }
        return Deferred.succeed(userInputRequested, undefined).pipe(Effect.ignore);
      }).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-15"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const sendTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "ask me a question and then interrupt",
          attachments: [],
        })
        .pipe(Effect.forkChild);

      yield* Deferred.await(userInputRequested);
      yield* adapter.interruptTurn(threadId);
      yield* Fiber.await(sendTurnFiber);

      assert.equal(yield* adapter.hasSession(threadId), true);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("broadcasts runtime events to multiple stream consumers", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const settings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-runtime-event-broadcast");

      const wrapperPath = yield* Effect.promise(() => makeMockAgentWrapper());
      yield* settings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      const firstConsumer = yield* Stream.take(adapter.streamEvents, 3).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );
      const secondConsumer = yield* Stream.take(adapter.streamEvents, 3).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-16"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });

      const firstEvents = Array.from(yield* Fiber.join(firstConsumer));
      const secondEvents = Array.from(yield* Fiber.join(secondConsumer));

      assert.deepStrictEqual(
        firstEvents.map((event) => event.type),
        ["session.started", "session.state.changed", "thread.started"],
      );
      assert.deepStrictEqual(
        secondEvents.map((event) => event.type),
        ["session.started", "session.state.changed", "thread.started"],
      );

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("switches model in-session via session/set_config_option", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-model-switch");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-17"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2" },
      });

      yield* adapter.sendTurn({
        threadId,
        input: "first turn",
        attachments: [],
      });

      yield* adapter.sendTurn({
        threadId,
        input: "second turn after switching model",
        attachments: [],
        modelSelection: createModelSelection(ProviderInstanceId.make("cursor"), "composer-2", [
          { id: "fastMode", value: true },
        ]),
      });

      const argvRuns = yield* Effect.promise(() => readArgvLog(argvLogPath));
      assert.lengthOf(argvRuns, 1, "session should not restart — only one spawn");
      assert.deepStrictEqual(argvRuns[0], ["acp"]);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const setConfigRequests = requests.filter(
        (entry) =>
          entry.method === "session/set_config_option" &&
          (entry.params as Record<string, unknown> | undefined)?.configId === "model",
      );
      assert.isAbove(setConfigRequests.length, 0, "should call session/set_config_option");
      assert.equal((setConfigRequests[0]?.params as Record<string, unknown>)?.value, "composer-2");

      const fastConfigRequests = requests.filter(
        (entry) =>
          entry.method === "session/set_config_option" &&
          (entry.params as Record<string, unknown> | undefined)?.configId === "fast",
      );
      assert.isAbove(fastConfigRequests.length, 0, "should apply fast mode as a separate config");
      const lastFastConfig = fastConfigRequests[fastConfigRequests.length - 1];
      assert.equal((lastFastConfig?.params as Record<string, unknown>)?.value, "true");

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("clears prior fast mode in-session when the next turn sets fastMode: false", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const serverSettings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-fast-mode-reset");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      yield* serverSettings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-18"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2" },
      });

      yield* adapter.sendTurn({
        threadId,
        input: "first turn with fast mode",
        attachments: [],
        modelSelection: createModelSelection(ProviderInstanceId.make("cursor"), "composer-2", [
          { id: "fastMode", value: true },
        ]),
      });

      yield* adapter.sendTurn({
        threadId,
        input: "second turn without fast mode",
        attachments: [],
        modelSelection: createModelSelection(ProviderInstanceId.make("cursor"), "composer-2", [
          { id: "fastMode", value: false },
        ]),
      });

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const fastConfigRequests = requests.filter(
        (entry) =>
          entry.method === "session/set_config_option" &&
          (entry.params as Record<string, unknown> | undefined)?.configId === "fast",
      );
      assert.isAtLeast(fastConfigRequests.length, 2, "should set fast mode on and then off");

      const lastFastConfig = fastConfigRequests[fastConfigRequests.length - 1];
      assert.equal((lastFastConfig?.params as Record<string, unknown>)?.value, "false");

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect(
    "applies fast mode on the first turn when modelSelection uses a non-default instance id",
    () => {
      const customInstanceId = ProviderInstanceId.make("cursor_secondary");
      // Custom-instance cases can't share the suite-level `CursorAdapter`
      // layer because that one binds `instanceId: "cursor"`. We build a
      // fresh layer graph — including a fresh `ServerSettingsService` — so
      // mid-test `updateSettings` calls target the same service instance the
      // adapter's `resolveSettings` reads from, and so the outer
      // `yield* ServerSettingsService` sees the same snapshot as well.
      const customAdapterLayer = Layer.effect(
        CursorAdapter,
        Effect.gen(function* () {
          const cursorConfig = Schema.decodeSync(CursorSettings)({});
          const serverSettings = yield* ServerSettingsService;
          const resolveSettings = resolveCursorSettingsFrom(serverSettings);
          return yield* makeCursorAdapter(cursorConfig, {
            instanceId: customInstanceId,
            resolveSettings,
          });
        }),
      ).pipe(
        Layer.provideMerge(ServerSettingsService.layerTest()),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "ryco-cursor-adapter-custom-instance-",
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.gen(function* () {
        const adapter = yield* CursorAdapter;
        const serverSettings = yield* ServerSettingsService;
        const threadId = ThreadId.make("cursor-fast-mode-custom-instance");
        const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
        const requestLogPath = path.join(tempDir, "requests.ndjson");
        const argvLogPath = path.join(tempDir, "argv.txt");
        yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
        const wrapperPath = yield* Effect.promise(() =>
          makeProbeWrapper(requestLogPath, argvLogPath),
        );
        yield* serverSettings.updateSettings({
          providers: { cursor: { binaryPath: wrapperPath } },
        });

        yield* adapter.startSession({
          runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-19"),
          threadId,
          provider: ProviderDriverKind.make("cursor"),
          cwd: process.cwd(),
          runtimeMode: "full-access",
          modelSelection: {
            instanceId: customInstanceId,
            model: "composer-2",
          },
        });

        yield* adapter.sendTurn({
          threadId,
          input: "first turn with fast mode",
          attachments: [],
          modelSelection: {
            ...createModelSelection(ProviderInstanceId.make("cursor"), "composer-2", [
              { id: "fastMode", value: true },
            ]),
            instanceId: customInstanceId,
          },
        });

        const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
        const fastConfigRequests = requests.filter(
          (entry) =>
            entry.method === "session/set_config_option" &&
            (entry.params as Record<string, unknown> | undefined)?.configId === "fast",
        );
        assert.isAbove(
          fastConfigRequests.length,
          0,
          "fast mode should apply when instance id matches the adapter binding",
        );
        const lastFastConfig = fastConfigRequests[fastConfigRequests.length - 1];
        assert.equal((lastFastConfig?.params as Record<string, unknown>)?.value, "true");

        yield* adapter.stopSession(threadId);
      }).pipe(Effect.provide(customAdapterLayer));
    },
  );

  it.effect("serves the commands Cursor advertises per directory, after its session too", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-live-commands");
      const cwd = process.cwd();
      const wrapperPath = yield* Effect.promise(() =>
        makeMockAgentWrapper({
          RYCO_ACP_AVAILABLE_COMMANDS: JSON.stringify([
            { name: "/review", description: " Review a PR ", input: { hint: " <pr> " } },
            { name: "two words", description: "dropped" },
            { name: "REVIEW", description: "duplicate" },
          ]),
        }),
      );
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-live-commands"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd,
        runtimeMode: "full-access",
      });
      const expected = {
        skills: [],
        slashCommands: [{ name: "review", description: "Review a PR", input: { hint: "<pr>" } }],
      };
      assert.deepStrictEqual(yield* waitForLiveProjectCommands(adapter, cwd), expected);
      assert.isUndefined(yield* adapter.readLiveProjectCommands(path.join(cwd, "another-project")));

      yield* adapter.stopSession(threadId);
      assert.deepStrictEqual(yield* adapter.readLiveProjectCommands(cwd), expected);
    }),
  );

  it.effect("sends a slash command first and defers the host context to the next turn", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-command-first");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
        { agentControl: agentControlWithoutLease },
      );

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-command-first"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "/review x", attachments: [] });
      yield* adapter.sendTurn({ threadId, input: "and now explain", attachments: [] });
      yield* adapter.stopSession(threadId);

      const requests = yield* Effect.promise(() => readJsonLines(requestLogPath));
      const prompts = requests
        .filter((entry) => entry.method === "session/prompt")
        .map((entry) => (entry.params as { prompt: Array<Record<string, unknown>> }).prompt);
      assert.equal(prompts.length, 2);
      assert.deepStrictEqual(prompts[0], [{ type: "text", text: "/review x" }]);
      const [hostContext, text] = prompts[1] ?? [];
      assert.match(String(hostContext?.text), /^<ryco_host_context>.*<\/ryco_host_context>$/su);
      assert.deepStrictEqual(text, { type: "text", text: "and now explain" });
    }),
  );

  it.effect("sends a Computer turn's instructions once, beside the message", () => {
    const threadId = ThreadId.make("cursor-computer-instructions");
    return Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, path.join(tempDir, "argv.txt")),
      );
      stageComputerTurn(threadId, {
        text: "Inspect Calculator",
        intent: { mode: "request", generation: "test:0" },
        runtimeMode: "full-access",
        label: "Calculator",
        instructions: "Ask before purchases.",
      });
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
        {
          agentControl: {
            ...agentControlWithoutLease,
            issueStdioBootstrap: () =>
              Effect.succeed(
                Option.some({
                  sessionId: "cursor-computer",
                  endpointUrl: "http://127.0.0.1:45000/mcp",
                  bootstrapToken: Redacted.make("bootstrap"),
                  expiresAt: Date.now() + 30_000,
                }),
              ),
            bindTurnAuthority: ({ sessionId, turnId }) =>
              Effect.succeed({ sessionId, threadId, turnId, boundAt: new Date().toISOString() }),
          },
        },
      );
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-computer"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "one", attachments: [] });
      yield* adapter.sendTurn({ threadId, input: "two", attachments: [] });
      yield* adapter.stopSession(threadId);
      const prompts = (yield* Effect.promise(() => readJsonLines(requestLogPath)))
        .filter((entry) => entry.method === "session/prompt")
        .map((entry) => (entry.params as { prompt: Array<{ text?: string }> }).prompt);
      assert.include(prompts[0]?.[0]?.text ?? "", "Ask before purchases.");
      assert.deepStrictEqual(
        [prompts[0]?.[1]?.text, prompts[1]?.map((part) => part.text)],
        ["one", ["two"]],
      );
    }).pipe(Effect.ensuring(Effect.sync(() => stageComputerTurn(threadId, undefined))));
  });

  it.effect("starts a fresh session when the resume cursor cannot be read", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-unreadable-resume");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath),
      );
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
      );

      const session = yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-unreadable-resume"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 2, sessionId: "from-a-newer-build" },
      });
      yield* adapter.stopSession(threadId);

      const methods = (yield* Effect.promise(() => readJsonLines(requestLogPath))).map(
        (entry) => entry.method,
      );
      assert.include(methods, "session/new");
      assert.notInclude(methods, "session/load");
      assert.deepStrictEqual(session.resumeCursor, {
        schemaVersion: 1,
        sessionId: "mock-session-1",
      });
    }),
  );

  it.effect("answers approvals with Cursor's fixed option ids", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-fixed-approval-option-id");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath, {
          RYCO_ACP_EMIT_TOOL_CALLS: "1",
          RYCO_ACP_ALLOW_ONCE_OPTION_ID: "agent-defined-approval-id",
        }),
      );
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
      );
      const eventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        event.type === "request.opened"
          ? adapter.respondToRequest(
              threadId,
              ApprovalRequestId.make(String(event.requestId)),
              "accept",
            )
          : Effect.void,
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-fixed-option-id"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "approval-required",
      });
      yield* adapter.sendTurn({ threadId, input: "approve this", attachments: [] });
      yield* Fiber.interrupt(eventsFiber);
      yield* adapter.stopSession(threadId);

      const selected = (yield* Effect.promise(() => readJsonLines(requestLogPath))).flatMap(
        (entry) => {
          const outcome = (entry.result as { outcome?: { optionId?: unknown } } | undefined)
            ?.outcome;
          return !("method" in entry) && typeof outcome?.optionId === "string"
            ? [outcome.optionId]
            : [];
        },
      );
      // The agent offered its own id for "allow once"; Cursor's adapter always answers with its
      // fixed id, while the generic ACP adapter would pick the offered one.
      assert.include(selected, "allow-once");
      assert.notInclude(selected, "agent-defined-approval-id");
    }),
  );

  it.effect("tells Cursor no answers when its question is interrupted", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-interrupted-question-reply");
      const tempDir = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "cursor-acp-")));
      const requestLogPath = path.join(tempDir, "requests.ndjson");
      const argvLogPath = path.join(tempDir, "argv.txt");
      yield* Effect.promise(() => writeFile(requestLogPath, "", "utf8"));
      const wrapperPath = yield* Effect.promise(() =>
        makeProbeWrapper(requestLogPath, argvLogPath, { RYCO_ACP_EMIT_ASK_QUESTION: "1" }),
      );
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
      );
      const requested = yield* Deferred.make<void>();
      const resolved = yield* Deferred.make<ProviderRuntimeEvent>();
      const eventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        event.type === "user-input.requested"
          ? Deferred.succeed(requested, undefined).pipe(Effect.ignore)
          : event.type === "user-input.resolved"
            ? Deferred.succeed(resolved, event).pipe(Effect.ignore)
            : Effect.void,
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-interrupted-question"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const sendTurnFiber = yield* adapter
        .sendTurn({ threadId, input: "ask me a question", attachments: [] })
        .pipe(Effect.forkChild);
      yield* Deferred.await(requested);
      yield* adapter.interruptTurn(threadId);
      yield* Fiber.await(sendTurnFiber);
      const resolvedEvent = yield* Deferred.await(resolved);
      yield* Fiber.interrupt(eventsFiber);
      yield* adapter.stopSession(threadId);

      if (resolvedEvent.type === "user-input.resolved") {
        assert.deepStrictEqual(resolvedEvent.payload.answers, {});
        assert.isUndefined(resolvedEvent.raw);
      }
      const replies = (yield* Effect.promise(() => readJsonLines(requestLogPath))).filter(
        (entry) =>
          !("method" in entry) &&
          typeof entry.result === "object" &&
          entry.result !== null &&
          "answers" in entry.result,
      );
      assert.deepStrictEqual(
        replies.map((entry) => entry.result),
        [{ answers: {} }],
      );
    }),
  );

  it.effect("reports Cursor's steering, readiness and refusal wording", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("cursor-wording");
      const wrapperPath = yield* Effect.promise(() => makeMockAgentWrapper());
      const adapter = yield* makeCursorAdapter(
        Schema.decodeSync(CursorSettings)({ binaryPath: wrapperPath }),
      );
      assert.equal(adapter.capabilities.turnSteering, "interrupt-restart");
      assert.equal(adapter.capabilities.sessionModelSwitch, "in-session");

      const ready = yield* Deferred.make<ProviderRuntimeEvent>();
      const eventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        event.type === "session.state.changed"
          ? Deferred.succeed(ready, event).pipe(Effect.ignore)
          : Effect.void,
      ).pipe(Effect.forkChild);
      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-wording"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
      });
      const readyEvent = yield* Deferred.await(ready);
      yield* Fiber.interrupt(eventsFiber);
      if (readyEvent.type === "session.state.changed") {
        assert.equal(readyEvent.payload.reason, "Cursor ACP session ready");
      }

      const rollback = yield* Effect.flip(
        adapter.rollbackThread(threadId, {
          numTurns: 1,
          targetTurnId: null,
          droppedTurnIds: [],
        }),
      );
      assert.include(rollback.message, "Cursor does not support conversation rollback.");
      const unknownAnswer = yield* Effect.flip(
        adapter.respondToUserInput(threadId, ApprovalRequestId.make("unknown-question"), {}),
      );
      assert.include(unknownAnswer.message, "cursor/ask_question");
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("retention: reports completed turn ids without keeping prompts or results", () =>
    Effect.gen(function* () {
      const adapter = yield* CursorAdapter;
      const settings = yield* ServerSettingsService;
      const threadId = ThreadId.make("cursor-retention-thread");
      const wrapperPath = yield* Effect.promise(() => makeMockAgentWrapper());
      yield* settings.updateSettings({ providers: { cursor: { binaryPath: wrapperPath } } });

      yield* adapter.startSession({
        runtimeSessionId: RuntimeSessionId.make("test-cursoradapter-retention"),
        threadId,
        provider: ProviderDriverKind.make("cursor"),
        cwd: process.cwd(),
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "default" },
      });
      const first = yield* adapter.sendTurn({ threadId, input: "first prompt", attachments: [] });
      const second = yield* adapter.sendTurn({ threadId, input: "second prompt", attachments: [] });

      assertTurnIdsOnly(yield* adapter.readThread(threadId), [first.turnId, second.turnId]);
      yield* adapter.stopSession(threadId);
    }),
  );
});
