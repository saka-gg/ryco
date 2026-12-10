import { Schema } from "effect";

import { DEFAULT_THREAD_TITLE_MAX_WORDS, TextGenerationError } from "@ryco/contracts";
import { sanitizeBranchFragment } from "@ryco/shared/git";

/** Convert an Effect Schema to a flat JSON Schema object, inlining `$defs` when present. */
export function toJsonSchemaObject(schema: Schema.Top): unknown {
  // Structured output requires closed objects; Effect leaves them open by default.
  const document = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    return { ...document.schema, $defs: document.definitions };
  }
  return document.schema;
}

/** Truncate a text section to `maxChars`, appending a `[truncated]` marker when needed. */
export function limitSection(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const truncated = value.slice(0, maxChars);
  return `${truncated}\n\n[truncated]`;
}

/** Truncate by Unicode code point so surrogate pairs are never split. */
export function limitUnicode(value: string, maxCodePoints: number): string {
  const codePoints = Array.from(value);
  return codePoints.length <= maxCodePoints ? value : codePoints.slice(0, maxCodePoints).join("");
}

export function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }

  const start = trimmed.indexOf("{");
  if (start < 0) {
    return trimmed;
  }

  let depth = 0;
  let inString = false;
  let escaping = false;
  for (let index = start; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (inString) {
      if (escaping) {
        escaping = false;
      } else if (char === "\\") {
        escaping = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(start, index + 1);
      }
    }
  }

  return trimmed.slice(start);
}

/** Normalise a raw commit subject to imperative-mood, ≤72 chars, no trailing period. */
export function sanitizeCommitSubject(raw: string): string {
  const singleLine = raw.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  const withoutTrailingPeriod = singleLine.replace(/[.]+$/g, "").trim();
  if (withoutTrailingPeriod.length === 0) {
    return "Update project files";
  }

  if (withoutTrailingPeriod.length <= 72) {
    return withoutTrailingPeriod;
  }
  return withoutTrailingPeriod.slice(0, 72).trimEnd();
}

/** Normalise a raw PR title to a single line with a sensible fallback. */
export function sanitizePrTitle(raw: string): string {
  const singleLine = raw.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  if (singleLine.length > 0) {
    return singleLine;
  }
  return "Update project changes";
}

/**
 * A generated thread title, plus the sanitized branch name when the response
 * was a combined title-and-branch one (`includeBranch`).
 */
export function sanitizeThreadTitleResult(
  generated: { readonly title: string },
  input: { readonly maxWords?: number | undefined },
): {
  readonly title: string;
  readonly branch?: string;
} {
  return {
    title: sanitizeThreadTitle(generated.title, input.maxWords),
    ...("branch" in generated && typeof generated.branch === "string"
      ? { branch: sanitizeBranchFragment(generated.branch) }
      : {}),
  };
}

/**
 * Normalise a raw thread title to a compact single-line sidebar-safe label of at most
 * `maxWords` words (the `threadTitleMaxWords` setting).
 */
export function sanitizeThreadTitle(
  raw: string,
  maxWords: number = DEFAULT_THREAD_TITLE_MAX_WORDS,
): string {
  const singleLine = raw
    .trim()
    .split(/\r?\n/g)[0]
    ?.trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!singleLine || singleLine.trim().length === 0) {
    return "New thread";
  }

  const normalized = limitWords(singleLine, maxWords);

  if (normalized.length <= 50) {
    return normalized;
  }

  return `${normalized.slice(0, 47).trimEnd()}...`;
}

/**
 * The first `maxWords` space-separated words of a single-line title. A cut title does not end
 * on a separator ("Fix login -", "Fix login,").
 */
function limitWords(title: string, maxWords: number): string {
  const words = title.split(" ");
  if (words.length <= maxWords) return title;
  const kept = words.slice(0, Math.max(1, maxWords)).join(" ");
  return kept.replace(/[\s,;:.\-–—/&+]+$/u, "") || kept;
}

