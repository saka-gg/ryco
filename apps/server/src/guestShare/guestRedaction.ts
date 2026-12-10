/**
 * Text a guest may read, from text of the shared thread. Message text is the
 * conversation itself, so it is shown, but never with what rode along with it:
 *
 * - the context blocks a prompt carries (`<file_context>`, `<terminal_context>`,
 *   `<browser_context>`: file excerpts, terminal output, page contents) are
 *   replaced by a marker;
 * - credential shapes are masked (`redactDiagnosticText`);
 * - the thread's workspace root, worktree and the node user's home directory
 *   are replaced by placeholders.
 *
 * The masking of secrets and paths in free text is a second line of defence:
 * text an owner or an agent writes into a message is the conversation the
 * owner chose to share. Structured data (tool inputs and outputs, diffs,
 * attachments, settings) never reaches this function; the projection drops it.
 *
 * @module guestShare/guestRedaction
 */
import { redactDiagnosticText } from "@ryco/shared/diagnosticRedaction";

/** Prompt context blocks: their tag and the marker a guest sees instead. */
const CONTEXT_BLOCKS: ReadonlyArray<readonly [tag: string, marker: string]> = [
  ["file_context", "[file context hidden from guests]"],
  ["terminal_context", "[terminal output hidden from guests]"],
  ["browser_context", "[browser context hidden from guests]"],
];

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const CONTEXT_BLOCK_PATTERNS = CONTEXT_BLOCKS.map(
  ([tag, marker]) =>
    // An unterminated block (a cut message) is hidden to the end of the text.
    [new RegExp(`<${tag}>[\\s\\S]*?(?:</${tag}>|$)`, "gu"), marker] as const,
);

export interface GuestRedactionContext {
  /** Absolute paths to mask, longest first; each with its placeholder. */
  readonly paths: ReadonlyArray<readonly [path: string, placeholder: string]>;
}

/**
 * The paths a guest never sees in text: the thread's worktree, its project's
 * workspace root, and the home directory, longest first so a worktree inside
 * the home directory keeps its own placeholder.
 */
export const makeGuestRedactionContext = (input: {
  readonly workspaceRoot: string | null;
  readonly worktreePath: string | null;
  readonly homeDir: string | null;
}): GuestRedactionContext => {
  const candidates: Array<readonly [string, string]> = [];
  const add = (path: string | null, placeholder: string) => {
    if (path === null) return;
    const trimmed = path.replace(/[/\\]+$/u, "");
    // A root or a one-segment path would mask ordinary text.
    if (trimmed.length < 3) return;
    candidates.push([trimmed, placeholder]);
  };
  add(input.worktreePath, "<workspace>");
  add(input.workspaceRoot, "<workspace>");
  add(input.homeDir, "~");
  candidates.sort((left, right) => right[0].length - left[0].length);
  return { paths: candidates };
};

export const EMPTY_GUEST_REDACTION_CONTEXT: GuestRedactionContext = { paths: [] };

const maskPaths = (text: string, context: GuestRedactionContext): string => {
  let masked = text;
  for (const [path, placeholder] of context.paths) {
    if (!masked.includes(path)) continue;
    masked = masked.replace(new RegExp(escapeRegExp(path), "gu"), placeholder);
  }
  return masked;
};

/** Context blocks hidden, credentials and local paths masked. */
export const redactGuestText = (text: string, context: GuestRedactionContext): string => {
  if (text.length === 0) return text;
  let redacted = text;
  for (const [pattern, marker] of CONTEXT_BLOCK_PATTERNS) {
    redacted = redacted.replace(pattern, marker);
  }
  return maskPaths(redactDiagnosticText(redacted), context);
};

/** Bidirectional overrides, zero-width and other format characters. */
const INVISIBLE_FORMAT = /[؜​-‏‪-‮⁠-⁩﻿]/gu;
const CONTROL_EXCEPT_NEWLINE_TAB = /[^\P{Cc}\n\t]/gu;
const ANY_CONTROL = /\p{Cc}/gu;

/**
 * A guest's display name: one line, no control or direction-override
 * characters, at most `maxLength`; null when nothing is left.
 */
export const cleanGuestName = (raw: string, maxLength: number): string | null => {
  const cleaned = raw
    .replace(INVISIBLE_FORMAT, "")
    .replace(ANY_CONTROL, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const bounded = Array.from(cleaned).slice(0, maxLength).join("").trim();
  return bounded.length === 0 ? null : bounded;
};

/** A guest's message: no control (but newlines and tabs) or invisible format characters. */
export const cleanGuestMessage = (raw: string): string =>
  raw
    .replace(/\r\n?/gu, "\n")
    .replace(INVISIBLE_FORMAT, "")
    .replace(CONTROL_EXCEPT_NEWLINE_TAB, "")
    .trim();
