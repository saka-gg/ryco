import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpErrors from "effect-acp/errors";

import { type ModelSelection, TextGenerationError } from "@ryco/contracts";

import { type TextGenerationShape } from "./TextGeneration.ts";
import {
  makePromptTextGeneration,
  type PromptTextGenerationOperation,
} from "./PromptTextGeneration.ts";
import type {
  AcpSessionRuntimeShape,
  AcpSessionRuntimeStartResult,
} from "../provider/acp/AcpSessionRuntime.ts";

/**
 * Text generation through an ACP agent: one fresh session per request and a single prompt
 * (`makePromptTextGeneration` decodes the reply). Drivers supply the runtime and how a model is
 * selected.
 */
export interface AcpTextGenerationOptions {
  /** Names the agent in error details ("Grok"). */
  readonly label: string;
  readonly makeRuntime: (input: {
    readonly cwd: string;
    readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly processPriority?: AgentProcessPriorityShape | undefined;
  }) => Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope>;
  readonly applyModelSelection: (input: {
    readonly runtime: AcpSessionRuntimeShape;
    readonly started: AcpSessionRuntimeStartResult;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
  readonly processPriority?: AgentProcessPriorityShape | undefined;
  /** Why side questions are refused. */
  readonly sideQuestionUnsupportedDetail: string;
}

function mapAcpTextError(
  operation: PromptTextGenerationOperation,
  detail: string,
  cause: unknown,
): TextGenerationError {
  return new TextGenerationError({
    operation,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function isTextGenerationError(error: unknown): error is TextGenerationError {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "TextGenerationError"
  );
}

export const makeAcpTextGeneration = Effect.fn("makeAcpTextGeneration")(function* (
  options: AcpTextGenerationOptions,
) {
  const label = options.label;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return makePromptTextGeneration({
    label,
    emptyOutputDetail: `${label} Agent returned empty output.`,
    invalidOutputDetail: `${label} Agent returned invalid structured output.`,
    runPrompt: ({ operation, cwd, prompt, modelSelection, timeoutMs }) =>
      Effect.gen(function* () {
        const outputRef = yield* Ref.make("");
        const runtime = yield* options.makeRuntime({
          cwd,
          childProcessSpawner: commandSpawner,
          processPriority: options.processPriority,
        });

        yield* runtime.handleSessionUpdate((notification) => {
          const update = notification.update;
          if (update.sessionUpdate !== "agent_message_chunk") {
            return Effect.void;
          }
          const content = update.content;
          if (content.type !== "text") {
            return Effect.void;
          }
          return Ref.update(outputRef, (current) => current + content.text);
        });

        const promptResult = yield* Effect.gen(function* () {
          const started = yield* runtime.start();
          yield* options
            .applyModelSelection({ runtime, started, modelSelection })
            .pipe(
              Effect.mapError((cause) =>
                mapAcpTextError(
                  operation,
                  `Failed to set ${label} ACP base model for text generation.`,
                  cause,
                ),
              ),
            );

          return yield* runtime.prompt({
            prompt: [{ type: "text", text: prompt }],
          });
        }).pipe(
          Effect.timeoutOption(timeoutMs),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new TextGenerationError({ operation, detail: `${label} ACP request timed out.` }),
                ),
              onSome: (value) => Effect.succeed(value),
            }),
          ),
          Effect.mapError((cause: EffectAcpErrors.AcpError | TextGenerationError) =>
            isTextGenerationError(cause)
              ? cause
              : mapAcpTextError(operation, `${label} ACP request failed.`, cause),
          ),
        );

        const output = yield* Ref.get(outputRef);
        if (!output.trim() && promptResult.stopReason === "cancelled") {
          return yield* new TextGenerationError({
            operation,
            detail: `${label} ACP request was cancelled.`,
          });
        }
        return output;
      }).pipe(
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : mapAcpTextError(operation, `${label} ACP text generation failed.`, cause),
        ),
        Effect.scoped,
      ),
    answerSideQuestion: (_input: Parameters<TextGenerationShape["answerSideQuestion"]>[0]) =>
      Effect.fail(
        new TextGenerationError({
          operation: "answerSideQuestion",
          detail: options.sideQuestionUnsupportedDetail,
        }),
      ),
  });
});
