import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Deferred, Fiber, Schema, FileSystem } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { extractToolResultText } from "@ryco/shared/toolOutput";
import { CursorSettings } from "@ryco/contracts";
import { makeCursorAcpRuntime, applyCursorAcpModelSelection } from "./acp/CursorAcpSupport.ts";
import { grokBuildCommand, grokBuildEnvironment, grokBuildWorker } from "./grokBuildCommand.ts";
import { checkCursorProviderStatus } from "./Layers/CursorProvider.ts";

const preload = fileURLToPath(new URL("../../scripts/grok-build-sdk-fixture.mjs", import.meta.url));
const runtime = (mode: "restricted" | "full" | "text", resumeSessionId?: string) =>
  Effect.gen(function* () {
    const worker = grokBuildCommand(mode === "full", mode === "text");
    return yield* makeCursorAcpRuntime({
      childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
      cwd: process.cwd(),
      clientInfo: { name: "ryco", version: "0.0.0" },
      ...(resumeSessionId ? { resumeSessionId } : {}),
      environment: { ...process.env, CURSOR_API_KEY: "test-key" },
      worker: { ...worker, args: ["--import", preload, ...worker.args] },
    });
  });
it.live(
  "uses a separate browser login for each instance and endpoint",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const env = grokBuildEnvironment("one", "https://example.test", {
        ...process.env,
        HOME: home,
        CURSOR_API_KEY: "",
      });
      const login = yield* Effect.promise(() =>
        promisify(execFile)(process.execPath, ["--import", preload, grokBuildWorker, "login"], {
          env,
        }),
      );
      assert.equal(login.stdout.trim(), "https://example.test/authorize");
      const status = yield* checkCursorProviderStatus(
        Schema.decodeSync(CursorSettings)({ enabled: true }),
        { ...env, NODE_OPTIONS: '--import="' + preload + '"' },
      );
      assert.equal(status.auth.status, "authenticated");
      assert.equal(status.models[0]?.slug, "test-model");
      assert.notEqual(
        env.RYCO_GROK_BUILD_STORE,
        grokBuildEnvironment("two", "https://example.test", env).RYCO_GROK_BUILD_STORE,
      );
      assert.notEqual(
        env.RYCO_GROK_BUILD_STORE,
        grokBuildEnvironment("one", "https://other.test", env).RYCO_GROK_BUILD_STORE,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "loads the bundled SDK without a CLI and offers sign-in for an empty store",
  () =>
    Effect.gen(function* () {
      const env = grokBuildEnvironment("fixture", "", { HOME: process.cwd(), CURSOR_API_KEY: "" });
      const result = yield* checkCursorProviderStatus(
        Schema.decodeSync(CursorSettings)({ enabled: true }),
        env,
      );
      assert.equal(result.displayName, "Grok Build");
      assert.equal(result.auth.status, "unauthenticated");
      assert.include(result.message ?? "", "CURSOR_API_KEY");
    }),
  30000,
);

it.live(
  "passes model options, images, approval decisions and streams SDK deltas once",
  () =>
    Effect.gen(function* () {
      const worker = yield* runtime("restricted");
      const chunks: string[] = [];
      const tools: string[] = [];
      let shellOutput: unknown;
      yield* worker.handleSessionUpdate(({ update }) =>
        Effect.sync(() => {
          if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
            if (update.sessionUpdate === "tool_call_update") shellOutput = update.rawOutput;
            tools.push([update.toolCallId, update.kind, update.title, update.status].join(" "));
          }
          if (
            (update.sessionUpdate === "agent_message_chunk" ||
              update.sessionUpdate === "agent_thought_chunk") &&
            update.content.type === "text"
          )
            chunks.push(update.content.text);
        }),
      );
      yield* worker.handleRequestPermission(() =>
        Effect.succeed({ outcome: { outcome: "selected", optionId: "reject-once" } }),
      );
      const started = yield* worker.start();
      assert.equal(started.sessionId, "grok-build:sdk-id");
      yield* applyCursorAcpModelSelection({
        runtime: worker,
        model: "test-model",
        selections: [{ id: "fastMode", value: true }],
        mapError: ({ cause }) => cause,
      });
      yield* worker.setMode("plan");
      const result = yield* worker.prompt({
        prompt: [
          { type: "text", text: "approve" },
          { type: "image", mimeType: "image/png", data: "AQID" },
        ],
      });
      assert.equal(result.stopReason, "end_turn");
      assert.equal(result.usage?.totalTokens, 12);
      assert.deepEqual(tools, [
        "cmd execute git status in_progress",
        "cmd execute git status failed",
      ]);
      assert.deepEqual(shellOutput, { exitCode: 1, stderr: "failed" });
      assert.equal(extractToolResultText(shellOutput), "failed");
      assert.deepEqual(chunks, ["considering", "streamed"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "exposes MCP content and tool errors to Ryco's tool output renderer",
  () =>
    Effect.gen(function* () {
      const worker = yield* runtime("restricted");
      const outputs: unknown[] = [];
      yield* worker.handleSessionUpdate(({ update }) =>
        Effect.sync(() => {
          if (update.sessionUpdate === "tool_call_update") outputs.push(update.rawOutput);
        }),
      );
      yield* worker.start();
      yield* worker.prompt({ prompt: [{ type: "text", text: "tools" }] });
      assert.deepEqual(outputs.map(extractToolResultText), ["MCP reply", "File not found"]);
      assert.deepEqual(outputs[0], {
        isError: false,
        content: [
          { type: "text", text: "MCP reply" },
          { type: "image", data: "AQID", mimeType: "image/png" },
        ],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "resumes the original SDK agent and cancels an active run",
  () =>
    Effect.gen(function* () {
      const worker = yield* runtime("full", "grok-build:sdk-id");
      const started = yield* worker.start();
      assert.equal(started.sessionId, "grok-build:sdk-id");
      const waiting = yield* Deferred.make<void>();
      yield* worker.handleSessionUpdate(() =>
        Deferred.succeed(waiting, undefined).pipe(Effect.asVoid),
      );
      const pending = yield* worker
        .prompt({ prompt: [{ type: "text", text: "wait" }] })
        .pipe(Effect.forkChild);
      yield* Deferred.await(waiting);
      yield* worker.cancel;
      assert.equal((yield* Fiber.join(pending)).stopReason, "cancelled");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "does not start a blank agent for a legacy CLI session",
  () =>
    Effect.gen(function* () {
      const worker = yield* runtime("restricted", "legacy-session");
      const error = yield* worker.start().pipe(Effect.flip);
      assert.include(error.message, "Session not found");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "uses a tool-free agent for generated titles",
  () =>
    Effect.gen(function* () {
      const worker = yield* runtime("text");
      yield* worker.start();
      yield* worker.setModel("auto");
      const result = yield* worker.prompt({ prompt: [{ type: "text", text: "title" }] });
      assert.equal(result.stopReason, "end_turn");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30000,
);
