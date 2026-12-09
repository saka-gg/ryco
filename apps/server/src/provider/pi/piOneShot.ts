/**
 * One prompt through a short-lived, tool-free Pi process (`PI_TOOL_FREE_ARGS`): text generation,
 * side questions and the provider probe's model list. Nothing the run does can touch the
 * workspace, and nothing is saved.
 *
 * @module piOneShot
 */
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import type { AgentProcessPriorityShape } from "../agentProcessPriority.ts";
import type { PiRecord } from "./piJsonl.ts";
import { type PiModelRef, type PiThinkingLevel } from "./piModels.ts";
import { makePiRpcConnection, type PiRpcConnection, PiRpcError } from "./PiRpcConnection.ts";
import { PI_TOOL_FREE_ARGS } from "./piSession.ts";

export interface PiOneShotProcess {
  readonly binaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly processPriority?: AgentProcessPriorityShape | undefined;
  /** Replaces Pi's coding-agent system prompt. */
  readonly systemPrompt?: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text of an assistant message (`content: [{type: "text", text}]`). */
function assistantText(message: Record<string, unknown>): string {
  return Array.isArray(message.content)
    ? message.content
        .flatMap((part) =>
          isRecord(part) && part.type === "text" && typeof part.text === "string"
            ? [part.text]
            : [],
        )
        .join("")
    : "";
}

/** A tool-free Pi process in the caller's scope. */
export const openPiOneShot = (options: PiOneShotProcess) =>
  makePiRpcConnection({
    command: options.binaryPath,
    args: [
      ...PI_TOOL_FREE_ARGS,
      ...(options.systemPrompt !== undefined ? ["--system-prompt", options.systemPrompt] : []),
    ],
    cwd: options.cwd,
    env: options.env,
    processPriority: options.processPriority,
  });

/**
 * Runs `prompt` and returns the last assistant message's text. Fails with Pi's error when the
 * model request failed, and when the run was aborted.
 */
export const runPiPrompt = (
  connection: PiRpcConnection,
  input: {
    readonly prompt: string;
    readonly model?: PiModelRef | undefined;
    readonly thinkingLevel?: PiThinkingLevel | undefined;
  },
): Effect.Effect<string, PiRpcError> =>
  Effect.gen(function* () {
    if (input.model !== undefined) {
      yield* connection.request({
        type: "set_model",
        provider: input.model.provider,
        modelId: input.model.modelId,
      });
    }
    if (input.thinkingLevel !== undefined) {
      yield* connection.request({ type: "set_thinking_level", level: input.thinkingLevel });
    }
    let last: Record<string, unknown> | undefined;
    let aborted = false;
    // Read events from before the prompt is sent, so none is missed.
    const settled = yield* connection.events.pipe(
      Stream.takeUntil((record: PiRecord) => record.type === "agent_settled"),
      Stream.runForEach((record) =>
        Effect.sync(() => {
          if (record.type === "agent_settled") aborted = record.aborted === true;
          if (
            record.type === "message_end" &&
            isRecord(record.message) &&
            record.message.role === "assistant"
          ) {
            last = record.message;
          }
        }),
      ),
      Effect.forkScoped,
    );
    yield* connection.request({ type: "prompt", message: input.prompt });
    yield* Fiber.join(settled);
    const message = last as Record<string, unknown> | undefined;
    if (aborted || message?.stopReason === "aborted") {
      return yield* new PiRpcError({ operation: "prompt", detail: "The Pi run was aborted." });
    }
    if (message?.stopReason === "error") {
      return yield* new PiRpcError({
        operation: "prompt",
        detail:
          typeof message.errorMessage === "string" && message.errorMessage.trim().length > 0
            ? message.errorMessage.trim()
            : "Pi's model request failed.",
      });
    }
    return message === undefined ? "" : assistantText(message);
  }).pipe(Effect.scoped);
