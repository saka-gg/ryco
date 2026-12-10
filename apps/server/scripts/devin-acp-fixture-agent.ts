#!/usr/bin/env bun
/**
 * A stand-in for `devin acp` in tests. It answers with the shapes Devin's ACP server is
 * documented to use, NOT a capture from a live CLI (none was available when this was written):
 *
 * - `initialize`: the `devin-browser` auth method (the only one Devin 3000.x advertises), HTTP/SSE
 *   MCP support (Devin's changelog: "ACP clients can use MCP servers supplied in `session/new` or
 *   `session/load`, including HTTP and SSE servers") and session loading.
 * - `session/new`: the modes `/mode` lists today (normal, accept-edits, smart, plan, bypass) as the
 *   legacy `modes` field, and the model as a `model` session config option with thinking and speed
 *   beside it ("ACP clients can select Devin models, thinking effort, and speed through session
 *   configuration controls"). Model ids are Devin's documented aliases.
 * - `ask_user_question` as ACP form elicitation ("ask_user_question requests now use standard ACP
 *   elicitation"), and permission options Once / Session / Always.
 *
 * Every request is appended to `DEVIN_FIXTURE_LOG` as one JSON line `{ method, params }`, and every
 * answer the client gives as `{ method: "<method>:response", params }`.
 *
 * The prompt's last text block chooses the behavior: "ask" elicits, "permission" requests a
 * permission, anything else replies with text. `DEVIN_FIXTURE_SIGNED_OUT=1` fails `session/new`
 * like a signed-out CLI. `DEVIN_FIXTURE_NO_URL_MCP=1` advertises no HTTP/SSE MCP support, as Devin
 * builds before that changelog entry do.
 */
import { appendFileSync } from "node:fs";

import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { readEnv } from "@ryco/shared/runtimeEnv";

import * as EffectAcpAgent from "effect-acp/agent";
import * as AcpError from "effect-acp/errors";
import type * as AcpSchema from "effect-acp/schema";

const logPath = readEnv("DEVIN_FIXTURE_LOG");
const signedOut = readEnv("DEVIN_FIXTURE_SIGNED_OUT") === "1";
const urlMcp = readEnv("DEVIN_FIXTURE_NO_URL_MCP") !== "1";
const sessionId = "devin-fixture-session-1";

function log(method: string, params: unknown): void {
  if (logPath) appendFileSync(logPath, `${JSON.stringify({ method, params })}\n`, "utf8");
}

const MODES: ReadonlyArray<AcpSchema.SessionMode> = [
  { id: "normal", name: "Normal", description: "Prompts for writes and commands" },
  { id: "accept-edits", name: "Accept Edits", description: "Auto-approves workspace edits" },
  { id: "smart", name: "Smart", description: "A fast model auto-approves safe actions" },
  { id: "plan", name: "Plan", description: "Read-only planning" },
  { id: "bypass", name: "Bypass", description: "Auto-approves every action" },
];

let currentModeId = "normal";
let currentModelId = "swe-1.6";

function configOptions(): ReadonlyArray<AcpSchema.SessionConfigOption> {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModelId,
      options: [
        { value: "swe-1.6", name: "SWE-1.6" },
        { value: "opus", name: "Claude Opus" },
        { value: "sonnet", name: "Claude Sonnet" },
      ],
    },
    {
      id: "thinking",
      name: "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: "medium",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
    {
      id: "fast",
      name: "Fast",
      category: "model_config",
      type: "boolean",
      currentValue: false,
    },
  ];
}

const program = Effect.gen(function* () {
  const agent = yield* EffectAcpAgent.AcpAgent;

  yield* agent.handleInitialize((request) =>
    Effect.sync(() => {
      log("initialize", request);
      return {
        protocolVersion: 1,
        agentInfo: { name: "devin", title: "Devin", version: "3000.16.16" },
        authMethods: [{ id: "devin-browser", name: "Log in with Devin" }],
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: urlMcp, sse: urlMcp },
          promptCapabilities: { image: true, embeddedContext: true },
        },
      };
    }),
  );

  yield* agent.handleAuthenticate((request) =>
    Effect.sync(() => {
      log("authenticate", request);
      return {};
    }),
  );

  yield* agent.handleCreateSession((request) =>
    Effect.gen(function* () {
      log("session/new", request);
      if (signedOut) {
        return yield* new AcpError.AcpRequestError({
          code: -32000,
          errorMessage: "Authentication required: Not logged in. Run `devin auth login`.",
        });
      }
      yield* agent.client.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "compact", description: "Compact the conversation" },
            { name: "login", description: "Log in" },
            { name: "logout", description: "Log out" },
            { name: "status", description: "Show login status" },
          ],
        },
      });
      return {
        sessionId,
        modes: { currentModeId, availableModes: MODES },
        configOptions: configOptions(),
      };
    }),
  );

  yield* agent.handleSetSessionConfigOption((request) =>
    Effect.sync(() => {
      log("session/set_config_option", request);
      if (request.configId === "model" && typeof request.value === "string") {
        currentModelId = request.value;
      }
      return { configOptions: configOptions() };
    }),
  );

  yield* agent.handleUnknownExtRequest((method, params) => {
    log(method, params);
    if (method !== "session/set_mode") {
      return Effect.fail(AcpError.AcpRequestError.methodNotFound(method));
    }
    const modeId = (params as { readonly modeId?: unknown } | null)?.modeId;
    if (typeof modeId !== "string" || !MODES.some((mode) => mode.id === modeId)) {
      return Effect.fail(AcpError.AcpRequestError.invalidParams(`Unknown mode: ${String(modeId)}`));
    }
    currentModeId = modeId;
    return agent.client
      .sessionUpdate({ sessionId, update: { sessionUpdate: "current_mode_update", currentModeId } })
      .pipe(Effect.as({}));
  });

  yield* agent.handleCancel((notification) =>
    Effect.sync(() => log("session/cancel", notification)),
  );

  yield* agent.handlePrompt((request) =>
    Effect.gen(function* () {
      log("session/prompt", request);
      // The user's own text is the last text block; Ryco's host context rides in front of it on
      // the first prompt and must not choose the behavior.
      const text =
        request.prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])).at(-1) ?? "";

      if (/\bask\b/i.test(text)) {
        const answer = yield* agent.client.elicit({
          sessionId,
          mode: "form",
          message: "Which database should the service use?",
          requestedSchema: {
            type: "object",
            properties: {
              database: {
                type: "string",
                title: "Database",
                oneOf: [
                  { const: "postgres", title: "PostgreSQL" },
                  { const: "sqlite", title: "SQLite" },
                ],
              },
            },
            required: ["database"],
          },
        });
        log("session/elicitation:response", answer);
      } else if (/\bpermission\b/i.test(text)) {
        const toolCallId = "devin-fixture-tool-1";
        const outcome = yield* agent.client.requestPermission({
          sessionId,
          toolCall: {
            toolCallId,
            title: "`rm -rf build`",
            kind: "execute",
            status: "pending",
          },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "allow-session", name: "Allow for this session", kind: "allow_always" },
            { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
            { optionId: "reject-once", name: "Reject", kind: "reject_once" },
          ],
        });
        log("session/request_permission:response", outcome);
      }

      yield* agent.client.sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hello from devin fixture" },
        },
      });
      return { stopReason: "end_turn" as const };
    }),
  );

  return yield* Effect.never;
}).pipe(
  Effect.provide(EffectAcpAgent.layerStdio({})),
  Effect.scoped,
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(program);