/** CLI name to human-readable label, e.g. "codex" → "Codex CLI (`codex`)" */
function cliLabel(cliName: string): string {
  const capitalized = cliName.charAt(0).toUpperCase() + cliName.slice(1);
  return `${capitalized} CLI (\`${cliName}\`)`;
}

/**
 * Normalize an unknown error from a CLI text generation process into a
 * typed `TextGenerationError`. Parameterized by CLI name so both Codex
 * and Claude (and future providers) can share the same logic.
 */
export function normalizeCliError(
  cliName: string,
  operation: string,
  error: unknown,
  fallback: string,
): TextGenerationError {
  if (Schema.is(TextGenerationError)(error)) {
    return error;
  }

  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (
      error.message.includes(`Command not found: ${cliName}`) ||
      lower.includes(`spawn ${cliName}`) ||
      lower.includes("enoent")
    ) {
      return new TextGenerationError({
        operation,
        detail: `${cliLabel(cliName)} is required but not available on PATH.`,
        cause: error,
      });
    }
    return new TextGenerationError({
      operation,
      detail: `${fallback}: ${error.message}`,
      cause: error,
    });
  }

  return new TextGenerationError({
    operation,
    detail: fallback,
    cause: error,
  });
}

/** Bound on the part of a failed CLI run's output that a failure shows. */
const CLI_FAILURE_DETAIL_MAX_CHARS = 400;
const CLI_FAILURE_DETAIL_LINES = 2;
const CLI_ERROR_LINE =
  /\b(error|fatal|failed|unauthori[sz]ed|forbidden|denied|not logged in|log ?in)\b/i;
const CLI_LOG_PREFIX = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/;
// eslint-disable-next-line no-control-regex -- ANSI colour codes start with ESC
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/g;

/**
 * The detail of a failed CLI text-generation run, safe to show in the UI.
 *
 * CLIs echo their input (`codex exec` prints the whole prompt under "user"),
 * and the prompt carries the staged patch, file names and the user's own
 * instructions. Every output line that is also a prompt line is dropped, and
 * of the rest only the last error lines are kept, bounded in length.
 */
export function cliFailureDetail(
  cliName: string,
  input: { stdout: string; stderr: string; exitCode: number; prompt: string },
): string {
  const promptLines = new Set(
    input.prompt
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
  const outputLines = (output: string) =>
    output
      .replace(ANSI_ESCAPE, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !promptLines.has(line))
      .map((line) => line.replace(CLI_LOG_PREFIX, ""));
  const lines = outputLines(input.stderr);
  const candidates = lines.length > 0 ? lines : outputLines(input.stdout);
  const errorLines = candidates.filter((line) => CLI_ERROR_LINE.test(line));
  const shown = [
    ...new Set((errorLines.length > 0 ? errorLines : candidates).slice(-CLI_FAILURE_DETAIL_LINES)),
  ].join(" ");
  const label = cliName.charAt(0).toUpperCase() + cliName.slice(1);
  if (shown.length === 0) return `${label} CLI command failed with code ${input.exitCode}.`;
  const bounded =
    shown.length > CLI_FAILURE_DETAIL_MAX_CHARS
      ? `${limitUnicode(shown, CLI_FAILURE_DETAIL_MAX_CHARS - 1)}…`
      : shown;
  return `${label} CLI command failed: ${bounded}`;
}

/** Bound on a workspace change summary shown in the Delete dialog. */
const WORKSPACE_CHANGES_SUMMARY_MAX_CHARS = 400;

/**
 * Normalise a model's workspace change summary to plain prose on one line:
 * no markdown emphasis, bullets or wrapping quotes, bounded in length.
 */
export function sanitizeWorkspaceChangesSummary(raw: string): string {
  const plain = raw
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .replace(/^\s*(?:#+|>|[-•*]|\d+[.)])\s+/gm, "")
    .replace(/[`*]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= WORKSPACE_CHANGES_SUMMARY_MAX_CHARS) return plain;
  const cut = limitUnicode(plain, WORKSPACE_CHANGES_SUMMARY_MAX_CHARS - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 200 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
