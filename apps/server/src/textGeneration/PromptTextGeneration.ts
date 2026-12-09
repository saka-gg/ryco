import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type ModelSelection, TextGenerationError } from "@ryco/contracts";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@ryco/shared/git";

import { type TextGenerationShape, type ThreadTitleGenerationResult } from "./TextGeneration.ts";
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

/**
 * Text generation (commit messages, PR content, branch names, titles, issue text, change
 * summaries) for an agent that takes one prompt and answers with text: the reply is decoded as
 * JSON. Drivers supply how a prompt runs (an ACP session, a Pi RPC process) and the side-question
 * behavior.
 *
 * @module PromptTextGeneration
 */
export type PromptTextGenerationOperation =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateIssueContent"
  | "summarizeWorkspaceChanges";

export interface PromptTextGenerationRunInput {
  readonly operation: PromptTextGenerationOperation;
  readonly cwd: string;
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly timeoutMs: number;
}

export interface PromptTextGenerationOptions {
  /** Names the agent in error details ("Grok"). */
  readonly label: string;
  /** Runs one prompt and returns the agent's whole text reply (untrimmed). */
  readonly runPrompt: (
    input: PromptTextGenerationRunInput,
  ) => Effect.Effect<string, TextGenerationError>;
  /** `detail` when the reply is empty, with the run's own context ("Grok Agent returned …"). */
  readonly emptyOutputDetail?: string;
  /** `detail` when the reply is not the requested JSON. */
  readonly invalidOutputDetail?: string;
  readonly answerSideQuestion: TextGenerationShape["answerSideQuestion"];
  /** `TextGenerationShape.gitWritingToolFree`: true only when prompts run without tools. */
  readonly gitWritingToolFree?: boolean;
}

export const PROMPT_TEXT_TIMEOUT_MS = 180_000;
/**
 * Titles, branch names and workspace change summaries are short; each has a fallback (the
 * user's own message, or no summary), so a hung agent must not hold them for minutes.
 */
export const PROMPT_NAMING_TIMEOUT_MS = 30_000;

export function makePromptTextGeneration(
  options: PromptTextGenerationOptions,
): TextGenerationShape {
  const label = options.label;

  const runJson = <S extends Schema.Top>(input: {
    readonly operation: PromptTextGenerationOperation;
    readonly cwd: string;
    readonly prompt: string;
    readonly outputSchemaJson: S;
    readonly modelSelection: ModelSelection;
    readonly timeoutMs?: number;
  }): Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]> =>
    Effect.gen(function* () {
      const output = yield* options.runPrompt({
        operation: input.operation,
        cwd: input.cwd,
        prompt: input.prompt,
        modelSelection: input.modelSelection,
        timeoutMs: input.timeoutMs ?? PROMPT_TEXT_TIMEOUT_MS,
      });
      const trimmed = output.trim();
      if (!trimmed) {
        return yield* new TextGenerationError({
          operation: input.operation,
          detail: options.emptyOutputDetail ?? `${label} returned empty output.`,
        });
      }
      const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(input.outputSchemaJson));
      return yield* decodeOutput(extractJsonObject(trimmed)).pipe(
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation: input.operation,
              detail: options.invalidOutputDetail ?? `${label} returned invalid structured output.`,
              cause,
            }),
          ),
        ),
      );
    });

  const generateCommitMessage: TextGenerationShape["generateCommitMessage"] = Effect.fn(
    "PromptTextGeneration.generateCommitMessage",
  )(function* (input) {
    const { prompt, outputSchema } = buildCommitMessagePrompt({
      branch: input.branch,
      stagedSummary: input.stagedSummary,
      stagedPatch: input.stagedPatch,
      includeBranch: input.includeBranch === true,
      policy: input.policy,
    });
    const generated = yield* runJson({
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
    "PromptTextGeneration.generatePrContent",
  )(function* (input) {
    const { prompt, outputSchema } = buildPrContentPrompt({
      baseBranch: input.baseBranch,
      headBranch: input.headBranch,
      commitSummary: input.commitSummary,
      diffSummary: input.diffSummary,
      diffPatch: input.diffPatch,
      policy: input.policy,
    });
    const generated = yield* runJson({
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
    "PromptTextGeneration.generateBranchName",
  )(function* (input) {
    const { prompt, outputSchema } = buildBranchNamePrompt({
      message: input.message,
      attachments: input.attachments,
      branchChangeTypes: input.branchChangeTypes,
    });
    const generated = yield* runJson({
      operation: "generateBranchName",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: PROMPT_NAMING_TIMEOUT_MS,
    });
    return {
      branch: sanitizeBranchFragment(generated.branch),
    };
  });

  const generateThreadTitle: TextGenerationShape["generateThreadTitle"] = Effect.fn(
    "PromptTextGeneration.generateThreadTitle",
  )(function* (input) {
    const { prompt, outputSchema } = buildThreadTitlePrompt({
      message: input.message,
      attachments: input.attachments,
      includeBranch: input.includeBranch,
      branchChangeTypes: input.branchChangeTypes,
    });
    const generated = yield* runJson({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: PROMPT_NAMING_TIMEOUT_MS,
    });
    return {
      ...sanitizeThreadTitleResult(generated),
    } satisfies ThreadTitleGenerationResult;
  });

  const generateIssueContent: TextGenerationShape["generateIssueContent"] = Effect.fn(
    "PromptTextGeneration.generateIssueContent",
  )(function* (input) {
    if (input.mode === "polish") {
      const { prompt, outputSchema } = buildIssueContentPolishPrompt({
        rough: input.rough,
        ...(input.currentTitle ? { currentTitle: input.currentTitle } : {}),
        ...(input.customInstructions ? { customInstructions: input.customInstructions } : {}),
      });
      const decoded = yield* runJson({
        operation: "generateIssueContent",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      });
      return { title: decoded.title.trim(), body: decoded.body.trim() };
    }

    const { prompt, outputSchema } = buildIssueContentTitlePrompt({ body: input.body });
    const decoded = yield* runJson({
      operation: "generateIssueContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
    });
    return { title: decoded.title.trim() };
  });

  const summarizeWorkspaceChanges: TextGenerationShape["summarizeWorkspaceChanges"] = Effect.fn(
    "PromptTextGeneration.summarizeWorkspaceChanges",
  )(function* (input) {
    const { prompt, outputSchema } = buildWorkspaceChangesSummaryPrompt(input);
    const generated = yield* runJson({
      operation: "summarizeWorkspaceChanges",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      timeoutMs: PROMPT_NAMING_TIMEOUT_MS,
    });
    return { summary: sanitizeWorkspaceChangesSummary(generated.summary) };
  });

  return {
    ...(options.gitWritingToolFree === true ? { gitWritingToolFree: true } : {}),
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateIssueContent,
    summarizeWorkspaceChanges,
    answerSideQuestion: options.answerSideQuestion,
  } satisfies TextGenerationShape;
}
