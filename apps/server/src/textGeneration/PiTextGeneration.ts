import { type ModelSelection, type PiSettings, TextGenerationError } from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/process";

import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";
import {
  piModelRef,
  piThinkingLevelFromSelection,
  resolvePiModelSlug,
} from "../provider/pi/piModels.ts";
import { openPiOneShot, runPiPrompt } from "../provider/pi/piOneShot.ts";
import {
  makePromptTextGeneration,
  type PromptTextGenerationOperation,
} from "./PromptTextGeneration.ts";
import {
  lightweightSystemPrompt,
  sideQuestionDirectory,
  sideQuestionEnvironment,
} from "./SideQuestionIsolation.ts";
import { buildSideQuestionPrompt } from "./TextGenerationPrompts.ts";
import { extractJsonObject } from "./TextGenerationUtils.ts";

const SIDE_QUESTION_TIMEOUT_MS = 120_000;

/**
 * Titles, commit messages, side questions and the like through a short-lived Pi process per
 * request, with no tools, extensions, skills, context files, MCP servers or saved session.
 */
export const makePiTextGeneration = Effect.fn("makePiTextGeneration")(function* (
  settings: PiSettings,
  environment: NodeJS.ProcessEnv,
  options?: { readonly processPriority?: AgentProcessPriorityShape | undefined },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const run = (input: {
    readonly operation: PromptTextGenerationOperation | "answerSideQuestion";
    readonly cwd: string;
    readonly prompt: string;
    readonly modelSelection: ModelSelection;
    readonly timeoutMs: number;
    readonly env: NodeJS.ProcessEnv;
    readonly systemPrompt?: string;
  }) =>
    Effect.gen(function* () {
      const connection = yield* openPiOneShot({
        binaryPath: settings.binaryPath,
        env: input.env,
        cwd: input.cwd,
        processPriority: options?.processPriority,
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
      });
      // The catalog decides where a slug with `/` in its provider or model id splits.
      const catalog = yield* connection
        .request({ type: "get_available_models" })
        .pipe(Effect.orElseSucceed(() => undefined));
      const reported =
        typeof catalog === "object" &&
        catalog !== null &&
        "models" in catalog &&
        Array.isArray(catalog.models)
          ? catalog.models.flatMap((model: unknown) => piModelRef(model) ?? [])
          : [];
      return yield* runPiPrompt(connection, {
        prompt: input.prompt,
        model: resolvePiModelSlug(input.modelSelection.model, reported),
        thinkingLevel: piThinkingLevelFromSelection(input.modelSelection),
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.timeoutOrElse({
        duration: input.timeoutMs,
        orElse: () =>
          Effect.fail(
            new TextGenerationError({
              operation: input.operation,
              detail: "Pi request timed out.",
            }),
          ),
      }),
      Effect.mapError((cause) =>
        Schema.is(TextGenerationError)(cause)
          ? cause
          : new TextGenerationError({
              operation: input.operation,
              detail: `Pi request failed: ${cause.detail}`,
              cause,
            }),
      ),
    );

  return makePromptTextGeneration({
    label: "Pi",
    // Every request runs with `--no-tools`.
    gitWritingToolFree: true,
    runPrompt: (input) => run({ ...input, env: environment }),
    answerSideQuestion: (input) =>
      Effect.gen(function* () {
        const cwd = yield* sideQuestionDirectory;
        const { prompt, outputSchema } = buildSideQuestionPrompt(input);
        const output = yield* run({
          operation: "answerSideQuestion",
          cwd,
          prompt,
          modelSelection: input.modelSelection,
          timeoutMs: SIDE_QUESTION_TIMEOUT_MS,
          env: sideQuestionEnvironment(environment),
          systemPrompt: lightweightSystemPrompt("answerSideQuestion"),
        });
        return yield* Schema.decodeEffect(Schema.fromJsonString(outputSchema))(
          extractJsonObject(output.trim()),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation: "answerSideQuestion",
                detail: "Pi returned invalid side question JSON.",
                cause,
              }),
          ),
        );
      }).pipe(Effect.scoped),
  });
});
