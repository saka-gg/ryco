/**
 * What a Pi session needs to start and resume: the CLI's arguments and environment, and the
 * resume cursor Ryco persists.
 *
 * Pi keeps each session in a JSONL file. The cursor names that file (Pi's `--session` takes a
 * path) and, per Ryco turn, the entry id of the turn's first user message: rollback forks the
 * session at the earliest dropped turn's entry, which leaves a new session file whose history ends
 * just before it.
 *
 * @module piSession
 */
import type { RuntimeMode } from "@ryco/contracts";

import { PI_SESSION_TOOLS_ENV, piRuntimeModeEnv } from "./piExtension.ts";

export const PI_RESUME_SCHEMA_VERSION = 1 as const;
/**
 * Turns whose entry ids the cursor keeps. Rollback reaches back at most this far; older turns
 * stay in the session but can no longer be dropped one by one.
 */
export const PI_RESUME_MAX_TURNS = 200;

export interface PiResumeCursor {
  readonly schemaVersion: typeof PI_RESUME_SCHEMA_VERSION;
  readonly sessionFile: string;
  readonly sessionId?: string;
  /** `[turnId, entryId]`, oldest first. */
  readonly turns: ReadonlyArray<readonly [string, string]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** A cursor this version can read, or undefined. Malformed turn entries are skipped. */
export function parsePiResumeCursor(raw: unknown): PiResumeCursor | undefined {
  if (!isRecord(raw) || raw.schemaVersion !== PI_RESUME_SCHEMA_VERSION) return undefined;
  const sessionFile = nonEmpty(raw.sessionFile);
  if (sessionFile === undefined) return undefined;
  const sessionId = nonEmpty(raw.sessionId);
  const turns: Array<readonly [string, string]> = [];
  if (Array.isArray(raw.turns)) {
    for (const entry of raw.turns) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const turnId = nonEmpty(entry[0]);
      const entryId = nonEmpty(entry[1]);
      if (turnId !== undefined && entryId !== undefined) turns.push([turnId, entryId]);
    }
  }
  return {
    schemaVersion: PI_RESUME_SCHEMA_VERSION,
    sessionFile,
    ...(sessionId !== undefined ? { sessionId } : {}),
    turns: turns.slice(-PI_RESUME_MAX_TURNS),
  };
}

export function makePiResumeCursor(input: {
  readonly sessionFile: string;
  readonly sessionId?: string | undefined;
  readonly turns: ReadonlyArray<readonly [string, string]>;
}): PiResumeCursor {
  return {
    schemaVersion: PI_RESUME_SCHEMA_VERSION,
    sessionFile: input.sessionFile,
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    turns: input.turns.slice(-PI_RESUME_MAX_TURNS),
  };
}

/**
 * The entry to fork at to drop `droppedTurnIds`: the earliest one whose entry is known. Undefined
 * when none is, so the rollback cannot be done exactly.
 */
export function piRollbackEntry(
  cursor: Pick<PiResumeCursor, "turns">,
  droppedTurnIds: ReadonlyArray<string>,
):
  | { readonly entryId: string; readonly keptTurns: ReadonlyArray<readonly [string, string]> }
  | undefined {
  const dropped = new Set(droppedTurnIds);
  const index = cursor.turns.findIndex(([turnId]) => dropped.has(turnId));
  if (index < 0) return undefined;
  const entry = cursor.turns[index];
  if (entry === undefined) return undefined;
  return { entryId: entry[1], keptTurns: cursor.turns.slice(0, index) };
}

/** `get_fork_messages`' user messages on the active branch, oldest first. */
export function piForkMessageEntryIds(data: unknown): ReadonlyArray<string> {
  const messages = isRecord(data) && Array.isArray(data.messages) ? data.messages : [];
  return messages.flatMap((message) => {
    const entryId = isRecord(message) ? nonEmpty(message.entryId) : undefined;
    return entryId === undefined ? [] : [entryId];
  });
}

/**
 * The entry of a turn's first user message: the first entry after the ones the session had
 * before the turn. Undefined when the turn added none (a command Pi handled itself).
 */
export function piFirstNewEntry(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): string | undefined {
  const known = new Set(before);
  return after.find((entryId) => !known.has(entryId));
}

export interface PiLaunchInput {
  readonly extensionPath: string;
  /** The session file to resume; a new session starts without one. */
  readonly sessionFile?: string | undefined;
  /** Ryco's instructions for the session, appended to Pi's own system prompt. */
  readonly appendSystemPrompt?: string | undefined;
}

/** `pi` arguments for an RPC session (Pi's own tools, skills, extensions and context files). */
export function piSessionArgs(input: PiLaunchInput): ReadonlyArray<string> {
  return [
    "--mode",
    "rpc",
    "--extension",
    input.extensionPath,
    ...(input.sessionFile !== undefined ? ["--session", input.sessionFile] : []),
    ...(input.appendSystemPrompt !== undefined && input.appendSystemPrompt.trim().length > 0
      ? ["--append-system-prompt", input.appendSystemPrompt]
      : []),
  ];
}

/**
 * `pi` arguments for a one-shot prompt without tools or session (text generation, side
 * questions, the provider probe): nothing it runs can touch the workspace, and nothing is saved.
 */
export const PI_TOOL_FREE_ARGS: ReadonlyArray<string> = [
  "--mode",
  "rpc",
  "--no-session",
  "--no-tools",
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-context-files",
  "--no-mcp",
  // No update or package checks at start.
  "--offline",
];

/**
 * The session's environment: the instance's own, the access mode for Ryco's extension, and
 * whether the extension asks Ryco for MCP servers. It never carries a server's values: those
 * reach the extension over stdin (`PI_SESSION_TOOLS_MARKER`), as every command Pi runs inherits
 * this environment.
 */
export function piSessionEnv(
  base: NodeJS.ProcessEnv,
  runtimeMode: RuntimeMode,
  options: { readonly sessionTools?: boolean } = {},
): NodeJS.ProcessEnv {
  const { [PI_SESSION_TOOLS_ENV]: _inherited, ...rest } = base;
  return {
    ...rest,
    ...piRuntimeModeEnv(runtimeMode),
    ...(options.sessionTools === true ? { [PI_SESSION_TOOLS_ENV]: "1" } : {}),
  };
}
