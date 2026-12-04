import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpErrors from "effect-acp/errors";

import { type ModelSelection } from "@ryco/contracts";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@ryco/shared/git";

import { TextGenerationError } from "@ryco/contracts";
import { type ThreadTitleGenerationResult, type TextGenerationShape } from "./TextGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildIssueContentPolishPrompt,
  buildIssueContentTitlePrompt,
  buildPrContentPrompt,
  buildThreadTitlePrompt,
  buildWorkspaceChangesSummaryPrompt,
} from "./TextGenerationPrompts.ts";
import {
  extractJsonObject,
  sanitizeCommitSubject,
  sanitizePrTitle,
  sanitizeThreadTitleResult,
  sanitizeWorkspaceChangesSummary,
} from "./TextGenerationUtils.ts";
import type {
  AcpSessionRuntimeShape,
  AcpSessionRuntimeStartResult,
} from "../provider/acp/AcpSessionRuntime.ts";

/**
 * Text generation (commit messages, PR content, branch names, titles, issue text, change
 * summaries) through an ACP agent: one fresh session per request, a single prompt, and the agent's
 * reply decoded as JSON. Drivers supply the runtime and how a model is selected.
 */
type AcpTextGenerationOperation =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateIssueContent"
  | "summarizeWorkspaceChanges";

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

const ACP_TEXT_TIMEOUT_MS = 180_000;
/**
 * Titles, branch names and workspace change summaries are short; each has a fallback (the
 * user's own message, or no summary), so a hung agent must not hold them for minutes.
 */
const ACP_NAMING_TIMEOUT_MS = 30_000;

function mapAcpTextError(
  operation: AcpTextGenerationOperation,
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

  const runAcpJson = <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    modelSelection,
    timeoutMs = ACP_TEXT_TIMEOUT_MS,
  }: {
    operation: AcpTextGenerationOperation;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: ModelSelection;
    timeoutMs?: number;
  }): Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]> =>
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

      const trimmed = (yield* Ref.get(outputRef)).trim();
      if (!trimmed) {
        return yield* new TextGenerationError({
          operation,
          detail:
            promptResult.stopReason === "cancelled"
              ? `${label} ACP request was cancelled.`
              : `${label} Agent returned empty output.`,
        });
      }

      const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));
      return yield* decodeOutput(extractJsonObject(trimmed)).pipe(
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: `${label} Agent returned invalid structured output.`,
              cause,
            }),
          ),
        ),
      );
    }).pipe(
      Effect.mapError((cause) =>
        isTextGenerationError(cause)
          ? cause
          : mapAcpTextError(operation, `${label} ACP text generation failed.`, cause),
      ),
      Effect.scoped,
    );

  const generateCommitMessage: TextGenerationShape["generateCommitMessage"] = Effect.fn(
    "AcpTextGeneration.generateCommitMessage",
  )(function* (input) {
    const { prompt, outputSchema } = buildCommitMessagePrompt({
      branch: input.branch,
      stagedSummary: input.stagedSummary,
      stagedPatch: input.stagedPatch,
      includeBranch: input.includeBranch === true,
      policy: input.policy,
    });

    const generated = yield* runAcpJson({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
    });

    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    };
  });

  const generatePrContent: TextGenerationShape["generatePrContent"] = Effect.fn(
    "AcpTextGeneration.generatePrContent",
  )(function* (input) {
    const { prompt, outputSchema } = buildPrContentPrompt({
      baseBranch: input.baseBranch,
      headBranch: input.headBranch,
      commitSummary: input.commitSummary,
      diffSummary: input.diffSummary,
      diffPatch: input.diffPatch,
      policy: input.policy,
    });

    const generated = yield* runAcpJson({
      operation: "generatePrContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
    });

    return {
      title: sanitizePrTitle(generated.title),
      body: generated.body.trim(),
    };
  });

  const generateBranchName: TextGenerationShape["generateBranchName"] = Effect.fn(
    "AcpTextGeneration.generateBranchName",
  )(function* (input) {
    const { prompt, outputSchema } = buildBranchNamePrompt({
      message: input.message,
      attachments: input.attachments,
      branchChangeTypes: input.branchChangeTypes,
    });

    const generated = yield* runAcpJson({
      operation: "generateBranchName",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: ACP_NAMING_TIMEOUT_MS,
    });

    return {
      branch: sanitizeBranchFragment(generated.branch),
    };
  });

  const generateThreadTitle: TextGenerationShape["generateThreadTitle"] = Effect.fn(
    "AcpTextGeneration.generateThreadTitle",
  )(function* (input) {
    const { prompt, outputSchema } = buildThreadTitlePrompt({
      message: input.message,
      attachments: input.attachments,
      includeBranch: input.includeBranch,
      branchChangeTypes: input.branchChangeTypes,
    });

    const generated = yield* runAcpJson({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: ACP_NAMING_TIMEOUT_MS,
    });

    return {
      ...sanitizeThreadTitleResult(generated),
    } satisfies ThreadTitleGenerationResult;
  });

  const generateIssueContent: TextGenerationShape["generateIssueContent"] = Effect.fn(
    "AcpTextGeneration.generateIssueContent",
  )(function* (input) {
    if (input.mode === "polish") {
      const { prompt, outputSchema } = buildIssueContentPolishPrompt({
        rough: input.rough,
        ...(input.currentTitle ? { currentTitle: input.currentTitle } : {}),
        ...(input.customInstructions ? { customInstructions: input.customInstructions } : {}),
      });
      const decoded = yield* runAcpJson({
        operation: "generateIssueContent",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });
      return { title: decoded.title.trim(), body: decoded.body.trim() };
    }

    const { prompt, outputSchema } = buildIssueContentTitlePrompt({ body: input.body });
    const decoded = yield* runAcpJson({
      operation: "generateIssueContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
    });
    return { title: decoded.title.trim() };
  });

  const summarizeWorkspaceChanges: TextGenerationShape["summarizeWorkspaceChanges"] = Effect.fn(
    "AcpTextGeneration.summarizeWorkspaceChanges",
  )(function* (input) {
    const { prompt, outputSchema } = buildWorkspaceChangesSummaryPrompt(input);
    const generated = yield* runAcpJson({
      operation: "summarizeWorkspaceChanges",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: ACP_NAMING_TIMEOUT_MS,
    });
    return { summary: sanitizeWorkspaceChangesSummary(generated.summary) };
  });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateIssueContent,
    summarizeWorkspaceChanges,
    answerSideQuestion: (_input: Parameters<TextGenerationShape["answerSideQuestion"]>[0]) =>
      Effect.fail(
        new TextGenerationError({
          operation: "answerSideQuestion",
          detail: options.sideQuestionUnsupportedDetail,
        }),
      ),
  } satisfies TextGenerationShape;
});
